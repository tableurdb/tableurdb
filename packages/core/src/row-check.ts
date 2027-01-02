/**
 * A formula that is a rule of its rows (ADR 0233): a row a write would
 * leave where the formula reads false is refused. What the rule reads is
 * what its row stores, so that only a write to the row can break it.
 */
import type { ColumnConfig } from "./field-config";
import { type FieldType, isWritableType } from "./field-types";
import {
  formulaChildren,
  type FormulaExpr,
  type FormulaFn,
  formulaReferences,
} from "./formula";

/** What a rule needs to know of a field of its table. */
export type CheckedField = {
  name: string;
  fieldType: FieldType;
  config: Pick<ColumnConfig, "expr" | "check">;
};

/** Functions whose value moves with the clock, or with any write at all. */
const MOVING: ReadonlySet<FormulaFn> = new Set([
  "today",
  "now",
  "fromnow",
  "tonow",
  "last_modified_time",
]);

function moves(expr: FormulaExpr): boolean {
  return (
    (expr.op === "call" && MOVING.has(expr.fn)) ||
    formulaChildren(expr).some(moves)
  );
}

/**
 * What a rule reads: the fields its formula names, and those the formulas
 * among them read in their turn, each once. `outside` says that it also
 * reads what no write to its row changes with: a field the row does not
 * store (a link, what is read through one, a date the instance sets), a
 * field that is gone, or a moment. Fields of a type in `still` are passed over.
 */
export function checkReads(
  fields: readonly CheckedField[],
  name: string,
  still?: ReadonlySet<FieldType>,
): { fields: ReadonlySet<string>; outside: boolean } {
  const byName = new Map(fields.map((field) => [field.name, field]));
  const read = new Set<string>();
  let outside = false;
  const visit = (expr: FormulaExpr | undefined): void => {
    if (!expr) {
      outside = true;
      return;
    }
    if (moves(expr)) outside = true;
    for (const named of formulaReferences(expr)) {
      if (read.has(named) || named === name) continue;
      const field = byName.get(named);
      if (field?.fieldType === "formula") {
        read.add(named);
        visit(field.config.expr);
      } else if (field && isWritableType(field.fieldType)) {
        read.add(named);
      } else if (!field || !still?.has(field.fieldType)) {
        outside = true;
      }
    }
  };
  visit(byName.get(name)?.config.expr);
  return { fields: read, outside };
}

/** The rules of a table: each formula marked so, with what it reads. */
export function rowChecks<Field extends CheckedField>(
  fields: readonly Field[],
): Array<{ field: Field; reads: ReadonlySet<string> }> {
  return fields
    .filter((field) => field.fieldType === "formula" && field.config.check)
    .map((field) => ({
      field,
      reads: checkReads(fields, field.name).fields,
    }));
}
