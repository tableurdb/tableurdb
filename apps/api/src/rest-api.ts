import { declaredRoute } from "./access/routes.js";
import {
  cutTo,
  AppError,
  invalidInputFromZod,
  namedRefusal,
  type ErrorCode,
  publicError,
  type PublicError,
  rowIdSchema,
  REASON_CHARS,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { KeyRing } from "./auth/key-ring.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requestActor } from "./auth/access.js";
import { SESSION_COOKIE } from "./auth/session.js";
import { budgetFor } from "./read-budget.js";
import type { Bus } from "./realtime/bus.js";
import {
  type Actor,
  addRecordComment,
  changeIdSchema,
  type CommentApiDeps,
  createRecords,
  deleteMatching,
  deleteRecords,
  getRecord,
  listChanges,
  listRecordComments,
  listBases,
  OPERATION_ASKS,
  listRecords,
  listTables,
  openApiDocument,
  type PublicApiDeps,
  readCreationKey,
  recordIds,
  resolveRecordComment,
  saveRecords,
  summarizeRecords,
  queryOfBody,
  readQuery,
  recordQuerySchema,
  transitionRecord,
  undoChange,
  updateMatching,
  updateRecords,
} from "./public-api/index.js";
import { publicFailure } from "./data/pg-error.js";
import { isFault, logFault } from "./http.js";

type Deps = {
  db: Database;
  bus: Bus;
  publicUrl: string;
  keys: KeyRing;
  /** Tells whom a comment concerns, as the page's do. */
  notify: CommentApiDeps["notify"];
};

function failure(error: unknown): { status: number; body: PublicError } {
  // What a schema refuses is what the caller sent, wherever it was read.
  const told =
    error instanceof z.ZodError
      ? (namedRefusal(error) ?? invalidInputFromZod(error))
      : publicFailure(error);
  return { status: told?.status ?? 500, body: publicError(told) };
}

/** What a request names in its path or its query: a mismatch is the caller's. */
function read<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  refusal: ErrorCode = "invalid_input",
): z.infer<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalidInputFromZod(parsed.error, refusal);
  return parsed.data;
}

const baseParams = z.object({ baseId: z.uuid() });
const tableParams = z.object({ tableId: z.uuid() });
const recordParams = z.object({ recordId: rowIdSchema });
const deleteQuery = z.object({ records: z.unknown() });
/** What says it all in its path and its body. */
const noQuery = z.object({});

function errorBody(body: PublicError) {
  return {
    error: body.message,
    code: body.code,
    ...(body.detail === undefined ? {} : { detail: body.detail }),
    ...(body.record === undefined ? {} : { record: body.record }),
    ...(body.field === undefined ? {} : { field: body.field }),
  };
}

function apiDeps(deps: Deps, log: PublicApiDeps["log"]): CommentApiDeps {
  return {
    db: deps.db,
    bus: deps.bus,
    publicUrl: deps.publicUrl,
    keys: deps.keys,
    notify: deps.notify,
    log,
  };
}

async function run(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: Deps,
  body: (actor: Actor) => Promise<unknown>,
  /** A read stops once nobody waits for it, whatever its method. */
  reads = request.method === "GET",
) {
  let result: unknown;
  try {
    const actor = await requestActor(
      deps.db,
      request.headers,
      request.cookies[SESSION_COOKIE],
    );
    if (!actor) {
      return await reply
        .code(401)
        .send(errorBody(publicError(new AppError("unauthenticated"))));
    }
    const readBudget = budgetFor(reply.raw);
    const work = () => body({ ...actor, readBudget });
    // A write goes to its end, whoever still waits for it.
    result = await (reads ? readBudget.during(work) : work());
  } catch (error) {
    const { status, body: failed } = failure(error);
    if (isFault(status, failed.code)) {
      logFault(request, error, "api request failed");
    }
    return reply.code(status).send(errorBody(failed));
  }
  return reply.send(result);
}

