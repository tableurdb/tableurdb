import {
  AppError,
  buildCountValues,
  buildLockOutWriters,
  type ColumnConfig,
  isListType,
  parseColumnConfig,
  type SelectOption,
} from "@tableurdb/core";
import type { Database, TableRow } from "@tableurdb/db";
import { type AuditTx, runRows } from "./audit-context.js";
import { changeFields } from "./column-lock.js";
import { isFirstOption, OptionFinder } from "./import-options.js";
import { conversionRunning } from "./schema-ops.js";

/**
 * Whether a list made for an import still waits for the file's values, nobody
 * having made anything of it: no row holds what it starts from, and none will
 * before the transaction ends.
 */
async function isUnused(
  tx: AuditTx,
  table: Pick<TableRow, "physicalName">,
  column: string,
  config: ColumnConfig,
): Promise<boolean> {
  if (!isFirstOption(config.options ?? [])) return false;
  if (config.defaultValue !== undefined) return false;
  await runRows(tx, buildLockOutWriters(table.physicalName));
  const [held] = await runRows(
    tx,
    buildCountValues({ table: table.physicalName, column }),
  );
  return Number(held?.count ?? 0) === 0;
}

/**
 * Adds to a list the options it lacks, and answers every one it then has.
 * The list is read again with the table's line held, and only the new names
 * are sent: two people who add one at once both keep theirs, where a change
 * of the whole list would lose the first. `made`: the list was made for the
 * file these come from, and the option it starts from goes, unless used since.
 */
export async function addOptions(
  db: Database,
  userId: string,
  table: Pick<TableRow, "id" | "physicalName">,
  input: { name: string; options: readonly string[]; made?: boolean },
): Promise<SelectOption[]> {
  return changeFields(
    db,
    { userId, tableId: table.id, reason: null, source: "web" },
    async (tx) => {
      if (await conversionRunning(tx, table.id)) {
        throw new AppError("table_converting");
      }
      const column = await tx
        .selectFrom("dataColumns")
        .select(["id", "fieldType", "config"])
        .where("tableId", "=", table.id)
        .where("name", "=", input.name)
        .where("deletedAt", "is", null)
        .executeTakeFirst();
      if (!column) throw new AppError("unknown_column", input.name);
      if (!isListType(column.fieldType)) throw new AppError("invalid_option");
      const config = parseColumnConfig(column.fieldType, column.config);
      if (config.preventNewOptions) throw new AppError("options_closed");
      const existing =
        input.made && (await isUnused(tx, table, input.name, config))
          ? []
          : (config.options ?? []);
      const finder = new OptionFinder(existing, true);
      finder.add(input.options);
      const options = [...existing, ...finder.added];
      // The finder stops at a full list: all the names go in, or none.
      const names = new Set(options.map(({ name }) => name.toLowerCase()));
      if (input.options.some((name) => !names.has(name.toLowerCase()))) {
        throw new AppError("too_many_options");
      }
      if (finder.added.length === 0) return existing;
      await tx
        .updateTable("dataColumns")
        .set({
          config: parseColumnConfig(column.fieldType, {
            ...config,
            options,
          }) as Record<string, unknown>,
        })
        .where("id", "=", column.id)
        .execute();
      return options;
    },
  );
}
