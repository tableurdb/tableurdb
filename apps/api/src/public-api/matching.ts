/**
 * Writes of the records a filter matches (ADR 0277), for a caller who says
 * how many they counted: all of them, or none when another number matches.
 */
import {
  AppError,
  type CellValue,
  type EngineTable,
  invalidInputFromZod,
  ownValue,
} from "@tableurdb/core";
import { z } from "zod";
import { assertStillMatch, readPage, type RowRecord } from "../data/rows.js";
import { deleteRows, updateRows } from "../services/rows.js";
import {
  engineFor,
  fieldsSchema,
  prepareWrites,
  recordsChosen,
  scopeFor,
  serviceDeps,
  tableFor,
  writeOf,
  writeOptions,
} from "./operations.js";
import {
  type Actor,
  filterArgument,
  MAX_MATCHING,
  matchingQuerySchema,
  type PublicApiDeps,
} from "./types.js";

const changeSchema = matchingQuerySchema.extend({
  fields: fieldsSchema.describe(
    "What each of the records takes: a field left out keeps its value, null empties it",
  ),
  ...writeOptions,
});

/** The body as JSON asks it: the filter may be the group itself. */
export const updateMatchingBodySchema = changeSchema
  .extend({ filter: filterArgument })
  .strict();

function readBody<Schema extends z.ZodObject>(
  schema: Schema,
  input: unknown,
): z.output<Schema> {
  const body = schema.strict().safeParse(input);
  if (!body.success) throw invalidInputFromZod(body.error, "invalid_body");
  return body.data as z.output<Schema>;
}

/**
 * The records that match, once they are as many as the caller counted. They
 * are those a list would give this caller, and asked as one: a filter tried
 * again and again tells what the records hold.
 */
async function matchingRecords(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  body: z.output<typeof matchingQuerySchema>,
  /** The fields to read of each: what a client's table compares. */
  fields: readonly string[],
) {
  // A filter lost on its way (a variable left empty) would be every record,
  // and so would the count made with it.
  if (!body.filter && !body.view && !body.search) {
    throw new AppError("invalid_body", "one of filter, view and search");
  }
  const table = await tableFor(deps, actor, tableId, "rows.read");
  const opened = await engineFor(deps, actor, table);
  // What a write goes by is read where it writes.
  const engine = { ...opened.engine, primary: true };
  const { viewSort: _viewSort, ...chosen } = await recordsChosen(
    deps,
    actor,
    engine,
    table,
    body,
  );
  const { rows, total, totalEstimated } = await readPage(
    deps.db,
    engine,
    { ...chosen, fields, limit: MAX_MATCHING },
    {
      total: true,
      countUpTo: Infinity,
      groups: "none",
      budget: actor.readBudget,
    },
  );
  // Past its time the count is a guess, and a page that is full not them all.
  if (totalEstimated) throw new AppError("read_timeout");
  if (total !== body.expected) {
    throw new AppError("matches_differ", String(total));
  }
  const ids = rows.map((row) => row.id);
  return {
    rows,
    ids,
    /** Asked again of the rows once they are locked. */
    still: (tx: Parameters<typeof assertStillMatch>[0]) =>
      assertStillMatch(tx, engine, table.physicalName, ids, chosen),
  };
}

/**
 * A refusal of one of the records names it by its id: the caller sent no
 * list to count from.
 */
async function namingRecords<Result>(
  rows: readonly RowRecord[],
  write: () => Promise<Result>,
): Promise<Result> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof AppError) || error.record === undefined) throw error;
    const id = rows[error.record]?.id;
    const named = new AppError(
      error.code,
      [error.detail, id === undefined ? undefined : `record ${id}`]
        .filter((part) => part !== undefined)
        .join(", ") || undefined,
      { cause: error },
    );
    named.field = error.field;
    throw named;
  }
}

/**
 * A record that one other alone may hold (an order of its customer) given to
 * several would go from one to the next, and stay with the last: refused.
 */
function assertHeldByMany(
  table: EngineTable,
  links: ReadonlyArray<{ column: string; ids: readonly string[] }>,
): void {
  for (const { column: name, ids } of links) {
    const column = table.columns.find((item) => item.name === name);
    const relation = column?.relation;
    if (
      ids.length > 0 &&
      relation?.kind === "one_to_many" &&
      relation.direction === "inverse"
    ) {
      throw new AppError("invalid_link_count", column?.label);
    }
  }
}

/** Gives the same values to every record that matches. */
export async function updateMatching(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  input: unknown,
  reason?: string,
) {
  const body = readBody(changeSchema, input);
  if (Object.keys(body.fields).length === 0) {
    throw new AppError("invalid_body", "fields");
  }
  const table = await tableFor(deps, actor, tableId, "rows.write");
  const scope = await scopeFor(deps, actor, table);
  // One change, read once, whatever it is given to.
  const [change] = await namingRecords([], () =>
    prepareWrites(deps, scope.engine, table, {
      ...body,
      records: [{ fields: body.fields }],
    }),
  );
  if (!change) throw new AppError("invalid_body", "fields");
  const external = scope.engine.table.external !== undefined;
  // A link a client's row holds is its key, compared as any other value.
  const written = [
    ...Object.keys(change.values),
    ...change.links.map((link) => link.column),
  ];
  const { rows, still } = await matchingRecords(
    deps,
    actor,
    tableId,
    body,
    external ? written : [],
  );
  if (rows.length > 1) assertHeldByMany(scope.engine.table, change.links);
  const links = change.links.map((link) => ({
    column: link.column,
    targetIds: link.ids,
  }));
  const { meta, told, records } = writeOf(reason);
  if (rows.length > 0) {
    await namingRecords(rows, () =>
      updateRows(
        serviceDeps(deps),
        scope,
        rows.map((row) => ({
          rowId: row.id,
          values: change.values,
          links,
          // A client's database is written in a transaction of its own:
          // what this write replaces is compared there with what was read.
          ...(external
            ? {
                expected: Object.fromEntries(
                  written.map((name) => [name, ownValue(row, name) ?? null]),
                ) as Record<string, CellValue>,
              }
            : {}),
        })),
        meta,
        still,
      ),
    );
  }
  return { records: records(rows.map((row) => row.id)), ...told() };
}

/** Deletes every record that matches. */
export async function deleteMatching(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  input: unknown,
  reason?: string,
) {
  const body = readBody(matchingQuerySchema, input);
  // A token kept from deleting is told why, which says nothing of the table.
  if (actor.scope?.allowDelete === false) {
    throw new AppError("token_cannot_delete");
  }
  const table = await tableFor(deps, actor, tableId, "rows.delete");
  const { rows, ids, still } = await matchingRecords(
    deps,
    actor,
    tableId,
    body,
    [],
  );
  const { meta, told } = writeOf(reason);
  if (ids.length > 0) {
    const scope = await scopeFor(deps, actor, table);
    await namingRecords(rows, () =>
      deleteRows(serviceDeps(deps), scope, ids, meta, still),
    );
  }
  return { records: ids.map((id) => ({ id, deleted: true })), ...told() };
}
