/**
 * Rows dragged to another place in their table, through the real router
 * on a migrated database: they go beside the row given, in the order they
 * had; a sealed row stays where it is; a row restored where another was
 * put meanwhile takes a place of its own; and no one moves a row they may
 * not write, nor one their rule keeps from them.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

describe("rows moved", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const owner = browser();
  const editor = browser();
  const narrowed = browser();
  const viewer = browser();
  const stranger = browser();
  let baseId = "";
  let serial = 0;

  const account = (who: string) => ({
    email: `${who}-${suffix}@example.org`,
    displayName: who,
    password: PASSWORD,
  });

  /** A table of its own, its rows in this order: their ids by ref. */
  async function table(refs: readonly string[]) {
    serial += 1;
    const { id: tableId } = await owner.call().catalog.createTable({
      baseId,
      name: `Steps ${String(serial)}`,
      columns: [{ name: "ref", label: "Ref", fieldType: "text" }],
    });
    const ids: Record<string, string> = {};
    for (const ref of refs) {
      ids[ref] = (
        await owner.call().rows.insert({ tableId, values: { ref } })
      ).id;
    }
    const id = (ref: string) => ids[ref] ?? "";
    const order = async () =>
      (await owner.call().rows.read({ tableId, limit: 100 })).rows.map(
        (row) => row.ref,
      );
    return { tableId, id, order };
  }

  beforeAll(async () => {
    const created = await createTestDatabase("rows_move_router");
    db = created.db;
    close = created.close;
    await owner.signUpFirst(account("owner"));
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Plans" })).id;
    for (const [page, who, role] of [
      [editor, "editor", "editor"],
      [narrowed, "narrowed", "editor"],
      [viewer, "viewer", "viewer"],
    ] as const) {
      const userId = await signUpProved(page, db, account(who));
      await joinBase(db, { baseId, userId, role });
    }
    await signUpProved(stranger, db, account("stranger"));
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("puts rows beside the one given, in the order they had among themselves", async () => {
    const { tableId, id, order } = await table(["A", "B", "C", "D"]);
    const moved = await editor.call().rows.move({
      tableId,
      rowIds: [id("D"), id("C")],
      place: { before: id("B") },
    });
    expect(new Set(moved.ids)).toEqual(new Set([id("C"), id("D")]));
    expect(await order()).toEqual(["A", "C", "D", "B"]);
    await editor
      .call()
      .rows.move({ tableId, rowIds: [id("A")], place: { after: id("B") } });
    expect(await order()).toEqual(["C", "D", "B", "A"]);
  });

  it("leaves a sealed row where it is, and moves the others beside it", async () => {
    const { tableId, id, order } = await table(["A", "B", "C"]);
    const rowId = id("B");
    await owner.call().rows.setStatus({ tableId, rowId, status: "submitted" });
    await owner.call().rows.setStatus({ tableId, rowId, status: "locked" });
    expect(
      await errorCode(
        editor
          .call()
          .rows.move({ tableId, rowIds: [rowId], place: { after: id("C") } }),
      ),
    ).toBe("row_locked");
    expect(
      await errorCode(
        editor.call().rows.move({
          tableId,
          rowIds: [id("A"), rowId],
          place: { after: id("C") },
        }),
      ),
    ).toBe("row_locked");
    expect(await order()).toEqual(["A", "B", "C"]);
    await editor
      .call()
      .rows.move({ tableId, rowIds: [id("C")], place: { before: rowId } });
    expect(await order()).toEqual(["A", "C", "B"]);
  });

  it("restores a row at its place, or just after the row put there meanwhile", async () => {
    const { tableId, id, order } = await table(["A", "B", "C"]);
    const call = editor.call();
    const beside = async (ref: string, place: { after: string }) =>
      (await call.rows.insert({ tableId, values: { ref }, place })).id;
    await call.rows.deleteMany({ tableId, rowIds: [id("B")] });
    await call.rows.restore({ tableId, rowIds: [id("B")] });
    expect(await order()).toEqual(["A", "B", "C"]);

    await call.rows.deleteMany({ tableId, rowIds: [id("B")] });
    const x = await beside("X", { after: id("A") });
    await call.rows.restore({ tableId, rowIds: [id("B")] });
    expect(await order()).toEqual(["A", "X", "B", "C"]);
    // Each has a place of its own: there is room between any two.
    await beside("N", { after: x });
    expect(await order()).toEqual(["A", "X", "N", "B", "C"]);
    await call.rows.move({
      tableId,
      rowIds: [id("A")],
      place: { before: id("B") },
    });
    expect(await order()).toEqual(["X", "N", "A", "B", "C"]);
  });

  it("restores the last row after the one put at its place", async () => {
    const { tableId, id, order } = await table(["A", "B", "C"]);
    const call = editor.call();
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const places = async () =>
      (
        await sql<{ place: string }>`
          select tableurdb_position::text as place from ${sql.table(physicalName)}
        `.execute(db)
      ).rows.map((row) => row.place);
    await call.rows.deleteMany({ tableId, rowIds: [id("B")] });
    await call.rows.insert({
      tableId,
      values: { ref: "X" },
      place: { after: id("A") },
    });
    await call.rows.deleteMany({ tableId, rowIds: [id("C")] });
    await call.rows.restore({ tableId, rowIds: [id("B"), id("C")] });
    expect(await order()).toEqual(["A", "X", "B", "C"]);
    expect(new Set(await places()).size).toBe(4);
  });

  it("moves nothing for who may not write the table, nor a row beside itself or not there", async () => {
    const { tableId, id, order } = await table(["A", "B", "C"]);
    const asked = { tableId, rowIds: [id("C")], place: { before: id("A") } };
    expect(await errorCode(viewer.call().rows.move(asked))).toBe(
      "access_denied",
    );
    expect(await errorCode(stranger.call().rows.move(asked))).toBe(
      "access_denied",
    );
    expect(
      await errorCode(
        editor
          .call()
          .rows.move({ tableId, rowIds: [id("A")], place: { after: id("A") } }),
      ),
    ).toBe("invalid_place");
    expect(
      await errorCode(
        editor.call().rows.move({
          tableId,
          rowIds: ["00000000-0000-4000-8000-000000000004"],
          place: { after: id("A") },
        }),
      ),
    ).toBe("no_row");
    expect(await order()).toEqual(["A", "B", "C"]);
  });

  it("takes a move back, but for a row someone else has moved since, or that is gone", async () => {
    const { tableId, id, order } = await table(["A", "B", "C", "D", "E"]);
    const call = editor.call();
    const [a, b, c, e] = [id("A"), id("B"), id("C"), id("E")];
    const rowIds = [a, b, c];
    const moved = await call.rows.move({
      tableId,
      rowIds,
      place: { after: e },
    });
    expect(moved.kept).toEqual([]);
    const back = (place = moved.former) =>
      call.rows.move({ tableId, rowIds, place, since: moved.change });
    await owner
      .call()
      .rows.move({ tableId, rowIds: [b], place: { before: e } });
    await owner.call().rows.deleteMany({ tableId, rowIds: [c] });
    expect(await order()).toEqual(["D", "B", "E", "A"]);
    expect(await back()).toMatchObject({ ids: [a], kept: [b] });
    expect(await order()).toEqual(["A", "D", "B", "E"]);
    // Made again, it leaves that row where it is too.
    expect(await back({ after: e })).toMatchObject({ ids: [a], kept: [b] });
    expect(await order()).toEqual(["D", "B", "E", "A"]);
    await owner
      .call()
      .rows.move({ tableId, rowIds: [a], place: { before: e } });
    const stays = await back();
    expect(stays).toMatchObject({ ids: [], former: moved.former });
    expect(new Set(stays.kept)).toEqual(new Set([a, b]));
    expect(await order()).toEqual(["D", "B", "A", "E"]);
  });

  it("takes back one's own moves one after the other, each beside another number", async () => {
    const { tableId, id, order } = await table(["A", "B", "C"]);
    const rowIds = [id("A")];
    const move = (place: { after: string } | { before: string }) =>
      editor.call().rows.move({ tableId, rowIds, place });
    // Moved by someone else before, and written in since: neither is a move
    // of theirs since.
    await owner
      .call()
      .rows.move({ tableId, rowIds, place: { after: id("B") } });
    const last = await move({ after: id("C") });
    const up = await move({ before: id("C") });
    await owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId: id("A"), values: { ref: "A2" } }],
    });
    expect(await order()).toEqual(["B", "A2", "C"]);
    for (const [{ former: place, change: since }, now] of [
      [up, ["B", "C", "A2"]],
      [last, ["B", "A2", "C"]],
    ] as const) {
      expect(
        await editor.call().rows.move({ tableId, rowIds, place, since }),
      ).toMatchObject({ ids: rowIds, kept: [] });
      expect(await order()).toEqual(now);
    }
  });

  it("moves no row a rule keeps from the writer, nor beside one", async () => {
    const { tableId, id, order } = await table(["A", "B", "C"]);
    const userId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", account("narrowed").email)
        .executeTakeFirstOrThrow()
    ).id;
    await owner.call().catalog.splitBaseRole({ baseId, userId });
    await owner.call().catalog.setTableAcl({
      tableId,
      userId,
      rowFilter: {
        conjunction: "or",
        conditions: [
          { column: "ref", op: "is", value: "A" },
          { column: "ref", op: "is", value: "B" },
        ],
      },
      columns: [],
    });
    expect(
      await errorCode(
        narrowed.call().rows.move({
          tableId,
          rowIds: [id("C")],
          place: { before: id("A") },
        }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        narrowed
          .call()
          .rows.move({ tableId, rowIds: [id("A")], place: { after: id("C") } }),
      ),
    ).toBe("access_denied");
    expect(await order()).toEqual(["A", "B", "C"]);
    // Within the rule, the rows move.
    await narrowed
      .call()
      .rows.move({ tableId, rowIds: [id("A")], place: { after: id("B") } });
    expect(await order()).toEqual(["B", "A", "C"]);
    // A move taken back passes over a row that has left their reach.
    const both = [id("A"), id("C")];
    const { change: since } = await owner
      .call()
      .rows.move({ tableId, rowIds: both, place: { before: id("B") } });
    expect(await order()).toEqual(["A", "C", "B"]);
    const back = (rowIds: string[]) =>
      narrowed.call().rows.move({
        tableId,
        rowIds,
        place: { after: id("B") },
        since,
      });
    expect(await back([id("C")])).toMatchObject({ ids: [], kept: [] });
    expect(await back(both)).toMatchObject({ ids: [id("A")], kept: [] });
    expect(await order()).toEqual(["C", "B", "A"]);
  });
});
