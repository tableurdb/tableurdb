import {
  AppError,
  type ColumnConfig,
  deriveColumnName,
  describeColumns,
  isRelationType,
  rollupFitsTarget,
  type RollupFn,
  type FilterGroup,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql as sqlTag } from "kysely";
import { withAudit } from "./audit-context.js";
import { assembleEngine, loadCatalogRows } from "./engine.js";
import { formerColumnNames, liveColumn } from "./live.js";
import { isUniqueViolation } from "./schema-ops.js";

export type ComputedInput = {
  tableId: string;
  name?: string;
  label?: string;
  description?: string;
  relation: string;
  target: string;
  fn?: RollupFn;
  filter?: FilterGroup;
  /** How a rollup shows its figure. */
  number?: ColumnConfig["number"];
};

/**
 * Adds a lookup (`fn` absent) or a rollup over a link column. The target
 * may be any column of the linked table except another link.
 */
export async function insertComputed(
  db: Database,
  userId: string,
  input: ComputedInput,
  canRead: (tableId: string) => boolean,
): Promise<{ id: string; name: string }> {
  const all = await columnsOf(db, input.tableId);
  // Fields in the trash keep their names, but nothing new may build on them.
  const own = all.filter((column) => !column.deletedAt);
  const relation = own.find((column) => column.name === input.relation);
  if (!relation || !isRelationType(relation.fieldType)) {
    throw new AppError("invalid_relation");
  }
  const link = await db
    .selectFrom("relations")
    .selectAll()
    .where("fromColumnId", "=", relation.id)
    .executeTakeFirst();
  if (!link) {
    throw new AppError("invalid_relation");
  }
  if (!canRead(link.toTableId)) {
    throw new AppError("access_denied");
  }
  const targetColumns = await db
    .selectFrom("dataColumns")
    .selectAll()
    .where("tableId", "=", link.toTableId)
    .where(liveColumn())
    .execute();
  const target = targetColumns.find((column) => column.name === input.target);
  if (!target) {
    throw new AppError("unknown_column", input.target);
  }
  if (isRelationType(target.fieldType)) {
    throw new AppError("invalid_relation");
  }
  const fn = input.fn;
  if (fn && !rollupFitsTarget(fn, target.fieldType)) {
    throw new AppError("invalid_formula");
  }
  const label =
    input.label ?? input.name ?? `${relation.label} · ${target.label}`;
  if (
    own.some((column) => column.label.toLowerCase() === label.toLowerCase())
  ) {
    throw new AppError("column_already_exists");
  }
  const { name, config } = plannedComputed(
    { ...input, label },
    await namesTaken(db, input.tableId, all),
  );
  const rows = await loadCatalogRows(db, [input.tableId]);
  const trial = assembleEngine(
    input.tableId,
    {
      ...rows,
      columns: [
        ...rows.columns,
        {
          ...relation,
          id: "planned",
          name,
          physicalName: name,
          label,
          fieldType: fn ? "rollup" : "lookup",
          config,
          isPrimary: false,
          isUnique: false,
          requireReason: false,
        },
      ],
    },
    () => true,
  );
  const described = describeColumns(trial).find(
    (column) => column.name === name,
  );
  // The compile error as the AppError it was: an unknown field in the
  // condition, an operator its kind refuses.
  if (described?.cause) {
    throw new AppError(described.cause.code, described.cause.detail);
  }
  if (!described || described.error) {
    throw new Error(described?.error ?? "Invalid formula");
  }
  return writeComputed(db, userId, { ...input, name, label }, config);
}

/**
 * Adds a lookup or a rollup of a copy as it was where it comes from, though
 * it no longer reads: its link leads to a table in the trash, its target
 * changed type, its condition names a field deleted since. It is as empty,
 * or says the same error.
 */
export async function insertComputedAsItWas(
  db: Database,
  userId: string,
  input: ComputedInput,
): Promise<{ id: string; name: string }> {
  const label = input.label ?? input.name ?? input.target;
  const all = await columnsOf(db, input.tableId);
  const { name, config } = plannedComputed(
    { ...input, label },
    await namesTaken(db, input.tableId, all),
  );
  return writeComputed(db, userId, { ...input, name, label }, config);
}

function columnsOf(db: Database, tableId: string) {
  return db
    .selectFrom("dataColumns")
    .selectAll()
    .where("tableId", "=", tableId)
    .execute();
}

/** The names of a table's fields, of those in the trash and of those gone. */
async function namesTaken(
  db: Database,
  tableId: string,
  all: ReadonlyArray<{ name: string }>,
): Promise<Set<string>> {
  return new Set([
    ...all.map((column) => column.name),
    ...(await formerColumnNames(db, tableId)),
  ]);
}

/** The name a lookup or a rollup takes, and the settings it keeps. */
function plannedComputed(
  input: ComputedInput & { label: string },
  taken: ReadonlySet<string>,
) {
  return {
    name: input.name ?? deriveColumnName(input.label, taken),
    config: {
      relation: input.relation,
      target: input.target,
      ...(input.fn ? { fn: input.fn } : {}),
      ...(input.filter?.conditions.length ? { filter: input.filter } : {}),
      ...(input.fn && input.number ? { number: input.number } : {}),
    },
  };
}

async function writeComputed(
  db: Database,
  userId: string,
  input: ComputedInput & { name: string; label: string },
  config: Record<string, unknown>,
): Promise<{ id: string; name: string }> {
  const { name, label, fn } = input;
  try {
    return await withAudit(
      db,
      { userId, tableId: input.tableId, source: "web" },
      async (tx) => {
        const position = await tx
          .selectFrom("dataColumns")
          .select(sqlTag<number>`coalesce(max(position) + 1, 0)::int`.as("max"))
          .where("tableId", "=", input.tableId)
          .executeTakeFirst();
        const inserted = await tx
          .insertInto("dataColumns")
          .values({
            tableId: input.tableId,
            name,
            physicalName: name,
            fieldType: fn ? "rollup" : "lookup",
            requireReason: false,
            config,
            label,
            description: input.description ?? null,
            position: position?.max ?? 0,
          })
          .returning("id")
          .executeTakeFirst();
        if (!inserted) {
          throw new AppError("no_row");
        }
        return { id: inserted.id, name };
      },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("column_already_exists", { cause: error });
    }
    throw error;
  }
}
