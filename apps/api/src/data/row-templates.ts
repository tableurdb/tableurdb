/**
 * What a new row of a table may start from (ADR 0228). A template belongs
 * to its table: whoever adds rows there finds it, less the fields hidden
 * from them.
 */
import {
  AppError,
  assertTemplateValues,
  type EngineColumn,
  MAX_ROW_TEMPLATES,
  type RowTemplateValues,
  rowTemplateValuesSchema,
  templateValuesTaken,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { type AuditTx, withAudit } from "./audit-context.js";
import { baseCollaboratorIds } from "./rows.js";
import { isUniqueViolation } from "./schema-ops.js";

export type RowTemplate = {
  id: string;
  name: string;
  values: RowTemplateValues;
};

type Fields = {
  /** The table's fields. */
  columns: readonly EngineColumn[];
  /** Those hidden from whoever asks. */
  hidden: ReadonlySet<string>;
};

const seenBy = ({ columns, hidden }: Fields) =>
  columns.filter((column) => !hidden.has(column.name));

/**
 * A table's templates by name, as someone who sees these fields finds them.
 * A person who no longer reaches the base is left out, as an option that is
 * gone: the row would be refused for naming them.
 */
export async function listRowTemplates(
  db: Database,
  table: { id: string; baseId: string },
  fields: Fields,
): Promise<RowTemplate[]> {
  const rows = await db
    .selectFrom("rowTemplates")
    .select(["id", "name", "fieldValues"])
    .where("tableId", "=", table.id)
    .orderBy("name")
    .execute();
  const seen = seenBy(fields);
  const templates = rows.map(({ id, name, fieldValues }) => ({
    id,
    name,
    values: templateValuesTaken(seen, stored(fieldValues)),
  }));
  const named = seen
    .filter(({ fieldType }) => fieldType === "user")
    .map(({ name }) => name)
    .filter((name) =>
      templates.some(({ values }) => Object.hasOwn(values, name)),
    );
  if (named.length === 0) return templates;
  const members = await baseCollaboratorIds(db, table.baseId);
  return templates.map((template) => ({
    ...template,
    values: withoutStrangers(template.values, named, members),
  }));
}

/** The values, less the people of these fields who are not of the base. */
function withoutStrangers(
  values: RowTemplateValues,
  fields: readonly string[],
  members: ReadonlySet<string>,
): RowTemplateValues {
  const people = new Set(fields);
  return Object.fromEntries(
    Object.entries(values).flatMap(([name, value]) => {
      if (!people.has(name) || !Array.isArray(value)) return [[name, value]];
      const kept = value.filter((id) => members.has(id.toLowerCase()));
      return kept.length > 0 ? [[name, kept]] : [];
    }),
  );
}

/** The values kept, as an object: what cannot be read fills nothing. */
function stored(values: unknown): RowTemplateValues {
  const read = rowTemplateValuesSchema.safeParse(values);
  return read.success ? read.data : {};
}

export async function rowTemplateTable(
  db: Database,
  templateId: string,
): Promise<string> {
  const row = await db
    .selectFrom("rowTemplates")
    .select("tableId")
    .where("id", "=", templateId)
    .executeTakeFirst();
  if (!row) throw new AppError("unknown_row_template");
  return row.tableId;
}

function nameTaken(error: unknown): unknown {
  return isUniqueViolation(error)
    ? new AppError("row_template_already_exists", { cause: error })
    : error;
}

export async function createRowTemplate(
  db: Database,
  userId: string,
  input: { tableId: string; name: string; values: RowTemplateValues },
  fields: Fields,
): Promise<{ id: string }> {
  const values = assertTemplateValues(seenBy(fields), input.values);
  return withAudit(
    db,
    { userId, tableId: input.tableId, source: "web" },
    async (tx) => {
      // Two made at once are counted one after the other.
      await tx
        .selectFrom("dataTables")
        .select("id")
        .where("id", "=", input.tableId)
        .forNoKeyUpdate()
        .execute();
      const held = await tx
        .selectFrom("rowTemplates")
        .select(sql<number>`count(*)::int`.as("count"))
        .where("tableId", "=", input.tableId)
        .executeTakeFirstOrThrow();
      if (held.count >= MAX_ROW_TEMPLATES) {
        throw new AppError("too_many_row_templates");
      }
      return addRowTemplate(tx, { ...input, values });
    },
  ).catch((error: unknown) => {
    throw nameTaken(error);
  });
}

function addRowTemplate(
  tx: AuditTx,
  template: { tableId: string; name: string; values: RowTemplateValues },
): Promise<{ id: string }> {
  return tx
    .insertInto("rowTemplates")
    .values({
      tableId: template.tableId,
      name: template.name,
      fieldValues: template.values,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

/**
 * Changes a template's name or values. What it puts in a field that is not
 * named stays: someone else set it meanwhile, or its writer does not see it.
 */
export async function updateRowTemplate(
  db: Database,
  userId: string,
  input: { templateId: string; name?: string; values?: RowTemplateValues },
  fields: Fields,
): Promise<void> {
  const named = input.values ?? {};
  const values = assertTemplateValues(seenBy(fields), named);
  await withAudit(db, { userId, source: "web" }, async (tx) => {
    const current = await tx
      .selectFrom("rowTemplates")
      .select("fieldValues")
      .where("id", "=", input.templateId)
      .forUpdate()
      .executeTakeFirst();
    if (!current) throw new AppError("unknown_row_template");
    const others = Object.entries(stored(current.fieldValues)).filter(
      ([name]) => !Object.hasOwn(named, name),
    );
    await tx
      .updateTable("rowTemplates")
      .set({
        ...(input.name === undefined ? {} : { name: input.name }),
        fieldValues: { ...Object.fromEntries(others), ...values },
      })
      .where("id", "=", input.templateId)
      .execute();
  }).catch((error: unknown) => {
    throw nameTaken(error);
  });
}

export async function deleteRowTemplate(
  db: Database,
  userId: string,
  templateId: string,
): Promise<void> {
  await withAudit(db, { userId, source: "web" }, async (tx) => {
    const gone = await tx
      .deleteFrom("rowTemplates")
      .where("id", "=", templateId)
      .returning("id")
      .executeTakeFirst();
    if (!gone) throw new AppError("unknown_row_template");
  });
}

/**
 * The templates of a table as its copy keeps them: what they put in the
 * fields it has. People are left out: a copy may be read on another
 * instance, where their accounts are not.
 */
export async function rowTemplatesToCopy(
  db: Database,
  table: { id: string; baseId: string },
  columns: readonly EngineColumn[],
): Promise<Array<{ name: string; values: RowTemplateValues }>> {
  const templates = await listRowTemplates(db, table, {
    columns: columns.filter((column) => column.fieldType !== "user"),
    hidden: new Set(),
  });
  return templates.map(({ name, values }) => ({ name, values }));
}

/** Writes in a table just made the templates of the one it copies. */
export async function copyRowTemplates(
  db: Database,
  context: { userId: string; tableId: string; source: string },
  templates: ReadonlyArray<{ name: string; values: RowTemplateValues }>,
  columns: readonly EngineColumn[],
): Promise<void> {
  if (templates.length === 0) return;
  await withAudit(db, context, async (tx) => {
    for (const { name, values } of templates.slice(0, MAX_ROW_TEMPLATES)) {
      await addRowTemplate(tx, {
        tableId: context.tableId,
        name,
        values: templateValuesTaken(columns, values),
      });
    }
  });
}
