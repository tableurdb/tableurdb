/**
 * What a request holds while a file comes or goes, a place among the
 * uploads read at once and a folder of this machine, against the whole app
 * and a real connection: all of it is given back whoever is still there to
 * read the answer, for an account and for a public form.
 */
import { createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import {
  type ClientHttp2Session,
  type ClientHttp2Stream,
  connect,
  constants,
} from "node:http2";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { AppError } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { SESSION_COOKIE } from "./auth/session.js";
import { readEnv } from "./env.js";
import { createFileStore } from "./files/index.js";
import { folderPrefix } from "./files/local-folder.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { createApp } from "./server.js";
import { createTestDatabase } from "./test-database.js";
import { issueAuthority, issueServer } from "./tls/certificate.js";
import { browserFactory, enrollTotp } from "./trpc/caller.test-helpers.js";
import type { UploadSlots } from "./upload-slots.js";

/** The places of the app under test, and clocks a test may make shorter. */
const taken = vi.hoisted(() => ({
  slots: undefined as UploadSlots | undefined,
  /** What gives back each place taken, for a test to start from none. */
  places: [] as (() => void)[],
  idleMs: undefined as number | undefined,
  pace: undefined as { bytes: number; everyMs: number } | undefined,
}));
vi.mock("./upload-slots.js", async (original) => {
  const actual = await original<typeof import("./upload-slots.js")>();
  return {
    ...actual,
    uploadSlots: (...given: Parameters<typeof actual.uploadSlots>) => {
      const slots = actual.uploadSlots(...given);
      taken.slots = {
        take(...asked) {
          const give = slots.take(...asked);
          if (give) taken.places.push(give);
          return give;
        },
        get busy() {
          return slots.busy;
        },
      };
      return taken.slots;
    },
    cutIdleUpload: (...given: Parameters<typeof actual.cutIdleUpload>) =>
      actual.cutIdleUpload(given[0], given[1], taken.idleMs, taken.pace),
  };
});

/** A link's file, which comes when a test says, and is not one. */
const link = vi.hoisted(() => ({ arrives: Promise.resolve() }));
vi.mock("./outbound/index.js", async (original) => ({
  ...(await original<typeof import("./outbound/index.js")>()),
  downloadOutbound: async () => {
    await link.arrives;
    throw new AppError("download_unreadable");
  },
}));

const BOUNDARY = "----tableurdb-given-back";
const HEAD = `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="people.csv"\r\nContent-Type: text/csv\r\n\r\n`;
const FORM = `multipart/form-data; boundary=${BOUNDARY}`;
const cells = (row: number) =>
  Array.from({ length: 40 }, (_, column) =>
    row === 0 ? `field ${String(column)}` : randomBytes(300).toString("hex"),
  ).join(",");
/** A file whose preview is more, even compressed, than a line holds unread. */
const WIDE = `${HEAD}${[0, 1, 2, 3, 4].map(cells).join("\r\n")}\r\n--${BOUNDARY}--\r\n`;

/** The most an account or a form may send in one file here. */
const MOST = 256 * 1024;
/** Time for what runs in a process of its own, on a machine kept busy. */
const SOON = { timeout: 30_000 };
const NOTHING = { places: 0, folders: [] };

describe("what a file holds", () => {
  const authority = issueAuthority({
    commonName: "TableurDB test",
    names: ["localhost"],
  });
  const issued = issueServer({
    names: ["localhost"],
    authority: {
      cert: authority.cert,
      key: createPrivateKey(authority.key),
      publicKey: new X509Certificate(authority.cert).publicKey,
      commonName: "TableurDB test",
    },
  });
  let db: Database;
  let closeDatabase: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let storage = "";
  let port = 0;
  let cookie = "";
  let tableId = "";
  let formToken = "";
  /** Makes one more public form that takes a file, and gives its link's token. */
  let newForm: (name: string) => Promise<string>;
  const sessions: ClientHttp2Session[] = [];
  /** What each request waits for before anything looks at it. */
  let before: (response: FastifyReply["raw"]) => Promise<void> = () =>
    Promise.resolve();

  beforeAll(async () => {
    const created = await createTestDatabase("uploads_given_back");
    db = created.db;
    closeDatabase = created.close;
    const env = readEnv({
      DATABASE_URL: created.url,
      AUTH_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      PUBLIC_URL: "https://grid.example.org",
      ATTACHMENT_MAX_BYTES: String(MOST),
      STORAGE_PATH: await mkdtemp(join(tmpdir(), "tableurdb-given-back-")),
    });
    storage = env.STORAGE_PATH;
    app = await createApp({
      env,
      db,
      bus: recordingBus().bus,
      files: createFileStore(env),
      tls: {
        mode: "local",
        key: issued.key,
        cert: issued.cert + authority.cert,
        server: {
          fingerprint: new X509Certificate(issued.cert).fingerprint256,
          expires: new Date(
            new X509Certificate(issued.cert).validTo,
          ).toISOString(),
          names: ["localhost"],
        },
      },
    });
    app.addHook("onRequest", (_request, reply) => before(reply.raw));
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
    const catalog = owner.call().catalog;
    const baseId = (await catalog.createBase({ name: "Ledger" })).id;
    tableId = (
      await catalog.createTable({
        baseId,
        name: "Entries",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "files", label: "Files", fieldType: "attachment" },
        ],
      })
    ).id;
    await owner.call().rows.insert({ tableId, values: { title: "First" } });
    newForm = async (name) => {
      const view = { tableId, name, viewType: "form" as const };
      const { id } = await catalog.createView(view);
      return (await catalog.createShare({ viewId: id })).token;
    };
    formToken = await newForm("Ask");
  }, 120_000);

  // What one test left held is not the next one's to answer for.
  afterEach(async () => {
    before = () => Promise.resolve();
    taken.idleMs = undefined;
    taken.pace = undefined;
    for (const session of sessions.splice(0)) session.destroy();
    for (const give of taken.places.splice(0)) give();
    for (const folder of await folders()) {
      await rm(join(tmpdir(), folder), { recursive: true, force: true });
    }
  });

  afterAll(async () => {
    await app.close();
    await closeDatabase?.();
    await rm(storage, { recursive: true, force: true });
  });

  /** Opens a connection, one that never takes an answer's body if `deaf`. */
  const open = async (deaf = false): Promise<ClientHttp2Session> => {
    const session = connect(`https://localhost:${String(port)}`, {
      ca: authority.cert,
      ...(deaf ? { settings: { initialWindowSize: 0 } } : {}),
    });
    session.on("error", () => undefined);
    sessions.push(session);
    await once(session, "connect");
    return session;
  };

  const post = (
    session: ClientHttp2Session,
    path: string,
    headers: Record<string, string>,
  ): ClientHttp2Stream => {
    const stream = session.request({
      ":method": "POST",
      ":path": path,
      origin: `https://localhost:${String(port)}`,
      ...headers,
    });
    stream.on("error", () => undefined);
    return stream;
  };

  /** Begins a request over one protocol, and says the status it is answered. */
  const sending = async (
    protocol: string,
    path: string,
    headers: Record<string, string>,
  ) => {
    const sent =
      protocol === "HTTP/2"
        ? post(await open(), path, headers)
        : httpsRequest({
            host: "127.0.0.1",
            port,
            path,
            method: "POST",
            headers,
            ca: authority.cert,
            servername: "localhost",
            agent: false,
          }).on("error", () => undefined);
    const status = new Promise<number | undefined>((resolve) => {
      sent.once("response", (answer: Record<string, number | undefined>) => {
        resolve(answer[":status"] ?? answer.statusCode);
      });
    });
    return { sent, status };
  };
  const PROTOCOLS = ["HTTP/2", "HTTP/1.1"];

  const places = () => taken.slots?.busy;
  /** The folders this process holds for a file on its way in or out. */
  const folders = async () => {
    const marks = (["upload", "import", "snapshot", "export"] as const).map(
      (purpose) => basename(folderPrefix(purpose)),
    );
    return (await readdir(tmpdir())).filter((name) =>
      marks.some((mark) => name.startsWith(mark)),
    );
  };
  const held = async () => ({ places: places(), folders: await folders() });

  /** An answer's status and body; the body is left unread on a deaf line. */
  const answered = async (stream: ClientHttp2Stream, read = true) => {
    const chunks: Buffer[] = [];
    if (read) stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    const [headers] = (await once(stream, "response")) as [
      Record<string, unknown>,
    ];
    if (read) await once(stream, "end");
    return {
      status: headers[":status"],
      body: Buffer.concat(chunks).toString(),
    };
  };

  /** Every way a file is sent, and who sends it. */
  const ROUTES = {
    "an account's file": () => ({
      path: `/api/attachments?tableId=${tableId}`,
      headers: { cookie },
    }),
    "a public form's file": () => ({
      path: `/api/shares/${formToken}/attachments?field=files`,
      headers: {},
    }),
    "a file to import": () => ({
      path: `/api/import/preview?tableId=${tableId}`,
      headers: { cookie },
    }),
    "a workbook to import": () => ({
      path: "/api/import/workbook",
      headers: { cookie },
    }),
    "a base's snapshot": () => ({
      path: "/api/snapshot/upload",
      headers: { cookie },
    }),
  };
  const routes = Object.entries(ROUTES);

  describe.each(routes)("%s", (_name, route) => {
    /** Sends the first part of a file, and waits until its place is held. */
    const begun = async () => {
      const session = await open();
      const { path, headers } = route();
      const stream = post(session, path, { ...headers, "content-type": FORM });
      stream.write(`${HEAD}name\r\nAda`);
      await expect.poll(places, SOON).toBe(1);
      await expect.poll(folders, SOON).toHaveLength(1);
      return { session, stream };
    };

    it.each(PROTOCOLS)(
      "says that a body is no form, over %s",
      async (protocol) => {
        const { path, headers } = route();
        const { sent, status } = await sending(protocol, path, {
          ...headers,
          "content-type": "application/json",
        });
        sent.end("{}");
        expect(await status).toBe(415);
        await expect.poll(held, SOON).toEqual(NOTHING);
      },
    );

    it.each(PROTOCOLS)(
      "holds nothing for a sender gone before the file is looked at, over %s",
      async (protocol) => {
        const { path, headers } = route();
        const asked = new Promise<void>((resolve) => {
          before = async (response) => {
            const gone = once(response, "close");
            resolve();
            await gone;
          };
        });
        const { sent } = await sending(protocol, path, {
          ...headers,
          "content-type": FORM,
        });
        sent.write(HEAD);
        await asked;
        sent.destroy();
        await expect.poll(() => taken.places.length, SOON).toBe(1);
        await expect.poll(held, SOON).toEqual(NOTHING);
      },
    );

    it("gives all back once cut before its first part", async () => {
      const session = await open();
      const { path, headers } = route();
      const stream = post(session, path, { ...headers, "content-type": FORM });
      stream.write(`--${BOUNDARY}\r\n`);
      await expect.poll(folders, SOON).toHaveLength(1);
      stream.close(constants.NGHTTP2_CANCEL);
      await expect.poll(held, SOON).toEqual(NOTHING);
    });

    it("gives all back once cut midway", async () => {
      const { stream } = await begun();
      stream.close(constants.NGHTTP2_CANCEL);
      await expect.poll(held, SOON).toEqual(NOTHING);
    });

    it("gives all back once its connection drops", async () => {
      const { session } = await begun();
      session.destroy();
      await expect.poll(held, SOON).toEqual(NOTHING);
    });

    it("gives all back once it falls silent", async () => {
      taken.idleMs = 400;
      await begun();
      await expect.poll(held, SOON).toEqual(NOTHING);
    });

    it("gives all back once it comes too slowly to bring a file", async () => {
      taken.pace = { bytes: 1_024, everyMs: 1_000 };
      const { stream } = await begun();
      const drip = setInterval(() => stream.write("x"), 50);
      try {
        await expect.poll(held, SOON).toEqual(NOTHING);
      } finally {
        clearInterval(drip);
      }
    });

    it("gives all back while its answer is left unread", async () => {
      const session = await open(true);
      const { path, headers } = route();
      const stream = post(session, path, {
        ...headers,
        "content-type": FORM,
        "accept-encoding": "gzip",
      });
      stream.end(WIDE);
      const { status } = await answered(stream, false);
      expect([200, 400]).toContain(status);
      await expect.poll(held, SOON).toEqual(NOTHING);
      expect(stream.closed).toBe(false);
    });
  });

  describe.each(routes.slice(0, 2))("%s past its limit", (_name, route) => {
    it.each(PROTOCOLS)(
      "is refused while it still comes, and its sender hears why, over %s",
      async (protocol) => {
        const { path, headers } = route();
        const { sent, status } = await sending(protocol, path, {
          ...headers,
          "content-type": FORM,
        });
        sent.write(HEAD);
        sent.write(Buffer.alloc(MOST + 1));
        await expect.poll(() => taken.places.length, SOON).toBe(1);
        await expect.poll(held, SOON).toEqual(NOTHING);
        // More than a line holds unread: it is read, and left.
        await new Promise((resolve) => {
          sent.write(Buffer.alloc(8 * 1024 * 1024), resolve);
        });
        sent.end(`\r\n--${BOUNDARY}--\r\n`);
        expect(await status).toBe(413);
      },
    );
  });

  it.each(PROTOCOLS)(
    "takes a file that keeps coming, however long it takes, over %s",
    async (protocol) => {
      taken.pace = { bytes: 1, everyMs: 1_000 };
      const { path, headers } = ROUTES["an account's file"]();
      const { sent, status } = await sending(protocol, path, {
        ...headers,
        "content-type": FORM,
      });
      sent.write(HEAD);
      const coming = setInterval(() => sent.write("x"), 50);
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      clearInterval(coming);
      sent.end(`\r\n--${BOUNDARY}--\r\n`);
      expect(await status).toBe(200);
    },
  );

  it("leaves accounts half of the places, however many forms take files", async () => {
    const begin = async (token: string) => {
      const { sent, status } = await sending(
        "HTTP/2",
        `/api/shares/${token}/attachments?field=files`,
        { "content-type": FORM },
      );
      sent.write(HEAD);
      return status;
    };
    for (const token of [formToken, await newForm("Second")]) {
      void begin(token);
      void begin(token);
    }
    await expect.poll(places, SOON).toBe(4);
    expect(await begin(await newForm("Third"))).toBe(503);
    const { path, headers } = ROUTES["an account's file"]();
    const { sent, status } = await sending("HTTP/2", path, {
      ...headers,
      "content-type": FORM,
    });
    sent.end(`${HEAD}name\r\nAda\r\n--${BOUNDARY}--\r\n`);
    expect(await status).toBe(200);
    expect(places()).toBe(4);
  });

  /** Leaves, and waits until the server has been told. */
  const leave = async (
    session: ClientHttp2Session,
    stream: ClientHttp2Stream,
  ) => {
    stream.close(constants.NGHTTP2_CANCEL);
    await new Promise<void>((resolve) => {
      session.ping(() => {
        resolve();
      });
    });
  };

  it("gives a file's folder back to whoever left once it was sent", async () => {
    const session = await open();
    const stream = post(session, `/api/import/preview?tableId=${tableId}`, {
      cookie,
      "content-type": FORM,
    });
    stream.end(WIDE);
    await expect.poll(folders, SOON).toHaveLength(1);
    await leave(session, stream);
    await expect.poll(held, SOON).toEqual(NOTHING);
  });

  it.each(["/api/import/link", "/api/import/workbook/link"])(
    "gives all back to whoever left while a link was read: %s",
    async (address) => {
      let arrive: () => void = () => undefined;
      link.arrives = new Promise<void>((resolve) => (arrive = resolve));
      const session = await open();
      const stream = post(
        session,
        address === "/api/import/link"
          ? `${address}?tableId=${tableId}`
          : address,
        { cookie, "content-type": "application/json" },
      );
      stream.end(JSON.stringify({ url: "https://files.example.org/a.csv" }));
      await expect.poll(places, SOON).toBe(1);
      await expect.poll(folders, SOON).toHaveLength(1);
      await leave(session, stream);
      arrive();
      await expect.poll(held, SOON).toEqual(NOTHING);
    },
  );

  describe("a staged file read again", () => {
    let body = "";
    const path = () => `/api/import/again?tableId=${tableId}`;
    const headers = () => ({ cookie, "content-type": "application/json" });

    beforeAll(async () => {
      const first = post(
        await open(),
        `/api/import/preview?tableId=${tableId}`,
        { cookie, "content-type": FORM },
      );
      first.end(WIDE);
      const { importId } = JSON.parse((await answered(first)).body) as {
        importId: string;
      };
      body = JSON.stringify({ importId, noHeader: true });
    });

    it("gives its folder back to whoever left", async () => {
      const session = await open();
      const stream = post(session, path(), headers());
      stream.end(body);
      await expect.poll(folders, SOON).toHaveLength(1);
      await leave(session, stream);
      await expect.poll(held, SOON).toEqual(NOTHING);
    });

    it("gives its folder back while its answer is left unread", async () => {
      const stream = post(await open(true), path(), {
        ...headers(),
        "accept-encoding": "gzip",
      });
      stream.end(body);
      expect((await answered(stream, false)).status).toBe(200);
      await expect.poll(held, SOON).toEqual(NOTHING);
      expect(stream.closed).toBe(false);
    });
  });

  it("keeps an export's file for its reader, and no longer than they stay", async () => {
    const session = await open(true);
    const stream = session.request({
      ":path": `/api/export/${tableId}?format=csv`,
      cookie,
    });
    stream.on("error", () => undefined);
    expect((await answered(stream, false)).status).toBe(200);
    expect(await folders()).toHaveLength(1);
    stream.close(constants.NGHTTP2_CANCEL);
    await expect.poll(held, SOON).toEqual(NOTHING);
  });

  it("answers the file after them all", async () => {
    const stream = post(await open(), `/api/attachments?tableId=${tableId}`, {
      cookie,
      "content-type": FORM,
    });
    stream.end(`${HEAD}name\r\nAda\r\n--${BOUNDARY}--\r\n`);
    const { status, body } = await answered(stream);
    expect(status).toBe(200);
    expect(JSON.parse(body)).toMatchObject({ filename: "people.csv" });
  });
});
