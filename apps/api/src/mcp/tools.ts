import {
  AppError,
  publicError,
  rowIdSchema,
  REASON_CHARS,
} from "@tableurdb/core";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { runDeclared } from "../access/declaration.js";
import { publicFailure } from "../data/pg-error.js";
import {
  type Actor,
  changeIdSchema,
  createRecords,
  deleteMatching,
  deleteMatchingBodySchema,
  deleteRecords,
  changesQuerySchema,
  filterArgument,
  filterText,
  getRecord,
  listBases,
  listChanges,
  listQuerySchema,
  listRecords,
  listTables,
  openApiDocument,
  OPERATION_ASKS,
  type Operation,
  type CommentApiDeps,
  addRecordComment,
  spokenCommentSchema,
  listRecordComments,
  resolveBodySchema,
  resolveRecordComment,
  recordQuerySchema,
  saveBodySchema,
  saveRecords,
  summarizeRecords,
  summaryQuerySchema,
  transitionBodySchema,
  transitionRecord,
  undoChange,
  updateMatching,
  updateMatchingBodySchema,
  updateRecords,
  createBodySchema,
  updateBodySchema,
} from "../public-api/index.js";

function toolError(error: unknown): {
  content: Array<{ type: "text"; text: string }>;
  isError: true;
} {
  const body = publicError(publicFailure(error));
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({
          error: body.message,
          code: body.code,
          ...(body.detail === undefined ? {} : { detail: body.detail }),
          ...(body.record === undefined ? {} : { record: body.record }),
          ...(body.field === undefined ? {} : { field: body.field }),
        }),
      },
    ],
  };
}

/**
 * Arguments a tool's schema does not take are refused by the library
 * before the tool runs, as a line of text. A tool's own refusal is a
 * short JSON with a code: the library's is given that shape, so that a
 * client reads one as it reads the other. The library keeps the method
 * to itself, and the test of a refused argument holds this in place.
 */
function refuseArgumentsAsTools(server: McpServer): void {
  const refused = /^Input validation error: Invalid arguments for tool [^:]+: /;
  Object.defineProperty(server, "createToolError", {
    value: (message: string) =>
      toolError(
        refused.test(message)
          ? new AppError("invalid_input", message.replace(refused, ""))
          : new AppError("internal_error"),
      ),
  });
}

function ok(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data as Record<string, unknown>,
  };
}

/**
 * How many a write by a filter wrote: an assistant that read none of the
 * records is not made to read a thousand ids.
 */
function counted<More extends object>({
  records,
  ...more
}: { records: readonly unknown[] } & More) {
  return { count: records.length, ...more };
}

/** A write's body as REST takes it, with the table and a reason beside it. */
function writeRecordsSchema<Body extends z.ZodRawShape>(body: Body) {
  return z
    .object({
      tableId: z.uuid(),
      ...body,
      reason: z.string().max(REASON_CHARS).optional(),
    })
    .strict();
}

/**
 * Registers the record tools on an MCP server, each run as `actor`: the
 * lower of its token's scope and its owner's roles, as on the REST API.
 * A read-only token is not offered the tools that write.
 */
