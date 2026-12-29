/**
 * The Model Context Protocol over Streamable HTTP at `/mcp`: the record
 * plane of the REST API, as tools an AI the operator runs can call. No
 * model is embedded. Stateless: one server and one transport per request.
 * Only a bearer `tdb_…` token is read, never a session cookie, so a page
 * cannot act through a signed-in browser; a request a browser sends from
 * another origin is refused, as the protocol asks (DNS rebinding).
 */
import { declaredRoute } from "../access/routes.js";
import { AppError, publicError, ceilingOf } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { budgetFor } from "../read-budget.js";
import { requestActor } from "../auth/access.js";
import { namesApiToken } from "../auth/tokens.js";
import type { Actor, CommentApiDeps } from "../public-api/index.js";
import type { KeyRing } from "../auth/key-ring.js";
import type { Bus } from "../realtime/bus.js";
import { createTableurDbMcpServer } from "./server.js";
import { logFault } from "../http.js";
import { mcpChallenge } from "../oauth/routes.js";
import { responseGone } from "../response-gone.js";

type Deps = {
  db: Database;
  bus: Bus;
  publicUrl: string;
  keys: KeyRing;
  notify: CommentApiDeps["notify"];
};

/** A call that has not answered by then is told so, and its socket closed. */
const MCP_REQUEST_MS = ceilingOf("timeout.mcp_call_ms");

function errorBody(error: AppError) {
  const body = publicError(error);
  return {
    error: body.message,
    code: body.code,
    ...(body.detail === undefined ? {} : { detail: body.detail }),
  };
}

/** The caller of a request, from its bearer token alone. */
async function mcpActor(
  db: Database,
  authorization: string | string[] | undefined,
): Promise<Actor | null> {
  const header = Array.isArray(authorization)
    ? authorization[0]
    : authorization;
  if (!namesApiToken(header)) return null;
  const actor = await requestActor(db, { authorization: header }, undefined);
  // A session cookie is never passed, so the actor is the token's.
  return actor?.scope ? actor : null;
}

/** True when a browser sent the request from another origin than ours. */
function foreignOrigin(origin: string | undefined, publicUrl: string): boolean {
  return origin !== undefined && origin !== new URL(publicUrl).origin;
}

export function registerMcp(app: FastifyInstance, deps: Deps): void {
  const shared: CommentApiDeps = {
    db: deps.db,
    bus: deps.bus,
    publicUrl: deps.publicUrl,
    keys: deps.keys,
    notify: deps.notify,
    log: (error, message) => {
      app.log.error({ err: error }, message);
    },
  };

  const handle = async (request: FastifyRequest, reply: FastifyReply) => {
    if (foreignOrigin(request.headers.origin, deps.publicUrl)) {
      return reply.code(403).send(errorBody(new AppError("access_denied")));
    }
    let actor: Actor | null;
    try {
      actor = await mcpActor(deps.db, request.headers.authorization);
    } catch (error) {
      // An account without its second factor, for one.
      if (error instanceof AppError) {
        return reply.code(error.status).send(errorBody(error));
      }
      throw error;
    }
    if (!actor) {
      return reply
        .code(401)
        .header(
          "www-authenticate",
          mcpChallenge(
            deps.publicUrl,
            namesApiToken(request.headers.authorization),
          ),
        )
        .send(errorBody(new AppError("unauthenticated")));
    }

    // One message a request: the rate limit and the per-call limits count
    // requests, and a batch would multiply both.
    if (Array.isArray(request.body)) {
      return reply.code(400).send(errorBody(new AppError("invalid_input")));
    }

    const server = createTableurDbMcpServer(shared, {
      ...actor,
      readBudget: budgetFor(reply.raw),
    });
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      // The tools answer once, with no progress to stream.
      enableJsonResponse: true,
    });
    await server.connect(transport);
    // Written on the raw response from here on: the headers every answer
    // has (no cache keeps it, nothing frames it) and the limit's go with it.
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) reply.raw.setHeader(name, value);
    }
    reply.hijack();
    const timer = setTimeout(() => {
      request.log.warn("mcp request timed out");
      if (reply.raw.headersSent) {
        reply.raw.destroy();
        return;
      }
      reply.raw.statusCode = 503;
      reply.raw.setHeader("content-type", "application/json");
      reply.raw.setHeader("retry-after", "30");
      reply.raw.end(JSON.stringify(errorBody(new AppError("read_timeout"))));
    }, MCP_REQUEST_MS);
    const end = () => {
      clearTimeout(timer);
      void transport.close();
      void server.close();
    };
    reply.raw.once("close", end);
    try {
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      logFault(request, error, "mcp request failed");
      if (!reply.raw.headersSent) {
        reply.raw.statusCode = 500;
        reply.raw.setHeader("content-type", "application/json");
        reply.raw.end(
          JSON.stringify(errorBody(new AppError("internal_error"))),
        );
      }
      await transport.close();
      await server.close();
    }
    // Its client left before anything listened: what it asked to write is
    // written all the same, and nothing is left open after it.
    if (responseGone(reply.raw)) end();
  };

  app.post("/mcp", declaredRoute({ exception: "tools" }), handle);
  // Each call stands alone: there is no stream to open and no session to
  // end, and a stream opened here would hold its connection for nothing.
  const onlyPost = (_request: FastifyRequest, reply: FastifyReply) =>
    reply.code(405).header("allow", "POST").send();
  app.get("/mcp", declaredRoute({ exception: "tools" }), onlyPost);
  app.delete("/mcp", declaredRoute({ exception: "tools" }), onlyPost);
}
