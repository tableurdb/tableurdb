/**
 * Fields TableurDB adds to a client's table (ADRs 0006, 0032, 0046): a
 * status, notes, a date of its own. With a side schema they live in a side
 * table of the client's database, joined on read. Without one they live in
 * the control plane. The client's own table is never changed.
 */
import {
  AppError,
  buildSideColumn,
  buildSideCopy,
  buildSideTable,
  type EngineTable,
  type FieldType,
  isSideFieldType,
  type ParameterizedSql,
  sideColumnType,
  type SideFieldType,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { AuditTx } from "../data/audit-context.js";
import { changeFields } from "../data/column-lock.js";
import { loadEngine, type TableRow } from "../data/engine.js";
import { oracleErrorNumber } from "./oracle.js";
import { firstSqlServerError } from "./sqlserver.js";
import { sourcePools } from "./pools.js";

/** The side table of an exposed table: a name only TableurDB uses. */
function sideTableName(tableId: string): string {
  return `tableurdb_t_${tableId.replace(/-/g, "")}`;
}

/**
 * The columns a table's fields have, or had until they were deleted for good:
 * a side table keeps those, and their values.
 */
async function columnsTaken(
  db: Database,
  tableId: string,
): Promise<Set<string>> {
  const named = (from: "dataColumns" | "formerFields") =>
    db
      .selectFrom(from)
      .select("physicalName")
      .where("tableId", "=", tableId)
      .execute();
  const rows = [
    ...(await named("dataColumns")),
    ...(await named("formerFields")),
  ];
  return new Set(rows.map((row) => row.physicalName.toLowerCase()));
}

/** A side column's name, apart from every client column's. */
function sideColumnName(field: string, taken: ReadonlySet<string>): string {
  let name = `tableurdb_${field}`.slice(0, 60);
  for (let suffix = 2; taken.has(name.toLowerCase()); suffix += 1) {
    name = `tableurdb_${field}`.slice(0, 56) + `_${String(suffix)}`;
  }
  return name;
}

function field(error: unknown, name: string): string | undefined {
  if (!error || typeof error !== "object" || !(name in error)) return undefined;
  const value = (error as Record<string, unknown>)[name];
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : undefined;
}

/** True when a side table or column was there already. */
export function alreadyThere(error: unknown): boolean {
  const first = firstSqlServerError(error);
  const oracle = oracleErrorNumber(error);
  return (
    field(error, "code") === "42P07" ||
    field(error, "code") === "42701" ||
    // PostgreSQL's own catalog, where another was making it at that moment.
    field(error, "code") === "23505" ||
    field(error, "errno") === "1050" ||
    field(error, "errno") === "1060" ||
    field(first, "number") === "2714" ||
    field(first, "number") === "2705" ||
    // ORA-00955 a name already used, ORA-01430 a column already there.
    oracle === 955 ||
    oracle === 1430
  );
}

/** What the client's database said about its side schema, plainly. */
export function sideError(error: unknown, schema: string): unknown {
  if (
    error instanceof AppError &&
    error.code !== "source_query_failed" &&
    error.code !== "source_write_denied"
  ) {
    return error;
  }
  const cause = error instanceof AppError ? error.cause : error;
  const first = firstSqlServerError(cause);
  const code = field(cause, "code");
  const errno = field(cause, "errno");
  const number = field(first, "number");
  const oracle = oracleErrorNumber(cause);
  // ORA-01918: no such account, which is a schema on Oracle.
  if (
    code === "3F000" ||
    errno === "1049" ||
    number === "2760" ||
    oracle === 1918
  ) {
    return new AppError("source_side_missing", schema, { cause: error });
  }
  // ORA-01031: no CREATE TABLE there; ORA-01950: no quota to store rows.
  if (
    code === "42501" ||
    errno === "1142" ||
    errno === "1044" ||
    number === "262" ||
    number === "1088" ||
    number === "15151" ||
    oracle === 1031 ||
    oracle === 1950
  ) {
    return new AppError("source_side_denied", schema, { cause: error });
  }
  return error;
}

/**
 * Makes a side table or a column of one, unless there is one of that name:
 * in a write of its own, as PostgreSQL ends the one a refusal is in.
 */
async function makeSide(
  sourceId: string,
  schema: string,
  statement: ParameterizedSql,
): Promise<boolean> {
  try {
    await sourcePools().write(sourceId, (run) => run(statement));
    return true;
  } catch (error) {
    if (alreadyThere(error instanceof AppError ? error.cause : error)) {
      return false;
    }
    throw sideError(error, schema);
  }
}

/**
 * Makes the side table of a client's table again, by the key that `now` has,
 * from the one it has by the key of `before`. That one is left as it is, to
 * the DBA. Returns the name of the new one, the first that is free.
 */
export async function copySideTable(
  before: EngineTable,
  now: EngineTable,
  fields: ReadonlyArray<{ name: string; fieldType: SideFieldType }>,
): Promise<string> {
  const { external } = now;
  if (!external?.side) throw new AppError("internal_error", "no side table");
  const { sourceId } = external;
  const { schema } = external.side;
  const named = (name: string): EngineTable => ({
    ...now,
    external: { ...external, side: { schema, name } },
  });
  let count = 2;
  let name = `${sideTableName(now.id)}_${String(count)}`;
  while (!(await makeSide(sourceId, schema, buildSideTable(named(name))))) {
    count += 1;
    name = `${sideTableName(now.id)}_${String(count)}`;
  }
  const side = named(name);
  for (const field of fields) {
    await makeSide(
      sourceId,
      schema,
      buildSideColumn(side, field.name, field.fieldType),
    );
  }
  const copied = buildSideCopy(
    before,
    side,
    fields.map((field) => field.name),
  );
  await sourcePools().write(sourceId, (run) => run(copied));
  return name;
}

type SideField = {
  name: string;
  label: string;
  description: string | null;
  fieldType: FieldType;
  config: Record<string, unknown>;
  requireReason: boolean;
};

/**
 * Adds a field to a client's table in its side table: the side table first
 * if it has none, then its column, in the client's database; then the
 * field in TableurDB's catalog. A side column the catalog does not know (one
 * left by a failure after the DDL, or made since the backup TableurDB was
 * restored from) may hold values: it stays unused, and the field takes the
 * next name.
 */
export async function addSideField(
  db: Database,
  userId: string,
  table: TableRow,
  planned: SideField,
  position: number,
  /** Asked again once no other change of the table's fields is under way. */
  stillAddable: (tx: AuditTx) => Promise<void>,
): Promise<{ id: string; name: string }> {
  const sideType = planned.fieldType;
  if (!isSideFieldType(sideType)) {
    throw new AppError("external_table_schema");
  }
  const { sourceId } = table;
  if (!sourceId) throw new AppError("unknown_table");
  const source = await db
    .selectFrom("sources")
    .select(["engine", "sideSchema"])
    .where("id", "=", sourceId)
    .executeTakeFirstOrThrow();
  const { engine } = await loadEngine(db, table.id, () => true);
  const external = engine.table.external;
  if (!external || external.key.length === 0) {
    throw new AppError("external_table_no_key");
  }
  const schema = source.sideSchema;
  // No side schema: keep the field in TableurDB (ADR 0046).
  if (!schema) {
    return changeFields(
      db,
      { userId, tableId: table.id, source: "web" },
      async (tx) => {
        await stillAddable(tx);
        await tx
          .updateTable("dataColumns")
          .set((eb) => ({ position: eb("position", "+", 1) }))
          .where("tableId", "=", table.id)
          .where("position", ">=", position)
          .where("position", "<", 10_000)
          .execute();
        const taken = await columnsTaken(tx, table.id);
        for (const key of external.key) taken.add(key.toLowerCase());
        const column = sideColumnName(planned.name, taken);
        return tx
          .insertInto("dataColumns")
          .values({
            tableId: table.id,
            name: planned.name,
            physicalName: column,
            fieldType: planned.fieldType,
            requireReason: planned.requireReason,
            config: planned.config,
            label: planned.label,
            description: planned.description,
            position,
            externalType: sideColumnType(external.dialect, sideType),
            externalWritable: true,
            externalInsertable: true,
            externalSide: true,
            externalControlPlane: true,
          })
          .returning(["id", "name"])
          .executeTakeFirstOrThrow();
      },
    );
  }
  const sideName = table.externalSide ?? sideTableName(table.id);
  const sided: EngineTable = {
    ...engine.table,
    external: { ...external, side: { schema, name: sideName } },
  };
  const taken = await columnsTaken(db, table.id);
  for (const key of external.key) taken.add(key.toLowerCase());
  const made = (statement: ParameterizedSql) =>
    makeSide(sourceId, schema, statement);
  if (!table.externalSide) await made(buildSideTable(sided));
  let column = sideColumnName(planned.name, taken);
  while (!(await made(buildSideColumn(sided, column, sideType)))) {
    taken.add(column.toLowerCase());
    column = sideColumnName(planned.name, taken);
  }
  return changeFields(
    db,
    { userId, tableId: table.id, source: "web" },
    async (tx) => {
      await stillAddable(tx);
      if (!table.externalSide) {
        await tx
          .updateTable("dataTables")
          .set({ externalSide: sideName })
          .where("id", "=", table.id)
          .execute();
      }
      await tx
        .updateTable("dataColumns")
        .set((eb) => ({ position: eb("position", "+", 1) }))
        .where("tableId", "=", table.id)
        .where("position", ">=", position)
        .where("position", "<", 10_000)
        .execute();
      const inserted = await tx
        .insertInto("dataColumns")
        .values({
          tableId: table.id,
          name: planned.name,
          physicalName: column,
          fieldType: planned.fieldType,
          requireReason: planned.requireReason,
          config: planned.config,
          label: planned.label,
          description: planned.description,
          position,
          externalType: sideColumnType(external.dialect, sideType),
          externalWritable: true,
          externalInsertable: true,
          externalSide: true,
        })
        .returning(["id", "name"])
        .executeTakeFirstOrThrow();
      return inserted;
    },
  );
}
