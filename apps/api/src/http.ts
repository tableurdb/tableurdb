import type { Readable } from "node:stream";
import {
  AppError,
  publicError,
  type ErrorCode,
  type PublicError,
} from "@tableurdb/core";
import { publicFailure } from "./data/pg-error.js";
import { isLoopback } from "./env.js";
import { type Leaving, responseGone } from "./response-gone.js";

type HeaderReply = {
  header: (name: string, value: string) => void;
};

/** A request as its log line names it: the logger keeps its method and path. */
type LoggedRequest = {
  log: {
    error: (object: Record<string, unknown>, message: string) => void;
    info: (object: Record<string, unknown>, message: string) => void;
  };
};

/**
 * Whether a failure is the server's fault: a 5xx, but for the instance
 * under maintenance, which answers 503 because its operator chose so and
 * refuses every request while it lasts.
 */
export function isFault(status: number, code: unknown): boolean {
  return status >= 500 && code !== "instance_maintenance";
}

/**
 * A fault met while a request was answered, whether or not the request
 * itself failed. Its line says which request it was: the one that says a
 * request came in is written apart, and kept by fewer.
 */
export function logFault(
  request: LoggedRequest,
  error: unknown,
  message: string,
  context?: Record<string, unknown>,
): void {
  request.log.error({ ...context, req: request, err: error }, message);
}

/**
 * Runs `work`, gives back all it held (`hold`: a place, a folder, a
 * clock), whatever came of it, then sends the answer it made. An answer
 * settles when its client reads it, and for one that has gone may never
 * do: nothing held waits for that.
 */
export async function answerOnceFreed<Sent>(
  request: LoggedRequest & { raw: Readable },
  work: (
    hold: (giveBack: () => void | Promise<void>) => void,
  ) => Promise<() => Sent>,
): Promise<Awaited<Sent>> {
  const held: (() => void | Promise<void>)[] = [];
  let answer: () => Sent;
  try {
    answer = await work((giveBack) => {
      held.push(giveBack);
    });
  } finally {
    // Each on its own: one that fails keeps no other, nor the answer.
    for (const giveBack of held) {
      try {
        await giveBack();
      } catch (error) {
        logFault(request, error, "what a request held was not given back");
      }
    }
  }
  // A body refused midway goes on being read, and is left: a sender held up
  // there would never come to the answer.
  if (request.raw.readableFlowing !== null) request.raw.unpipe().resume();
  return await answer();
}

/**
 * A failed request in the log: a fault of the server as an error, with
 * its stack; a refused request (4xx: a rate limit, a bad input, a missing
 * right; the instance under maintenance) on one info line, so a client
 * hammering a limit does not flood the errors an operator alerts on.
 */
export function logFailure(
  request: LoggedRequest,
  failure: {
    error: unknown;
    status: number;
    message: string;
    context?: Record<string, unknown>;
  },
): void {
  if (isFault(failure.status, failure.context?.code)) {
    logFault(request, failure.error, failure.message, failure.context);
    return;
  }
  request.log.info(
    { ...failure.context, req: request, status: failure.status },
    failure.message,
  );
}

/**
 * Whether a request under `/trpc` uses a method no procedure answers. A
 * query is a GET and a mutation a POST; HEAD asks only whether one
 * answers. The adapter builds a web request out of any other, which
 * cannot carry some of them (TRACE): refused before it, such a method is
 * the caller's mistake and not a fault of the server.
 */
export function unservedProcedureMethod(request: {
  method: string;
  url: string;
}): boolean {
  return (
    request.url.startsWith("/trpc/") &&
    !["GET", "POST", "HEAD"].includes(request.method)
  );
}

/**
 * Whether a call under `/trpc` carries a body no procedure reads. They read
 * JSON; the files' routes have the application take a form with files too,
 * which reached the adapter with nothing read and failed there as a fault
 * of the server.
 */
