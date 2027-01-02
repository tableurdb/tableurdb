/**
 * The instance's port over HTTP/2 (ADR 0196), against the whole app and a
 * real connection: a session reads and writes from the app's own page,
 * the files of the app go out compressed, a token reaches the REST API
 * and MCP, a socket still opens over HTTP/1.1, a request cut on its way
 * leaves nothing, a client that leaves is no fault of the server, and the
 * server closes with a connection open, in order.
 */
import { createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import { once } from "node:events";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  type ClientHttp2Session,
  connect as connectHttp2,
  constants,
  type Http2ServerRequest,
} from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpsRequest } from "node:https";
import { connect as connectTls } from "node:tls";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import type { Database } from "@tableurdb/db";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "./auth/session.js";
import { createApiToken } from "./auth/tokens.js";
import { readEnv } from "./env.js";
import { createFileStore } from "./files/index.js";
import { processLog } from "./process-log.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { createApp } from "./server.js";
import { createTestDatabase } from "./test-database.js";
import { issueAuthority, issueServer } from "./tls/certificate.js";
import { browserFactory, enrollTotp } from "./trpc/caller.test-helpers.js";

type Answer = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
};

/** Once the server has read all that was sent to it on this connection. */
const received = (connection: ClientHttp2Session) =>
  new Promise<void>((resolve, reject) => {
    connection.ping((error) => {
      if (error) reject(error);
      else resolve();
    });
  });

