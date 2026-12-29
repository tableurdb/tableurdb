/**
 * The first records of each group, as a program asks for them (ADR 0279):
 * the last order of every client, in one read, among the records and the
 * fields the caller reads.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { writeSettings } from "../settings.js";
import { type BaseWorld, baseWorld } from "../trpc/base-world.test-helpers.js";
import { quietDeps } from "./callers.test-helpers.js";
import { listRecords } from "./operations.js";
import type { Actor, PublicApiDeps } from "./types.js";

describe("the first records of each group", () => {
  let world: BaseWorld;
  let deps: PublicApiDeps;
  let owner: Actor;
  let tableId = "";
  let viewId = "";

  async function actor(id: string): Promise<Actor> {
    return {
      user: {
        id,
        email: `${id}@example.org`,
        displayName: "Someone",
        isAdmin: false,
        isSupport: false,
        isAuditor: false,
        instanceRoles: [],
      },
      bindings: await loadBindings(world.db, id),
    };
  }

  const list = (query: Record<string, unknown>, who: Actor = owner) =>
    listRecords(deps, who, tableId, query);
  /** The orders given, by their names. */
  const names = async (query: Record<string, unknown>, who?: Actor) => {
    const { records, total } = await list(query, who);
    expect(total).toBe(records.length);
    return records.map((record) => record.fields.name);
  };
  const refused = async (query: Record<string, unknown>, who?: Actor) => {
    const error = await list(query, who).then(
      () => ({ code: "ok", detail: "" }),
      (thrown: unknown) => thrown as { code: string; detail?: string },
    );
    return `${error.code} ${error.detail ?? ""}`;
  };
  const only = (column: string, op: string, value: string) =>
    JSON.stringify({ conjunction: "and", conditions: [{ column, op, value }] });

  beforeAll(async () => {
    world = await baseWorld("first_of_groups", "Shop");
    deps = quietDeps(world.db);
    const call = world.owner.call();
    tableId = (
      await call.catalog.createTable({
        baseId: world.baseId,
        name: "Orders",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "town", label: "Town: the client's", fieldType: "text" },
          { name: "amount", label: "Amount", fieldType: "number" },
          { name: "sold", label: "Sold", fieldType: "date" },
          { name: "sent_at", label: "Sent at", fieldType: "datetime" },
        ],
      })
    ).id;
    await call.rows.insertMany({
      tableId,
      rows: [
        ["o1", "Oslo", "10", "2026-01-05", "2026-01-05T23:30:00Z"],
        ["r1", "Rome", "5", "2026-02-03", "2026-01-06T10:00:00Z"],
        ["o2", "Oslo", "20", "2026-01-20", "2026-01-06T09:00:00Z"],
        ["n1", null, "100", null, null],
        ["r2", "Rome", null, "2026-02-04", null],
        ["o3", "Oslo", "15", "2026-02-10", null],
        ["b1", "Bonn", "3", "2026-02-28", null],
      ].map(
        ([
          name = null,
          town = null,
          amount = null,
          sold = null,
          sentAt = null,
        ]) => ({ name, town, amount, sold, sent_at: sentAt }),
      ),
    });
    viewId = (
      await call.catalog.createView({
        tableId,
        name: "Cheap",
        viewType: "grid",
        config: {
          filter: {
            conjunction: "and",
            conditions: [{ column: "amount", op: "lt", value: 18 }],
          },
          sort: [{ column: "sold", direction: "desc" }],
        },
      })
    ).id;
    owner = await actor(world.ownerId);
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("are the first in the order asked, a group after the other, and no others", async () => {
    const latest = { groupBy: "town", sort: "-sold" };
    // What names no town is a group too, the last.
    expect(await names({ ...latest, perGroup: "1" })).toEqual([
      "b1",
      "o3",
      "r2",
      "n1",
    ]);
    expect(await names({ ...latest, perGroup: 2 })).toEqual([
      "b1",
      "o3",
      "o2",
      "r2",
      "r1",
      "n1",
    ]);
    // Without a sort, the order the table has: the first written.
    expect(await names({ groupBy: "town", perGroup: 1 })).toEqual([
      "b1",
      "o1",
      "r1",
      "n1",
    ]);
  });

  it("are read whole over their pages, and a page's place is good for them alone", async () => {
    const query = { groupBy: "town", sort: "-sold", perGroup: 2 };
    for (const asked of [query, { groupBy: "town", perGroup: 2 }]) {
      const whole = await names(asked);
      expect(whole).toHaveLength(6);
      const paged: unknown[] = [];
      let next: string | null = null;
      do {
        const page = await list({
          ...asked,
          limit: 4,
          ...(next === null ? {} : { after: next }),
        });
        expect(page.total).toBe(whole.length);
        paged.push(...page.records.map((record) => record.fields.name));
        next = page.next;
      } while (next !== null);
      expect(paged).toEqual(whole);
    }
    const { next: place } = await list({ ...query, limit: 1 });
    for (const other of [
      { ...query, perGroup: 1 },
      { ...query, groupBy: "sold" },
      { sort: "-sold" },
    ]) {
      expect(await refused({ ...other, after: place })).toBe(
        "invalid_query after",
      );
    }
  });

  it("keep a page's place to the day its groups were made of", async () => {
    const sent = { groupBy: "sent_at", perGroup: 2, limit: 1 };
    const { next } = await list({ ...sent, timeZone: "UTC" });
    expect((await list({ ...sent, timeZone: "UTC", after: next })).offset).toBe(
      1,
    );
    expect(
      await refused({ ...sent, timeZone: "Europe/Paris", after: next }),
    ).toBe("invalid_query after");
    const weeks = { groupBy: "sold:week", perGroup: 1, limit: 1 };
    const { next: week } = await list(weeks);
    await writeSettings(world.db, world.ownerId, { weekStart: "sunday" });
    expect(await refused({ ...weeks, after: week })).toBe(
      "invalid_query after",
    );
    await writeSettings(world.db, world.ownerId, { weekStart: "monday" });
  });

  it("are counted by the first page, and again by the one that reaches the count", async () => {
    const query = { groupBy: "town", sort: "-sold", perGroup: 2, limit: 2 };
    const first = await list(query);
    expect(first.total).toBe(6);
    const call = world.owner.call();
    const { ids } = await call.rows.insertMany({
      tableId,
      rows: [{ name: "z1", town: "Zug", sold: "2026-03-01" }],
    });
    const second = await list({ ...query, after: first.next });
    expect(second).toMatchObject({ total: 6, totalEstimated: false });
    const third = await list({ ...query, after: second.next });
    expect(third.total).toBe(7);
    const fourth = await list({ ...query, after: third.next });
    expect(fourth).toMatchObject({ total: 7, offset: 6, next: null });
    expect(
      [first, second, third, fourth].flatMap(({ records }) =>
        records.map((record) => record.fields.name),
      ),
    ).toEqual(["b1", "o3", "o2", "r2", "r1", "z1", "n1"]);
    await call.rows.deleteMany({ tableId, rowIds: ids });
  });

  it("are chosen among the records of a view, a filter and a search", async () => {
    const query = { groupBy: "town", perGroup: 1 };
    // The view's own order says which come first, unless another is asked.
    expect(await names({ ...query, view: viewId })).toEqual(["b1", "o3", "r1"]);
    expect(await names({ ...query, view: viewId, sort: "sold" })).toEqual([
      "b1",
      "o1",
      "r1",
    ]);
    expect(
      await names({
        ...query,
        sort: "-sold",
        filter: only("name", "contains", "1"),
      }),
    ).toEqual(["b1", "o1", "r1", "n1"]);
    expect(await names({ ...query, sort: "-sold", search: "oslo" })).toEqual([
      "o3",
    ]);
    expect(await names({ ...query, search: "nowhere" })).toEqual([]);
  });

  it("group a date by its period, an instant by the caller's day, and by two fields", async () => {
    expect(
      await names({ groupBy: "sold:month", perGroup: 1, sort: "-amount" }),
    ).toEqual(["o2", "o3", "n1"]);
    // The field that groups may also say which come first.
    expect(
      await names({ groupBy: "sold:month", perGroup: 1, sort: "-sold" }),
    ).toEqual(["o2", "b1", "n1"]);
    const sent = { groupBy: "sent_at", perGroup: 1, sort: "amount" };
    expect(await names({ ...sent, timeZone: "UTC" })).toEqual([
      "o1",
      "r1",
      "b1",
    ]);
    // Half past eleven in the evening, there, is the day after here.
    expect(await names({ ...sent, timeZone: "Europe/Paris" })).toEqual([
      "r1",
      "b1",
    ]);
    expect(
      await names({
        groupBy: "sold:month,town",
        perGroup: 1,
        sort: "-amount",
      }),
    ).toEqual(["o2", "b1", "o3", "r1", "n1"]);
  });

  it("follow each other whichever way the numbers of their group were typed", async () => {
    const call = world.owner.call();
    const table = async (name: string, columns: [string, string][]) =>
      (
        await call.catalog.createTable({
          baseId: world.baseId,
          name,
          columns: columns.map(([column, fieldType]) => ({
            name: column,
            label: column,
            fieldType: fieldType as "text",
          })),
        })
      ).id;
    const parts = await table("Parts", [["price", "number"]]);
    const prices = ["5", "5.00", "50", "6"];
    const { ids: partIds } = await call.rows.insertMany({
      tableId: parts,
      rows: prices.map((price) => ({ price })),
    });
    const sales = await table("Sales", [
      ["name", "text"],
      ["sold", "date"],
    ]);
    const { ids } = await call.rows.insertMany({
      tableId: sales,
      rows: prices.concat(prices).map((price, at) => ({
        name: price,
        sold: `2026-01-0${String(at + 1)}`,
      })),
    });
    await call.catalog.addRelation({
      tableId: sales,
      name: "part",
      kind: "many_to_many",
      targetTableId: parts,
    });
    for (const [at, rowId] of ids.entries()) {
      await call.rows.setLinks({
        tableId: sales,
        rowId,
        column: "part",
        targetIds: [partIds[at % prices.length] ?? ""],
      });
    }
    await call.catalog.addLookup({
      tableId: sales,
      name: "price",
      relation: "part",
      target: "price",
    });
    const { records } = await listRecords(deps, owner, sales, {
      groupBy: "price",
      perGroup: 3,
      sort: "-sold",
    });
    // One group of 5 and 5.00, the latest three of its four, in that order.
    expect(records.map(({ fields }) => [fields.name, fields.sold])).toEqual([
      ["5.00", "2026-01-06"],
      ["5", "2026-01-05"],
      ["5.00", "2026-01-02"],
      ["50", "2026-01-07"],
      ["50", "2026-01-03"],
      ["6", "2026-01-08"],
      ["6", "2026-01-04"],
    ]);
  });

  it("are named by a field's label when asked, and keep to the fields asked", async () => {
    const { records } = await list({
      fieldKey: "label",
      groupBy: "Town: the client's",
      perGroup: 1,
      sort: "-Sold",
      fields: "Name",
    });
    expect(records.map((record) => record.fields)).toEqual([
      { Name: "b1" },
      { Name: "o3" },
      { Name: "r2" },
      { Name: "n1" },
    ]);
  });

  it("say in a refusal what goes in its place", async () => {
    expect(await refused({ perGroup: 1 })).toBe(
      "invalid_query groupBy: the fields of the groups perGroup counts in",
    );
    expect(await refused({ groupBy: "town" })).toBe(
      "invalid_query perGroup: how many records of each group; to count or add them up, ask a summary",
    );
    expect(await refused({ groupBy: " , " })).toBe(
      "invalid_query groupBy: the fields of the groups perGroup counts in",
    );
    for (const perGroup of [0, 1001, "many", 1.5]) {
      expect(await refused({ groupBy: "town", perGroup })).toContain(
        "invalid_query perGroup",
      );
    }
    expect(
      await refused({ groupBy: "town,name,amount", perGroup: 1 }),
    ).toContain("invalid_query groupBy: 2 fields at most");
    expect(
      await refused({ groupBy: "sold:month,sold:week", perGroup: 1 }),
    ).toContain("invalid_query groupBy: each field once");
    expect(await refused({ groupBy: "nothing", perGroup: 1 })).toBe(
      "unknown_column nothing",
    );
    expect(await refused({ groupBy: "town:month", perGroup: 1 })).toBe(
      "invalid_query groupBy: town is no date, and takes no period",
    );
  });

  it("are those the caller reads: a row kept from them is not the first of its group", async () => {
    await narrowOn(world.db, world.ownerId, {
      tableId,
      userId: world.viewerId,
      columns: [
        { column: "name", access: "read" },
        { column: "town", access: "read" },
        { column: "sold", access: "read" },
        { column: "amount", access: "hide" },
      ],
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "name", op: "is_none_of", value: ["o3", "b1"] }],
      },
    });
    const viewer = await actor(world.viewerId);
    const query = { groupBy: "town", perGroup: 1, sort: "-sold" };
    expect(await names(query, viewer)).toEqual(["o2", "r2", "n1"]);
    expect(await refused({ groupBy: "amount", perGroup: 1 }, viewer)).toBe(
      "unknown_column amount",
    );
  });

  it("tell nothing by their groups of a value the caller reads on other rows only", async () => {
    await narrowOn(world.db, world.ownerId, {
      tableId,
      userId: world.viewerId,
      rowFilter: null,
      columns: [
        { column: "name", access: "read" },
        {
          column: "town",
          access: "read",
          rows: {
            conjunction: "and",
            conditions: [{ column: "name", op: "is", value: "o1" }],
          },
        },
      ],
    });
    // One town they read; every other row is of the group that names none.
    expect(
      await names(
        { groupBy: "town", perGroup: 2, sort: "name" },
        await actor(world.viewerId),
      ),
    ).toEqual(["o1", "b1", "n1"]);
  });
});
