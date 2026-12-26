/**
 * Figures over a table by group, as a program asks for them (ADR 0243):
 * what they add up to, over the records and the fields the caller reads,
 * a page of groups after another, and what a refusal teaches.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { type BaseWorld, baseWorld } from "../trpc/base-world.test-helpers.js";
import { quietDeps } from "./callers.test-helpers.js";
import { openApiDocument, summarizeRecords } from "./operations.js";
import type { Actor, PublicApiDeps } from "./types.js";

describe("a summary of a table's records", () => {
  let world: BaseWorld;
  let deps: PublicApiDeps;
  let owner: Actor;
  let viewer: Actor;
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

  const summary = (query: Record<string, unknown>, who: Actor = owner) =>
    summarizeRecords(deps, who, tableId, query);

  const refused = async (query: Record<string, unknown>, who?: Actor) => {
    const error = await summary(query, who).then(
      () => ({ code: "ok", detail: "" }),
      (thrown: unknown) => thrown as { code: string; detail?: string },
    );
    return `${error.code} ${error.detail ?? ""}`;
  };

  beforeAll(async () => {
    world = await baseWorld("summary", "Shop");
    deps = quietDeps(world.db);
    const call = world.owner.call();
    tableId = (
      await call.catalog.createTable({
        baseId: world.baseId,
        name: "Orders",
        columns: [
          { name: "town", label: "Town: the client's", fieldType: "text" },
          { name: "amount", label: "Amount", fieldType: "number" },
          { name: "sold", label: "Sold", fieldType: "date" },
          { name: "sent_at", label: "Sent at", fieldType: "datetime" },
          { name: "paid", label: "Paid", fieldType: "boolean" },
          { name: "details", label: "Details", fieldType: "json" },
        ],
      })
    ).id;
    await call.rows.insertMany({
      tableId,
      rows: [
        ["Oslo", "10.10", "2026-01-05", "2026-01-05T23:30:00Z", true],
        ["Oslo", "20.20", "2026-01-20", "2026-01-06T10:00:00Z", false],
        ["Rome", "5.05", "2026-02-03", null, true],
        ["Rome", null, "2026-02-04", null, false],
        [null, "100", null, null, false],
        ["Bonn", "-3", "2026-02-28", null, true],
      ].map(
        ([town = null, amount = null, sold = null, sentAt = null, paid]) => ({
          town,
          amount,
          sold,
          sent_at: sentAt,
          paid: paid === true,
        }),
      ),
    });
    viewId = (
      await call.catalog.createView({
        tableId,
        name: "Paid",
        viewType: "grid",
        config: {
          filter: {
            conjunction: "and",
            conditions: [{ column: "paid", op: "is", value: true }],
          },
        },
      })
    ).id;
    owner = await actor(world.ownerId);
    viewer = await actor(world.viewerId);
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("counts, adds up and compares, exactly, by the values a field holds", async () => {
    expect(
      await summary({
        groupBy: "town",
        measures: "count_all,sum:amount,avg:amount,latest:sold,checked:paid",
        sort: "-sum:amount",
      }),
    ).toEqual({
      groups: [
        {
          by: { town: null },
          measures: {
            count_all: 1,
            "sum:amount": "100",
            "avg:amount": "100",
            "latest:sold": null,
            "checked:paid": 0,
          },
        },
        {
          by: { town: "Oslo" },
          measures: {
            count_all: 2,
            "sum:amount": "30.3",
            "avg:amount": "15.15",
            "latest:sold": "2026-01-20",
            "checked:paid": 1,
          },
        },
        {
          by: { town: "Rome" },
          measures: {
            count_all: 2,
            "sum:amount": "5.05",
            "avg:amount": "5.05",
            "latest:sold": "2026-02-04",
            "checked:paid": 1,
          },
        },
        {
          by: { town: "Bonn" },
          measures: {
            count_all: 1,
            "sum:amount": "-3",
            "avg:amount": "-3",
            "latest:sold": "2026-02-28",
            "checked:paid": 1,
          },
        },
      ],
      total: 4,
    });
  });

  it("counts records by default, in the fields' own order, what holds nothing last", async () => {
    const { groups } = await summary({ groupBy: "town" });
    expect(groups).toEqual([
      { by: { town: "Bonn" }, measures: { count_all: 1 } },
      { by: { town: "Oslo" }, measures: { count_all: 2 } },
      { by: { town: "Rome" }, measures: { count_all: 2 } },
      { by: { town: null }, measures: { count_all: 1 } },
    ]);
  });

  it("groups a date by its period, and an instant by the caller's day", async () => {
    const by = async (query: Record<string, unknown>) =>
      (await summary(query)).groups.map((group) => [
        ...Object.values(group.by),
        group.measures.count_all,
      ]);
    expect(await by({ groupBy: "sold:month" })).toEqual([
      ["2026-01-01", 2],
      ["2026-02-01", 3],
      [null, 1],
    ]);
    expect(await by({ groupBy: "sold:day", limit: 1 })).toEqual([
      ["2026-01-05", 1],
    ]);
    expect(await by({ groupBy: "sent_at" })).toEqual([
      ["2026-01-05", 1],
      ["2026-01-06", 1],
      [null, 4],
    ]);
    expect(await by({ groupBy: "sent_at", timeZone: "Europe/Paris" })).toEqual([
      ["2026-01-06", 2],
      [null, 4],
    ]);
    expect(await by({ groupBy: "sold:month,paid", sort: "-sold" })).toEqual([
      ["2026-02-01", false, 1],
      ["2026-02-01", true, 2],
      ["2026-01-01", false, 1],
      ["2026-01-01", true, 1],
      [null, false, 1],
    ]);
  });

  it("gives every group once over its pages, and says how many there are", async () => {
    const whole = await summary({ groupBy: "town", sort: "count_all" });
    const paged = [];
    for (let offset = 0; offset < 4; offset += 1) {
      const page = await summary({
        groupBy: "town",
        sort: "count_all",
        limit: 1,
        offset,
      });
      expect(page.total).toBe(4);
      paged.push(...page.groups);
    }
    expect(paged).toEqual(whole.groups);
    expect(await summary({ groupBy: "town", offset: 9 })).toEqual({
      groups: [],
      total: 4,
    });
  });

  it("tells the whole table without a field to group by", async () => {
    expect(
      await summary({ measures: "count_all,sum:amount,median:amount" }),
    ).toEqual({
      groups: [
        {
          by: {},
          measures: {
            count_all: 6,
            "sum:amount": "132.35",
            "median:amount": "10.1",
          },
        },
      ],
      total: 1,
    });
    expect(await summary({ offset: 1 })).toEqual({ groups: [], total: 1 });
  });

  it("keeps to the records of a view, a filter and a search", async () => {
    const counted = async (query: Record<string, unknown>) =>
      (await summary({ measures: "count_all", ...query })).groups[0]?.measures
        .count_all;
    expect(await counted({ view: viewId })).toBe(3);
    const filter = JSON.stringify({
      conjunction: "and",
      conditions: [{ column: "town", op: "is", value: "Rome" }],
    });
    expect(await counted({ filter })).toBe(2);
    expect(await counted({ view: viewId, filter })).toBe(1);
    expect(await counted({ search: "oslo" })).toBe(2);
    expect(await counted({ search: "nowhere" })).toBe(0);
    expect(await summary({ groupBy: "town", search: "nowhere" })).toEqual({
      groups: [],
      total: 0,
    });
  });

  it("takes and gives a field's label when asked, a colon in it included", async () => {
    expect(
      await summary({
        fieldKey: "label",
        groupBy: "Town: the client's",
        measures: "sum:Amount",
        sort: "-Town: the client's",
        limit: 1,
      }),
    ).toEqual({
      groups: [
        {
          by: { "Town: the client's": "Rome" },
          measures: { "sum:Amount": "5.05" },
        },
      ],
      total: 4,
    });
  });

  it("says in a refusal what goes in its place", async () => {
    expect(await refused({ groupBy: "nothing" })).toBe(
      "unknown_column nothing",
    );
    expect(await refused({ measures: "sum:nothing" })).toBe(
      "unknown_column nothing",
    );
    expect(await refused({ groupBy: "town,paid,sold" })).toBe(
      "invalid_query groupBy: 2 fields at most",
    );
    expect(await refused({ groupBy: "sold:month,sold" })).toBe(
      "invalid_query groupBy: each field once",
    );
    expect(await refused({ groupBy: "town:month" })).toBe(
      "invalid_query groupBy: town is no date, and takes no period",
    );
    expect(await refused({ groupBy: "sold:decade" })).toBe(
      "invalid_query groupBy: sold takes day, week, month, quarter, year after its colon",
    );
    expect(await refused({ measures: "total:amount" })).toContain(
      "invalid_query measures: a figure is one of ",
    );
    expect(await refused({ measures: "sum" })).toBe(
      "invalid_query measures: sum names the field it reads, as sum:<field>",
    );
    expect(await refused({ measures: "count_all:town" })).toBe(
      "invalid_query measures: count_all names no field",
    );
    expect(await refused({ measures: "sum:town" })).toBe(
      "invalid_query measures: town, of kind text, takes count_empty, count_filled, count_unique, percent_empty, percent_filled, percent_unique",
    );
    expect(
      await refused({ groupBy: "town", measures: "median:amount" }),
    ).toContain("median is told of the whole table alone");
    expect(await refused({ groupBy: "town", sort: "amount" })).toBe(
      'invalid_query sort: one of town, count_all, "-" before it for descending',
    );
    expect(await refused({ limit: 1001 })).toContain("invalid_");
    expect(await refused({ by: "town" })).toContain("invalid_");
  });

  it("adds up what the caller reads, and nothing beside", async () => {
    await narrowOn(world.db, world.ownerId, {
      tableId,
      userId: world.viewerId,
      columns: [
        { column: "town", access: "read" },
        { column: "amount", access: "read" },
        { column: "paid", access: "hide" },
      ],
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "town", op: "is", value: "Oslo" }],
      },
    });
    viewer = await actor(world.viewerId);
    expect(
      await summary({ groupBy: "town", measures: "sum:amount" }, viewer),
    ).toEqual({
      groups: [{ by: { town: "Oslo" }, measures: { "sum:amount": "30.3" } }],
      total: 1,
    });
    expect((await summary({}, viewer)).groups[0]?.measures).toEqual({
      count_all: 2,
    });
    // A field hidden from them is one that is not, wherever it is named.
    for (const query of [
      { groupBy: "paid" },
      { measures: "checked:paid" },
      { fieldKey: "label", groupBy: "Paid" },
    ]) {
      expect(await refused(query, viewer)).toContain("unknown_column");
    }
    expect(await refused({ groupBy: "town", sort: "paid" }, viewer)).toBe(
      'invalid_query sort: one of town, count_all, "-" before it for descending',
    );
  });

  it("leaves out of a figure the values the caller reads on other rows only", async () => {
    await narrowOn(world.db, world.ownerId, {
      tableId,
      userId: world.viewerId,
      rowFilter: null,
      columns: [
        { column: "town", access: "read" },
        {
          column: "amount",
          access: "read",
          rows: {
            conjunction: "and",
            conditions: [{ column: "town", op: "is", value: "Oslo" }],
          },
        },
      ],
    });
    const { groups } = await summary(
      { groupBy: "town", measures: "count_all,sum:amount,count_filled:amount" },
      await actor(world.viewerId),
    );
    expect(
      groups.map(({ by, measures }) => [by.town, ...Object.values(measures)]),
    ).toEqual([
      ["Bonn", 1, null, 0],
      ["Oslo", 2, "30.3", 2],
      ["Rome", 2, null, 0],
      [null, 1, null, 0],
    ]);
  });

  it("is in the base's document, its parameters among the components", async () => {
    const document = (await openApiDocument(
      deps,
      owner,
      world.baseId,
    )) as unknown as {
      paths: Record<string, { get: { parameters: Array<{ $ref: string }> } }>;
      components: { parameters: Record<string, { name: string }> };
    };
    const named = document.paths[
      `/tables/${tableId}/summary`
    ]?.get.parameters.map(
      ({ $ref }) =>
        document.components.parameters[$ref.split("/").at(-1) ?? ""]?.name,
    );
    expect(named).toEqual([
      "groupBy",
      "measures",
      "sort",
      "limit",
      "offset",
      "view",
      "filter",
      "search",
      "fieldKey",
      "timeZone",
    ]);
  });
});