/**
 * The reason a write gives, percent-encoded so that a header can carry any
 * letter. One that does not decode is kept as it was sent: a plain "100%"
 * is a reason, not a mistake.
 */
function reasonOf(request: FastifyRequest): string | undefined {
  const header = request.headers["x-reason"];
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return undefined;
  let reason = value;
  try {
    reason = decodeURIComponent(value);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
  }
  return cutTo(reason, REASON_CHARS);
}

export function registerRestApi(app: FastifyInstance, deps: Deps): void {
  const log: PublicApiDeps["log"] = (error, message) => {
    app.log.error({ err: error }, message);
  };
  const shared = apiDeps(deps, log);

  app.get(
    "/api/v1/bases",
    declaredRoute(OPERATION_ASKS.listBases),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        readQuery(noQuery, request.query);
        return listBases(shared, actor);
      }),
  );

  app.get(
    "/api/v1/bases/:baseId/tables",
    declaredRoute(OPERATION_ASKS.listTables),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { baseId } = read(baseParams, request.params);
        readQuery(noQuery, request.query);
        return listTables(shared, actor, baseId);
      }),
  );

  app.get(
    "/api/v1/bases/:baseId/openapi.json",
    declaredRoute(OPERATION_ASKS.openApiDocument),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { baseId } = read(baseParams, request.params);
        readQuery(noQuery, request.query);
        return openApiDocument(shared, actor, baseId);
      }),
  );

  app.get(
    "/api/v1/tables/:tableId/records",
    declaredRoute(OPERATION_ASKS.listRecords),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        return listRecords(shared, actor, tableId, request.query);
      }),
  );

  app.get(
    "/api/v1/tables/:tableId/summary",
    declaredRoute(OPERATION_ASKS.summarizeRecords),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        return summarizeRecords(shared, actor, tableId, request.query);
      }),
  );

  // The same two reads, asked in a body: a long filter, percent-encoded in
  // an address, passes what a proxy or this server takes there.
  app.post(
    "/api/v1/tables/:tableId/records/query",
    declaredRoute(OPERATION_ASKS.listRecords),
    (request, reply) =>
      run(
        request,
        reply,
        deps,
        async (actor) => {
          const { tableId } = read(tableParams, request.params);
          readQuery(noQuery, request.query);
          return listRecords(shared, actor, tableId, queryOfBody(request.body));
        },
        true,
      ),
  );

  app.post(
    "/api/v1/tables/:tableId/summary/query",
    declaredRoute(OPERATION_ASKS.summarizeRecords),
    (request, reply) =>
      run(
        request,
        reply,
        deps,
        async (actor) => {
          const { tableId } = read(tableParams, request.params);
          readQuery(noQuery, request.query);
          return summarizeRecords(
            shared,
            actor,
            tableId,
            queryOfBody(request.body),
          );
        },
        true,
      ),
  );

  app.get(
    "/api/v1/tables/:tableId/changes",
    declaredRoute(OPERATION_ASKS.listChanges),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        return listChanges(shared, actor, tableId, request.query);
      }),
  );

  app.get(
    "/api/v1/tables/:tableId/records/:recordId",
    declaredRoute(OPERATION_ASKS.getRecord),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        const { recordId } = read(
          recordParams,
          request.params,
          "invalid_record_id",
        );
        const { fieldKey } = readQuery(recordQuerySchema, request.query);
        return getRecord(shared, actor, tableId, recordId, fieldKey);
      }),
  );

  app.post(
    "/api/v1/tables/:tableId/records",
    declaredRoute(OPERATION_ASKS.createRecords),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        readQuery(noQuery, request.query);
        const { replayed, ...made } = await createRecords(
          shared,
          actor,
          tableId,
          request.body,
          reasonOf(request),
          undefined,
          readCreationKey(request.headers["idempotency-key"]),
        );
        if (replayed) void reply.header("Idempotency-Replayed", "true");
        return made;
      }),
  );

  app.patch(
    "/api/v1/tables/:tableId/records",
    declaredRoute(OPERATION_ASKS.updateRecords),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        readQuery(noQuery, request.query);
        return updateRecords(
          shared,
          actor,
          tableId,
          request.body,
          reasonOf(request),
        );
      }),
  );

  app.post(
    "/api/v1/tables/:tableId/records/by-key",
    declaredRoute(OPERATION_ASKS.saveRecords),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        readQuery(noQuery, request.query);
        return saveRecords(
          shared,
          actor,
          tableId,
          request.body,
          reasonOf(request),
        );
      }),
  );

  app.post(
    "/api/v1/tables/:tableId/records/matching/update",
    declaredRoute(OPERATION_ASKS.updateMatching),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        readQuery(noQuery, request.query);
        return updateMatching(
          shared,
          actor,
          tableId,
          queryOfBody(request.body, "invalid_body"),
          reasonOf(request),
        );
      }),
  );

  app.post(
    "/api/v1/tables/:tableId/records/matching/delete",
    declaredRoute(OPERATION_ASKS.deleteMatching),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        readQuery(noQuery, request.query);
        return deleteMatching(
          shared,
          actor,
          tableId,
          queryOfBody(request.body, "invalid_body"),
          reasonOf(request),
        );
      }),
  );

  app.post(
    "/api/v1/tables/:tableId/records/:recordId/transition",
    declaredRoute(OPERATION_ASKS.transitionRecord),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        const { recordId } = read(
          recordParams,
          request.params,
          "invalid_record_id",
        );
        readQuery(noQuery, request.query);
        return transitionRecord(shared, actor, tableId, recordId, request.body);
      }),
  );

  app.get(
    "/api/v1/tables/:tableId/records/:recordId/comments",
    declaredRoute(OPERATION_ASKS.listComments),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        const { recordId } = read(
          recordParams,
          request.params,
          "invalid_record_id",
        );
        readQuery(noQuery, request.query);
        return listRecordComments(shared, actor, tableId, recordId);
      }),
  );

  app.post(
    "/api/v1/tables/:tableId/records/:recordId/comments",
    declaredRoute(OPERATION_ASKS.addComment),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        const { recordId } = read(
          recordParams,
          request.params,
          "invalid_record_id",
        );
        readQuery(noQuery, request.query);
        const { replayed, ...made } = await addRecordComment(
          shared,
          actor,
          tableId,
          recordId,
          request.body,
          readCreationKey(request.headers["idempotency-key"]),
        );
        if (replayed) void reply.header("Idempotency-Replayed", "true");
        return made;
      }),
  );

  app.post(
    "/api/v1/tables/:tableId/comments/:commentId/resolve",
    declaredRoute(OPERATION_ASKS.resolveComment),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        const { commentId } = read(
          z.object({ commentId: z.uuid() }),
          request.params,
        );
        readQuery(noQuery, request.query);
        return resolveRecordComment(
          shared,
          actor,
          tableId,
          commentId,
          request.body,
        );
      }),
  );

  app.delete(
    "/api/v1/tables/:tableId/records",
    declaredRoute(OPERATION_ASKS.deleteRecords),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        // Named twice, the parameter is a list and no longer a text.
        const raw = read(
          z.string().default(""),
          readQuery(deleteQuery, request.query).records,
          "invalid_record_id",
        );
        const ids = recordIds(raw);
        if (!ids) throw new AppError("invalid_record_id");
        return deleteRecords(shared, actor, tableId, ids, reasonOf(request));
      }),
  );

  app.post(
    "/api/v1/tables/:tableId/changes/:change/undo",
    declaredRoute(OPERATION_ASKS.undoChange),
    (request, reply) =>
      run(request, reply, deps, async (actor) => {
        const { tableId } = read(tableParams, request.params);
        const { change } = read(
          z.object({ change: changeIdSchema }),
          request.params,
          "not_found",
        );
        readQuery(noQuery, request.query);
        return undoChange(shared, actor, tableId, change, reasonOf(request));
      }),
  );
}
