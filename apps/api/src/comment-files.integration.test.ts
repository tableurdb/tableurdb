/**
 * The files a comment carries (ADR 0272), through the router and the routes of
 * files on a migrated database: sent by whoever may comment, read by whoever
 * reads the comment and by nobody else, let go when it is deleted.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerAttachmentRoutes } from "./attachments.js";
import { keyRing } from "./auth/key-ring.js";
import { createApiToken } from "./auth/tokens.js";
import { loadEngine } from "./data/engine.js";
import { narrowOn } from "./data/rules.test-helpers.js";
import { createShare } from "./data/sharing.js";
import { removeTable } from "./data/tables.js";
import { createView } from "./data/views.js";
import type { Env } from "./env.js";
import { DiskStore } from "./files/index.js";
import { baseStorage, releaseFilesOf } from "./files/release.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "./test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
} from "./trpc/caller.test-helpers.js";
import { uploadSlots } from "./upload-slots.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

/** A picture of one pixel. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

describe("the files a comment carries", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let files: DiskStore;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const recorder = recordingBus();
  const browser = browserFactory({
    db: () => db,
    env,
    hub,
    bus: () => recorder.bus,
  });
  const people = {
    owner: browser(),
    commenter: browser(),
    editor: browser(),
    viewer: browser(),
    stranger: browser(),
  };
  type Who = keyof typeof people;
  const tokens = {} as Record<Who, string>;
  const ids = {} as Record<Who, string>;
  let baseId = "";
  let tableId = "";
  let mine = "";
  let other = "";

  const say = async (
    who: Who,
    input: {
      rowId?: string;
      body?: string;
      files?: string[];
      field?: string;
    },
  ) =>
    (
      await people[who]
        .call()
        .rows.addComment({ tableId, rowId: mine, body: "Look", ...input })
    ).id;
  const said = async (who: Who, rowId = mine) =>
    (await people[who].call().rows.comments({ tableId, rowId })).comments;

  /** Sends a file for a comment, and gives its key, or why it was refused. */
  async function send(
    who: Who,
    { name = "screen.png", bytes = PNG, query = "&for=comment" } = {},
  ): Promise<string> {
    const response = await app.inject({
      method: "POST",
      url: `/api/attachments?tableId=${tableId}${query}`,
      headers: {
        authorization: `Bearer ${tokens[who]}`,
        "content-type": "multipart/form-data; boundary=b",
      },
      payload: Buffer.concat([
        Buffer.from(
          `--b\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n\r\n`,
        ),
        bytes,
        Buffer.from("\r\n--b--\r\n"),
      ]),
    });
    return response.statusCode === 200
      ? response.json<{ key: string }>().key
      : String(response.statusCode);
  }

  const reads = async (who: Who, key: string, thumb = false) =>
    (
      await app.inject({
        url: `/api/attachments/${key}${thumb ? "/thumb" : ""}`,
        headers: { authorization: `Bearer ${tokens[who]}` },
      })
    ).statusCode;

  const heldNow = async (key: string) =>
    (
      await db
        .selectFrom("attachments")
        .select("releasedAt")
        .where("key", "=", key)
        .executeTakeFirst()
    )?.releasedAt === null;
  /** Past the grace of a file just sent, then looked at. */
  const release = async (...keys: string[]) => {
    for (const key of keys) {
      await sql`update attachments set created_at = now() - interval '2 days' where key = ${key}`.execute(
        db,
      );
    }
    await releaseFilesOf(db, tableId);
  };

  beforeAll(async () => {
    const created = await createTestDatabase("comment_files");
    db = created.db;
    close = created.close;
    files = new DiskStore(
      await mkdtemp(join(tmpdir(), "tableurdb-comment-files-")),
    );
    const account = (who: string) => ({
      email: `${who}-${suffix}@example.org`,
      displayName: who,
      password: PASSWORD,
    });
    await people.owner.signUpFirst(account("owner"));
    await enrollTotp(people.owner);
    const { catalog, rows } = people.owner.call();
    baseId = (await catalog.createBase({ name: "Lab" })).id;
    tableId = (
      await catalog.createTable({
        baseId,
        name: "Samples",
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          { name: "price", label: "Price", fieldType: "text" },
          { name: "scan", label: "Scan", fieldType: "attachment" },
        ],
      })
    ).id;
    mine = (await rows.insert({ tableId, values: { ref: "mine" } })).id;
    other = (await rows.insert({ tableId, values: { ref: "other" } })).id;
    for (const who of ["commenter", "editor", "viewer", "stranger"] as const) {
      const userId = await signUpProved(people[who], db, account(who));
      if (who !== "stranger") {
        await joinBase(db, { baseId, userId, role: who });
      }
    }
    for (const who of Object.keys(people) as Who[]) {
      ids[who] = (
        await db
          .selectFrom("users")
          .select("id")
          .where("email", "=", account(who).email)
          .executeTakeFirstOrThrow()
      ).id;
      tokens[who] = (
        await createApiToken(db, ids[who], "files", { days: 1 })
      ).token;
    }
    app = Fastify();
    await app.register(cookie);
    await registerAttachmentRoutes(app, {
      db,
      files,
      encryptionKey: keyRing(randomBytes(32)),
      uploads: uploadSlots(2),
    });
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  it("takes one from whoever may comment, who may write no row", async () => {
    expect(await send("commenter", { query: "" })).toBe("403");
    expect(await send("viewer")).toBe("403");
    expect(await send("stranger")).toBe("403");
    // It is of no field: a request that names one does not know what it asks.
    expect(await send("commenter", { query: "&for=comment&field=scan" })).toBe(
      "400",
    );
    const key = await send("commenter");
    await say("commenter", { files: [key] });
    const last = (await said("viewer")).at(-1);
    expect(last).toMatchObject({ body: "Look" });
    expect(last?.files).toEqual([
      {
        key,
        filename: "screen.png",
        mime: "image/png",
        size: PNG.length,
        width: 1,
        height: 1,
        thumb: true,
      },
    ]);
    expect(await reads("viewer", key)).toBe(200);
    expect(await reads("viewer", key, true)).toBe(200);
    expect(await reads("stranger", key)).toBe(404);
  });

  it("lets a comment say nothing but the file it carries, and never nothing at all", async () => {
    const key = await send("commenter");
    await say("commenter", { body: " ", files: [key] });
    expect((await said("owner")).at(-1)).toMatchObject({
      body: "",
      files: [{ key }],
    });
    for (const none of [undefined, []]) {
      expect(
        await errorCode(say("commenter", { body: " ", files: none })),
      ).toBe("BAD_REQUEST");
    }
  });

  it("carries no file its author did not send to this table", async () => {
    const key = await send("owner");
    // Not said by anyone yet: its sender alone knows it.
    expect(await reads("owner", key)).toBe(404);
    for (const strange of [key, `att${"0".repeat(32)}`]) {
      expect(await errorCode(say("commenter", { files: [strange] }))).toBe(
        "invalid_attachment",
      );
    }
    // One of a form's visitor belongs to its answer.
    const own = await send("commenter");
    const { engine } = await loadEngine(db, tableId, () => true);
    const view = await createView(db, engine, ids.owner, {
      tableId,
      name: "Form",
      viewType: "form",
      ownerId: null,
    });
    const share = await createShare(db, {
      viewId: view.id,
      createdBy: ids.owner,
      allowCopy: false,
    });
    await db
      .updateTable("attachments")
      .set({ stagedShareId: share.id, stagedUntil: new Date() })
      .where("key", "=", own)
      .execute();
    expect(await errorCode(say("commenter", { files: [own] }))).toBe(
      "invalid_attachment",
    );
  });

  it("is read on the row and the field the comment is about, by who is shown them", async () => {
    const onRow = await send("owner");
    const onPrice = await send("owner");
    const onOther = await send("owner");
    await say("owner", { files: [onRow] });
    await say("owner", { files: [onPrice], field: "price" });
    await say("owner", { files: [onOther], rowId: other });
    for (const key of [onRow, onPrice, onOther]) {
      expect(await reads("viewer", key)).toBe(200);
    }
    await narrowOn(db, ids.owner, {
      tableId,
      userId: ids.viewer,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "ref", op: "is", value: "mine" }],
      },
      columns: [{ column: "price", access: "hide" }],
    });
    expect(await reads("viewer", onRow)).toBe(200);
    expect(await reads("viewer", onPrice)).toBe(404);
    expect(await reads("viewer", onOther)).toBe(404);
    expect(
      (await said("viewer")).flatMap((comment) =>
        comment.files.map((file) => file.key),
      ),
    ).not.toContain(onPrice);
    expect(await reads("owner", onPrice)).toBe(200);
  });

  it("opens to no key put in a cell, once the field it was said of is hidden", async () => {
    const key = await send("owner");
    await say("owner", { files: [key], field: "price" });
    expect(await reads("editor", key)).toBe(200);
    const put = () =>
      people.editor.call().rows.updateMany({
        tableId,
        updates: [{ rowId: other, values: { scan: [key] } }],
      });
    await narrowOn(db, ids.owner, {
      tableId,
      userId: ids.editor,
      rowFilter: null,
      columns: [
        { column: "price", access: "hide" },
        { column: "scan", access: "write" },
      ],
    });
    expect(await reads("editor", key)).toBe(404);
    expect(await errorCode(put())).toBe("invalid_attachment");
    expect(await reads("editor", key)).toBe(404);
    // A file they sent themselves goes in the cell as before.
    const own = await send("editor", { query: "" });
    await people.editor.call().rows.updateMany({
      tableId,
      updates: [{ rowId: other, values: { scan: [own] } }],
    });
    expect(await reads("editor", own)).toBe(200);
  });

  it("changes what a comment carries, by its author: what it had, and what they send", async () => {
    const first = await send("commenter");
    const second = await send("commenter");
    const foreign = await send("owner");
    const commentId = await say("commenter", { files: [first] });
    const { rows } = people.commenter.call();
    expect(
      await errorCode(
        rows.updateComment({ commentId, body: "Two", files: [foreign] }),
      ),
    ).toBe("invalid_attachment");
    await rows.updateComment({
      commentId,
      body: "Two",
      files: [first, second],
    });
    const now = async () =>
      (await said("commenter"))
        .find((comment) => comment.id === commentId)
        ?.files.map((file) => file.key);
    expect(await now()).toEqual([first, second]);
    // Its words alone change: its files stay.
    await rows.updateComment({ commentId, body: "Again" });
    expect(await now()).toEqual([first, second]);
    // One that came back from a copy was sent by whoever brought it back.
    await db
      .updateTable("attachments")
      .set({ createdBy: ids.owner })
      .where("key", "=", first)
      .execute();
    await rows.updateComment({ commentId, body: "", files: [first] });
    expect(await now()).toEqual([first]);
    await release(first, second);
    expect(await heldNow(first)).toBe(true);
    expect(await heldNow(second)).toBe(false);
    expect(await reads("commenter", second)).toBe(404);
  });

  it("holds the file while the comment is there, and lets it go once deleted", async () => {
    const key = await send("commenter");
    const forgotten = await send("commenter");
    const commentId = await say("commenter", { files: [key] });
    await release(key, forgotten);
    expect(await heldNow(key)).toBe(true);
    // Sent, and never said.
    expect(await heldNow(forgotten)).toBe(false);
    const before = await baseStorage(db, baseId);
    await people.commenter.call().rows.deleteComment({ commentId });
    expect(
      (await said("owner")).find((comment) => comment.id === commentId),
    ).toMatchObject({ deleted: true, files: [] });
    expect(await reads("owner", key)).toBe(404);
    await release(key);
    expect(await heldNow(key)).toBe(false);
    expect(await baseStorage(db, baseId)).toBe(before - PNG.length);
  });

  it("is out of reach while its row is in the trash, and goes with its table", async () => {
    const { rows } = people.owner.call();
    const row = (await rows.insert({ tableId, values: { ref: "gone" } })).id;
    const key = await send("owner");
    await say("owner", { rowId: row, files: [key] });
    expect(await reads("owner", key)).toBe(200);
    await rows.deleteMany({ tableId, rowIds: [row] });
    expect(await reads("owner", key)).toBe(404);
    // Let go as the files of its cells are, and held again with the row.
    await release(key);
    expect(await heldNow(key)).toBe(false);
    await rows.restore({ tableId, rowIds: [row] });
    await release(key);
    expect(await heldNow(key)).toBe(true);
    expect(await reads("owner", key)).toBe(200);
    await rows.deleteMany({ tableId, rowIds: [row] });

    const whole = await send("owner");
    const { thumbKey } = await db
      .selectFrom("attachments")
      .select("thumbKey")
      .where("key", "=", whole)
      .executeTakeFirstOrThrow();
    await say("owner", { files: [whole] });
    expect(await files.open(whole)).toBeTruthy();
    await removeTable(db, files, ids.owner, tableId, () => undefined);
    for (const stored of [whole, thumbKey ?? "", key]) {
      expect(await files.open(stored)).toBeFalsy();
    }
  });
});
