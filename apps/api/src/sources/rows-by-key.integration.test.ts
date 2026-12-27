/**
 * A client's rows are found by their key and their links by the foreign
 * key, which its indexes serve: neither a row opened by its id nor a filter
 * on a link reads the whole table.
 */
import {
  buildReadRows,
  type EngineCatalog,
  type FilterOperator,
  type ReadSpec,
} from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEngine } from "../data/engine.js";
import { readPage } from "../data/rows.js";
import {
  clientSource,
  type ClientSource,
} from "./client-source.test-helpers.js";
import { exposeTables } from "./expose.js";

const CASES = 20_000;
const TEAMS = 2_000;

type Plan = {
  "Node Type": string;
  "Relation Name"?: string;
  Plans?: Plan[];
};

describe("the rows of a client's table found by their key", () => {
  let source: ClientSource;
  let teams: EngineCatalog;
  let cases: EngineCatalog;
  let crews: EngineCatalog;
  let pairs: EngineCatalog;
  let notes: EngineCatalog;
  /** The case's link to its team, and the team's list of cases. */
  let team = "";
  let list = "";

  beforeAll(async () => {
    source = await clientSource({
      name: "bykey",
      table: "teams",
      tables: (role) => [
        "create table teams (id int primary key, name text)",
        "create table cases (id bigint primary key, team_id int references teams, kept boolean)",
        `insert into teams select i, 'Team ' || i from generate_series(1, ${String(TEAMS)}) i`,
        // The first hundred cases have no team, and the last team no case.
        `insert into cases select i, case when i > 100 then 1 + i % ${String(TEAMS - 1)} end, i % 2 = 0 from generate_series(1, ${String(CASES)}) i`,
        "create index on cases (team_id)",
        // A crew's two lists: rows keyed by two columns, and by none.
        "create table crews (id int primary key)",
        "insert into crews values (8), (9)",
        "create table pairs (a int, b varchar(10), crew_id int references crews, primary key (a, b))",
        "insert into pairs values (1, '1', 8), (1, '2', 8), (2, '1', 9), (2, 'x', 8)",
        "create table notes (crew_id int references crews, body text)",
        "insert into notes values (8, 'one'), (8, 'two'), (9, 'three')",
        "analyze teams",
        "analyze cases",
        `grant select on teams, cases, crews, pairs, notes to ${role}`,
      ],
    });
    const {
      tableIds: [casesId = "", crewsId = "", pairsId = "", notesId = ""],
    } = await exposeTables(source.deps, source.actor, {
      sourceId: source.sourceId,
      baseId: source.baseId,
      tables: ["cases", "crews", "pairs", "notes"].map((name) => ({
        schema: "public",
        name,
      })),
    });
    const engineOf = async (tableId: string) =>
      (await loadEngine(source.db, tableId, () => true)).engine;
    teams = await engineOf(source.tableId);
    cases = await engineOf(casesId);
    crews = await engineOf(crewsId);
    pairs = await engineOf(pairsId);
    notes = await engineOf(notesId);
    team = linkTo(cases, teams);
    list = linkTo(teams, cases);
    // The suites' server reads literals its own way (`postgresSkewedDefaults`).
    await source.client.query("set standard_conforming_strings = on");
  }, 120_000);

  afterAll(async () => {
    await source.close();
  });

  const linkTo = ({ table }: EngineCatalog, target: EngineCatalog) =>
    table.columns.find(
      ({ relation }) => relation?.targetTableId === target.table.id,
    )?.name ?? "";
  const read = async (engine: EngineCatalog, spec: Partial<ReadSpec>) =>
    (
      await readPage(
        source.db,
        engine,
        { limit: 1000, timeZone: "UTC", ...spec },
        { total: false },
      )
    ).rows;
  const ids = async (engine: EngineCatalog, spec: Partial<ReadSpec>) =>
    (await read(engine, spec)).map(({ id }) => id);
  const where = (column: string, op: FilterOperator, value?: unknown) =>
    ({
      filter: { conjunction: "and", conditions: [{ column, op, value }] },
    }) as Partial<ReadSpec>;

  /** The tables a read goes through from end to end. */
  const readWhole = async (
    engine: EngineCatalog,
    spec: Partial<ReadSpec>,
  ): Promise<string[]> => {
    const { text, values } = buildReadRows(engine, {
      limit: 100,
      timeZone: "UTC",
      ...spec,
    });
    const answer = await source.client.query<{
      "QUERY PLAN": [{ Plan: Plan }];
    }>(`explain (format json) ${text}`, values);
    const found: string[] = [];
    const walk = (node: Plan) => {
      if (node["Node Type"] === "Seq Scan") {
        found.push(node["Relation Name"] ?? "");
      }
      for (const inner of node.Plans ?? []) walk(inner);
    };
    const [plan] = answer.rows[0]?.["QUERY PLAN"] ?? [];
    if (!plan) throw new Error("a plan expected");
    walk(plan.Plan);
    return found;
  };

  it("opens rows by their ids", async () => {
    const wanted = ["7", "150", String(CASES)];
    expect(await ids(cases, { rowIds: wanted })).toEqual(wanted);
    expect(await readWhole(cases, { rowIds: wanted })).toEqual([]);
    // What no key can be names no row, and stops nothing.
    for (const id of ["0", "x", "07", " 7", "1e2", "99999999999999999999"]) {
      expect(await ids(cases, { rowIds: [id] }), id).toEqual([]);
    }
    expect(await ids(cases, { rowIds: ["7", "x"] })).toEqual(["7"]);
  });

  it("opens the rows a link names, from both of its sides", async () => {
    const cell = (await read(teams, { rowIds: ["8"] }))[0]?.[list] as Array<{
      id: string;
    }>;
    expect(cell).toHaveLength(10);
    const listed = { linkedFrom: { from: teams, column: list, rowId: "8" } };
    expect(await ids(cases, listed)).toEqual(cell.map(({ id }) => id));
    expect(await readWhole(cases, listed)).toEqual([]);
    const held = { linkedFrom: { from: cases, column: team, rowId: "2006" } };
    expect(await ids(teams, held)).toEqual(["8"]);
    expect(await readWhole(teams, held)).toEqual([]);
    const none = { linkedFrom: { from: cases, column: team, rowId: "7" } };
    expect(await ids(teams, none)).toEqual([]);
  });

  it("opens a list whose rows have a key of two columns, or none", async () => {
    for (const [listed, size] of [
      [pairs, 3],
      [notes, 2],
    ] as const) {
      const column = linkTo(crews, listed);
      const [row] = await read(crews, { rowIds: ["8"] });
      const cell = (row?.[column] ?? []) as Array<{ id: string }>;
      expect(cell).toHaveLength(size);
      const linkedFrom = { from: crews, column, rowId: "8" };
      expect((await ids(listed, { linkedFrom })).sort()).toEqual(
        cell.map(({ id }) => id).sort(),
      );
    }
  });

  it("opens rows by a key whose columns hold one value in two types", async () => {
    const all = await ids(pairs, {});
    expect(all).toEqual(['[1, "1"]', '[1, "2"]', '[2, "1"]', '[2, "x"]']);
    expect(await ids(pairs, { rowIds: all })).toEqual(all);
    for (const id of all) {
      expect(await ids(pairs, { rowIds: [id] })).toEqual([id]);
    }
  });

  it("finds the rows of a link by its foreign key", async () => {
    const one = where(team, "has_any_of", ["8"]);
    expect(await ids(cases, one)).toHaveLength(10);
    expect(await readWhole(cases, one)).toEqual([]);
    // From the side that holds no key: a team by one of its cases.
    const back = where(list, "has_any_of", ["2006"]);
    expect(await ids(teams, back)).toEqual(["8"]);
    expect(await readWhole(teams, back)).toEqual([]);
    // A text is looked for in the names, then its cases by their key.
    const named = where(team, "contains", "team 1999");
    expect(await ids(cases, named)).toHaveLength(10);
    expect(await readWhole(cases, named)).not.toContain("cases");
  });

  it("tells a link that leads nowhere", async () => {
    expect(await ids(cases, where(team, "is_empty"))).toHaveLength(100);
    expect(await ids(teams, where(list, "is_empty"))).toEqual([String(TEAMS)]);
    const filled = await ids(cases, where(team, "is_not_empty"));
    expect(filled).toHaveLength(1000);
    expect(filled[0]).toBe("101");
    const others = await ids(cases, where(team, "has_none_of", ["8"]));
    expect(others.slice(0, 2)).toEqual(["1", "2"]);
    expect(others).not.toContain("2006");
  });

  it("matches a link only on the rows that show it", async () => {
    const kept = cases.table.columns.find(
      (column) => column.physical?.name === "kept",
    );
    const ruled: EngineCatalog = {
      ...cases,
      access: {
        hidden: () => false,
        readOnly: () => false,
        rowFilter: () => undefined,
        shownOn: (tableId, column) =>
          tableId === cases.table.id && column === team
            ? {
                conjunction: "and",
                conditions: [
                  { column: kept?.name ?? "", op: "is", value: true },
                ],
              }
            : undefined,
      },
    };
    const seen = async (spec: Partial<ReadSpec>) => ids(ruled, spec);
    const all = await ids(cases, where(team, "has_any_of", ["8"]));
    expect(await seen(where(team, "has_any_of", ["8"]))).toEqual(
      all.filter((id) => Number(id) % 2 === 0),
    );
    expect(await seen(where(team, "contains", "team 1999"))).toHaveLength(5);
    // Hidden on the odd rows, the field reads empty there.
    expect((await seen(where(team, "is_empty"))).slice(100, 103)).toEqual([
      "101",
      "103",
      "105",
    ]);
  });
});
