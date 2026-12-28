/**
 * The rows a link's picker offers: what is shown under each name to tell two
 * namesakes apart, what the search finds by it, and that neither says
 * anything of a field hidden from who picks.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseWorld, type BaseWorld } from "../trpc/base-world.test-helpers.js";
import { narrowOn } from "./rules.test-helpers.js";

describe("the rows a link offers", () => {
  let world: BaseWorld;
  let owner: BaseWorld["owner"];
  let people = "";
  let visits = "";
  const ids: Record<string, string> = {};

  const offered = async (
    search?: string,
    given: { who?: BaseWorld["owner"]; limit?: number } = {},
  ) =>
    (
      await (given.who ?? owner).call().rows.linkCandidates({
        tableId: visits,
        column: "person",
        ...(search === undefined ? {} : { search }),
        ...(given.limit === undefined ? {} : { limit: given.limit }),
      })
    ).rows;
  const said = (rows: Awaited<ReturnType<typeof offered>>) =>
    rows.map(({ label, details, byDetail }) => [
      label,
      ...details.map(({ value }) => value),
      ...(byDetail ? ["by detail"] : []),
    ]);

  beforeAll(async () => {
    world = await baseWorld("link_candidates", "Clinic");
    owner = world.owner;
    const { baseId } = world;
    const table = async (name: string, columns: object[]) =>
      (
        await owner.call().catalog.createTable({
          baseId,
          name,
          columns: [
            { name: "title", label: "Name", fieldType: "text" },
            ...columns,
          ] as never,
        })
      ).id;
    const firms = await table("Firms", []);
    people = await table("People", [
      { name: "story", label: "Story", fieldType: "long_text" },
      { name: "vip", label: "VIP", fieldType: "boolean" },
      { name: "city", label: "City", fieldType: "text" },
    ]);
    const link = (tableId: string, name: string, targetTableId: string) =>
      owner.call().catalog.addRelation({
        tableId,
        name,
        label: name,
        kind: "one_to_many",
        targetTableId,
        twoWay: true,
      });
    await link(people, "firm", firms);
    await owner.call().catalog.addColumn({
      tableId: people,
      name: "born",
      label: "Born",
      fieldType: "date",
      config: {},
    });
    await owner.call().catalog.addColumn({
      tableId: people,
      name: "badge",
      label: "Badge",
      fieldType: "text",
      config: {},
    });
    visits = await table("Visits", []);
    await link(visits, "person", people);
    await link(visits, "firm", firms);

    const { id: acme } = await owner
      .call()
      .rows.insert({ tableId: firms, values: { title: "Acme" } });
    const rows: Array<[string, Record<string, unknown>]> = [
      [
        "lyon",
        {
          title: "Martin",
          story: "Paris, long ago",
          vip: true,
          city: "Lyon",
          born: "1980-02-01",
          badge: "B-1",
        },
      ],
      ["bare", { title: "Martin" }],
      ["town", { title: "Lyonel", city: "Nice" }],
      ["long", { title: "Zoe", city: "x".repeat(300) }],
      ["far", { title: "Ada", city: "Lyon" }],
    ];
    for (const [key, values] of rows) {
      ids[key] = (
        await owner
          .call()
          .rows.insert({ tableId: people, values: values as never })
      ).id;
    }
    await owner.call().rows.setLinks({
      tableId: people,
      rowId: ids.lyon ?? "",
      column: "firm",
      targetIds: [acme],
    });
  }, 120_000);
  afterAll(() => world.close());

  it("tells two namesakes apart by the first fields that say something", async () => {
    const rows = await offered();
    expect(rows[0]).toEqual({
      id: ids.lyon,
      label: "Martin",
      details: [
        { field: "city", value: "Lyon" },
        { field: "firm", value: [expect.objectContaining({ label: "Acme" })] },
        { field: "born", value: "1980-02-01" },
      ],
    });
    expect(rows[1]).toEqual({ id: ids.bare, label: "Martin", details: [] });
    // A text is cut: it stands on one line.
    expect(rows[3]?.details).toEqual([
      { field: "city", value: "x".repeat(120) },
    ]);
  });

  it("lists no row by those that lead to it", async () => {
    // The company's own list of people says nothing of it in a few words.
    const { rows } = await owner
      .call()
      .rows.linkCandidates({ tableId: visits, column: "firm" });
    expect(rows).toEqual([
      { id: expect.any(String), label: "Acme", details: [] },
    ]);
  });

  it("finds a row by its name first, then by what is shown of it", async () => {
    expect((await offered("lyon")).map(({ id }) => id)).toEqual([
      ids.town,
      ids.lyon,
      ids.far,
    ]);
    expect(said(await offered("lyon"))).toEqual([
      ["Lyonel", "Nice"],
      ["Martin", "Lyon", expect.anything(), "1980-02-01", "by detail"],
      ["Ada", "Lyon", "by detail"],
    ]);
    // One found both ways is given once, by its name.
    expect(said(await offered("n"))).toEqual([
      ["Martin", "Lyon", expect.anything(), "1980-02-01"],
      ["Martin"],
      ["Lyonel", "Nice"],
      ["Ada", "Lyon", "by detail"],
    ]);
    expect((await offered("acme")).map(({ id }) => id)).toEqual([ids.lyon]);
    // Within what was asked, the names keep their place.
    expect((await offered("lyon", { limit: 1 })).map(({ id }) => id)).toEqual([
      ids.town,
    ]);
    expect((await offered("lyon", { limit: 2 })).map(({ id }) => id)).toEqual([
      ids.town,
      ids.lyon,
    ]);
    // A name and a town, each where it is.
    expect(said(await offered("lyon martin"))).toEqual([
      ["Martin", "Lyon", expect.anything(), "1980-02-01", "by detail"],
    ]);
    expect(await offered("lyon zoe")).toEqual([]);
    expect(await offered('"lyon martin"')).toEqual([]);
    // Whatever the accents, in a name as in a detail.
    expect((await offered("lyön màrtin")).map(({ id }) => id)).toEqual([
      ids.lyon,
    ]);
    // Not by a field that is not shown: nobody would know why it answers.
    expect(await offered("Paris")).toEqual([]);
    expect(await offered("B-1")).toEqual([]);
  });

  it("finds the rows that lead to a name, whatever its accents", async () => {
    const accented = await owner
      .call()
      .rows.insert({ tableId: people, values: { title: "Zoé Lefèvre" } });
    const visit = await owner
      .call()
      .rows.insert({ tableId: visits, values: { title: "First" } });
    await owner.call().rows.setLinks({
      tableId: visits,
      rowId: visit.id,
      column: "person",
      targetIds: [accented.id],
    });
    const found = async (search: string) =>
      (
        await owner.call().rows.read({ tableId: visits, limit: 10, search })
      ).rows.map(({ id }) => id);
    expect(await found("lefevre")).toEqual([visit.id]);
    expect(await found("ZOE first")).toEqual([visit.id]);
    expect(await found("lefebvre")).toEqual([]);
  });

  it("neither shows nor searches a field hidden from who picks", async () => {
    const who = world.viewer;
    expect(await offered("lyon", { who })).toHaveLength(3);
    await narrowOn(world.db, world.ownerId, {
      tableId: people,
      userId: world.viewerId,
      rowFilter: null,
      // A field a rule does not name is hidden too.
      columns: [
        { column: "city", access: "hide" },
        ...["title", "story", "vip", "firm", "born", "badge"].map((column) => ({
          column,
          access: "read" as const,
        })),
      ],
    });
    const rows = await offered(undefined, { who });
    // The next field that says something takes its place.
    expect(rows[0]?.details.map(({ field }) => field)).toEqual([
      "firm",
      "born",
      "badge",
    ]);
    expect(JSON.stringify(rows)).not.toContain('"city"');
    expect((await offered("lyon", { who })).map(({ id }) => id)).toEqual([
      ids.town,
    ]);
    expect((await offered("B-1", { who })).map(({ id }) => id)).toEqual([
      ids.lyon,
    ]);
  });
});
