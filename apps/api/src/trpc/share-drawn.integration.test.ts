/**
 * A public link drawn as its view, through the real router on a migrated
 * database. A calendar's says which dates its page places rows by, while
 * it shows them, and gives the rows of the days asked and no other. A
 * kanban's says which field its board stacks by, while it shows it, and
 * gives its rows stack after stack. A grid's or a gallery's gives its rows
 * group after group, by the fields it shows. All under the view's own filter.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
// The page of November 2026: Monday 26 October to Sunday 6 December.
const NOVEMBER = { from: "2026-10-26", to: "2026-12-06" };

describe("a public link drawn as its view", () => {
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
  const visitor = browser();
  let tableId = "";
  let gridId = "";

  /** A view of the table with these settings, and its link. */
  const linkOf = async (
    viewType: "calendar" | "timeline" | "kanban" | "grid" | "gallery",
    name: string,
    config: Record<string, unknown>,
  ) => {
    const view = await owner
      .call()
      .catalog.createView({ tableId, name, viewType });
    await owner.call().catalog.updateView({ viewId: view.id, config });
    return (await owner.call().catalog.createShare({ viewId: view.id })).token;
  };
  const calendarLink = (name: string, config: Record<string, unknown>) =>
    linkOf("calendar", name, config);
  const kanbanLink = (name: string, config: Record<string, unknown>) =>
    linkOf("kanban", name, config);

  /** What the link says its page is drawn from. */
  const drawnAs = async (token: string) => {
    const link = await visitor.call().share.open({ token });
    if (link.locked) throw new Error("the link is locked");
    return link.view;
  };
  /** The dates the link's page places its rows by, as it says them. */
  const calendarOf = async (token: string) => (await drawnAs(token)).calendar;
  const timelineOf = async (token: string) => (await drawnAs(token)).timeline;
  /** The field the link's board stacks its cards by, as it says it. */
  const kanbanOf = async (token: string) => (await drawnAs(token)).kanban;

  /**
   * A board as its link gives it: each stack's count by its value, and the
   * names of its rows, read by that value.
   */
  const board = async (token: string, search?: string) => {
    const counted = await visitor
      .call()
      .share.rows({ token, stacks: true, limit: 1, search });
    const stacks: Record<string, string[]> = {};
    for (const { value, count } of counted.stacks) {
      const page = await visitor
        .call()
        .share.rows({ token, stack: value, search });
      stacks[value] = page.rows.map((row) => String(row.title)).sort();
      // A stack's rows are as many as its count says, and carry no count
      // of the others: those were asked once.
      expect(page.total).toBe(count);
      expect(page.stacks).toEqual([]);
    }
    return { stacks, total: counted.total };
  };

  /** The names of the rows a link gives, in their order by name. */
  const named = async (
    token: string,
    asked: { days?: { from: string; to: string }; timeZone?: string } = {},
  ) => {
    const page = await visitor.call().share.rows({ token, ...asked });
    return {
      names: page.rows.map((row) => String(row.title)).sort(),
      total: page.total,
    };
  };

  /**
   * What a read gives when its groups take too long. Their place is taken by
   * a statement the server stops as it stops one past the read's limit,
   * brought down to 20 ms for it alone.
   */
  const countingTooSlowly = async <Read>(read: () => Promise<Read>) => {
    type Query = (this: pg.Client, ...sent: unknown[]) => unknown;
    const query = Object.getOwnPropertyDescriptor(pg.Client.prototype, "query")
      ?.value as Query;
    let slowed = 0;
    const slowing: Query = function (...sent) {
      if (!/ group by /.test(String(sent[0]))) return query.apply(this, sent);
      slowed += 1;
      return (async () => {
        await query.call(this, "set local statement_timeout = '20ms'");
        return query.call(this, "select pg_sleep(2)");
      })();
    };
    const slow = vi
      .spyOn(pg.Client.prototype, "query")
      .mockImplementation(slowing);
    try {
      const given = await read();
      expect(slowed).toBe(1);
      return given;
    } finally {
      slow.mockRestore();
    }
  };

  beforeAll(async () => {
    const created = await createTestDatabase("share_drawn");
    db = created.db;
    close = created.close;
    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: PASSWORD,
    });
    await enrollTotp(owner);
    const baseId = (await owner.call().catalog.createBase({ name: "Events" }))
      .id;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Talks",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "starts", label: "Starts", fieldType: "date" },
          { name: "ends", label: "Ends", fieldType: "date" },
          { name: "doors", label: "Doors", fieldType: "datetime" },
          {
            name: "stage",
            label: "Stage",
            fieldType: "single_select",
            config: { options: ["Idea", "Doing", "Done"] },
          },
        ],
      })
    ).id;
    const rows: Record<string, string>[] = [
      {
        title: "Before",
        starts: "2026-10-01",
        ends: "2026-10-05",
        stage: "Idea",
      },
      // Begun before the days shown, it ends among them.
      {
        title: "Across",
        starts: "2026-10-20",
        ends: "2026-11-03",
        stage: "Doing",
      },
      { title: "Inside", starts: "2026-11-10", stage: "Doing" },
      { title: "After", starts: "2026-12-20", stage: "Done" },
      // The last half hour of 6 December in UTC, the next day in Paris.
      { title: "Late", doors: "2026-12-06T23:30:00Z" },
      { title: "Undated" },
    ];
    for (const values of rows) {
      await owner.call().rows.insert({ tableId, values });
    }
    const [grid] = (await owner.call().catalog.views({ tableId })).views;
    gridId = grid?.id ?? "";
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("says which dates its page places rows by, and gives the rows of the days asked", async () => {
    const token = await calendarLink("Agenda", {
      startColumn: "starts",
      endColumn: "ends",
    });
    expect(await calendarOf(token)).toEqual({
      start: "starts",
      end: "ends",
      ordered: false,
    });
    expect(await named(token, { days: NOVEMBER })).toEqual({
      names: ["Across", "Inside"],
      total: 2,
    });
    // Asked without days, it gives its rows as it always did.
    expect((await named(token)).total).toBe(6);
  });

  it("leaves each row on the day it starts when the link does not show where it ends", async () => {
    const token = await calendarLink("Starts only", {
      startColumn: "starts",
      endColumn: "ends",
      hiddenFields: ["ends"],
    });
    expect(await calendarOf(token)).toEqual({
      start: "starts",
      ordered: false,
    });
    // "Across" began before these days: its end, kept from the link,
    // brings it to none of them.
    expect((await named(token, { days: NOVEMBER })).names).toEqual(["Inside"]);
  });

  it("is no calendar, and takes no days, when the link does not show the date", async () => {
    const token = await calendarLink("No date", {
      startColumn: "starts",
      hiddenFields: ["starts"],
    });
    expect(await calendarOf(token)).toBeNull();
    expect(
      await errorCode(visitor.call().share.rows({ token, days: NOVEMBER })),
    ).toBe("invalid_filter");
    // Its rows are still read, as cards.
    expect((await named(token)).total).toBe(6);
  });

  it("gives a timeline the rows its period crosses, by the dates it shows", async () => {
    const dates = { startColumn: "starts", endColumn: "ends" };
    const token = await linkOf("timeline", "Plan", dates);
    expect(await timelineOf(token)).toEqual({
      start: "starts",
      end: "ends",
      ordered: false,
    });
    expect(await calendarOf(token)).toBeNull();
    // A year at once, or what crosses a month's edge.
    const year = { from: "2026-01-01", to: "2026-12-31" };
    expect((await named(token, { days: year })).names).toEqual([
      "Across",
      "After",
      "Before",
      "Inside",
    ]);
    expect((await named(token, { days: NOVEMBER })).names).toEqual([
      "Across",
      "Inside",
    ]);

    const kept = await linkOf("timeline", "No dates", {
      ...dates,
      hiddenFields: ["starts"],
    });
    expect(await timelineOf(kept)).toBeNull();
    expect(
      await errorCode(
        visitor.call().share.rows({ token: kept, days: NOVEMBER }),
      ),
    ).toBe("invalid_filter");
    expect((await named(kept)).total).toBe(6);
  });

  it("gives a row that only ends on that day, while the link shows it", async () => {
    const { id } = await owner.call().rows.insert({
      tableId,
      values: { title: "Order", ends: "2026-11-12" },
    });
    try {
      const dates = { startColumn: "starts", endColumn: "ends" };
      for (const viewType of ["calendar", "timeline"] as const) {
        const token = await linkOf(viewType, `Due, ${viewType}`, dates);
        const on = async (from: string, to: string) =>
          (await named(token, { days: { from, to } })).names;
        expect(await on("2026-11-12", "2026-11-12")).toEqual(["Order"]);
        // Neither before the day it ends, nor after.
        expect(await on("2026-11-04", "2026-11-09")).toEqual([]);
        expect(await on("2026-11-13", "2026-11-30")).toEqual([]);
        // Its end kept to itself, nothing places it.
        const kept = await linkOf(viewType, `Kept, ${viewType}`, {
          ...dates,
          hiddenFields: ["ends"],
        });
        expect((await named(kept, { days: NOVEMBER })).names).toEqual([
          "Inside",
        ]);
      }
    } finally {
      await owner.call().rows.deleteMany({ tableId, rowIds: [id] });
    }
  });

  it("takes days for a view of dates only", async () => {
    const { token } = await owner
      .call()
      .catalog.createShare({ viewId: gridId });
    expect(await calendarOf(token)).toBeNull();
    expect(
      await errorCode(visitor.call().share.rows({ token, days: NOVEMBER })),
    ).toBe("invalid_filter");
    expect((await named(token)).total).toBe(6);
  });

  it("keeps the view's own filter under the days", async () => {
    const token = await calendarLink("Filtered", {
      startColumn: "starts",
      endColumn: "ends",
      filter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is", value: "Inside" }],
      },
    });
    expect(await named(token, { days: NOVEMBER })).toEqual({
      names: ["Inside"],
      total: 1,
    });
  });

  it("says how many rows its days hold, those past the page read too", async () => {
    const token = await calendarLink("Cut", {
      startColumn: "starts",
      endColumn: "ends",
      filter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is_not", value: "Before" }],
      },
    });
    const daysOf = async (asked: { limit?: number; search?: string }) =>
      (
        await visitor.call().share.rows({ token, days: NOVEMBER, ...asked })
      ).days.map(({ keys, depth, count }) => ({ keys, depth, count }));
    const inside = { keys: ["2026-11-10", null], depth: 2, count: 1 };
    const across = { keys: ["2026-10-20", "2026-11-03"], depth: 2, count: 1 };
    const all = await daysOf({ limit: 1 });
    expect(all).toHaveLength(4);
    expect(all).toEqual(expect.arrayContaining([across, inside]));
    // Of what its visitor looks for, in every field the link shows.
    expect(await daysOf({ limit: 1, search: "s" })).toEqual(all);
    // Nothing of a page that holds them all.
    expect(await daysOf({})).toEqual([]);
    // Nor by an end the link keeps to itself, nor for a timeline.
    const kept = await calendarLink("Cut, no end", {
      startColumn: "starts",
      endColumn: "ends",
      hiddenFields: ["ends"],
    });
    const year = { from: "2026-01-01", to: "2026-12-31" };
    const read = async (link: string) =>
      (await visitor.call().share.rows({ token: link, days: year, limit: 1 }))
        .days;
    const alone = await read(kept);
    expect(alone.map(({ keys }) => keys)).toHaveLength(4);
    expect(alone.every(({ keys }) => keys.length === 1)).toBe(true);
    const plan = await linkOf("timeline", "Cut plan", {
      startColumn: "starts",
    });
    expect(await read(plan)).toEqual([]);
  });

  it("counts a moment's day where the visitor is", async () => {
    const token = await calendarLink("Doors", { startColumn: "doors" });
    expect(await calendarOf(token)).toEqual({
      start: "doors",
      ordered: false,
    });
    expect(
      (await named(token, { days: NOVEMBER, timeZone: "UTC" })).names,
    ).toEqual(["Late"]);
    expect(
      (await named(token, { days: NOVEMBER, timeZone: "Europe/Paris" })).names,
    ).toEqual([]);
  });

  it("says that its view orders its rows, for a day to keep that order", async () => {
    const token = await calendarLink("By name", {
      startColumn: "starts",
      sort: [{ column: "title", direction: "desc" }],
    });
    expect(await calendarOf(token)).toEqual({ start: "starts", ordered: true });
  });

  it("refuses more days than a year, and days out of their order", async () => {
    const token = await calendarLink("Bounds", { startColumn: "starts" });
    for (const days of [
      { from: "2026-01-01", to: "2027-01-02" },
      { from: "2026-11-10", to: "2026-11-09" },
      { from: "2026-11-31", to: "2026-12-01" },
    ]) {
      expect(await errorCode(visitor.call().share.rows({ token, days }))).toBe(
        "BAD_REQUEST",
      );
    }
  });

  it("says which field its board stacks by, and gives its rows stack by stack", async () => {
    const token = await kanbanLink("Board", { stackColumn: "stage" });
    expect(await kanbanOf(token)).toEqual({
      stack: "stage",
      byLinkedRow: false,
      hideEmpty: false,
      lane: null,
    });
    expect(await calendarOf(token)).toBeNull();
    expect(await board(token)).toEqual({
      stacks: {
        "": ["Late", "Undated"],
        Doing: ["Across", "Inside"],
        Done: ["After"],
        Idea: ["Before"],
      },
      total: 6,
    });
    // Asked without stacks, it gives its rows as it always did.
    const plain = await visitor.call().share.rows({ token });
    expect(plain.total).toBe(6);
    expect(plain.stacks).toEqual([]);
    // A value no row holds names an empty stack, not a refusal.
    const none = await visitor.call().share.rows({ token, stack: "Nowhere" });
    expect(none).toMatchObject({ rows: [], total: 0 });
  });

  it("stacks by a linked row, two of one name apart, and names no person", async () => {
    const call = owner.call();
    const { baseId } = await db
      .selectFrom("dataTables")
      .select("baseId")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const [halls, visits] = await Promise.all(
      ["Halls", "Visits"].map((name) =>
        call.catalog.createTable({
          baseId,
          name,
          columns: [{ name: "title", label: "Title", fieldType: "text" }],
        }),
      ),
    );
    if (!halls || !visits) throw new Error("no tables");
    await call.catalog.addRelation({
      tableId: visits.id,
      name: "hall",
      label: "Hall",
      kind: "one_to_many",
      targetTableId: halls.id,
    });
    await call.catalog.addColumn({
      tableId: visits.id,
      name: "host",
      label: "Host",
      fieldType: "user",
    });
    const { ids } = await call.rows.insertMany({
      tableId: halls.id,
      rows: [{ title: "North" }, { title: "North" }],
    });
    const [first = "", second = ""] = ids;
    const me = (await call.session.current())?.id ?? "";
    await call.rows.insertMany({
      tableId: visits.id,
      rows: [
        { title: "Early", hall: [first], host: [me] },
        { title: "Noon", hall: [first] },
        { title: "Night", hall: [second] },
        { title: "Lost" },
      ],
    });
    const shared = async (stackColumn: string) => {
      const view = await call.catalog.createView({
        tableId: visits.id,
        name: `By ${stackColumn}`,
        viewType: "kanban",
        config: { stackColumn },
      });
      return (await call.catalog.createShare({ viewId: view.id })).token;
    };
    const token = await shared("hall");
    expect(await kanbanOf(token)).toEqual({
      stack: "hall",
      byLinkedRow: true,
      hideEmpty: false,
      lane: null,
    });
    expect(await board(token)).toEqual({
      stacks: { [first]: ["Early", "Noon"], [second]: ["Night"], "": ["Lost"] },
      total: 4,
    });
    const { stacks } = await visitor.call().share.rows({ token, stacks: true });
    expect(stacks.map(({ label }) => label).sort()).toEqual([
      "",
      "North",
      "North",
    ]);
    // By people, its columns would be named by accounts: it gives its rows.
    const people = await shared("host");
    expect(await kanbanOf(people)).toBeNull();
    expect(
      await errorCode(
        visitor.call().share.rows({ token: people, stacks: true }),
      ),
    ).toBe("invalid_group");
  });

  it("stacks by the first list of one option when its view names no field", async () => {
    const token = await kanbanLink("Unset", {});
    expect(await kanbanOf(token)).toEqual({
      stack: "stage",
      byLinkedRow: false,
      hideEmpty: false,
      lane: null,
    });
  });

  it("names no column its maker hid, in any answer", async () => {
    const token = await kanbanLink("One hidden", {
      stackColumn: "stage",
      filter: {
        conjunction: "and",
        conditions: [{ column: "stage", op: "is_none_of", value: ["Done"] }],
      },
    });
    const { call } = visitor;
    const answers = JSON.stringify([
      await call().share.open({ token }),
      await call().share.rows({ token }),
      await call().share.rows({ token, stacks: true }),
      await call().share.rows({ token, stack: "Doing" }),
    ]);
    expect(answers).toContain("Doing");
    expect(answers).not.toContain("Done");
  });

  it("lays its cards in lanes, while it shows their field, and names no person by one", async () => {
    const call = owner.call();
    const { baseId } = await db
      .selectFrom("dataTables")
      .select("baseId")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const list = (name: string, label: string, ...options: string[]) => ({
      name,
      label,
      fieldType: "single_select" as const,
      config: { options },
    });
    const talks = await call.catalog.createTable({
      baseId,
      name: "Lectures",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    for (const column of [
      list("stage", "Stage", "Asked", "Agreed"),
      list("track", "Track", "Water", "Soil"),
      { name: "host", label: "Host", fieldType: "user" as const },
    ]) {
      await call.catalog.addColumn({ tableId: talks.id, ...column });
    }
    await call.rows.insertMany({
      tableId: talks.id,
      rows: [
        { title: "Rain", stage: "Asked", track: "Water" },
        { title: "Rivers", stage: "Agreed", track: "Water" },
        { title: "Lakes", stage: "Agreed", track: "Water" },
        { title: "Clay", stage: "Agreed", track: "Soil" },
        { title: "Opening" },
      ],
    });
    const view = await call.catalog.createView({
      tableId: talks.id,
      name: "Programme",
      viewType: "kanban",
    });
    const config = { stackColumn: "stage", laneColumn: "track" };
    await call.catalog.updateView({ viewId: view.id, config });
    const { token } = await call.catalog.createShare({ viewId: view.id });
    const rows = (asked: object) =>
      visitor.call().share.rows({ token, ...asked });
    expect(await kanbanOf(token)).toMatchObject({
      stack: "stage",
      lane: { column: "track", byLinkedRow: false },
    });

    // Each lane counted, and each stack in it: the rows of a place are as
    // many as it says, and those of a stack asked alone are of every lane.
    const counted = await rows({ stacks: true, limit: 1 });
    const inOrder = <T extends { count: number }>(
      all: readonly T[],
      ...by: (keyof T)[]
    ) =>
      all
        .map((one) => [...by.map((key) => String(one[key])), one.count])
        .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    expect(inOrder(counted.lanes, "value")).toEqual([
      ["", 1],
      ["Soil", 1],
      ["Water", 3],
    ]);
    expect(inOrder(counted.stacks, "value")).toEqual([
      ["", 1],
      ["Agreed", 3],
      ["Asked", 1],
    ]);
    expect(inOrder(counted.places, "lane", "stack")).toEqual([
      ["", "", 1],
      ["Soil", "Agreed", 1],
      ["Water", "Agreed", 2],
      ["Water", "Asked", 1],
    ]);
    expect(counted.untold).toBe(false);
    const titles = async (asked: object) => {
      const page = await rows(asked);
      expect(page.places).toEqual([]);
      return page.rows.map((row) => row.title).sort();
    };
    expect(await titles({ stack: "Agreed", lane: "Water" })).toEqual([
      "Lakes",
      "Rivers",
    ]);
    expect(await titles({ stack: "", lane: "" })).toEqual(["Opening"]);
    expect(await titles({ stack: "Asked", lane: "Soil" })).toEqual([]);
    expect(await titles({ stack: "Agreed" })).toEqual([
      "Clay",
      "Lakes",
      "Rivers",
    ]);
    // A lane is asked of a stack, and of no list of rows.
    for (const asked of [{ lane: "Water" }, { lane: "Water", stacks: true }]) {
      expect(await errorCode(rows(asked))).toBe("invalid_group");
    }

    // A search is counted in lanes as well.
    const found = await rows({ stacks: true, limit: 1, search: "Clay" });
    expect(inOrder(found.places, "lane", "stack")).toEqual([
      ["Soil", "Agreed", 1],
    ]);

    // Its field hidden, or a person's, the board has no lanes, and no row is
    // chosen by what that field holds.
    for (const without of [
      { ...config, hiddenFields: ["track"] },
      { ...config, laneColumn: "host" },
    ]) {
      await call.catalog.updateView({ viewId: view.id, config: without });
      expect(await kanbanOf(token)).toMatchObject({
        stack: "stage",
        lane: null,
      });
      const plain = await rows({ stacks: true, limit: 1 });
      expect(plain).toMatchObject({ lanes: [], places: [], untold: false });
      expect(inOrder(plain.stacks, "value")).toEqual([
        ["", 1],
        ["Agreed", 3],
        ["Asked", 1],
      ]);
      expect(await errorCode(rows({ stack: "Agreed", lane: "Water" }))).toBe(
        "invalid_group",
      );
    }
  });

  it("is no board, and takes no stacks, when the link does not show the field", async () => {
    const token = await kanbanLink("No stage", {
      stackColumn: "stage",
      hiddenFields: ["stage"],
    });
    expect(await kanbanOf(token)).toBeNull();
    // Neither its counts by the field it keeps, nor the rows of one value
    // of it: either would say what that field holds.
    expect(
      await errorCode(visitor.call().share.rows({ token, stacks: true })),
    ).toBe("invalid_group");
    for (const stack of ["Doing", ""]) {
      expect(await errorCode(visitor.call().share.rows({ token, stack }))).toBe(
        "invalid_group",
      );
    }
    // Its rows are still read, as cards.
    expect((await named(token)).total).toBe(6);
  });

  it("takes stacks for a kanban only", async () => {
    const { token } = await owner
      .call()
      .catalog.createShare({ viewId: gridId });
    const agenda = await calendarLink("No board", { startColumn: "starts" });
    for (const other of [token, agenda]) {
      expect(await kanbanOf(other)).toBeNull();
      expect(
        await errorCode(
          visitor.call().share.rows({ token: other, stacks: true }),
        ),
      ).toBe("invalid_group");
      expect(
        await errorCode(
          visitor.call().share.rows({ token: other, stack: "Doing" }),
        ),
      ).toBe("invalid_group");
    }
  });

  it("keeps the view's own filter and a visitor's search under the stacks", async () => {
    const token = await kanbanLink("Filtered board", {
      stackColumn: "stage",
      filter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is_not", value: "Inside" }],
      },
    });
    expect(await board(token)).toEqual({
      stacks: {
        "": ["Late", "Undated"],
        Doing: ["Across"],
        Done: ["After"],
        Idea: ["Before"],
      },
      total: 5,
    });
    // The filter holds on a stack asked by its value alone, too.
    expect(
      (await visitor.call().share.rows({ token, stack: "Doing" })).total,
    ).toBe(1);
    expect(await board(token, "Across")).toEqual({
      stacks: { Doing: ["Across"] },
      total: 1,
    });
  });

  it("gives a grid's rows group after group, and says where each starts", async () => {
    const token = await linkOf("grid", "By stage", {
      groupBy: [{ column: "stage", direction: "asc" }],
      sort: [{ column: "title", direction: "desc" }],
    });
    const page = await visitor.call().share.rows({ token });
    expect(page.groupBy).toEqual(["stage"]);
    const told = page.groups.map(({ keys, count, start }) => ({
      stage: keys[0],
      rows: page.rows
        .slice(start, (start ?? 0) + count)
        .map((row) => row.title),
    }));
    // In the options' own order, the rows of none apart; the view's sort in
    // each group.
    expect(told).toHaveLength(4);
    expect(told).toEqual(
      expect.arrayContaining([
        { stage: "Idea", rows: ["Before"] },
        { stage: "Doing", rows: ["Inside", "Across"] },
        { stage: "Done", rows: ["After"] },
        { stage: null, rows: ["Undated", "Late"] },
      ]),
    );
    // A visitor's order holds in each group; their search counts anew.
    const sorted = await visitor.call().share.rows({
      token,
      sort: [{ column: "title", direction: "asc" }],
      search: "a",
    });
    expect(sorted.groupBy).toEqual(["stage"]);
    expect(sorted.groups.reduce((rows, group) => rows + group.count, 0)).toBe(
      sorted.total,
    );
  });

  it("turns the groups when the visitor sorts by their field, the view's order kept in each", async () => {
    const token = await linkOf("grid", "Turned", {
      groupBy: [
        { column: "stage", direction: "asc" },
        { column: "starts", direction: "asc" },
      ],
      sort: [{ column: "title", direction: "desc" }],
    });
    const titles = async (column?: string, direction?: "asc" | "desc") => {
      const page = await visitor.call().share.rows({
        token,
        ...(column && direction ? { sort: [{ column, direction }] } : {}),
      });
      expect(page.groupBy).toEqual(["stage", "starts"]);
      return page.rows.map((row) => row.title);
    };
    const own = ["Before", "Across", "Inside", "After", "Undated", "Late"];
    expect(await titles()).toEqual(own);
    expect(await titles("stage", "asc")).toEqual(own);
    // The rows of no stage stay last, as an empty cell does in a sort.
    expect(await titles("stage", "desc")).toEqual([
      "After",
      "Across",
      "Inside",
      "Before",
      "Undated",
      "Late",
    ]);
    // An inner level turns alone.
    expect(await titles("starts", "desc")).toEqual([
      "Before",
      "Inside",
      "Across",
      "After",
      "Undated",
      "Late",
    ]);
  });

  it("gives the rows without their groups when counting these runs past the time limit", async () => {
    const token = await linkOf("grid", "Slow groups", {
      groupBy: [{ column: "stage", direction: "asc" }],
      sort: [{ column: "title", direction: "desc" }],
    });
    const page = await countingTooSlowly(() =>
      visitor.call().share.rows({ token, limit: 4 }),
    );
    expect(page.rows.map((row) => row.title)).toEqual([
      "Before",
      "Inside",
      "Across",
      "After",
    ]);
    expect(page.total).toBe(6);
    expect(page.groupBy).toEqual([]);
    expect(page.groups).toEqual([]);
  });

  it("gives a calendar's rows without its days' counts when these run past it", async () => {
    const token = await calendarLink("Slow days", { startColumn: "starts" });
    const days = { from: "2026-01-01", to: "2026-12-31" };
    const page = await countingTooSlowly(() =>
      visitor.call().share.rows({ token, days, limit: 2 }),
    );
    expect(page.rows).toHaveLength(2);
    expect(page.total).toBeGreaterThan(2);
    expect(page.days).toEqual([]);
  });

  it("groups by a moment's day where the visitor is", async () => {
    const token = await linkOf("gallery", "By doors", {
      groupBy: [{ column: "doors", direction: "asc" }],
    });
    const daysIn = async (timeZone: string) =>
      (await visitor.call().share.rows({ token, timeZone })).groups.map(
        (group) => group.keys[0],
      );
    expect(await daysIn("UTC")).toContain("2026-12-06");
    expect(await daysIn("Europe/Paris")).toContain("2026-12-07");
  });

  it("tells no group of a field the link does not show, and keeps the others", async () => {
    const token = await linkOf("grid", "Half shown", {
      groupBy: [
        { column: "stage", direction: "asc" },
        { column: "starts", direction: "asc" },
      ],
      hiddenFields: ["stage"],
    });
    const page = await visitor.call().share.rows({ token });
    expect(page.groupBy).toEqual(["starts"]);
    expect(JSON.stringify(page)).not.toMatch(/stage|Doing/);
    const alone = await linkOf("grid", "Not shown", {
      groupBy: [{ column: "stage", direction: "asc" }],
      hiddenFields: ["stage"],
    });
    const plain = await visitor.call().share.rows({ token: alone });
    expect(plain.groupBy).toEqual([]);
    expect(plain.groups).toEqual([]);
    expect(plain.total).toBe(6);
  });

  it("refuses a stack's value longer than any it reads", async () => {
    const token = await kanbanLink("Bounds", { stackColumn: "stage" });
    expect(
      await errorCode(
        visitor.call().share.rows({ token, stack: "x".repeat(1_001) }),
      ),
    ).toBe("BAD_REQUEST");
    expect(
      await errorCode(
        visitor.call().share.rows({ token, stacks: "all" as unknown as true }),
      ),
    ).toBe("BAD_REQUEST");
  });
});
