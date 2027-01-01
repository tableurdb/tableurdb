import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { readPage } from "../data/rows.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { gridChannel } from "../realtime/channels.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import {
  changeStatus,
  createRows,
  deleteRows,
  findLiveTable,
  loadRowScope,
  moveRows,
  restoreRows,
  type RowScope,
} from "./rows.js";

const suffix = randomBytes(6).toString("hex");

describe("rows in the order people give them", () => {
  let database: Database;
  let close: (() => Promise<void>) | undefined;
  const recorder = recordingBus();
  let ownerId = "";
  let tableId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("roworder");
    database = created.db;
    close = created.close;
    const [owner] = await database
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.com`, displayName: "Owner" })
      .returning("id")
      .execute();
    ownerId = owner?.id ?? "";
    const baseId = (await insertBase(database, ownerId, { name: "Order" })).id;
    tableId = (
      await insertTable(database, ownerId, {
        baseId,
        name: "Steps",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
  });

  afterAll(async () => {
    await close?.();
  });

  const deps = () => ({
    db: database,
    bus: recorder.bus,
    log: () => undefined,
  });

  async function scope(): Promise<RowScope> {
    const table = await findLiveTable(database, tableId);
    if (!table) throw new Error("no table");
    return loadRowScope(
      database,
      { userId: ownerId, bindings: await loadBindings(database, ownerId) },
      table,
    );
  }

  async function titles(): Promise<string[]> {
    const { engine } = await scope();
    const page = await readPage(
      database,
      engine,
      { limit: 100, fields: ["title"] },
      { total: false },
    );
    return page.rows.map((row) => String(row.title));
  }

  async function add(
    title: string,
    place?: { before: string } | { after: string },
  ) {
    const [id] = await createRows(
      deps(),
      await scope(),
      [{ values: { title } }],
      { source: "web" },
      place,
    );
    if (!id) throw new Error("no row");
    return id;
  }

  async function places(): Promise<string[]> {
    const table = await findLiveTable(database, tableId);
    const found = await sql<{ position: string }>`
      select "tableurdb_position"::text as position
      from ${sql.table(table?.physicalName ?? "")}
      order by "tableurdb_position", "tableurdb_seq"
    `.execute(database);
    return found.rows.map((row) => row.position);
  }

  it("puts a new row just above or just below another, and the others at the end", async () => {
    const a = await add("A");
    const c = await add("C");
    await add("B", { before: c });
    await add("A2", { after: a });
    await add("Top", { before: a });
    await add("D", { after: c });
    await add("E");
    expect(await titles()).toEqual(["Top", "A", "A2", "B", "C", "D", "E"]);
    // Several rows placed at once keep the order they were given.
    const ids = await createRows(
      deps(),
      await scope(),
      [{ values: { title: "C1" } }, { values: { title: "C2" } }],
      { source: "web" },
      { after: c },
    );
    expect(ids).toHaveLength(2);
    expect(await titles()).toEqual([
      "Top",
      "A",
      "A2",
      "B",
      "C",
      "C1",
      "C2",
      "D",
      "E",
    ]);
  });

  it("keeps places short when rows go into the same gap again and again", async () => {
    const first = await add("Gap start");
    let last = await add("Gap end");
    for (let index = 0; index < 40; index += 1) {
      last = await add(`In ${String(index)}`, { before: last });
    }
    const all = await titles();
    expect(all.indexOf("Gap start")).toBeLessThan(all.indexOf("In 39"));
    expect(all.indexOf("In 0")).toBeLessThan(all.indexOf("Gap end"));
    // Forty halvings of one gap: about twelve decimals, not forty.
    const longest = Math.max(
      ...(await places()).map((place) => place.split(".")[1]?.length ?? 0),
    );
    expect(longest).toBeLessThanOrEqual(14);
    expect(first).toBeTruthy();
  });

  it("moves rows beside another, keeping their order, and tells open tabs", async () => {
    const one = await add("One");
    const two = await add("Two");
    const three = await add("Three");
    const four = await add("Four");
    recorder.published.length = 0;
    // Asked in any order, the rows keep the order they had.
    const { ids: moved } = await moveRows(
      deps(),
      await scope(),
      [four, three],
      { before: two },
      { source: "web" },
    );
    expect(new Set(moved)).toEqual(new Set([three, four]));
    const after = await titles();
    expect(after.slice(after.indexOf("One"), after.indexOf("One") + 4)).toEqual(
      ["One", "Three", "Four", "Two"],
    );
    expect(recorder.published).toContainEqual({
      channel: gridChannel(tableId),
      message: {
        type: "rows",
        channel: tableId,
        op: "refresh",
        rowIds: moved,
      },
    });
    // To the top of the table, and after its last row.
    const topRow = (await titles())[0];
    expect(topRow).toBe("Top");
    await moveRows(
      deps(),
      await scope(),
      [one],
      { after: four },
      {
        source: "web",
      },
    );
    const end = await add("End");
    await moveRows(
      deps(),
      await scope(),
      [end],
      { before: three },
      {
        source: "web",
      },
    );
    const final = await titles();
    expect(final.slice(final.indexOf("End"), final.indexOf("End") + 5)).toEqual(
      ["End", "Three", "Four", "One", "Two"],
    );
  });

  it("says the place that puts moved rows back where they were", async () => {
    const { engine } = await scope();
    const [top] = (
      await readPage(database, engine, { limit: 1 }, { total: false })
    ).rows;
    const first = await add("First", { before: String(top?.id) });
    const second = await add("Second", { after: first });
    const third = await add("Third", { after: second });
    const fourth = await add("Fourth", { after: third });
    const before = await titles();
    const roundTrip = async (
      rowIds: string[],
      place: Parameters<typeof moveRows>[3],
    ) => {
      const move = async (to: typeof place) =>
        (await moveRows(deps(), await scope(), rowIds, to, { source: "web" }))
          .former;
      const former = await move(place);
      expect(await titles()).not.toEqual(before);
      const again = await move(former);
      expect(await titles()).toEqual(before);
      // And the way back names where the move had put them.
      await move(again);
      expect(await titles()).not.toEqual(before);
      await move(former);
      expect(await titles()).toEqual(before);
      return former;
    };
    // Between two rows, and the first of the table, which has none above.
    expect(await roundTrip([third], { before: first })).toEqual({
      after: second,
    });
    expect(await roundTrip([first], { after: fourth })).toEqual({
      before: second,
    });
    // Several rows go back together: none of them is the one they go beside.
    expect(await roundTrip([third, second], { after: fourth })).toEqual({
      after: first,
    });
    expect(await roundTrip([first, second], { after: fourth })).toEqual({
      before: third,
    });
  });

  it("records a move on the trail without changing the row's last change", async () => {
    const row = await add("Moved");
    const anchor = await add("Anchor");
    const table = await findLiveTable(database, tableId);
    const stamp = () =>
      sql<{ at: string }>`
        select "tableurdb_updated_at"::text as at
        from ${sql.table(table?.physicalName ?? "")}
        where "id" = ${row}::uuid
      `.execute(database);
    const before = (await stamp()).rows[0]?.at;
    await moveRows(
      deps(),
      await scope(),
      [row],
      { after: anchor },
      {
        source: "web",
      },
    );
    expect((await stamp()).rows[0]?.at).toBe(before);
    const events = await database
      .selectFrom("auditEvents")
      .select(["action", "oldValue", "newValue", "source"])
      .where("tableId", "=", tableId)
      .where("recordId", "=", row)
      .orderBy("occurredAt", "asc")
      .execute();
    expect(events.map((event) => event.action)).toEqual(["insert", "update"]);
    const move = events[1];
    const old = move?.oldValue as Record<string, unknown>;
    const now = move?.newValue as Record<string, unknown>;
    expect(old.tableurdb_position).not.toEqual(now.tableurdb_position);
    expect({ ...old, tableurdb_position: null }).toEqual({
      ...now,
      tableurdb_position: null,
    });
    expect(move?.source).toBe("web");
  });

  it("brings a deleted row back to its place", async () => {
    const left = await add("Left");
    const middle = await add("Middle", { after: left });
    await add("Right", { after: middle });
    await deleteRows(deps(), await scope(), [middle], { source: "web" });
    await restoreRows(deps(), await scope(), [middle], { source: "restore" });
    const all = await titles();
    expect(all.slice(all.indexOf("Left"), all.indexOf("Left") + 3)).toEqual([
      "Left",
      "Middle",
      "Right",
    ]);
  });

  it("refuses to move a locked row, a row beside itself, or beside no row", async () => {
    const kept = await add("Kept");
    const other = await add("Other");
    const owner = { ...(await scope()), role: "owner" as const };
    await changeStatus(deps(), owner, kept, "submitted", { source: "web" });
    await changeStatus(deps(), owner, kept, "locked", { source: "web" });
    await expect(
      moveRows(
        deps(),
        await scope(),
        [kept],
        { after: other },
        {
          source: "web",
        },
      ),
    ).rejects.toMatchObject({ code: "row_locked" });
    // A row can still be put beside a locked one.
    const beside = await add("Beside", { before: kept });
    const all = await titles();
    expect(all.indexOf("Beside")).toBe(all.indexOf("Kept") - 1);
    await moveRows(
      deps(),
      await scope(),
      [other],
      { after: kept },
      {
        source: "web",
      },
    );
    await expect(
      moveRows(
        deps(),
        await scope(),
        [beside, other],
        { after: other },
        {
          source: "web",
        },
      ),
    ).rejects.toMatchObject({ code: "invalid_place" });
    await expect(
      add("Nowhere", { after: "00000000-0000-4000-8000-000000000000" }),
    ).rejects.toMatchObject({ code: "no_row" });
  });
});
