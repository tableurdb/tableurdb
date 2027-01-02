/**
 * Rows one added, or put back, taken back again: those that someone else has
 * worked on since stay, and are said to. On a migrated database.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { withAudit } from "../data/audit-context.js";
import { setMemberRole } from "../data/members.js";
import { addRelation } from "../data/relations.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { readByIds } from "../data/rows.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  createRows,
  deleteRows,
  findLiveTable,
  loadRowScope,
  replaceLinks,
  restoreRows,
  takeBackRows,
  updateRows,
  type WriteMeta,
} from "./rows.js";

const suffix = randomBytes(6).toString("hex");
const WEB: WriteMeta = { source: "web" };

describe("rows taken back by who added them", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let ada = "";
  let ben = "";
  let tasks = "";
  let plans = "";
  const recorder = recordingBus();
  const deps = () => ({ db, bus: recorder.bus, log: () => undefined });

  const scopeOf = async (userId: string, tableId = tasks) => {
    const table = await findLiveTable(db, tableId);
    if (!table) throw new Error("no table");
    return loadRowScope(
      db,
      { userId, bindings: await loadBindings(db, userId) },
      table,
    );
  };
  const add = async (...names: string[]) =>
    createRows(
      deps(),
      await scopeOf(ada),
      names.map((name) => ({ values: { name } })),
      WEB,
    );
  let hours = 0;
  const write = async (userId: string, rowId: string, meta = WEB) => {
    hours += 1;
    return updateRows(
      deps(),
      await scopeOf(userId),
      [{ rowId, values: { notes: `${String(hours)} hours of work` } }],
      meta,
    );
  };
  const takeBack = async (ids: readonly string[], userId = ada) =>
    takeBackRows(deps(), await scopeOf(userId), ids, WEB);
  const there = async (ids: readonly string[]) => {
    const rows = await readByIds(
      db,
      (await scopeOf(ada)).engine,
      [...ids],
      "UTC",
    );
    return ids.filter((id) => rows.some((row) => row.id === id));
  };

  beforeAll(async () => {
    const created = await createTestDatabase("rows_taken_back");
    db = created.db;
    close = created.close;
    const account = async (name: string) =>
      (
        await db
          .insertInto("users")
          .values({ email: `${name}-${suffix}@example.org`, displayName: name })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    ada = await account("ada");
    ben = await account("ben");
    await writeSettings(db, ada, { mfaScope: "admins" });
    const baseId = (await insertBase(db, ada, { name: "Site" })).id;
    await setMemberRole(db, ada, { baseId, userId: ben, role: "editor" });
    const text = (name: string) => ({
      name,
      label: name,
      fieldType: "text" as const,
    });
    const table = async (name: string) =>
      (
        await insertTable(db, ada, {
          baseId,
          name,
          columns: [text("name"), text("notes")],
        })
      ).id;
    tasks = await table("Tasks");
    plans = await table("Plans");
    await addRelation(db, ada, {
      tableId: tasks,
      targetTableId: plans,
      name: "plans",
      label: "Plans",
      kind: "many_to_many",
      twoWay: true,
      inverseLabel: "Tasks",
    });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("deletes those nobody else has written in, and keeps the others", async () => {
    const ids = await add("One", "Two", "Three");
    const [one = "", two = "", three = ""] = ids;
    await write(ada, one);
    await write(ben, two);
    expect(await takeBack(ids)).toEqual({
      ids: [one, three].sort(),
      kept: [two],
    });
    expect(await there(ids)).toEqual([two]);
    // A row someone else added is theirs, whoever wrote in it last.
    expect(await takeBack([two], ben)).toEqual({ ids: [], kept: [two] });
  });

  it("counts from when they came back, for a deletion done again", async () => {
    const ids = await add("Old", "Older");
    const [old = "", older = ""] = ids;
    await write(ben, old);
    await write(ben, older);
    await deleteRows(deps(), await scopeOf(ada), ids, WEB);
    await restoreRows(deps(), await scopeOf(ada), ids, WEB);
    await write(ben, older);
    expect(await takeBack(ids)).toEqual({ ids: [old], kept: [older] });
  });

  it("keeps one that someone linked, commented or answered a form in", async () => {
    const ids = await add("Linked", "Said", "Answered", "Read");
    const [linked = "", said = "", answered = "", read = ""] = ids;
    const [plan = ""] = await createRows(
      deps(),
      await scopeOf(ben, plans),
      [{ values: { name: "North" } }],
      WEB,
    );
    const inverse = (await scopeOf(ben, plans)).engine.table.columns.find(
      ({ relation }) => relation,
    );
    await replaceLinks(
      deps(),
      await scopeOf(ben, plans),
      plan,
      { column: inverse?.name ?? "", add: [linked], remove: [] },
      WEB,
    );
    const comment = (rowId: string, authorId: string, gone = false) =>
      db
        .insertInto("comments")
        .values({
          tableId: tasks,
          rowId,
          authorId,
          body: "Seen on site",
          ...(gone ? { deletedAt: new Date() } : {}),
        })
        .execute();
    await comment(said, ben);
    await comment(read, ada);
    await comment(read, ben, true);
    // A form's visitor writes under the name of who made its link.
    await write(ada, answered, { source: "form:one" });
    expect(await takeBack(ids)).toEqual({
      ids: [read],
      kept: [linked, said, answered].sort(),
    });
  });

  it("takes back a row that automations filled in as it came", async () => {
    const ids = await add("Filled");
    await write(ben, ids[0] ?? "", { source: "automation:one" });
    expect(await takeBack(ids)).toEqual({ ids, kept: [] });
  });

  it("passes over a row someone deleted, and tells only of those it deletes", async () => {
    const ids = await add("Here", "Gone");
    const [here = "", gone = ""] = ids;
    await deleteRows(deps(), await scopeOf(ben), [gone], WEB);
    expect(await takeBack(ids)).toEqual({ ids: [here], kept: [] });
    recorder.published.length = 0;
    expect(await takeBack(ids)).toEqual({ ids: [], kept: [] });
    expect(recorder.published).toEqual([]);
  });

  it("waits for a write under way, and keeps the row it was of", async () => {
    const ids = await add("Held");
    const [held = ""] = ids;
    const physical = (await findLiveTable(db, tasks))?.physicalName ?? "";
    let letGo: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    let locked: () => void = () => undefined;
    const holds = new Promise<void>((resolve) => (locked = resolve));
    const theirs = withAudit(
      db,
      { userId: ben, tableId: tasks, source: "web" },
      async (tx) => {
        await tx
          .updateTable(physical as never)
          .set({ notes: "On its way" } as never)
          .where("id" as never, "=", held as never)
          .execute();
        locked();
        await gate;
      },
    );
    await holds;
    const mine = takeBack(ids);
    // Long enough for the other to be at the row's lock, were it not to wait.
    await new Promise((resolve) => setTimeout(resolve, 300));
    letGo();
    await theirs;
    expect(await mine).toEqual({ ids: [], kept: ids });
  });

  it("keeps a row that an automation has taken out of its writer's reach", async () => {
    const ids = await createRows(
      deps(),
      await scopeOf(ben),
      [
        { values: { name: "Mine", notes: "north" } },
        { values: { name: "Theirs", notes: "north" } },
      ],
      WEB,
    );
    const [mine = "", theirs = ""] = ids;
    await narrowOn(db, ada, {
      tableId: tasks,
      userId: ben,
      columns: [],
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "notes", op: "is", value: "north" }],
      },
    });
    await updateRows(
      deps(),
      await scopeOf(ada),
      [{ rowId: theirs, values: { notes: "south" } }],
      { source: "automation:one" },
    );
    expect(await takeBack(ids, ben)).toEqual({ ids: [mine], kept: [theirs] });
  });
});