describe("the instance's port over HTTP/2", () => {
  const authority = issueAuthority({
    commonName: "TableurDB test",
    names: ["localhost", "127.0.0.1"],
  });
  const issued = issueServer({
    names: ["localhost", "127.0.0.1"],
    authority: {
      cert: authority.cert,
      key: createPrivateKey(authority.key),
      publicKey: new X509Certificate(authority.cert).publicKey,
      commonName: "TableurDB test",
    },
  });
  const SCRIPT = "export const app = 'the app, as it was built';\n";
  /** The time a request is given to arrive whole, here. */
  const RECEIVED_MS = 2_000;

  let db: Database;
  let closeDatabase: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let webRoot = "";
  let storage = "";
  let certificates = "";
  let port = 0;
  let cookie = "";
  let token = "";
  let baseId = "";
  let tableId = "";
  let session: ClientHttp2Session;

  beforeAll(async () => {
    const created = await createTestDatabase("http2");
    db = created.db;
    closeDatabase = created.close;
    // People are told one address and open the instance by another of its
    // certificate's names: what a request was sent to is then all that
    // says a page is the app's own.
    const env = readEnv({
      DATABASE_URL: created.url,
      AUTH_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      PUBLIC_URL: "https://grid.example.org",
      STORAGE_PATH: await mkdtemp(join(tmpdir(), "tableurdb-http2-files-")),
      TLS_DIR: await mkdtemp(join(tmpdir(), "tableurdb-http2-tls-")),
    });
    storage = env.STORAGE_PATH;
    certificates = env.TLS_DIR;
    webRoot = await mkdtemp(join(tmpdir(), "tableurdb-http2-"));
    await mkdir(join(webRoot, "assets"));
    await writeFile(
      join(webRoot, "index.html"),
      "<!doctype html><html><head></head><body>TableurDB</body></html>",
    );
    await writeFile(join(webRoot, "assets", "app.js"), SCRIPT);
    await writeFile(
      join(webRoot, "assets", "app.js.br"),
      brotliCompressSync(SCRIPT),
    );
    app = await createApp({
      env,
      db,
      bus: recordingBus().bus,
      files: createFileStore(env),
      webRoot,
      waits: { receivedMs: RECEIVED_MS },
      tls: {
        mode: "operator",
        key: issued.key,
        cert: issued.cert + authority.cert,
        server: {
          fingerprint: new X509Certificate(issued.cert).fingerprint256,
          expires: new Date(
            new X509Certificate(issued.cert).validTo,
          ).toISOString(),
          names: ["localhost", "127.0.0.1"],
        },
      },
    });
    port = Number(
      new URL(await app.listen({ host: "127.0.0.1", port: 0 })).port,
    );
    const owner = browserFactory({
      db: () => db,
      env,
      hub: { closeUser: () => 0, closeAllBut: () => 0, closeSession: () => 0 },
    })();
    await owner.signUpFirst({
      email: "olive@example.org",
      displayName: "Olive Owner",
      password: "correct horse battery staple",
    });
    await enrollTotp(owner);
    cookie = `${SESSION_COOKIE}=${owner.jar[SESSION_COOKIE] ?? ""}`;
    baseId = (await owner.call().catalog.createBase({ name: "Ledger" })).id;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Entries",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "files", label: "Files", fieldType: "attachment" },
        ],
      })
    ).id;
    const ownerId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", "olive@example.org")
        .executeTakeFirstOrThrow()
    ).id;
    token = (await createApiToken(db, ownerId, "Script")).token;
    session = connectHttp2(`https://localhost:${String(port)}`, {
      ca: authority.cert,
    });
    await once(session, "connect");
  }, 120_000);

  afterAll(async () => {
    session.destroy();
    await app.close();
    await closeDatabase?.();
    await rm(webRoot, { recursive: true, force: true });
    await rm(storage, { recursive: true, force: true });
    await rm(certificates, { recursive: true, force: true });
  });

  /** One request on the page's connection, answered whole. */
  async function ask(
    path: string,
    more: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      on?: ClientHttp2Session;
    } = {},
  ): Promise<Answer> {
    const stream = (more.on ?? session).request({
      ":method": more.method ?? (more.body === undefined ? "GET" : "POST"),
      ":path": path,
      ...more.headers,
    });
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.end(more.body);
    const [headers] = (await once(stream, "response")) as [Answer["headers"]];
    await once(stream, "end");
    return {
      status: Number(headers[":status"]),
      headers,
      body: Buffer.concat(chunks),
    };
  }

  const json = (answer: Answer) =>
    JSON.parse(answer.body.toString()) as unknown;
  const page = () => `https://localhost:${String(port)}`;

  it("keeps the certificate it serves for the health probe to trust", async () => {
    expect(await readFile(join(certificates, "served.crt"), "utf8")).toBe(
      issued.cert + authority.cert,
    );
  });

  it("keeps of a request it refuses the address it came from", async () => {
    const since = processLog.list({ level: "info", limit: 1 }).lines[0]?.seq;
    expect((await ask("/api/v1/bases")).status).toBe(401);
    // The line is written once the answer has left, its stream closed.
    await vi.waitFor(() => {
      const line = processLog
        .list({ level: "info", limit: 5, query: "/api/v1/bases" })
        .lines.find(({ seq }) => seq > (since ?? 0));
      expect(line?.request).toEqual({
        method: "GET",
        url: "/api/v1/bases",
        remoteAddress: "127.0.0.1",
      });
    });
  });

  it("reads and writes with a session, from the app's page at the address it was opened by", async () => {
    expect(session.alpnProtocol).toBe("h2");
    const current = await ask("/trpc/session.current", {
      headers: { cookie },
    });
    expect(current.status).toBe(200);
    expect(json(current)).toMatchObject({
      result: { data: { email: "olive@example.org" } },
    });
    // A request over HTTP/2 names where it was sent as `:authority`: the
    // page opened there is the app's own, though it is not `PUBLIC_URL`.
    const written = await ask("/trpc/rows.insert", {
      headers: {
        cookie,
        origin: page(),
        "content-type": "application/json",
      },
      body: JSON.stringify({ tableId, values: { title: "over HTTP/2" } }),
    });
    expect(written.status).toBe(200);
    expect(json(written)).toMatchObject({
      result: { data: { id: expect.any(String) as string } },
    });
    const read = await ask(
      `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify({ tableId, limit: 10 }))}`,
      { headers: { cookie } },
    );
    expect(json(read)).toMatchObject({
      result: { data: { rows: [{ title: "over HTTP/2" }] } },
    });
  });

  it("refuses a session's write from a page of another origin", async () => {
    const titles = async () => {
      const read = await ask(
        `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify({ tableId, limit: 100 }))}`,
        { headers: { cookie } },
      );
      return (
        json(read) as { result: { data: { rows: { title: string }[] } } }
      ).result.data.rows.map((row) => row.title);
    };
    for (const origin of [
      "https://wiki.example.org",
      `https://localhost:${String(port + 1)}`,
      `http://localhost:${String(port)}`,
    ]) {
      const refused = await ask("/trpc/rows.insert", {
        headers: { cookie, origin, "content-type": "application/json" },
        body: JSON.stringify({ tableId, values: { title: "from elsewhere" } }),
      });
      expect(refused.status, origin).toBe(403);
    }
    expect(await titles()).not.toContain("from elsewhere");
  });

  it("takes a file as it arrives, and gives it back", async () => {
    const boundary = "----tableurdb-http2";
    const stream = session.request({
      ":method": "POST",
      ":path": `/api/attachments?tableId=${tableId}`,
      cookie,
      origin: page(),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    });
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    // In two parts, the first one there: the file is read while it comes.
    stream.write(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="note.txt"\r\nContent-Type: text/plain\r\n\r\nSent over `,
    );
    await received(session);
    stream.end(`HTTP/2\r\n--${boundary}--\r\n`);
    const [headers] = (await once(stream, "response")) as [Answer["headers"]];
    await once(stream, "end");
    expect(headers[":status"]).toBe(200);
    const sent = JSON.parse(Buffer.concat(chunks).toString()) as {
      key: string;
      filename: string;
      size: number;
    };
    expect(sent).toMatchObject({ filename: "note.txt", size: 16 });
    // A file is served once a cell names it.
    const kept = await ask("/trpc/rows.insert", {
      headers: { cookie, origin: page(), "content-type": "application/json" },
      body: JSON.stringify({
        tableId,
        values: { title: "with a file", files: [sent.key] },
      }),
    });
    expect(kept.status).toBe(200);
    const back = await ask(`/api/attachments/${sent.key}?download=1`, {
      headers: { cookie },
    });
    expect(back.status).toBe(200);
    expect(back.body.toString()).toBe("Sent over HTTP/2");
  });

  it("refuses a file that holds nothing, and says so", async () => {
    const boundary = "----tableurdb-http2";
    const refused = await ask(`/api/attachments?tableId=${tableId}`, {
      headers: {
        cookie,
        origin: page(),
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      body: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="empty.txt"\r\nContent-Type: text/plain\r\n\r\n\r\n--${boundary}--\r\n`,
    });
    expect(refused.status).toBe(400);
    expect(json(refused)).toMatchObject({ code: "attachment_empty" });
  });

  it("takes a file that needs longer to arrive than a request is given, over either protocol", async () => {
    const boundary = "----tableurdb-http2";
    const path = `/api/attachments?tableId=${tableId}`;
    const headers = {
      cookie,
      origin: page(),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    };
    /** The file, steadily, for half as long again as a request is given. */
    const steadily = async (to: {
      write: (part: string) => unknown;
      end: (part: string) => unknown;
    }) => {
      to.write(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="slow.txt"\r\nContent-Type: text/plain\r\n\r\n`,
      );
      for (let part = 0; part < 6; part += 1) {
        await new Promise((resolve) => setTimeout(resolve, RECEIVED_MS / 4));
        to.write("a part of it, ");
      }
      to.end(`the end\r\n--${boundary}--\r\n`);
    };
    type Outcome = { status: number; body: string };
    const second = session.request({
      ":method": "POST",
      ":path": path,
      ...headers,
    });
    const overHttp2 = new Promise<Outcome>((resolve) => {
      const chunks: Buffer[] = [];
      let status = 0;
      second.on("error", () => undefined);
      second.on("response", (answer) => {
        status = Number(answer[":status"]);
      });
      second.on("data", (chunk: Buffer) => chunks.push(chunk));
      second.on("close", () => {
        resolve({ status, body: Buffer.concat(chunks).toString() });
      });
    });
    const first = httpsRequest({
      host: "127.0.0.1",
      port,
      path,
      method: "POST",
      headers: { ...headers, host: `localhost:${String(port)}` },
      ca: authority.cert,
      servername: "localhost",
      agent: false,
    });
    const overHttp1 = new Promise<Outcome>((resolve) => {
      first.on("error", () => {
        resolve({ status: 0, body: "" });
      });
      first.on("response", (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => {
          resolve({
            status: answer.statusCode ?? 0,
            body: Buffer.concat(chunks).toString(),
          });
        });
      });
    });
    // Beside them, a write that stops half-way: no file, and cut in time.
    const stalled = session.request({
      ":method": "POST",
      ":path": "/trpc/rows.insert",
      cookie,
      origin: page(),
      "content-type": "application/json",
    });
    stalled.on("error", () => undefined);
    stalled.write(`{"tableId":"${tableId}",`);
    const sent = Date.now();
    const cut = once(stalled, "close").then(() => Date.now() - sent);
    await Promise.all([steadily(second), steadily(first)]);
    const answers = await Promise.all([overHttp2, overHttp1]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(
      answers.map((answer) => JSON.parse(answer.body) as { size: number }),
    ).toMatchObject([
      { filename: "slow.txt", size: 91 },
      { filename: "slow.txt", size: 91 },
    ]);
    expect(stalled.rstCode).toBe(constants.NGHTTP2_CANCEL);
    expect(await cut).toBeGreaterThanOrEqual(RECEIVED_MS - 50);
    expect(await cut).toBeLessThan(RECEIVED_MS * 1.5);
  });

  it("sends the app's page with its policy and its files compressed", async () => {
    const document = await ask("/", { headers: { accept: "text/html" } });
    expect(document.status).toBe(200);
    expect(document.body.toString()).toContain("TableurDB");
    expect(document.headers["content-security-policy"]).toContain(
      "frame-ancestors",
    );
    const script = await ask("/assets/app.js", {
      headers: { "accept-encoding": "br, gzip" },
    });
    expect(script.status).toBe(200);
    expect(script.headers["content-encoding"]).toBe("br");
    expect(script.headers["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(brotliDecompressSync(script.body).toString()).toBe(SCRIPT);
  });

  it("answers many requests at once on one connection", async () => {
    const answers = await Promise.all(
      Array.from({ length: 40 }, () =>
        ask("/trpc/session.current", { headers: { cookie } }),
      ),
    );
    expect(answers.map((answer) => answer.status)).toEqual(
      Array.from({ length: 40 }, () => 200),
    );
  });

  it("takes a token on the REST API and on MCP", async () => {
    const bases = await ask("/api/v1/bases", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(bases.status).toBe(200);
    expect(bases.body.toString()).toContain(baseId);
    expect((await ask("/api/v1/bases")).status).toBe(401);
    const started = await ask("/mcp", {
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      }),
    });
    expect(started.status).toBe(200);
    expect(started.body.toString()).toContain("serverInfo");
  });

  it("opens a socket over HTTP/1.1 on the same port, as browsers ask", async () => {
    // A browser's socket offers HTTP/1.1 alone: sockets are not carried
    // over HTTP/2 here.
    const answered = await new Promise<{ alpn: unknown; line: string }>(
      (resolve, reject) => {
        const socket = connectTls(
          {
            host: "localhost",
            port,
            ca: authority.cert,
            ALPNProtocols: ["http/1.1"],
          },
          () => {
            socket.write(
              [
                "GET /ws HTTP/1.1",
                `Host: localhost:${String(port)}`,
                "Upgrade: websocket",
                "Connection: Upgrade",
                `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
                "Sec-WebSocket-Version: 13",
                `Origin: ${page()}`,
                `Cookie: ${cookie}`,
                "",
                "",
              ].join("\r\n"),
            );
          },
        );
        socket.once("data", (chunk: Buffer) => {
          resolve({
            alpn: socket.alpnProtocol,
            line: chunk.toString("latin1").split("\r\n")[0] ?? "",
          });
          socket.destroy();
        });
        socket.once("error", reject);
      },
    );
    expect(answered).toEqual({
      alpn: "http/1.1",
      line: "HTTP/1.1 101 Switching Protocols",
    });
  });

  it("holds a client that leaves before its answer as no fault of the server", async () => {
    const count = (level: "info" | "error", query?: string) =>
      processLog.list({ level, limit: 1, ...(query ? { query } : {}) }).total;
    const before = {
      refused: count("info", "invalid_credentials"),
      errors: count("error"),
    };
    // A password is checked, an unknown address's too: the server takes a
    // while, and the client leaves once its request has been read whole.
    const read = new Promise<void>((resolve) => {
      app.server.once("request", (request: Http2ServerRequest) => {
        request.once("end", () => {
          resolve();
        });
      });
    });
    const stream = session.request({
      ":method": "POST",
      ":path": "/trpc/auth.login",
      "content-type": "application/json",
      // The answer then goes out through a compressing stream.
      "accept-encoding": "br, gzip",
    });
    stream.on("error", () => undefined);
    stream.end(
      JSON.stringify({
        email: "nobody@example.org",
        password: "not a password anyone has",
      }),
    );
    await read;
    stream.close(constants.NGHTTP2_CANCEL);
    // The answer is made all the same, for nobody.
    await vi.waitFor(
      () => {
        expect(count("info", "invalid_credentials")).toBeGreaterThan(
          before.refused,
        );
      },
      { timeout: 10_000 },
    );
    // The connection it left on still carries the page's other requests,
    // and nothing an operator is alerted on was written.
    expect((await ask("/health")).status).toBe(200);
    expect(count("error") - before.errors).toBe(0);
  });

  it("takes nothing of a request cut on its way", async () => {
    // Over HTTP/2 a body that stops with its connection ends, for whoever
    // reads it, as a whole one does: what tells them apart is the length
    // it announced, its own syntax, or a form's last line.
    const count = (level: "warn" | "error", query?: string) =>
      processLog.list({ level, limit: 1, ...(query ? { query } : {}) }).total;
    const stored = async () => ({
      rows: Number(
        (
          await db
            .selectFrom("attachments")
            .select((eb) => eb.fn.countAll<string>().as("rows"))
            .executeTakeFirstOrThrow()
        ).rows,
      ),
      files: (
        await readdir(storage, { recursive: true, withFileTypes: true })
      ).filter((entry) => entry.isFile()).length,
    });
    const before = {
      stored: await stored(),
      errors: count("error"),
      uploads: count("warn", "attachment upload refused"),
    };
    const write = JSON.stringify({
      tableId,
      values: { title: "half a request" },
    });
    /** Sends `half` on a connection of its own, which is then lost. */
    const cut = async (headers: Record<string, string>, half: string) => {
      const lost = connectHttp2(`https://localhost:${String(port)}`, {
        ca: authority.cert,
      });
      lost.on("error", () => undefined);
      await once(lost, "connect");
      const arrives = once(app.server, "request");
      const stream = lost.request({
        ":method": "POST",
        cookie,
        origin: page(),
        ...headers,
      });
      stream.on("error", () => undefined);
      stream.write(half);
      const [request] = (await arrives) as [Http2ServerRequest];
      // What reads the body has begun: it is cut under it.
      await vi.waitFor(() => {
        expect(request.readableDidRead).toBe(true);
      });
      const closed = once(request, "close");
      lost.destroy();
      await closed;
    };
    await cut(
      { ":path": "/trpc/rows.insert", "content-type": "application/json" },
      write.slice(0, -3),
    );
    await cut(
      {
        ":path": "/trpc/rows.insert",
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(write)),
      },
      write.slice(0, -3),
    );
    const boundary = "----tableurdb-http2";
    await cut(
      {
        ":path": `/api/attachments?tableId=${tableId}`,
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="half.txt"\r\nContent-Type: text/plain\r\n\r\nHalf a fi`,
    );
    // The file's reading ends as one that failed, and keeps nothing.
    await vi.waitFor(
      () => {
        expect(count("warn", "attachment upload refused")).toBe(
          before.uploads + 1,
        );
      },
      { timeout: 10_000 },
    );
    // A whole write after them, then what the table holds.
    const whole = await ask("/trpc/rows.insert", {
      headers: { cookie, origin: page(), "content-type": "application/json" },
      body: JSON.stringify({ tableId, values: { title: "a whole request" } }),
    });
    expect(whole.status).toBe(200);
    const read = await ask(
      `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify({ tableId, limit: 100 }))}`,
      { headers: { cookie } },
    );
    const titles = (
      json(read) as { result: { data: { rows: { title: string }[] } } }
    ).result.data.rows.map((row) => row.title);
    expect(titles).toContain("a whole request");
    expect(titles).not.toContain("half a request");
    expect(await stored()).toEqual(before.stored);
    expect(count("error") - before.errors).toBe(0);
  });

  it("closes with a connection still open, its queue told before the last request ends", async () => {
    const other = connectHttp2(`https://localhost:${String(port)}`, {
      ca: authority.cert,
    });
    await once(other, "connect");
    expect((await ask("/health", { on: other })).status).toBe(200);
    const closed = once(other, "close");
    const done = once(session, "close");
    // A file on its way as the server is told to close.
    const boundary = "----tableurdb-http2";
    const arrives = once(app.server, "request");
    const file = session.request({
      ":method": "POST",
      ":path": `/api/attachments?tableId=${tableId}`,
      cookie,
      origin: page(),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    });
    const answered = once(file, "response") as Promise<[Answer["headers"]]>;
    file.write(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="last.txt"\r\nContent-Type: text/plain\r\n\r\nSent as it `,
    );
    await arrives;
    const workers = async () =>
      (
        await sql<{ count: string }>`
          select count(*) from pg_stat_activity
           where datname = current_database() and application_name = 'tableurdb-worker'
        `.execute(db)
      ).rows[0]?.count;
    expect(await workers()).not.toBe("0");
    const closing = app.close();
    await vi.waitFor(
      async () => {
        expect(await workers()).toBe("0");
      },
      { timeout: 5_000 },
    );
    file.end(`closed\r\n--${boundary}--\r\n`);
    const [headers] = await answered;
    expect(headers[":status"]).toBe(200);
    file.resume();
    await closing;
    await Promise.all([closed, done]);
    expect(other.closed && session.closed).toBe(true);
  });
});
