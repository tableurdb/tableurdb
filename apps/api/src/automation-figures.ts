/**
 * The figure an automation watches (ADR 0305): how it is read, as whom, and
 * which side of its value it was on when it was last read.
 */
import {
  AppError,
  aggregateOfNothing,
  aggregatesOfField,
  cellText,
  describeColumns,
  type EngineCatalog,
  fieldsShown,
  figureFields,
  figurePasses,
  type FigureTrigger,
  formatAggregateBeside,
  isDecimalString,
  type Locale,
  numberToDecimal,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import type { AuditTx } from "./data/audit-context.js";
import { aggregateRows } from "./data/rows.js";

/**
 * How long a figure goes unread when no row of its table changes: a day that
 * comes, a row of another table, or a client's own write may move it too.
 */
export const FIGURE_AGAIN_MS = 15 * 60_000;
/**
 * How many times as long as its reading took it is left alone after it: a
 * table where rows change all day is not read all day.
 */
const REST_TIMES = 20;
/**
 * How long one look goes on reading: what is due and was not reached is the
 * first of the next minute's.
 */
export const LOOK_MS = 60_000;
/** The measures read empty when their engine cannot work them out. */
const WORKED_OUT: ReadonlySet<string> = new Set([
  "sum",
  "avg",
  "median",
  "min",
  "max",
]);
/** How long it may stay unread before its author is told. */
const MISSED_TOLD_MS = 60 * 60_000;

export type FigureRead = {
  /** As a text of the automation takes it, exact; empty when there is none. */
  text: string;
  past: boolean;
  tookMs: number;
};

/** Whether a figure can be worked out of its field, as `engine` holds it. */
export function figureOffered(
  engine: EngineCatalog,
  { fn, column }: FigureTrigger,
): boolean {
  if (column === undefined) return fn === "count_all";
  // A field kept beside a client's rows is in no figure of their database's.
  const own = engine.table.columns.find(({ name }) => name === column);
  if (own?.physical?.controlPlane) return false;
  const field = describeColumns(engine).find(({ name }) => name === column);
  return field !== undefined && aggregatesOfField(field).includes(fn);
}

/**
 * Reads the figure through `engine`, its reader's own. One worked out of a
 * field they are not shown, itself or through a formula or a rollup, or of one
 * that is gone, is refused: read empty, it would pass its value for want of
 * being seen. So is one its engine cannot give.
 */
export async function readFigure(
  db: Database,
  engine: EngineCatalog,
  trigger: FigureTrigger,
  { me, timeZone }: { me: string; timeZone: string },
): Promise<FigureRead> {
  const { columns } = engine.table;
  const fields = figureFields(trigger);
  const broken = describeColumns(engine).find(
    ({ name, error }) => error !== undefined && fields.includes(name),
  );
  if (broken) throw new AppError("unknown_column", broken.name);
  if (!fieldsShown(engine, fields)) throw new AppError("access_denied");
  // A count of the rows reads no field, and names one all the same.
  const column = trigger.column ?? columns[0]?.name;
  const began = performance.now();
  const [read = null, filled = null] =
    column === undefined
      ? [aggregateOfNothing(trigger.fn)]
      : await aggregateRows(
          db,
          engine,
          {
            ...(trigger.filter
              ? { filter: trigger.filter, filterCheck: "rule" }
              : {}),
            timeZone,
            me,
          },
          [
            { column, fn: trigger.fn },
            ...(WORKED_OUT.has(trigger.fn)
              ? [{ column, fn: "count_filled" } as const]
              : []),
          ],
        );
  const figure = typeof read === "number" ? numberToDecimal(read) : read;
  // Values, and nothing to say of them: past what the database computes. Or
  // what is no number, as a client's own field may hold.
  if (figure === null ? Number(filled ?? 0) > 0 : !isDecimalString(figure)) {
    throw new AppError("source_number_overflow");
  }
  return {
    text: cellText(figure ?? (trigger.fn === "sum" ? "0" : null)),
    past: figurePasses(trigger, figure),
    tookMs: Math.round(performance.now() - began),
  };
}

/**
 * A figure as a message says it: as its field is written, in its language, and
 * never as the value it has passed when it is another.
 */
export function figureInWords(
  engine: EngineCatalog,
  { fn, column, value }: FigureTrigger,
  text: string,
  locale: Locale,
): string {
  if (text === "") return "";
  const field = engine.table.columns.find(({ name }) => name === column);
  const reads = describeColumns(engine).find(({ name }) => name === column);
  return formatAggregateBeside(
    text,
    value,
    fn,
    field && {
      fieldType: field.fieldType,
      config: field.config,
      kind: reads?.kind ?? "number",
      duration: reads?.duration ?? null,
      numberFormat: reads?.numberFormat ?? null,
    },
    locale,
    2,
  );
}

/** Notes the side a figure is on as its automation is saved or switched on. */
export async function beginFigure(
  tx: AuditTx,
  automationId: string,
  read: FigureRead | null,
): Promise<void> {
  await tx
    .deleteFrom("automationFigures")
    .where("automationId", "=", automationId)
    .execute();
  if (!read) return;
  // Read again at the next look: a row may have changed since it was.
  await tx
    .insertInto("automationFigures")
    .values({
      automationId,
      past: read.past,
      readAt: new Date(),
      tookMs: read.tookMs,
    })
    .execute();
}

/**
 * Has the figures of a table read again at the next look, a row of it having
 * changed. One that cannot be read keeps to its quarter of an hour: a sum that
 * takes a minute to be given up would be asked every minute.
 */
export async function lookAtFiguresSoon(
  db: Database,
  tableId: string,
): Promise<void> {
  const soon = sql<Date>`greatest(now(), read_at + took_ms * ${REST_TIMES}::int * interval '1 millisecond')`;
  await db
    .updateTable("automationFigures")
    .set({ lookAt: soon })
    // One that is to be read by then is left as it is, and held by nobody.
    .where("lookAt", ">", soon)
    .where("missedAt", "is", null)
    .where("automationId", "in", (eb) =>
      eb.selectFrom("automations").select("id").where("tableId", "=", tableId),
    )
    .execute();
}

/**
 * Takes the reading of a figure, or answers false when it is not due. Its next
 * one is set first: a row that changes as it is read asks for another.
 */
export async function takeLook(
  db: Database,
  automationId: string,
  now: Date,
): Promise<boolean> {
  const lookAt = new Date(now.getTime() + FIGURE_AGAIN_MS);
  const taken = await db
    .insertInto("automationFigures")
    .columns(["automationId", "lookAt"])
    // One deleted since it was listed has nothing to keep.
    .expression((eb) =>
      eb
        .selectFrom("automations")
        .select(["id", sql<Date>`${lookAt}::timestamptz`.as("lookAt")])
        .where("id", "=", automationId),
    )
    .onConflict((conflict) =>
      conflict
        .column("automationId")
        .doUpdateSet({ lookAt })
        .where("automationFigures.lookAt", "<=", now),
    )
    .returning("automationId")
    .executeTakeFirst();
  return taken !== undefined;
}

/**
 * Keeps the side a figure is on now, and says whether it has just passed its
 * value: it was read before, on the other side.
 */
export async function noteFigure(
  tx: AuditTx,
  automationId: string,
  { past, tookMs }: FigureRead,
  now: Date,
): Promise<boolean> {
  const before = await tx
    .selectFrom("automationFigures")
    .select("past")
    .where("automationId", "=", automationId)
    .forUpdate()
    .executeTakeFirst();
  if (!before) return false;
  // A row that changed as it was read asks for another: once it has rested.
  const rested = new Date(now.getTime() + tookMs * REST_TIMES);
  await tx
    .updateTable("automationFigures")
    .set({
      past,
      tookMs,
      readAt: now,
      lookAt: sql<Date>`greatest(look_at, ${rested})`,
      missedAt: null,
      missedToldAt: null,
    })
    .where("automationId", "=", automationId)
    .execute();
  return past && before.past === false;
}

/** Has a figure read again at the next look: what was read of it is let go. */
export async function lookAgain(
  tx: AuditTx,
  automationId: string,
  now: Date,
): Promise<void> {
  await tx
    .updateTable("automationFigures")
    .set({ lookAt: now })
    .where("automationId", "=", automationId)
    .execute();
}

/**
 * Forgets the side the figures of these automations were on, whoever answers
 * for them having changed: the next look notes what the new one reads, and
 * starts nothing.
 */
export async function forgetFigures(
  tx: AuditTx,
  automationIds: readonly string[],
): Promise<void> {
  await tx
    .deleteFrom("automationFigures")
    .where("automationId", "in", automationIds)
    .execute();
}

/**
 * Notes that a figure could not be read, and says whether its author is to be
 * told: once, when it has been so for an hour.
 */
export async function noteMissed(
  tx: AuditTx,
  automationId: string,
  now: Date,
): Promise<boolean> {
  const { missedAt, missedToldAt } = await tx
    .updateTable("automationFigures")
    .set({ missedAt: sql<Date>`coalesce(missed_at, ${now})` })
    .where("automationId", "=", automationId)
    .returning(["missedAt", "missedToldAt"])
    .executeTakeFirstOrThrow();
  if (missedToldAt || !missedAt) return false;
  if (now.getTime() - missedAt.getTime() < MISSED_TOLD_MS) return false;
  await tx
    .updateTable("automationFigures")
    .set({ missedToldAt: now })
    .where("automationId", "=", automationId)
    .execute();
  return true;
}