export function unservedProcedureBody(request: {
  method: string;
  url: string;
  headers: { "content-type"?: string | undefined };
}): boolean {
  const type = request.headers["content-type"];
  return (
    request.method === "POST" &&
    request.url.startsWith("/trpc/") &&
    type !== undefined &&
    type.split(";", 1)[0]?.trim().toLowerCase() !== "application/json"
  );
}

/**
 * An answer that the instance cannot give for now (under maintenance, too
 * many large reads at once, a read past its time limit) says when to ask
 * again, unless its route already did. An adapter may hand its answer
 * whole, as a web `Response`: the reply takes its status only once sent.
 */
export function sayWhenToRetry(
  reply: HeaderReply & {
    statusCode: number;
    hasHeader: (name: string) => boolean;
  },
  answer?: unknown,
): void {
  const status = answer instanceof Response ? answer.status : reply.statusCode;
  const said =
    reply.hasHeader("retry-after") ||
    (answer instanceof Response && answer.headers.has("retry-after"));
  if (status === 503 && !said) reply.header("Retry-After", "30");
}

type SendingReply = HeaderReply & {
  code(status: number): { send(body?: unknown): unknown };
};

/**
 * Answers a request Fastify refused before any hook ran, such as an
 * address it cannot read (a stray percent sign): the headers and the body
 * every other refusal has, and neither the framework's own code nor the
 * path that was sent.
 */
export function refuseBeforeHooks(
  error: unknown,
  reply: SendingReply,
  hsts: boolean,
): void {
  applyApiSecurityHeaders(reply, hsts);
  const { status, body } = replyFromError(error);
  reply.code(status).send(body);
}

/**
 * For a route whose address is its secret: a body refused before the
 * secret is read (too large, not JSON, of another type) is answered as an
 * address that names nothing, so that no answer tells the two apart. A
 * fault of the server stays one.
 */
export function refuseAsUnknownAddress(
  error: unknown,
  reply: SendingReply,
): void {
  if (replyFromError(error).status >= 500) throw error;
  reply.header("cache-control", "no-store");
  reply.code(404).send();
}

/** Removes line breaks so a user value cannot forge extra log lines. */
export function stripCrlf(value: string): string {
  return value.replace(/[\r\n\u2028\u2029]/g, "");
}

/**
 * The headers every answer starts with, before its route is run. What a
 * session or a token reads (procedures, both APIs, MCP, a row's file) is
 * kept by no cache, the browser's included, so that it is not left on a
 * shared machine once its reader has gone. A route whose answer may be
 * kept says so itself: the application's files, its page, the instance's
 * logo, a document anyone may read.
 */
