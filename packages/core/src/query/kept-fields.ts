/**
 * Fields TableurDB keeps for a client's rows in its own database (ADR 0046):
 * one JSON document a row, by field id, beside rows no query of it reads.
 */
import type { WeekStart } from "../week";
import { AppError } from "../errors";
import { selectOptionNames } from "../field-config";
import { isComputedType, storedValueKind } from "../field-types";
import type { FilterCondition } from "../filter";
import { storedFromJson } from "./conversion";
import { POSTGRES } from "./dialect";
import type { EngineColumn } from "./engine";
import { FIELD_SQL } from "./field-sql";
import { compileCondition, type FilterCheck, keptZone } from "./filter-sql";
import { type ParameterizedSql, quoteIdent, SqlParams } from "./params";

/**
 * Whether a row with nothing kept answers a condition. Only the rows that
 * keep something are in the table read: those a blank answers are found by
 * the rows that do not answer.
 */
function blankAnswers({ op, value }: FilterCondition): boolean {
  switch (op) {
    case "is_empty":
    case "is_not":
    case "not_contains":
    case "is_none_of":
    case "has_none_of":
      return true;
    default:
      // A checkbox never ticked is not ticked.
      return op === "is" && value === false;
  }
}

/**
 * The rows a condition on a kept field chooses, as a filter on any other
 * field reads it: those to read (`leavesOut` false), or those to leave out
 * when a row with nothing kept answers it too. Null when its value is still
 * blank and nothing checks it: it then narrows nothing.
 */
export function buildKeptRows(input: {
  tableId: string;
  column: Pick<EngineColumn, "id" | "name" | "fieldType" | "config">;
  condition: FilterCondition;
  /** The only rows asked about, when their reader names them. */
  rowIds?: readonly string[] | undefined;
  /** One more than the rows its caller takes, to tell there are too many. */
  limit: number;
  timeZone?: string | undefined;
  me?: string | undefined;
  /** The day a week starts on, as the table's catalog says (ADR 0275). */
  weekStart: WeekStart | undefined;
  check?: FilterCheck | undefined;
}): (ParameterizedSql & { leavesOut: boolean }) | null {
  const { column, condition } = input;
  if (isComputedType(column.fieldType)) throw new AppError("invalid_column");
  const kind = storedValueKind(column.fieldType);
  const params = new SqlParams();
  const field = params.bind(column.id);
  const stored = storedFromJson(
    column.fieldType,
    `("values" -> ${field}::text)`,
  );
  // A JSON field is read as its text, here as anywhere.
  const value = kind === "text" ? `${stored}::text` : stored;
  const zone = input.timeZone ?? "UTC";
  let tz: string | undefined;
  const answers = compileCondition(
    {
      params,
      check: input.check,
      d: POSTGRES,
      me: input.me,
      weekStart: input.weekStart,
      columns: new Map([
        [
          column.name,
          {
            name: column.name,
            kind,
            ...(FIELD_SQL[column.fieldType].choices === "options"
              ? { options: selectOptionNames(column.config) }
              : {}),
            ...keptZone(column.config.date),
          },
        ],
      ]),
      get tz() {
        return (tz ??= POSTGRES.textParam(params.bind(POSTGRES.zone(zone))));
      },
      zone,
    },
    condition,
  );
  if (answers === null) return null;
  const leavesOut = blankAnswers(condition);
  const among = input.rowIds
    ? ` and "row_id" = any(${params.bindTextArray(input.rowIds)})`
    : "";
  return {
    text: `select q."row_id" from (select "row_id", ${value} as ${quoteIdent(column.name)} from "external_enrichment_values" where "table_id" = ${params.bind(input.tableId)}::uuid${among}) q where ${answers} is ${leavesOut ? "not true" : "true"} order by q."row_id" limit ${params.bind(input.limit)}::int`,
    values: params.values,
    leavesOut,
  };
}
