/**
 * Undoing one call of the API (ADR 0255): what it changed, added or deleted
 * is put back whole, for every type of field and for links, and nothing is
 * once another write has touched it.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError, WRITABLE_TYPES } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeAttachment } from "../attachments.js";
import { loadBindings } from "../auth/access.js";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import { addRelation } from "../data/relations.js";
import { readByIds, setRowStatus } from "../data/rows.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { DiskStore } from "../files/disk.js";
import {
  createRecords,
  deleteRecords,
  saveRecords,
  undoChange,
  updateRecords,
} from "../public-api/operations.js";
import type { Actor, PublicApiDeps } from "../public-api/types.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import {
  deleteRows,
  findLiveTable,
  loadRowScope,
  replaceLinks,
  restoreRows,
  updateRows,
} from "./rows.js";
import { changeThatMade } from "./undo-write.js";

const suffix = randomBytes(6).toString("hex");
const BY_HAND = { source: "web" };
const DOCUMENT = '{"a": 12345678901234567890.5, "b": "2"}';

type Fields = Record<string, unknown>;

describe("undoing a write of the API", () => {
  let db: Database;
  let trailOwner: Awaited<
    ReturnType<typeof createTestDatabase>
  >["owner"]["pool"];
  let close: (() => Promise<void>) | undefined;
  let deps: PublicApiDeps;
  let owner = "";
  let editor = "";
  let things = "";
  let teams = "";
  let owners = "";
  let fileA = "";
  let fileB = "";

  async function as(userId: string, allowDelete?: boolean): Promise<Actor> {
    return {
      user: {
        id: userId,
        email: `${userId}@example.org`,
        displayName: "Someone",
        isAdmin: false,
        isSupport: false,
        isAuditor: false,
        instanceRoles: [],
      },
      bindings: await loadBindings(db, userId),
      ...(allowDelete === undefined
        ? {}
        : {
            scope: {
              tokenId: userId,
              baseIds: null,
              entrusted: null,
              readOnly: false,
              allowDelete,
            },
          }),
    };
  }

  const scopeOf = async (tableId: string) => {
    const table = await findLiveTable(db, tableId);
    if (!table) throw new Error("no table");
    return loadRowScope(
      db,
      { userId: owner, bindings: await loadBindings(db, owner) },
      table,
    );
  };

  /** A row as a page reads it, but for when and by whom it was written. */
  async function read(tableId: string, rowId: string) {
    const [row] = await readByIds(
      db,
      (await scopeOf(tableId)).engine,
      [rowId],
      "UTC",
    );
    if (!row) return undefined;
    return Object.fromEntries(
      Object.entries(JSON.parse(JSON.stringify(row)) as Fields).filter(
        ([name]) => !name.startsWith("tableurdb_"),
      ),
    );
  }

  async function code(call: Promise<unknown>): Promise<string> {
    try {
      await call;
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
    return "ok";
  }

  async function add(
    tableId: string,
    ...records: Fields[]
  ): Promise<{ ids: string[]; change: string }> {
    const made = await createRecords(deps, await as(owner), tableId, {
      records: records.map((fields) => ({ fields })),
    });
    return { ids: made.records.map(({ id }) => id), change: made.change ?? "" };
  }

  async function change(
    tableId: string,
    ...records: Array<{ id: string; fields: Fields }>
  ): Promise<string> {
    const made = await updateRecords(deps, await as(owner), tableId, {
      records,
    });
    return made.change ?? "";
  }

  const undo = async (tableId: string, of: string, who?: Actor) =>
    undoChange(deps, who ?? (await as(owner)), tableId, of);

  /** The field of `tableId` that shows links made from `from`. */
  async function shownFrom(tableId: string, from: string) {
    const column = (await scopeOf(tableId)).engine.table.columns.find(
      ({ relation }) =>
        relation?.direction === "inverse" && relation.targetTableId === from,
    );
    if (!column) throw new Error("no field shows the links");
    return column.name;
  }

  const named = (row: Fields | undefined, field: string) =>
    ((row?.[field] ?? []) as Array<{ id: string }>).map(({ id }) => id).sort();

  beforeAll(async () => {
    const created = await createTestDatabase("undo_write");
    db = created.db;
    trailOwner = created.owner.pool;
    close = created.close;
    deps = {
      db,
      bus: recordingBus().bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    };
    const people = await db
      .insertInto("users")
      .values([
        { email: `owner-${suffix}@example.org`, displayName: "Owner" },
        { email: `editor-${suffix}@example.org`, displayName: "Editor" },
      ])
      .returning("id")
      .execute();
    [owner = "", editor = ""] = people.map(({ id }) => id);
    const baseId = (await insertBase(db, owner, { name: "Undone" })).id;
    await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: editor,
          role: "editor",
          scope: "base",
          scopeId: baseId,
        })
        .execute(),
    );
    const options = [
      { name: "Open", color: "green" },
      { name: "Closed", color: "gray" },
    ];
    const table = async (
      name: string,
      columns: Parameters<typeof insertTable>[2]["columns"],
    ) => (await insertTable(db, owner, { baseId, name, columns })).id;
    things = await table("Things", [
      { name: "name", label: "Name", fieldType: "text" },
      { name: "code", label: "Code", fieldType: "text", unique: true },
      { name: "seat", label: "Seat", fieldType: "text", unique: true },
      { name: "story", label: "Story", fieldType: "long_text" },
      { name: "amount", label: "Amount", fieldType: "number" },
      { name: "done", label: "Done", fieldType: "boolean" },
      { name: "day", label: "Day", fieldType: "date" },
      { name: "moment", label: "Moment", fieldType: "datetime" },
      {
        name: "state",
        label: "State",
        fieldType: "single_select",
        config: { options },
      },
      {
        name: "tags",
        label: "Tags",
        fieldType: "multi_select",
        config: { options },
      },
      { name: "mail", label: "Mail", fieldType: "email" },
      { name: "site", label: "Site", fieldType: "url" },
      { name: "call", label: "Call", fieldType: "phone" },
      { name: "tint", label: "Tint", fieldType: "color" },
      { name: "spot", label: "Spot", fieldType: "place" },
      { name: "meta", label: "Meta", fieldType: "json" },
      { name: "stars", label: "Stars", fieldType: "rating" },
      { name: "span", label: "Span", fieldType: "duration" },
      {
        name: "who",
        label: "Who",
        fieldType: "user",
        config: { multiple: true },
      },
      { name: "files", label: "Files", fieldType: "attachment" },
    ]);
    teams = await table("Teams", [
      { name: "name", label: "Name", fieldType: "text" },
    ]);
    owners = await table("Owners", [
      { name: "name", label: "Name", fieldType: "text" },
    ]);
    for (const [name, kind, targetTableId] of [
      ["team", "one_to_many", teams],
      ["owners", "many_to_many", owners],
      ["parent", "one_to_many", things],
      ["friends", "many_to_many", things],
    ] as const) {
      await addRelation(db, owner, {
        tableId: things,
        targetTableId,
        name,
        label: name,
        kind,
        twoWay: true,
      });
    }
    // Links that the things they lead to do not show.
    for (const [name, kind] of [
      ["lead", "one_to_many"],
      ["seen", "many_to_many"],
    ] as const) {
      await addRelation(db, owner, {
        tableId: teams,
        targetTableId: things,
        name,
        label: name,
        kind,
      });
    }
    const files = new DiskStore(
      await mkdtemp(join(tmpdir(), "tableurdb-undo-")),
    );
    const store = async (filename: string) =>
      (
        await storeAttachment(db, files, {
          tableId: things,
          userId: owner,
          filename,
          bytes: Buffer.from(`${filename}\n`, "utf8"),
        })
      ).key;
    [fileA, fileB] = [await store("a.txt"), await store("b.txt")];
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("gives every type of field its value back, to the last digit", async () => {
    const [before, after]: [Fields, Fields] = [
      {
        name: "Ada",
        story: "One\nTwo",
        amount: "12345678901234567890.125",
        done: true,
        day: "2026-01-31",
        moment: "2026-01-31T10:20:30.123456Z",
        state: "Open",
        tags: ["Open", "Closed"],
        mail: "ada@example.org",
        site: "https://example.org/a",
        call: "+33 1 00 00 00 00",
        tint: "#1f3fae",
        spot: "48.85,2.35",
        meta: DOCUMENT,
        stars: 4,
        span: 5400,
        who: [owner],
        files: [fileA],
      },
      {
        name: "Grace",
        story: "Three",
        amount: "-7",
        done: false,
        day: "2027-02-28",
        moment: "2027-02-28T00:00:00.000001Z",
        state: "Closed",
        tags: ["Closed"],
        mail: "grace@example.org",
        site: "https://example.org/b",
        call: "+33 1 00 00 00 01",
        tint: "#000000",
        spot: "1.5,-3",
        meta: '["12", "é"]',
        stars: 1,
        span: 60,
        who: [owner, editor],
        files: [fileB],
      },
    ];
    // A type this test does not hold would be undone on faith.
    const held = (await scopeOf(things)).engine.table.columns
      .filter(({ name }) => Object.hasOwn(before, name))
      .map(({ fieldType }) => fieldType);
    expect(new Set(held)).toEqual(new Set(WRITABLE_TYPES));
    const { ids } = await add(things, before, {});
    const [full = "", empty = ""] = ids;
    const were = [await read(things, full), await read(things, empty)];
    for (const [id, fields] of [
      [full, after],
      [full, Object.fromEntries(Object.keys(before).map((n) => [n, null]))],
      [empty, before],
    ] as const) {
      const made = await change(things, { id, fields });
      expect(await read(things, id)).not.toEqual(were[ids.indexOf(id)]);
      expect(await undo(things, made)).toMatchObject({
        records: [{ id, result: "changed_back" }],
      });
      expect(await read(things, id)).toEqual(were[ids.indexOf(id)]);
    }
  });

  it("undoes a batch whole, or refuses it whole and names the field", async () => {
    const { ids } = await add(things, { name: "One" }, { name: "Two" });
    const [one = "", two = ""] = ids;
    const made = await change(
      things,
      { id: one, fields: { name: "1" } },
      { id: two, fields: { name: "2" } },
    );
    const scope = await scopeOf(things);
    const byHand = (name: string) =>
      updateRows(deps, scope, [{ rowId: two, values: { name } }], BY_HAND);
    await byHand("Mine");
    await expect(undo(things, made)).rejects.toMatchObject({
      code: "row_conflict",
      detail: `Name, record ${two}`,
    });
    expect((await read(things, one))?.name).toBe("1");
    expect((await read(things, two))?.name).toBe("Mine");
    // Another field changed since is nobody's reason to refuse.
    await byHand("2");
    await updateRows(
      deps,
      scope,
      [{ rowId: two, values: { story: "Kept" } }],
      BY_HAND,
    );
    await undo(things, made);
    expect(await read(things, one)).toMatchObject({ name: "One" });
    expect(await read(things, two)).toMatchObject({
      name: "Two",
      story: "Kept",
    });
    // Undone once: what it wrote is no longer there.
    expect(await code(undo(things, made))).toBe("row_conflict");
  });

  it("deletes what a call created, unless someone has written it since", async () => {
    const made = await add(things, { name: "New" }, { name: "Newer" });
    const [first = "", second = ""] = made.ids;
    expect(await code(undo(things, made.change, await as(owner, false)))).toBe(
      "token_cannot_delete",
    );
    const scope = await scopeOf(things);
    const touched = await add(things, { name: "Touched" });
    await updateRows(
      deps,
      scope,
      [{ rowId: touched.ids[0] ?? "", values: { story: "Work" } }],
      BY_HAND,
    );
    expect(await code(undo(things, touched.change))).toBe("revert_stale");
    expect(await read(things, touched.ids[0] ?? "")).toBeDefined();

    expect((await undo(things, made.change)).records).toEqual([
      { id: first, result: "deleted" },
      { id: second, result: "deleted" },
    ]);
    expect(await read(things, first)).toBeUndefined();
    // In the trash, from where it comes back.
    await restoreRows(deps, scope, [first], BY_HAND);
    expect(await read(things, first)).toMatchObject({ name: "New" });
  });

  it("keeps what a call created once another row names it, and the link with it", async () => {
    for (const field of ["lead", "seen"]) {
      const made = await add(things, { name: "New" });
      const team = await add(teams, { name: "Red", [field]: made.ids });
      expect(await code(undo(things, made.change))).toBe("revert_stale");
      expect(named(await read(teams, team.ids[0] ?? ""), field)).toEqual(
        made.ids,
      );
      // Let go since, the row is named no more.
      await undo(teams, team.change);
      expect(await code(undo(things, made.change))).toBe("ok");
    }
  });

  it("brings back what a call deleted, links included, and not a later deletion", async () => {
    const team = (await add(teams, { name: "Red" })).ids[0] ?? "";
    const { ids } = await add(things, { name: "Gone", team: [team] });
    const [id = ""] = ids;
    const was = await read(things, id);
    const remove = async () =>
      (await deleteRecords(deps, await as(owner), things, [id])).change ?? "";
    const first = await remove();
    expect(await undo(things, first)).toEqual({
      records: [{ id, result: "restored" }],
      linksNotRestored: 0,
      valuesCleared: 0,
    });
    expect(await read(things, id)).toEqual(was);
    expect(await code(undo(things, first))).toBe("unknown_row");
    // Deleted again, by hand: that deletion is not the call's to undo.
    await deleteRows(deps, await scopeOf(things), [id], BY_HAND);
    expect(await code(undo(things, first))).toBe("revert_stale");
    expect(await read(things, id)).toBeUndefined();
  });

  it.each([
    ["the first one first", false],
    ["the last one first", true],
  ])("undoes deletions of linked rows, %s", async (_, lastFirst) => {
    const [team = ""] = (await add(teams, { name: "Red" })).ids;
    const [friend = ""] = (await add(things, { name: "Friend" })).ids;
    const [id = ""] = (
      await add(things, { name: "Gone", team: [team], friends: [friend] })
    ).ids;
    const was = await read(things, id);
    const calls: Array<[string, string]> = [];
    for (const [tableId, rowId] of [
      [things, id],
      [things, friend],
      [teams, team],
    ] as const) {
      const made = await deleteRecords(deps, await as(owner), tableId, [rowId]);
      calls.push([tableId, made.change ?? ""]);
    }
    // A row that comes back leaves a note on those still in the trash, for
    // its links: nobody's work, and no reason to leave them there.
    for (const [tableId, made] of lastFirst ? calls.reverse() : calls) {
      expect(await code(undo(tableId, made))).toBe("ok");
    }
    expect(await read(things, id)).toEqual(was);
  });

  it("undoes a write by key: what it created goes, what it changed comes back", async () => {
    const { ids } = await add(things, { name: "Old", code: "A", seat: "1" });
    const [old = ""] = ids;
    const save = async (key: string, ...records: Fields[]) =>
      saveRecords(deps, await as(owner), things, {
        key,
        records: records.map((fields) => ({ fields })),
      });
    const saved = await save(
      "code",
      { code: "A", name: "Changed", seat: "2" },
      // Takes the seat the other left: it has to go before that one is back.
      { code: "B", name: "Made", seat: "1" },
    );
    const made = saved.records.find(({ created }) => created)?.id ?? "";
    expect(
      await code(undo(things, saved.change ?? "", await as(owner, false))),
    ).toBe("token_cannot_delete");
    expect((await read(things, old))?.name).toBe("Changed");
    const undone = await undo(things, saved.change ?? "");
    expect(undone.records).toEqual([
      { id: made, result: "deleted" },
      { id: old, result: "changed_back" },
    ]);
    expect(await read(things, old)).toMatchObject({
      name: "Old",
      code: "A",
      seat: "1",
    });
    expect(await read(things, made)).toBeUndefined();
  });

  it("names by its id the row that stands in the way", async () => {
    const table = await findLiveTable(db, things);
    if (!table) throw new Error("no table");
    const lock = async (rowId: string) => {
      for (const status of ["submitted", "locked"] as const) {
        await setRowStatus(db, {
          userId: owner,
          role: "owner",
          table,
          rowId,
          status,
        });
      }
    };
    const refused = async (change: string, rowId: string) => {
      await lock(rowId);
      await expect(undo(things, change)).rejects.toMatchObject({
        code: "row_locked",
        record: undefined,
        detail: `record ${rowId}`,
      });
    };
    const { ids } = await add(things, { name: "1" }, { name: "2" });
    const [first = "", second = ""] = ids;
    const changed = await change(
      things,
      { id: first, fields: { name: "1b" } },
      { id: second, fields: { name: "2b" } },
    );
    await refused(changed, second);
    const added = await add(things, { name: "3" }, { name: "4" });
    await refused(added.change, added.ids[1] ?? "");
    // What a write by key created goes before what it changed comes back.
    const save = async (code: string) => {
      const { ids: kept } = await add(things, { name: "Old", code });
      const saved = await saveRecords(deps, await as(owner), things, {
        key: "code",
        records: [
          { fields: { code, name: "New" } },
          { fields: { code: `${code}-2`, name: "New" } },
        ],
      });
      return {
        change: saved.change ?? "",
        kept: kept[0] ?? "",
        made: saved.records.find(({ created }) => created)?.id ?? "",
      };
    };
    const one = await save("L1");
    await refused(one.change, one.made);
    const other = await save("L2");
    await refused(other.change, other.kept);
  });

  it("hands unique values back in the order they were given up", async () => {
    const { ids } = await add(things, { code: "U1" }, { code: "U2" });
    const [one = "", two = ""] = ids;
    const made = await change(
      things,
      { id: one, fields: { code: "U3" } },
      { id: two, fields: { code: "U1" } },
    );
    await undo(things, made);
    expect((await read(things, one))?.code).toBe("U1");
    expect((await read(things, two))?.code).toBe("U2");
  });

  it("puts links back, and keeps those others made since", async () => {
    const made = await add(owners, { name: "a" }, { name: "b" }, { name: "c" });
    const [a = "", b = "", c = ""] = made.ids;
    const [red = "", blue = ""] = (
      await add(teams, { name: "Red" }, { name: "Blue" })
    ).ids;
    const { ids } = await add(
      things,
      { name: "Linked", owners: [a], team: [red] },
      { name: "Friend" },
    );
    const [id = "", friend = ""] = ids;
    const written = await change(things, {
      id,
      fields: {
        name: "Relinked",
        owners: [b],
        team: [blue],
        friends: [friend],
        parent: [friend],
      },
    });
    expect(named(await read(things, id), "team")).toEqual([blue]);
    await replaceLinks(
      deps,
      await scopeOf(things),
      id,
      { column: "owners", add: [c], remove: [] },
      BY_HAND,
    );
    // The row the links name was not written by the call: it is not told of.
    expect((await undo(things, written)).records).toEqual([
      { id, result: "changed_back" },
    ]);
    const row = await read(things, id);
    expect(row).toMatchObject({ name: "Linked" });
    expect(named(row, "owners")).toEqual([a, c].sort());
    expect(named(row, "team")).toEqual([red]);
    expect(named(row, "friends")).toEqual([]);
    expect(named(row, "parent")).toEqual([]);

    // One link at most: another put there since is not overwritten.
    const moved = await change(things, { id, fields: { team: [blue] } });
    await updateRows(
      deps,
      await scopeOf(things),
      [{ rowId: id, values: {}, links: [{ column: "team", targetIds: [] }] }],
      BY_HAND,
    );
    expect(await code(undo(things, moved))).toBe("row_conflict");
  });

  it("puts back links written from their other side, the one they were taken from included", async () => {
    const shown = await shownFrom(teams, things);
    const { ids } = await add(things, { name: "Player" });
    const [player = ""] = ids;
    const [red = "", blue = ""] = (
      await add(teams, { name: "Red", [shown]: [player] }, { name: "Blue" })
    ).ids;
    const written = await change(teams, {
      id: blue,
      fields: { [shown]: [player] },
    });
    expect(named(await read(teams, red), shown)).toEqual([]);
    await undo(teams, written);
    expect(named(await read(teams, red), shown)).toEqual([player]);
    expect(named(await read(teams, blue), shown)).toEqual([]);
    expect(named(await read(things, player), "team")).toEqual([red]);
  });

  it("leaves a linked row where someone has put it since", async () => {
    const shown = await shownFrom(teams, things);
    const [player = ""] = (await add(things, { name: "Moved" })).ids;
    const [red = "", blue = "", green = ""] = (
      await add(teams, { name: "Red" }, { name: "Blue" }, { name: "Green" })
    ).ids;
    const scope = await scopeOf(things);
    const putIn = (...targetIds: string[]) =>
      updateRows(
        deps,
        scope,
        [{ rowId: player, values: {}, links: [{ column: "team", targetIds }] }],
        BY_HAND,
      );
    const teamOf = async () => named(await read(things, player), "team");
    const calls = [
      { left: [blue], fields: { [shown]: [player] }, id: blue },
      { left: [], fields: { [shown]: [] }, id: red },
    ];
    for (const { left, ...record } of calls) {
      await putIn(red);
      const made = await change(teams, record);
      expect(await teamOf()).toEqual(left);
      await putIn(green);
      await expect(undo(teams, made)).rejects.toMatchObject({
        code: "row_conflict",
        detail: "Things",
      });
      expect(await teamOf()).toEqual([green]);
      // Where the call left it again, it is taken back.
      await putIn(...left);
      expect(await code(undo(teams, made))).toBe("ok");
      expect(await teamOf()).toEqual([red]);
    }
    // From a team the call created, too.
    const made = await add(teams, { name: "New", [shown]: [player] });
    expect(await teamOf()).toEqual(made.ids);
    expect(await code(undo(teams, made.change))).toBe("ok");
    expect(await teamOf()).toEqual([red]);
  });

  it("knows no other write than the caller's own, by the API, in this table", async () => {
    const { ids, change: made } = await add(things, { name: "Private" });
    const editing = await as(editor);
    expect(await code(undo(things, made, editing))).toBe("not_found");
    expect(await code(undo(teams, made))).toBe("not_found");
    expect(await code(undo(things, "1"))).toBe("not_found");
    expect(await code(undo(things, "0 or 1=1"))).toBe("not_found");
    await updateRows(
      deps,
      await scopeOf(things),
      [{ rowId: ids[0] ?? "", values: { name: "By hand" } }],
      BY_HAND,
    );
    const latest = await db
      .selectFrom("auditEvents")
      .select("xactId")
      .where("recordId", "=", ids[0] ?? "")
      .orderBy("writeOrder", "desc")
      .executeTakeFirstOrThrow();
    expect(await code(undo(things, latest.xactId ?? ""))).toBe("not_found");
    expect((await read(things, ids[0] ?? ""))?.name).toBe("By hand");
  });

  it("takes a number for its last write, once a restore has given it again", async () => {
    const [old = ""] = (await add(things, { name: "Before" })).ids;
    const made = await add(things, { name: "After" });
    // Restored in a new cluster, the trail keeps the numbers of the first
    // one, and the new one counts from its own.
    const before = (rowId: string, xactId: string) =>
      trailOwner.query(
        `insert into audit_events
           (occurred_at, user_id, action, table_id, record_id, new_value, source, xact_id, write_order)
         values (now() - interval '1 day', $1, 'insert', $2, $3, '{}', 'api', $4::xid8, 1)`,
        [owner, things, rowId, xactId],
      );
    await before(old, made.change);
    const gone = randomUUID();
    await before(gone, made.change);
    const table = { id: things, storage: "native" };
    expect(await changeThatMade(db, table, owner, [gone])).toBeUndefined();
    expect(await changeThatMade(db, table, owner, made.ids)).toBe(made.change);
    expect((await undo(things, made.change)).records).toEqual([
      { id: made.ids[0], result: "deleted" },
    ]);
    expect((await read(things, old))?.name).toBe("Before");

    // Given again to someone's write by hand, it is no longer the program's.
    await updateRows(
      deps,
      await scopeOf(things),
      [{ rowId: old, values: { name: "By hand" } }],
      BY_HAND,
    );
    const latest = await db
      .selectFrom("auditEvents")
      .select("xactId")
      .where("recordId", "=", old)
      .orderBy("writeOrder", "desc")
      .executeTakeFirstOrThrow();
    await before(old, latest.xactId ?? "");
    expect(await code(undo(things, latest.xactId ?? ""))).toBe("not_found");
    expect((await read(things, old))?.name).toBe("By hand");
  });
});
