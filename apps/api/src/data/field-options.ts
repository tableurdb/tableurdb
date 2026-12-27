import {
  AppError,
  isListType,
  parseColumnConfig,
  type SelectOption,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { withAudit } from "./audit-context.js";
import { OptionFinder } from "./import-options.js";
import { conversionRunning } from "./schema-ops.js";

/**
 * Adds to a list the options it lacks, and answers every one it then has.
 * The list is read again under the field's lock, and only the new names are
 * sent: two people who add one at once both keep theirs, where a change of
 * the whole list would lose the first.
 */
export async function addOptions(
  db: Database,
  userId: string,
  table: { id: string },
  input: { name: string; options: readonly string[] },
): Promise<SelectOption[]> {
  if (await conversionRunning(db, table.id)) {
    throw new AppError("table_converting");
  }
  return withAudit(
    db,
    { userId, tableId: table.id, reason: null, source: "web" },
    async (tx) => {
      const column = await tx
        .selectFrom("dataColumns")
        .select(["id", "fieldType", "config"])
        .where("tableId", "=", table.id)
        .where("name", "=", input.name)
        .where("deletedAt", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!column) throw new AppError("unknown_column", input.name);
      if (!isListType(column.fieldType)) throw new AppError("invalid_option");
      const config = parseColumnConfig(column.fieldType, column.config);
      if (config.preventNewOptions) throw new AppError("options_closed");
      const existing = config.options ?? [];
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
