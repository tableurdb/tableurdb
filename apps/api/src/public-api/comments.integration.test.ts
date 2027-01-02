/**
 * What is said of a record, through the public API (ADR 0264) with real
 * tokens on a migrated database: read by whom the record and its field are
 * shown to, written in the name of the token's account, told to the people
 * and to the programs a comment of the page is told to.
 */
import { randomBytes, randomUUID } from "node:crypto";
import cookie from "@fastify/cookie";
import { mentionMarkup } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { createApiToken } from "../auth/tokens.js";
import { followRow } from "../data/row-followers.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { registerMcp } from "../mcp/http.js";
import { notify } from "../notifications.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { registerRestApi } from "../rest-api.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  joinBase,
  makeTokenHolders,
  plainBrowsers,
} from "../trpc/caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

type Told = {
  id: string;
  replyTo: string | null;
  field: string | null;
  text: string;
  files: Array<{ key: string; filename: string; mime: string; size: number }>;
  author: string;
  authorId: string;
  resolvedTime: string | null;
  resolvedBy: string | null;
};

describe("what is said of a record, for a program", () => {
  let db: Database;
  let owner: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  const page = plainBrowsers(() => db)();
  const recorder = recordingBus();
  // Hugo is shown no diagnosis; Vera reads, and says nothing.
  const ids = { owner: "", carl: "", hugo: "", vera: "", sam: "" };
  const tokens = { owner: "", carl: "", hugo: "", vera: "", sam: "" };
  let carlReads = "";
  let tableId = "";
  let otherTable = "";
  let alba = "";
  let thread = "";

  const call = (
    token: string,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method,
      url: `/api/v1/tables/${path}`,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
  const of = (rowId: string) => `${tableId}/records/${rowId}/comments`;
  const said = async (who: keyof typeof tokens): Promise<Told[]> => {
    const answer = await call(tokens[who], "GET", of(alba));
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json<{ comments: Told[] }>().comments;
  };
  const say = async (who: keyof typeof tokens, body: unknown) => {
    const answer = await call(tokens[who], "POST", of(alba), body);
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json<{ id: string }>().id;
  };
  const refusal = async (answer: ReturnType<typeof call>) => {
    const got = await answer;
    return [got.statusCode, got.json<{ code?: string }>().code];
  };
  /** Who the bell tells of a comment, and as what. */
  const toldOf = async (commentId: string) =>
    (
      await db
        .selectFrom("notifications")
        .select(["userId", "kind"])
        .where("commentId", "=", commentId)
        .execute()
    )
      .map(({ userId, kind }) => [
        Object.entries(ids).find(([, id]) => id === userId)?.[0],
        kind,
      ])
      .sort();

  beforeAll(async () => {
    const created = await createTestDatabase("api_comments");
    db = created.db;
    owner = created.owner.pool;
    close = created.close;
    await makeTokenHolders(db, ids, tokens, suffix);
    await writeSettings(db, ids.owner, { mfaScope: "admins" });
    const baseId = (await insertBase(db, ids.owner, { name: "Hospital" })).id;
    const table = async (name: string) =>
      (
        await insertTable(db, ids.owner, {
          baseId,
          name,
          columns: [
            { name: "name", label: "Name", fieldType: "text" },
            { name: "diagnosis", label: "Diagnosis", fieldType: "text" },
          ],
        })
      ).id;
    tableId = await table("Patients");
    otherTable = await table("Beds");
    await joinBase(db, { baseId, userId: ids.carl, role: "editor" });
    await joinBase(db, { baseId, userId: ids.hugo, role: "editor" });
    await joinBase(db, { baseId, userId: ids.vera, role: "viewer" });
    await narrowOn(db, ids.owner, {
      tableId,
      userId: ids.hugo,
      rowFilter: null,
      columns: [
        { column: "name", access: "write" },
        { column: "diagnosis", access: "hide" },
      ],
    });
    carlReads = (
      await createApiToken(db, ids.carl, "reads", { readOnly: true })
    ).token;
    alba = (
      await page
        .call({ authorization: `Bearer ${tokens.owner}` })
        .rows.insert({ tableId, values: { name: "Alba", diagnosis: "flu" } })
    ).id;
    app = Fastify();
    await app.register(cookie);
    const programs = {
      db,
      bus: recorder.bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      notify: async (items: Parameters<typeof notify>[1]) => {
        await notify(
          {
            db,
            bus: recorder.bus,
            smtp: {},
            webOrigin: "https://grid.example.org",
            log: (error: unknown) => {
              throw error;
            },
          },
          items,
        );
      },
    };
    registerRestApi(app, programs);
    registerMcp(app, programs);
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  it("carries the files its account sent, and no other's", async () => {
    const kept = async (who: keyof typeof ids, filename: string) => {
      const key = `att${randomBytes(24).toString("base64url")}`;
      await db
        .insertInto("attachments")
        .values({
          key,
          tableId,
          filename,
          mime: "application/pdf",
          size: 9,
          createdBy: ids[who],
        })
        .execute();
      return key;
    };
    const key = await kept("carl", "report.pdf");
    // It may say nothing else.
    const id = await say("carl", { files: [key] });
    expect((await said("vera")).find((told) => told.id === id)).toMatchObject({
      text: "",
      files: [
        { key, filename: "report.pdf", mime: "application/pdf", size: 9 },
      ],
    });
    const foreign = await kept("owner", "other.pdf");
    expect(
      await refusal(
        call(tokens.carl, "POST", of(alba), { text: "x", files: [foreign] }),
      ),
    ).toEqual([400, "invalid_attachment"]);
    for (const nothing of [{}, { text: " " }, { files: [] }]) {
      expect(
        await refusal(call(tokens.carl, "POST", of(alba), nothing)),
      ).toEqual([400, "invalid_body"]);
    }
    await db.deleteFrom("comments").where("id", "=", id).execute();
  });

  it("is written in the name of the token's account, and read back by thread", async () => {
    thread = await say("carl", {
      text: `Really the flu, ${mentionMarkup("owner", ids.owner)}?`,
      field: "diagnosis",
    });
    const answer = await say("owner", {
      text: " Tested twice ",
      replyTo: thread,
    });
    await say("owner", { text: "Seen at noon" });
    const comments = await said("vera");
    expect(
      comments.map(({ text, field, replyTo, author }) => [
        text,
        field,
        replyTo,
        author,
      ]),
    ).toEqual([
      ["Really the flu, @owner?", "diagnosis", null, "carl"],
      ["Tested twice", "diagnosis", thread, "owner"],
      ["Seen at noon", null, null, "owner"],
    ]);
    expect(comments[0]).toMatchObject({
      id: thread,
      authorId: ids.carl,
      resolvedTime: null,
      resolvedBy: null,
    });
    expect(comments[1]?.id).toBe(answer);
    // The same as the page shows of the row, but for what is deleted.
    const mine = page.call({ authorization: `Bearer ${tokens.owner}` });
    const last = comments.at(-1)?.id ?? "";
    await mine.rows.deleteComment({ commentId: last });
    expect(await said("vera")).toHaveLength(2);
  });

  it("is said once under the key its request names, and told once", async () => {
    const send = (
      text: string,
      key = "note-7c1e",
      who: keyof typeof tokens = "carl",
      rowId = alba,
    ) =>
      call(
        tokens[who],
        "POST",
        of(rowId),
        { text },
        { "idempotency-key": key },
      );
    const text = `Chart signed, ${mentionMarkup("owner", ids.owner)}`;
    const [first, second] = await Promise.all([send(text), send(text)]);
    const again = await send(text);
    for (const answer of [first, second, again]) {
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.json()).toEqual(first.json());
    }
    const replayed = (answer: typeof first) =>
      answer.headers["idempotency-replayed"];
    expect([first, second].map(replayed).sort()).toEqual(["true", undefined]);
    expect(replayed(again)).toBe("true");
    const { id } = first.json<{ id: string }>();
    const signed = (await said("vera")).filter((told) =>
      told.text.startsWith("Chart signed"),
    );
    expect(signed.map((told) => told.id)).toEqual([id]);
    expect(await toldOf(id)).toEqual([["owner", "mention"]]);
    // Under one key, other words or another record are refused.
    const reused = [422, "idempotency_key_reused"];
    expect(await refusal(send("Something else"))).toEqual(reused);
    expect(
      await refusal(send(text, undefined, undefined, randomUUID())),
    ).toEqual(reused);
    expect(await refusal(send(text, "k".repeat(256)))).toEqual([
      400,
      "invalid_idempotency_key",
    ]);
    // The key is its account's: another's says what it has to say.
    const theirs = await send("Noted", undefined, "owner");
    expect(theirs.statusCode, theirs.body).toBe(200);
    const made = [id, theirs.json<{ id: string }>().id];
    await db.deleteFrom("comments").where("id", "in", made).execute();
  });

  it("is told to the people it concerns, and to the pages open on the table", async () => {
    await followRow(db, {
      tableId,
      rowId: alba,
      userId: ids.vera,
      follow: true,
    });
    recorder.published.length = 0;
    const id = await say("carl", {
      text: `${mentionMarkup("hugo", ids.hugo)} have a look`,
      replyTo: thread,
    });
    // Hugo is not shown the field it is about.
    expect(await toldOf(id)).toEqual([
      ["owner", "reply"],
      ["vera", "reply"],
    ]);
    expect(recorder.published.length).toBeGreaterThan(0);
    expect(await toldOf(thread)).toEqual([["owner", "mention"]]);
  });

  it("says to webhooks and automations that a program wrote it", async () => {
    await say("carl", { text: "From the ticket" });
    const { rows } = await owner.query<{ source: string; event: string }>(
      `select payload->'event'->>'source' as source,
              payload->'event'->>'event' as event
         from graphile_worker._private_jobs
        where payload->'event'->'comment' is not null
        order by id desc limit 1`,
    );
    expect(rows).toEqual([{ source: "api", event: "comment" }]);
  });

  it("is kept from whoever is not shown its field", async () => {
    expect((await said("hugo")).every(({ field }) => field === null)).toBe(
      true,
    );
    for (const body of [
      { text: "And this?", field: "diagnosis" },
      { text: "And this?", replyTo: thread },
    ]) {
      expect(await refusal(call(tokens.hugo, "POST", of(alba), body))).toEqual([
        400,
        "unknown_column",
      ]);
    }
    const resolve = `${tableId}/comments/${thread}/resolve`;
    expect(await refusal(call(tokens.hugo, "POST", resolve, {}))).toEqual([
      400,
      "unknown_column",
    ]);
  });

  it("is closed and opened again, by its first comment alone", async () => {
    const resolve = (commentId: string, inTable = tableId) =>
      `${inTable}/comments/${commentId}/resolve`;
    const done = await call(tokens.owner, "POST", resolve(thread));
    expect(done.json()).toEqual({ id: thread, resolved: true });
    expect((await said("vera"))[0]).toMatchObject({ resolvedBy: "owner" });
    const reply = (await said("vera"))[1]?.id ?? "";
    expect(await refusal(call(tokens.owner, "POST", resolve(reply)))).toEqual([
      400,
      "invalid_comment",
    ]);
    // Named with another table, it is no comment of it.
    expect(
      await refusal(call(tokens.owner, "POST", resolve(thread, otherTable))),
    ).toEqual([404, "not_found"]);
    expect(
      await refusal(call(tokens.owner, "POST", resolve(randomUUID()))),
    ).toEqual([404, "not_found"]);
    await call(tokens.owner, "POST", resolve(thread), { resolved: false });
    expect((await said("vera"))[0]).toMatchObject({ resolvedTime: null });
  });

  it("is refused to who may not say it, and in a shape it does not take", async () => {
    for (const token of [tokens.vera, carlReads]) {
      expect(
        await refusal(call(token, "POST", of(alba), { text: "Mine" })),
      ).toEqual([403, "access_denied"]);
    }
    for (const method of ["GET", "POST"] as const) {
      expect(
        await refusal(
          call(
            tokens.sam,
            method,
            of(alba),
            method === "POST" ? { text: "Mine" } : undefined,
          ),
        ),
      ).toEqual([404, "not_found"]);
    }
    for (const body of [
      {},
      { text: "  " },
      { text: "a".repeat(4_001) },
      { text: "Mine", body: "Mine" },
      { text: "Mine", replyTo: thread, field: "name" },
    ]) {
      expect(await refusal(call(tokens.carl, "POST", of(alba), body))).toEqual([
        400,
        "invalid_body",
      ]);
    }
    // A row that is not there, or no longer.
    expect(
      (await call(tokens.carl, "POST", of(randomUUID()), { text: "Mine" }))
        .statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await call(tokens.carl, "GET", of(randomUUID()))).statusCode,
    ).toBeGreaterThanOrEqual(400);
  });

  it("is read and written by an assistant's tools, as its token allows", async () => {
    const tool = async (
      token: string,
      name: string,
      args: Record<string, unknown>,
    ) => {
      const answer = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        payload: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        },
      });
      return answer.json<{
        result?: { isError?: boolean; structuredContent?: unknown };
        error?: unknown;
      }>();
    };
    const row = { tableId, recordId: alba };
    const made = await tool(tokens.carl, "add_comment", {
      ...row,
      text: "By the assistant",
    });
    const { id } = made.result?.structuredContent as { id: string };
    const listed = await tool(carlReads, "list_comments", row);
    const { comments } = listed.result?.structuredContent as {
      comments: Told[];
    };
    expect(comments.at(-1)).toMatchObject({ id, text: "By the assistant" });
    const closed = await tool(tokens.carl, "resolve_comment", {
      tableId,
      commentId: id,
    });
    expect(closed.result?.structuredContent).toEqual({ id, resolved: true });
    // A token that reads is not offered the tools that write.
    const refused = await tool(carlReads, "add_comment", {
      ...row,
      text: "By the assistant",
    });
    expect(refused.result?.isError ?? refused.error !== undefined).toBe(true);
  });
});
