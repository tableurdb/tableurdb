import { PassThrough } from "node:stream";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "@tableurdb/core";
import { DatabaseUnreachable } from "@tableurdb/db";
import {
  answerOnceFreed,
  applyApiSecurityHeaders,
  failureOf,
  foreignSessionWrite,
  isFault,
  logFailure,
  publicErrorBody,
  publicErrorStatus,
  refuseAsUnknownAddress,
  refuseBeforeHooks,
  replyFromError,
  sayWhenToRetry,
  stripCrlf,
  unservedProcedureBody,
  unservedProcedureMethod,
} from "./http.js";

/** A logger that keeps each line it is given, with its level. */
function recordingLog() {
  const lines: Array<[string, Record<string, unknown>, string]> = [];
  const log = {
    error: (object: Record<string, unknown>, message: string) =>
      lines.push(["error", object, message]),
    info: (object: Record<string, unknown>, message: string) =>
      lines.push(["info", object, message]),
  };
  return { lines, request: { log } };
}

describe("API security headers", () => {
  it("keeps every answer out of caches unless its route says how long it keeps", () => {
    const headers = new Map<string, string>();
    applyApiSecurityHeaders(
      { header: (name: string, value: string) => headers.set(name, value) },
      false,
    );
    expect(headers.get("Cache-Control")).toBe("no-store");
  });

  it("sends clickjacking and content-type headers, and HSTS only on HTTPS", () => {
    const headers = new Map<string, string>();
    const reply = {
      header: (name: string, value: string) => headers.set(name, value),
    };

    applyApiSecurityHeaders(reply, false);
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("Content-Security-Policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(headers.has("Strict-Transport-Security")).toBe(false);

    applyApiSecurityHeaders(reply, true);
    expect(headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
  });

  it("strips line breaks and hides server exceptions from clients", () => {
    expect(stripCrlf("ada@example.com\r\nINFO forged")).toBe(
      "ada@example.comINFO forged",
    );
    expect(publicErrorStatus(404)).toBe(404);
    expect(publicErrorStatus(undefined)).toBe(500);
    expect(publicErrorBody(500)).toEqual({
      error: "Internal error",
      code: "internal_error",
    });
    expect(publicErrorBody(400)).toEqual({
      error: "Request rejected",
      code: "request_rejected",
    });
    expect(publicErrorBody(400, "invalid_snapshot")).toEqual({
      error: "Invalid snapshot",
      code: "invalid_snapshot",
    });
  });

  it("logs a server fault as an error, with its stack", () => {
    const { lines, request } = recordingLog();
    const fault = new Error("connection reset");
    logFailure(request, {
      error: fault,
      status: 500,
      message: "trpc failed",
      context: { path: "rows.read" },
    });
    expect(lines).toEqual([
      ["error", { path: "rows.read", req: request, err: fault }, "trpc failed"],
    ]);
  });

  it("keeps a refused request off the errors, on one line", () => {
    const { lines, request } = recordingLog();
    logFailure(request, {
      error: { statusCode: 429, error: "Too many requests" },
      status: 429,
      message: "request failed",
    });
    expect(lines).toEqual([
      ["info", { req: request, status: 429 }, "request failed"],
    ]);
  });

  it("keeps a read its client left off the errors", () => {
    const { lines, request } = recordingLog();
    logFailure(request, {
      error: new AppError("request_closed"),
      status: 499,
      message: "trpc failed",
      context: { path: "rows.read", code: "request_closed" },
    });
    expect(lines).toEqual([
      [
        "info",
        {
          path: "rows.read",
          code: "request_closed",
          req: request,
          status: 499,
        },
        "trpc failed",
      ],
    ]);
  });

  it("keeps AppError codes on the Fastify error path", () => {
    const refused = replyFromError(new AppError("access_denied"));
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({
      error: "Access denied",
      code: "access_denied",
    });
    const unknown = replyFromError(new Error("boom"));
    expect(unknown.status).toBe(500);
    expect(unknown.body.code).toBe("internal_error");
    const unreachable = replyFromError(
      new DatabaseUnreachable(new Error("connect ECONNREFUSED")),
    );
    expect(unreachable.status).toBe(503);
    expect(unreachable.body).toEqual({
      error: "Database unreachable",
      code: "database_unreachable",
    });
    const fastify = replyFromError({ statusCode: 404, message: "missing" });
    expect(fastify.status).toBe(404);
    expect(fastify.body.code).toBe("not_found");
  });
});

describe("a refusal of the instance under maintenance", () => {
  it("is logged on an info line, as no fault of the server", () => {
    expect(isFault(503, "instance_maintenance")).toBe(false);
    const { lines, request } = recordingLog();
    logFailure(request, {
      error: new AppError("instance_maintenance"),
      status: 503,
      message: "trpc failed",
      context: { code: "instance_maintenance" },
    });
    expect(lines).toEqual([
      [
        "info",
        { code: "instance_maintenance", req: request, status: 503 },
        "trpc failed",
      ],
    ]);
  });

  it("leaves every other 5xx an error, a busy instance's included", () => {
    expect(isFault(503, "reads_busy")).toBe(true);
    expect(isFault(500, undefined)).toBe(true);
    expect(isFault(429, undefined)).toBe(false);
    const { lines, request } = recordingLog();
    logFailure(request, {
      error: new AppError("reads_busy"),
      status: 503,
      message: "trpc failed",
      context: { code: "reads_busy" },
    });
    expect(lines.map(([level]) => level)).toEqual(["error"]);
  });
});

describe("an answer whose client left", () => {
  const closed = Object.assign(new Error("Premature close"), {
    code: "ERR_STREAM_PREMATURE_CLOSE",
  });

  it("is request_closed, at info, once its connection is gone", () => {
    const failure = failureOf(closed, { destroyed: true });
    expect(failure).toBeInstanceOf(AppError);
    expect(replyFromError(failure).status).toBe(499);
    const { lines, request } = recordingLog();
    logFailure(request, {
      error: failure,
      status: 499,
      message: "request failed",
    });
    expect(lines.map(([level]) => level)).toEqual(["info"]);
  });

  it("is request_closed over HTTP/2 once the request's own stream is gone", () => {
    // The response says nothing of itself there: its stream does.
    const failure = failureOf(closed, { stream: { destroyed: true } });
    expect(failure).toBeInstanceOf(AppError);
    expect(replyFromError(failure).status).toBe(499);
    expect(failureOf(closed, { stream: { destroyed: false } })).toBe(closed);
    // A request made in-process has neither: nobody left.
    expect(failureOf(closed, {})).toBe(closed);
  });

  it("stays the server's fault while its client is there, or for any other failure", () => {
    // A stream the server was sending broke under a client still waiting.
    expect(failureOf(closed, { destroyed: false })).toBe(closed);
    const broken = Object.assign(new Error("boom"), { code: "ECONNRESET" });
    expect(failureOf(broken, { destroyed: true })).toBe(broken);
    expect(replyFromError(failureOf(broken, { destroyed: true })).status).toBe(
      500,
    );
  });
});

describe("an answer made while things are held", () => {
  const requestDouble = () => {
    const error = vi.fn();
    const raw = new PassThrough();
    return { request: { log: { error, info: vi.fn() }, raw }, error };
  };

  it("is sent once all of them are given back", async () => {
    const told: string[] = [];
    const sent = await answerOnceFreed(
      requestDouble().request,
      async (hold) => {
        hold(() => void told.push("place"));
        hold(async () => {
          await Promise.resolve();
          told.push("folder");
        });
        told.push("work");
        return () => {
          told.push("answer");
          return "sent";
        };
      },
    );
    expect(sent).toBe("sent");
    expect(told).toEqual(["work", "place", "folder", "answer"]);
  });

  it("keeps none of them when the work fails, and passes the failure on", async () => {
    const giveBack = vi.fn();
    const failed = answerOnceFreed(requestDouble().request, async (hold) => {
      hold(giveBack);
      throw new AppError("no_row");
    });
    await expect(failed).rejects.toMatchObject({ code: "no_row" });
    expect(giveBack).toHaveBeenCalledOnce();
  });

  it("leaves what is still coming of a body it began to read", async () => {
    const { request } = requestDouble();
    const reader = new PassThrough({ highWaterMark: 1 });
    request.raw.pipe(reader);
    request.raw.write("the beginning");
    await answerOnceFreed(request, async () => () => "refused");
    await new Promise((resolve) => {
      request.raw.write(Buffer.alloc(1_000_000), resolve);
    });
    expect(reader.readableLength).toBeLessThan(1_000_000);
    expect(request.raw.readableLength).toBe(0);
  });

  it("does not begin to read a body it answers without", async () => {
    const { request } = requestDouble();
    await answerOnceFreed(request, async () => () => "busy");
    expect(request.raw.readableFlowing).toBeNull();
  });

  it("is sent, and the rest given back, when one of them cannot be", async () => {
    const { request, error } = requestDouble();
    const giveBack = vi.fn();
    const sent = await answerOnceFreed(request, async (hold) => {
      hold(() => Promise.reject(new Error("no such folder")));
      hold(giveBack);
      return () => "sent";
    });
    expect(sent).toBe("sent");
    expect(giveBack).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();
  });
});

describe("a session's write from another origin", () => {
  const input = {
    sessionCookie: "__Host-tableurdb_session",
    publicUrl: "https://grid.example.org",
    exempt: ["/auth/saml/acs"],
  };
  const session = "theme=dark; __Host-tableurdb_session=abc";
  const write = (
    headers: Record<string, string | string[]>,
    more: { method?: string; url?: string } = {},
  ) =>
    foreignSessionWrite(
      {
        method: more.method ?? "POST",
        url: more.url ?? "/trpc/rows.insert",
        headers: { host: "grid.example.org", cookie: session, ...headers },
      },
      input,
    );

  it("lets the app's own pages write, by either of its addresses", () => {
    // The address people are told to open, and the one the request was
    // sent to: another name of the certificate, or a port.
    expect(write({ origin: "https://grid.example.org" })).toBe(false);
    expect(
      write({ origin: "https://10.0.0.5:3000", host: "10.0.0.5:3000" }),
    ).toBe(false);
    // Behind a proxy that names its own upstream as the host.
    expect(
      write({ origin: "https://grid.example.org", host: "app:4000" }),
    ).toBe(false);
  });

  it("reads the address a request was sent to over HTTP/2, which has no Host", () => {
    const sent = (authority: string, origin: string) =>
      foreignSessionWrite(
        {
          method: "POST",
          url: "/trpc/rows.insert",
          headers: { ":authority": authority, cookie: session, origin },
        },
        input,
      );
    // Another name of the certificate, or a port: the app's own page.
    expect(sent("10.0.0.5:3000", "https://10.0.0.5:3000")).toBe(false);
    expect(sent("grid.lan", "https://grid.lan")).toBe(false);
    // A page of another name, of another port, or over plain HTTP.
    expect(sent("10.0.0.5:3000", "https://wiki.example.org")).toBe(true);
    expect(sent("10.0.0.5:3000", "https://10.0.0.5:8443")).toBe(true);
    expect(sent("10.0.0.5:3000", "http://10.0.0.5:3000")).toBe(true);
  });

  it("lets the development server's pages write, by any of its names", () => {
    const development = { ...input, publicUrl: "http://localhost:3000" };
    const from = (origin: string) =>
      foreignSessionWrite(
        {
          method: "POST",
          url: "/trpc/rows.insert",
          headers: { host: "localhost:4000", cookie: session, origin },
        },
        development,
      );
    expect(from("http://localhost:3000")).toBe(false);
    expect(from("http://127.0.0.1:3000")).toBe(false);
    expect(from("http://wiki.example.org")).toBe(true);
    // Not where the instance is served over HTTPS.
    expect(write({ origin: "http://localhost:3000" })).toBe(true);
  });

  it("refuses a page of the same site on another name or port", () => {
    expect(write({ origin: "https://wiki.example.org" })).toBe(true);
    expect(write({ origin: "https://grid.example.org:8443" })).toBe(true);
    expect(write({ origin: "http://grid.example.org" })).toBe(true);
    expect(write({ origin: "null" })).toBe(true);
    expect(write({ origin: ["https://a.example", "https://b.example"] })).toBe(
      true,
    );
    // A socket is opened with a GET.
    expect(
      write(
        { origin: "https://wiki.example.org", upgrade: "WebSocket" },
        { method: "GET", url: "/ws" },
      ),
    ).toBe(true);
  });

  it("leaves alone what is no write of a session from a page", () => {
    const foreign = { origin: "https://wiki.example.org" };
    // A read: its answer is not for a page of another origin to see.
    expect(write(foreign, { method: "GET" })).toBe(false);
    // No session: a token, a public link, a sign-in.
    expect(write({ ...foreign, cookie: "theme=dark" })).toBe(false);
    expect(write({ ...foreign, cookie: "x__Host-tableurdb_session=abc" })).toBe(
      false,
    );
    // No page: a script, a command.
    expect(write({})).toBe(false);
    // The identity provider's answer, which may come from the same site.
    expect(write(foreign, { url: "/auth/saml/acs?x=1" })).toBe(false);
  });
});

describe("a body no procedure reads", () => {
  const sent = (type?: string, url = "/trpc/auth.login", method = "POST") =>
    unservedProcedureBody({ method, url, headers: { "content-type": type } });

  it("lets JSON through, however it is written, and a call with no body", () => {
    expect(sent("application/json")).toBe(false);
    expect(sent("Application/JSON; charset=utf-8")).toBe(false);
    expect(sent()).toBe(false);
    expect(sent("multipart/form-data", "/trpc/x", "GET")).toBe(false);
  });

  it("refuses a form, with files or not, and nothing where files are sent", () => {
    for (const type of [
      "multipart/form-data; boundary=x",
      "application/x-www-form-urlencoded",
      "text/plain",
      "application/jsonp",
    ]) {
      expect(sent(type)).toBe(true);
    }
    expect(sent("multipart/form-data; boundary=x", "/api/attachments")).toBe(
      false,
    );
  });
});

describe("a method no procedure answers", () => {
  it("lets a query, a mutation, and a HEAD through", () => {
    for (const method of ["GET", "POST", "HEAD"]) {
      expect(
        unservedProcedureMethod({ method, url: "/trpc/session.current" }),
      ).toBe(false);
    }
  });

  it("refuses any other under /trpc, TRACE among them, and nothing elsewhere", () => {
    for (const method of ["TRACE", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      expect(
        unservedProcedureMethod({ method, url: "/trpc/session.current" }),
      ).toBe(true);
      expect(unservedProcedureMethod({ method, url: "/trpc/nope" })).toBe(true);
      // The REST API has its own routes for these.
      expect(
        unservedProcedureMethod({ method, url: "/api/v1/tables/x/records" }),
      ).toBe(false);
    }
  });
});

describe("an answer of 'not now'", () => {
  const answer = (statusCode: number, sent: Record<string, string> = {}) => {
    const headers = new Map(Object.entries(sent));
    sayWhenToRetry({
      statusCode,
      hasHeader: (name) => headers.has(name.toLowerCase()),
      header: (name, value) => {
        headers.set(name.toLowerCase(), value);
      },
    });
    return headers.get("retry-after");
  };

  it("says when to ask again", () => {
    expect(answer(503)).toBe("30");
  });

  it("keeps what its route said, and says nothing on any other answer", () => {
    expect(answer(503, { "retry-after": "5" })).toBe("5");
    for (const status of [200, 400, 429, 500, 504]) {
      expect(answer(status)).toBeUndefined();
    }
  });

  it("reads the status of an answer handed whole, which the reply has not taken yet", () => {
    const whole = (status: number, headers: Record<string, string> = {}) => {
      const said = new Map<string, string>();
      sayWhenToRetry(
        {
          // What a reply holds until the answer is sent.
          statusCode: 200,
          hasHeader: (name) => said.has(name.toLowerCase()),
          header: (name, value) => {
            said.set(name.toLowerCase(), value);
          },
        },
        new Response(null, { status, headers }),
      );
      return said.get("retry-after");
    };
    expect(whole(503)).toBe("30");
    expect(whole(503, { "Retry-After": "5" })).toBeUndefined();
    expect(whole(200)).toBeUndefined();
    expect(whole(207)).toBeUndefined();
  });
});

describe("a request refused before any hook", () => {
  const server = () => {
    const app = Fastify({
      frameworkErrors: (error, _request, reply) => {
        refuseBeforeHooks(error, reply, true);
      },
    });
    // As the server does for every request a route answers.
    app.addHook("onRequest", async (_request, reply) => {
      applyApiSecurityHeaders(reply, true);
    });
    app.get("/known", () => ({ ok: true }));
    return app;
  };

  it("answers an address it cannot read as any other refusal, headers included", async () => {
    const app = server();
    for (const url of ["/%", "/trpc/%3Cscript%3E%"]) {
      const refused = await app.inject({ url });
      expect(refused.statusCode).toBe(400);
      // Neither the framework's code nor the path that was sent.
      expect(refused.json()).toEqual({
        error: "Request rejected",
        code: "request_rejected",
      });
      expect(refused.headers["x-content-type-options"]).toBe("nosniff");
      expect(refused.headers["x-frame-options"]).toBe("DENY");
      expect(refused.headers["content-security-policy"]).toContain(
        "default-src 'none'",
      );
      expect(refused.headers["strict-transport-security"]).toBeDefined();
    }
  });

  it("leaves an address it can read to its route", async () => {
    const known = await server().inject({ url: "/known" });
    expect(known.statusCode).toBe(200);
    expect(known.json()).toEqual({ ok: true });
  });
});

describe("a route whose address is its secret", () => {
  const server = () => {
    const app = Fastify();
    app.post(
      "/hooks/:token",
      {
        bodyLimit: 64,
        errorHandler: (error, _request, reply) => {
          refuseAsUnknownAddress(error, reply);
        },
      },
      (request, reply) => {
        const { token } = request.params as { token: string };
        if (token === "fault") throw new Error("the database is away");
        return token === "known"
          ? reply.code(202).send({ queued: true })
          : reply.code(404).header("cache-control", "no-store").send();
      },
    );
    return app;
  };
  const post = (
    app: ReturnType<typeof server>,
    token: string,
    payload: string,
    type = "application/json",
  ) =>
    app.inject({
      method: "POST",
      url: `/hooks/${token}`,
      headers: { "content-type": type },
      payload,
    });

  it("answers a body refused before the secret is read as an unknown address", async () => {
    const app = server();
    const unknown = await post(app, "unknown", "{}");
    for (const refused of [
      await post(app, "unknown", JSON.stringify({ x: "y".repeat(100) })),
      await post(app, "unknown", "{not json"),
      await post(app, "unknown", "x", "application/x-other"),
      // The same for the address that is one: the body is read first.
      await post(app, "known", "{not json"),
    ]) {
      expect(refused.statusCode).toBe(404);
      expect(refused.body).toBe(unknown.body);
      expect(refused.headers["cache-control"]).toBe("no-store");
    }
  });

  it("takes a body it can read, and keeps a fault of the server one", async () => {
    const app = server();
    expect((await post(app, "known", "{}")).statusCode).toBe(202);
    expect((await post(app, "fault", "{}")).statusCode).toBe(500);
  });
});