export function applyApiSecurityHeaders(
  reply: HeaderReply,
  hsts: boolean,
): void {
  reply.header("Cache-Control", "no-store");
  reply.header(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
  reply.header("X-Frame-Options", "DENY");
  reply.header("X-Content-Type-Options", "nosniff");
  if (hsts) {
    reply.header(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }
}

type OriginRequest = {
  method: string;
  url: string;
  headers: {
    origin?: string | string[];
    host?: string;
    /** Over HTTP/2, the name a request was sent to; it has no `Host`. */
    ":authority"?: string;
    cookie?: string;
    upgrade?: string;
  };
};

/**
 * Whether a request rides a person's session from a page that is not the
 * app's own. A browser names the page a write or a socket comes from
 * (`Origin`), and no page can change what it says. The session cookie is
 * kept to this host and to requests of its own site (`__Host-`,
 * `SameSite=Strict`), which stops another site; a page of the same site,
 * on another name or another port, still sends it. So a write, or a
 * socket, that carries the session must come from the address it was sent
 * to, or from the one people are told to open (`PUBLIC_URL`).
 *
 * Left alone: a read, which answers nothing a page of another origin can
 * see; a request with no `Origin`, which is no browser's page and is asked
 * who it is by what follows; one without the session; and the answer an
 * identity provider posts back (`exempt`), which is checked by its
 * signature.
 */
export function foreignSessionWrite(
  request: OriginRequest,
  input: {
    sessionCookie: string;
    publicUrl: string;
    exempt: readonly string[];
  },
): boolean {
  const socket = request.headers.upgrade?.toLowerCase() === "websocket";
  if (!socket && ["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    return false;
  }
  const origin = request.headers.origin;
  if (origin === undefined) return false;
  const carried = (request.headers.cookie ?? "")
    .split(";")
    .some((part) => part.trim().startsWith(`${input.sessionCookie}=`));
  if (!carried) return false;
  const path = request.url.split("?")[0] ?? "";
  if (input.exempt.includes(path)) return false;
  // Sent twice, or as `null` (a sandboxed page): not the app's own.
  if (typeof origin !== "string" || !URL.canParse(origin)) return true;
  const from = new URL(origin);
  const told = new URL(input.publicUrl);
  if (from.origin === told.origin) return false;
  // The development server, plain HTTP on this machine: by any of its
  // names. Anywhere else `PUBLIC_URL` is https (`readEnv`).
  if (told.protocol === "http:" && isLoopback(from.hostname)) return false;
  // The address the request was sent to names no scheme: TableurDB itself
  // serves HTTPS only (ADR 0029), so a page it served is an https one.
  const sentTo = request.headers[":authority"] ?? request.headers.host;
  return from.protocol !== "https:" || from.host !== sentTo;
}

/**
 * What failed, once its client is known to have gone. An answer whose
 * client left while it was being made (a tab closed, a network lost)
 * fails as its stream closes under it: no fault of the server, and nobody
 * to tell. It is `request_closed`, as a read left mid-way is. The same
 * failure with the client still there is the server's: a stream it was
 * sending broke.
 */
export function failureOf(error: unknown, response: Leaving): unknown {
  const prematureClose =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ERR_STREAM_PREMATURE_CLOSE";
  return prematureClose && responseGone(response)
    ? new AppError("request_closed")
    : error;
}

export function publicErrorStatus(statusCode: number | undefined): number {
  if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
    return statusCode;
  }
  return 500;
}

/**
 * HTTP status and public body for any thrown value on a Fastify route:
 * AppError keeps its code; Fastify 4xx keep their status; everything else
 * is an internal error.
 */
export function replyFromError(error: unknown): {
  status: number;
  body: ReturnType<typeof publicErrorBody>;
} {
  const failure = publicFailure(error);
  if (failure) {
    return { status: failure.status, body: errorBody(publicError(failure)) };
  }
  const statusCode =
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
      ? error.statusCode
      : undefined;
  const status = publicErrorStatus(statusCode);
  return { status, body: publicErrorBody(status) };
}

function codeFor(status: number): ErrorCode {
  if (status >= 500) return "internal_error";
  if (status === 401) return "unauthenticated";
  if (status === 403) return "access_denied";
  if (status === 404) return "not_found";
  if (status === 413) return "file_too_large";
  return "request_rejected";
}

/**
 * A failure as every HTTP route sends it (ADR 0013): its code, and what it is
 * about, down to the record and the field of a batch.
 */
export function errorBody({ message, ...about }: PublicError) {
  return { error: message, ...about };
}

/** A refusal with a status, and a code when one says more than the status. */
export function publicErrorBody(status: number, code?: ErrorCode) {
  return errorBody(publicError(new AppError(code ?? codeFor(status))));
}

type FormApp = {
  addContentTypeParser: (
    type: string,
    options: { parseAs: "string" },
    parser: (
      request: unknown,
      body: string | Buffer,
      done: (error: Error | null, body?: unknown) => void,
    ) => void,
  ) => unknown;
};

/** The fields of a form's body, by name: the last of those that share one. */
export function formFields(body: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(body));
}

/**
 * Takes a form's body (`application/x-www-form-urlencoded`) as an object
 * of its fields: what an identity provider posts back, and what an
 * application sends for a token.
 */
export function acceptFormBodies(app: FormApp): void {
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => {
      try {
        done(null, formFields(String(body)));
      } catch (error) {
        done(error as Error, undefined);
      }
    },
  );
}
