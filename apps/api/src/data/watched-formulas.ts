import {
  AppError,
  buildFormulasChanged,
  type EngineTable,
  type RowEvent,
  toldByFields,
} from "@tableurdb/core";
import { runStatement, type Database } from "@tableurdb/db";
import { readGateSettings } from "../settings.js";
import { loadEngine } from "./engine.js";
import { liveColumn } from "./live.js";

/** Formulas whose value an update changed, each with the fields it reads. */
export type FormulasChanged = ReadonlyMap<string, ReadonlySet<string>>;

const NONE: FormulasChanged = new Map();

/** The stored fields whose change tells one of this field (`toldByFields`). */
export const tellsOf = (table: EngineTable, name: string) =>
  toldByFields(table.columns, name);

/** Refuses to wait for a field whose changes nothing tells. */
export function assertTold(table: EngineTable, names: readonly string[]): void {
  for (const column of table.columns) {
    if (names.includes(column.name) && !tellsOf(table, column.name)) {
      throw new AppError("field_never_told", column.label);
    }
  }
}

/**
 * The formulas of `watched` whose value an update changed: the trail names
 * what the row stores, and a formula is worth something else only once what
 * it reads is. Each is worked out twice from what the trail kept of the row,
 * in one statement that reads no row, and only where a field it reads was
 * written. One that cannot be worked out (a client's table, whose rows the
 * trail does not keep; a field it reads changed its type meanwhile) is told
 * as changed.
 */
export async function formulasChanged(
  { db, log }: { db: Database; log: (error: unknown, message: string) => void },
  event: RowEvent,
  watched: ReadonlyArray<readonly string[] | null | undefined>,
): Promise<FormulasChanged> {
  const { columns, auditId, tableId } = event;
  if (event.event !== "update" || !columns?.length) return NONE;
  const asked = new Set(watched.flatMap((names) => names ?? []));
  for (const name of columns) asked.delete(name);
  if (asked.size === 0) return NONE;
  const formulas = await db
    .selectFrom("dataColumns")
    .select("name")
    .where("tableId", "=", tableId)
    .where("fieldType", "=", "formula")
    .where("name", "in", [...asked])
    .where(liveColumn())
    .execute();
  if (formulas.length === 0) return NONE;
  const { engine } = await loadEngine(db, tableId, () => true);
  const moved = new Map<string, ReadonlySet<string>>();
  for (const { name } of formulas) {
    const reads = tellsOf(engine.table, name);
    if (reads && columns.some((one) => reads.has(one))) moved.set(name, reads);
  }
  if (moved.size === 0 || !auditId) return moved;
  const entry = await db
    .selectFrom("auditEvents")
    .select(["oldValue", "newValue"])
    .where("id", "=", auditId)
    .executeTakeFirst();
  if (!entry) return NONE;
  const { defaultTimeZone } = await readGateSettings(db);
  try {
    const [changed] = await runStatement(
      db,
      buildFormulasChanged(
        engine,
        [...moved.keys()],
        { before: entry.oldValue, after: entry.newValue },
        defaultTimeZone,
      ),
    );
    return new Map([...moved].filter(([name]) => changed?.[name] === true));
  } catch (error) {
    log(error, "watched formulas not compared: told as changed");
    return moved;
  }
}

/**
 * Whether someone is told that a field changed: one they see, and where it is
 * a formula, whose every field they see. What it is worth would otherwise
 * tell them that one kept from them changed.
 */
export function toldTo(
  hidden: (name: string) => boolean,
  formulas: FormulasChanged,
): (name: string) => boolean {
  return (name) =>
    !hidden(name) && ![...(formulas.get(name) ?? [])].some(hidden);
}