export function registerPublicApiTools(
  server: McpServer,
  deps: CommentApiDeps,
  actor: Actor,
): void {
  refuseArgumentsAsTools(server);
  const run = async <T>(
    operation: Operation,
    body: (actor: Actor) => Promise<T>,
  ) => {
    try {
      return ok(
        await runDeclared(
          `mcp.${operation}`,
          OPERATION_ASKS[operation],
          () => body(actor),
          (message) => deps.log(new Error(message), "undeclared permission"),
        ),
      );
    } catch (error) {
      if (!(error instanceof AppError)) {
        deps.log(error, "mcp tool failed");
      }
      return toolError(error);
    }
  };
  const reads = { readOnlyHint: true, openWorldHint: false } as const;
  /** A tool that only reads, stopped once nobody waits for its answer. */
  const read = <T>(operation: Operation, body: (actor: Actor) => Promise<T>) =>
    run(operation, (actor) => {
      const work = () => body(actor);
      return actor.readBudget ? actor.readBudget.during(work) : work();
    });

  server.registerTool(
    "list_bases",
    {
      title: "List bases",
      description:
        "List bases the API token reaches (id, name, and the role it holds on the base itself with the permissions it gives; none when it holds roles on some of its tables only).",
      inputSchema: z.strictObject({}),
      annotations: reads,
    },
    async () => read("listBases", (actor) => listBases(deps, actor)),
  );

  server.registerTool(
    "list_tables",
    {
      title: "List tables",
      description:
        "The tables of a base and their fields: each field's name (what the other tools take), its label (what people read), its type, and its kind, which says how it is filtered. And their views: each view's id is what `view` takes, for the records its filter keeps, in its order.",
      inputSchema: z.strictObject({ baseId: z.uuid() }),
      annotations: reads,
    },
    async ({ baseId }) =>
      read("listTables", (actor) => listTables(deps, actor, baseId)),
  );

  server.registerTool(
    "get_openapi",
    {
      title: "OpenAPI document",
      description: "OpenAPI 3.1 document for a base (same as /openapi.json).",
      inputSchema: z.strictObject({ baseId: z.uuid() }),
      annotations: reads,
    },
    async ({ baseId }) =>
      read("openApiDocument", (actor) => openApiDocument(deps, actor, baseId)),
  );

  server.registerTool(
    "list_records",
    {
      title: "List records",
      description:
        "A page of a table's records, filtered, sorted and searched on the server, with the total that matches (an estimate when totalEstimated says so). `next`, sent back as `after`, gives the page that follows. With `groupBy` and `perGroup`, only the first records of each group, the last order of every client: a page of them, as of any list. A field left out of a record is empty.",
      inputSchema: z.strictObject({
        tableId: z.uuid(),
        ...listQuerySchema.shape,
        filter: filterArgument,
      }),
      annotations: reads,
    },
    async ({ tableId, filter, ...query }) =>
      read("listRecords", (actor) =>
        listRecords(deps, actor, tableId, {
          ...query,
          filter: filterText(filter),
        }),
      ),
  );

  server.registerTool(
    "get_record",
    {
      title: "Get one record",
      description: "Fetch a single record by id.",
      inputSchema: z.strictObject({
        tableId: z.uuid(),
        recordId: rowIdSchema,
        ...recordQuerySchema.shape,
      }),
      annotations: reads,
    },
    async ({ tableId, recordId, fieldKey }) =>
      read("getRecord", (actor) =>
        getRecord(deps, actor, tableId, recordId, fieldKey),
      ),
  );

  server.registerTool(
    "summarize_records",
    {
      title: "Summarize records",
      description:
        "Counts, sums, means and extremes over a table's records, by group: how many by state, how much by month and by client. Computed on the server over every record that matches, however many: use it for any question of how many or how much, rather than reading the records to add them up. Each group gives `by`, the values its records share (null for what holds nothing), and `measures`, each figure under the name it was asked by, an exact number as a text. `total` is how many groups there are.",
      inputSchema: z.strictObject({
        tableId: z.uuid(),
        ...summaryQuerySchema.shape,
        filter: filterArgument,
      }),
      annotations: reads,
    },
    async ({ tableId, filter, ...query }) =>
      read("summarizeRecords", (actor) =>
        summarizeRecords(deps, actor, tableId, {
          ...query,
          filter: filterText(filter),
        }),
      ),
  );

  server.registerTool(
    "list_changes",
    {
      title: "List changes",
      description:
        "What changed in a table since a place, for keeping a copy of it: the records added or changed, as they are now, and the ids of those that are gone. Call it once without `since` for the place of now, read the table whole, then send each answer's `next` back as `since`; call again at once while `more` is true. The error `changes_lost` means the place tells nothing any more: start again.",
      inputSchema: z.strictObject({
        tableId: z.uuid(),
        ...changesQuerySchema.shape,
      }),
      annotations: reads,
    },
    async ({ tableId, ...query }) =>
      read("listChanges", (actor) => listChanges(deps, actor, tableId, query)),
  );

  server.registerTool(
    "list_comments",
    {
      title: "List comments",
      description:
        "What people said of one record, oldest first, 500 at most: each comment's text and the names of the files it carries, its author, the field it is about (null for the whole record), the thread it answers (replyTo), and when its thread was resolved.",
      inputSchema: z.strictObject({ tableId: z.uuid(), recordId: rowIdSchema }),
      annotations: reads,
    },
    async ({ tableId, recordId }) =>
      read("listComments", (actor) =>
        listRecordComments(deps, actor, tableId, recordId),
      ),
  );

  if (actor.scope?.readOnly) return;

  server.registerTool(
    "create_records",
    {
      title: "Create records",
      description:
        "Create up to 100 records, each {fields: {name: value}}. typecast reads loose values, such as a date in words or an option's name in another case.",
      inputSchema: writeRecordsSchema(createBodySchema.shape),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ tableId, reason, ...body }) =>
      run("createRecords", (actor) =>
        createRecords(deps, actor, tableId, body, reason),
      ),
  );

  server.registerTool(
    "update_records",
    {
      title: "Update records",
      description:
        "Update up to 100 records, each {id, fields: {name: value}}; a field left out keeps its value, null empties it. expected holds what was last read of those fields: the update is refused if they changed since.",
      inputSchema: writeRecordsSchema(updateBodySchema.shape),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ tableId, reason, ...body }) =>
      run("updateRecords", (actor) =>
        updateRecords(deps, actor, tableId, body, reason),
      ),
  );

  server.registerTool(
    "update_matching_records",
    {
      title: "Update the records a filter matches",
      description:
        "Give the same values to every record that matches, 1000 at most: all of them, or none. Count them first with summarize_records and the same filter, tell the person how many it is, then send that number as `expected`: when another number matches by then, nothing is written (matches_differ). The answer gives their `count`, and the `change` that undoes it.",
      inputSchema: writeRecordsSchema(updateMatchingBodySchema.shape),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ tableId, reason, filter, ...body }) =>
      run("updateMatching", async (actor) =>
        counted(
          await updateMatching(
            deps,
            actor,
            tableId,
            { ...body, filter: filterText(filter) },
            reason,
          ),
        ),
      ),
  );

  server.registerTool(
    "save_records",
    {
      title: "Create or update records by a key field",
      description:
        "Up to 100 records, each {fields: {name: value}}, matched on key: a field that keeps each value once (unique in list_tables). A record whose key value a record already holds changes that one, its other fields kept; any other is created. All are written, or none. Answers each record's id, and created.",
      inputSchema: writeRecordsSchema(saveBodySchema.shape),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ tableId, reason, ...body }) =>
      run("saveRecords", (actor) =>
        saveRecords(deps, actor, tableId, body, reason),
      ),
  );

  server.registerTool(
    "transition_record",
    {
      title: "Take a step of a record's circuit",
      description:
        "Move one record along its table's status circuit by a step's key (for example submit); one that is not open is refused with those that are. A step that asks a signature is taken in the application.",
      inputSchema: z.strictObject({
        tableId: z.uuid(),
        recordId: rowIdSchema,
        transition: transitionBodySchema.shape.transition,
        reason: transitionBodySchema.shape.reason,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ tableId, recordId, transition, reason }) =>
      run("transitionRecord", (actor) =>
        transitionRecord(deps, actor, tableId, recordId, {
          transition,
          reason,
        }),
      ),
  );

  server.registerTool(
    "undo_change",
    {
      title: "Undo a change",
      description:
        "Undo one write you made, whole or not at all: give the `change` a write answered. Records it changed take their values back, those it created go to the trash, those it deleted come back. Refused (row_conflict, revert_stale) once someone has changed what it wrote: read the records, tell the person, and do not force it. A step of a circuit is not undone here.",
      inputSchema: z.strictObject({
        tableId: z.uuid(),
        change: changeIdSchema,
        reason: z.string().max(REASON_CHARS).optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ tableId, change, reason }) =>
      run("undoChange", (actor) =>
        undoChange(deps, actor, tableId, change, reason),
      ),
  );

  server.registerTool(
    "add_comment",
    {
      title: "Comment on a record",
      description:
        "Say something of one record, or answer a thread (replyTo), in the name of whom the token acts for. Those it names, those who spoke in the thread and those who follow the record are told: write only what the person asked you to say.",
      inputSchema: z.strictObject({
        tableId: z.uuid(),
        recordId: rowIdSchema,
        ...spokenCommentSchema.shape,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ tableId, recordId, ...body }) =>
      run("addComment", (actor) =>
        addRecordComment(deps, actor, tableId, recordId, body),
      ),
  );

  server.registerTool(
    "resolve_comment",
    {
      title: "Resolve a thread",
      description:
        "Resolve a thread of comments, named by its first comment, or open it again with resolved: false.",
      inputSchema: z.strictObject({
        tableId: z.uuid(),
        commentId: z.uuid(),
        ...resolveBodySchema.shape,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ tableId, commentId, ...body }) =>
      run("resolveComment", (actor) =>
        resolveRecordComment(deps, actor, tableId, commentId, body),
      ),
  );

  // A write token may still refuse deletes (ADR 0079): do not offer the tool.
  if (actor.scope && !actor.scope.allowDelete) return;

  server.registerTool(
    "delete_records",
    {
      title: "Delete records",
      description: "Delete up to 100 records by id.",
      inputSchema: z.strictObject({
        tableId: z.uuid(),
        recordIds: z.array(rowIdSchema).min(1).max(100),
        reason: z.string().max(REASON_CHARS).optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ tableId, recordIds, reason }) =>
      run("deleteRecords", (actor) =>
        deleteRecords(deps, actor, tableId, recordIds, reason),
      ),
  );

  server.registerTool(
    "delete_matching_records",
    {
      title: "Delete the records a filter matches",
      description:
        "Move every record that matches to the trash, 1000 at most: all of them, or none. Count them first with summarize_records and the same filter, tell the person how many it is and wait for their word, then send that number as `expected`: when another number matches by then, nothing is deleted (matches_differ). The answer gives their `count`, and the `change` that undoes it; a `count` of 0 has none. When records went without a `change`, the table is a client's: no tool brings them back, and a person finds them in the table's trash only where it takes new rows.",
      inputSchema: writeRecordsSchema(deleteMatchingBodySchema.shape),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ tableId, reason, filter, ...body }) =>
      run("deleteMatching", async (actor) =>
        counted(
          await deleteMatching(
            deps,
            actor,
            tableId,
            { ...body, filter: filterText(filter) },
            reason,
          ),
        ),
      ),
  );
}
