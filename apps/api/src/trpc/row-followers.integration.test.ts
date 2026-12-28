/**
 * Following what is said of a row (ADR 0257), through the real router on a
 * migrated database: whoever follows is told of each comment on it that they
 * may read, once, and of nothing a rule keeps from them.
 */
import { randomBytes } from "node:crypto";
import { mentionMarkup } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { narrowOn } from "../data/rules.test-helpers.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  errorCode,
  joinBase,
  makeTokenHolders,
  plainBrowsers,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

describe("following what is said of a row", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const page = plainBrowsers(() => db)();
  // Vera reads; Hugo is shown no salary, and Alba's row alone; Zoe is nobody.
  const ids = { owner: "", carl: "", vera: "", hugo: "", zoe: "" };
  const tokens = { owner: "", carl: "", vera: "", hugo: "", zoe: "" };
  let tableId = "";
  let alba = "";
  let boris = "";

  type Who = keyof typeof tokens;
  const as = (who: Who) =>
    page.call({ authorization: `Bearer ${tokens[who]}` });
  const follow = (who: Who, rowId: string, wanted = true) =>
    as(who).rows.followRow({ tableId, rowId, follow: wanted });
  const follows = async (who: Who, rowId = alba) =>
    (await as(who).rows.comments({ tableId, rowId })).following;
  const say = async (
    who: Who,
    body: string,
    more: { rowId?: string; field?: string; parentId?: string } = {},
  ) =>
    (await as(who).rows.addComment({ tableId, rowId: alba, body, ...more })).id;
  const told = async (who: Who, commentId: string) =>
    (
      await db
        .selectFrom("notifications")
        .select(["kind", sql<string | null>`data->>'thread'`.as("thread")])
        .where("userId", "=", ids[who])
        .where("commentId", "=", commentId)
        .execute()
    ).map((notice) => [notice.kind, notice.thread]);

  beforeAll(async () => {
    const created = await createTestDatabase("row_followers");
    db = created.db;
    close = created.close;
    await makeTokenHolders(db, ids, tokens, suffix);
    await writeSettings(db, ids.owner, { mfaScope: "admins" });
    const baseId = (await insertBase(db, ids.owner, { name: "Staff" })).id;
    tableId = (
      await insertTable(db, ids.owner, {
        baseId,
        name: "People",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "salary", label: "Salary", fieldType: "text" },
        ],
      })
    ).id;
    await joinBase(db, { baseId, userId: ids.carl, role: "commenter" });
    await joinBase(db, { baseId, userId: ids.vera, role: "viewer" });
    await joinBase(db, { baseId, userId: ids.hugo, role: "commenter" });
    await narrowOn(db, ids.owner, {
      tableId,
      userId: ids.hugo,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "name", op: "is", value: "Alba" }],
      },
      columns: [
        { column: "name", access: "read" },
        { column: "salary", access: "hide" },
      ],
    });
    const insert = async (name: string) =>
      (await as("owner").rows.insert({ tableId, values: { name } })).id;
    alba = await insert("Alba");
    boris = await insert("Boris");
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("tells whoever reads the row of each comment, until they stop", async () => {
    expect(await follows("vera")).toBe(false);
    expect(await told("vera", await say("carl", "Before"))).toEqual([]);
    await follow("vera", alba);
    await follow("vera", alba);
    expect(await follows("vera")).toBe(true);
    // Theirs alone, and of that row alone.
    expect(await follows("carl")).toBe(false);
    expect(await follows("vera", boris)).toBe(false);
    const first = await say("carl", "Is she back?");
    expect(await told("vera", first)).toEqual([["reply", "followed"]]);
    const answer = await say("owner", "Tomorrow", { parentId: first });
    expect(await told("vera", answer)).toEqual([["reply", "followed"]]);
    expect(
      await told("vera", await say("carl", "Another", { rowId: boris })),
    ).toEqual([]);
    await follow("vera", alba, false);
    expect(await follows("vera")).toBe(false);
    expect(await told("vera", await say("carl", "After"))).toEqual([]);
  });

  it("tells each once: by their name, then as one of the thread, then as following", async () => {
    await follow("carl", alba);
    await follow("vera", alba);
    // Nobody is told of their own comment.
    const own = await say("carl", "Mine");
    expect(await told("carl", own)).toEqual([]);
    const answer = await say("owner", "Heard", { parentId: own });
    expect(await told("carl", answer)).toEqual([["reply", null]]);
    const named = await say("owner", `${mentionMarkup("vera", ids.vera)} see`);
    expect(await told("vera", named)).toEqual([["mention", null]]);
    await follow("carl", alba, false);
    await follow("vera", alba, false);
  });

  it("tells nothing of a field, or a row, kept from who follows", async () => {
    await follow("hugo", alba);
    const pay = await say("owner", "Raise it?", { field: "salary" });
    expect(await told("hugo", pay)).toEqual([]);
    expect(await told("hugo", await say("owner", "Welcome"))).toEqual([
      ["reply", "followed"],
    ]);
    // Followed while it was theirs to read, out of their rule since.
    await as("owner").rows.updateMany({
      tableId,
      updates: [{ rowId: alba, values: { name: "Alma" } }],
    });
    expect(await told("hugo", await say("owner", "Renamed"))).toEqual([]);
    // They may still stop.
    await follow("hugo", alba, false);
    await as("owner").rows.updateMany({
      tableId,
      updates: [{ rowId: alba, values: { name: "Alba" } }],
    });
    expect(await follows("hugo")).toBe(false);
  });

  it("refuses a row kept from them, one that is not, and a stranger", async () => {
    // Kept from them or not there, a row is refused in the same words.
    const nowhere = "00000000-0000-7000-8000-000000000000";
    expect(await errorCode(follow("hugo", boris))).toBe("access_denied");
    expect(await errorCode(follow("hugo", nowhere))).toBe("access_denied");
    expect(await errorCode(follow("vera", nowhere))).toBe("no_row");
    expect(await errorCode(follow("zoe", alba))).not.toBe("ok");
    expect(
      await db.selectFrom("rowFollowers").selectAll().execute(),
    ).toHaveLength(0);
  });

  it("refuses one more than are told", async () => {
    await sql`
      with made as (
        insert into users (email, display_name)
        select 'follower-' || n || '-${sql.raw(suffix)}@example.org', 'Follower ' || n
          from generate_series(1, 100) as n
        returning id
      )
      insert into row_followers (table_id, row_id, user_id)
      select ${tableId}, ${boris}, id from made
    `.execute(db);
    expect(await errorCode(follow("vera", boris))).toBe("too_many_followers");
    expect(await follows("vera", boris)).toBe(false);
  });
});
