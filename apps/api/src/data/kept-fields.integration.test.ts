/**
 * A field kept beside a client's rows (ADR 0046) is filtered as any other:
 * the same values written in one of TableurDB's own tables and kept as a
 * client row's, every operator of every type must choose the same rows.
 */
import {
  buildKeptRows,
  filterOperatorsFor,
  type EngineCatalog,
  type FilterCondition,
  type FilterOperator,
  type FilterValue,
  storedValueKind,
} from "@tableurdb/core";
import { runStatement } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseWorld, type BaseWorld } from "../trpc/base-world.test-helpers.js";
import { loadEngine } from "./engine.js";
import { readPage } from "./rows.js";

const DAY = 86_400_000;
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (days: number) =>
  new Date(Date.now() - days * DAY).toISOString();
const options = ["Red", "Blue", "Green"];

/** A field of each type that can be kept, its cells, and what is looked for. */
const FIELDS = {
  text: { cells: ["Paid", "paid late", "50%", ""], asked: ["paid", "50%"] },
  long_text: { cells: ["One\ntwo", "Three", null], asked: ["two"] },
  number: { cells: ["12.50", "12.5", "-3", "0"], asked: ["12.50", 12.5, "0"] },
  boolean: { cells: [true, false, null], asked: [true, false] },
  date: {
    cells: [today, daysAgo(3).slice(0, 10), "2020-02-29"],
    asked: [
      { mode: "today" },
      { mode: "past_week" },
      { mode: "exact", date: "2020-02-29" },
    ],
  },
  datetime: {
    cells: [daysAgo(0), daysAgo(3), "2020-02-28T23:30:00.000Z"],
    asked: [{ mode: "past_week" }, { mode: "exact", date: "2020-02-29" }],
  },
  single_select: { cells: ["Red", "Blue", null], asked: ["Red", ["Red"]] },
  multi_select: {
    cells: [["Red"], ["Red", "Blue"], []],
    asked: [["Red"], ["Red", "Blue"], "re"],
  },
  email: { cells: ["Ada@example.org", null], asked: ["ada@example.org"] },
  url: { cells: ["https://example.org/a", null], asked: ["example"] },
  phone: { cells: ["+33 1 02 03 04 05", null], asked: ["02"] },
  color: { cells: ["#1f3fae", null], asked: ["#1F3FAE"] },
  place: { cells: ["48.8566,2.3522", null], asked: ["48.8566,2.3522"] },
  json: { cells: ['{"a": 1}', "[2]", null], asked: ["a", "[2]"] },
  rating: { cells: [3, 5, null], asked: [3] },
  duration: { cells: [90, 3600, null], asked: [90] },
  user: { cells: ["me", null], asked: [["me"]] },
} satisfies Record<
  string,
  { cells: readonly unknown[]; asked: readonly unknown[] }
>;
type Kept = keyof typeof FIELDS;
const TYPES = Object.keys(FIELDS) as Kept[];
/** Half past eleven at night on 29 February in New York, 1 March in Paris. */
const LATE_THERE = "2020-03-01T04:30:00.000Z";
const COUNT = Math.max(...TYPES.map((type) => FIELDS[type].cells.length));

describe("a field kept beside a client's rows", () => {
  let world: BaseWorld;
  let engine: EngineCatalog;
  let ids: string[] = [];
  let tableId = "";

  beforeAll(async () => {
    world = await baseWorld("kept_fields", "Orders");
    const { catalog, rows } = world.owner.call();
    tableId = (
      await catalog.createTable({
        baseId: world.baseId,
        name: "Orders",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          ...TYPES.map((type) => ({
            name: `f_${type}`,
            label: type,
            fieldType: type,
            ...(type.endsWith("_select") ? { config: { options } } : {}),
          })),
          {
            name: "f_there",
            label: "there",
            fieldType: "datetime",
            config: { date: { timeZone: "America/New_York" } },
          },
        ],
      })
    ).id;
    const cell = (type: Kept, at: number): unknown => {
      const value = (FIELDS[type].cells as readonly unknown[])[at];
      return value === "me" ? [world.ownerId] : value;
    };
    for (let at = 0; at < COUNT; at += 1) {
      await rows.insert({
        tableId,
        values: {
          ...Object.fromEntries(
            TYPES.flatMap((type) => {
              const value = cell(type, at);
              return value === undefined || value === null
                ? []
                : [[`f_${type}`, value]];
            }),
          ),
          ...(at === 0 ? { f_there: LATE_THERE } : {}),
        },
      });
    }
    // One whose cells were never written: a client's row with nothing kept.
    await rows.insert({ tableId, values: { title: "Nothing kept" } });
    engine = (await loadEngine(world.db, tableId, () => true)).engine;
    const page = await readPage(
      world.db,
      engine,
      { limit: 100, timeZone: "Europe/Paris" },
      { total: false },
    );
    ids = page.rows.map((row) => row.id);
    for (const row of page.rows) {
      if (row.title === "Nothing kept") continue;
      await world.db
        .insertInto("externalEnrichmentValues")
        .values({
          tableId,
          rowId: row.id,
          values: JSON.stringify(
            Object.fromEntries(
              engine.table.columns
                .filter((column) => column.name.startsWith("f_"))
                .map((column) => [column.id, row[column.name] ?? null]),
            ),
          ) as never,
        })
        .execute();
    }
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  const asked = {
    timeZone: "Europe/Paris",
    get me() {
      return world.ownerId;
    },
  };
  const own = async (condition: FilterCondition) => {
    const page = await readPage(
      world.db,
      engine,
      {
        limit: 100,
        ...asked,
        me: world.ownerId,
        filter: { conjunction: "and", conditions: [condition] },
      },
      { total: false },
    );
    return page.rows.map((row) => row.id).sort();
  };
  const kept = async (condition: FilterCondition) => {
    const column = engine.table.columns.find(
      ({ name }) => name === condition.column,
    );
    if (!column) throw new Error("no column");
    const read = buildKeptRows({
      tableId,
      column,
      condition,
      weekStart: engine.weekStart,
      limit: 100,
      ...asked,
      me: world.ownerId,
    });
    // Nothing to narrow by: every row stays.
    if (!read) return [...ids].sort();
    const found = new Set(
      (await runStatement<{ row_id: string }>(world.db, read)).map(
        (row) => row.row_id,
      ),
    );
    return ids.filter((id) => found.has(id) !== read.leavesOut).sort();
  };

  it.each(TYPES)("chooses the rows a %s field chooses", async (type) => {
    const column = `f_${type}`;
    let compared = 0;
    for (const op of filterOperatorsFor(storedValueKind(type))) {
      for (const value of valuesFor(op, FIELDS[type].asked)) {
        const condition = {
          column,
          op,
          ...(value === undefined ? {} : { value }),
        };
        expect(await kept(condition), JSON.stringify(condition)).toEqual(
          await own(condition),
        );
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(0);
  });

  it.each(["monday", "sunday", "saturday"] as const)(
    "reads the weeks of an instance whose weeks start on a %s",
    async (weekStart) => {
      const whole = engine;
      engine = { ...engine, weekStart };
      try {
        for (const mode of ["this_week", "last_week", "next_week"] as const) {
          const condition = {
            column: "f_date",
            op: "is" as const,
            value: { mode },
          };
          expect(await kept(condition)).toEqual(await own(condition));
        }
      } finally {
        engine = whole;
      }
    },
  );

  it("asks about the rows named and no other, however many match", async () => {
    const column = engine.table.columns.find(({ name }) => name === "f_text");
    if (!column) throw new Error("no column");
    const among = async (rowIds?: readonly string[]) => {
      const read = buildKeptRows({
        tableId,
        column,
        condition: { column: "f_text", op: "is_not_empty" },
        rowIds,
        weekStart: undefined,
        limit: 100,
      });
      if (!read) throw new Error("nothing asked");
      const found = await runStatement<{ row_id: string }>(world.db, read);
      return found.map((row) => row.row_id);
    };
    const every = await among();
    expect(every.length).toBeGreaterThan(1);
    expect(await among(every.slice(0, 1))).toEqual(every.slice(0, 1));
    expect(await among([])).toEqual([]);
  });

  it("counts the days of a field that keeps its own zone there", async () => {
    const on = (op: FilterOperator, date: string) => ({
      column: "f_there",
      op,
      value: { mode: "exact" as const, date },
    });
    expect(await kept(on("is", "2020-02-29"))).toHaveLength(1);
    expect(await kept(on("is", "2020-03-01"))).toEqual([]);
    for (const op of filterOperatorsFor("datetime")) {
      for (const value of valuesFor(op, [
        { mode: "exact", date: "2020-02-29" },
        { mode: "exact", date: "2020-03-01" },
        { mode: "today" },
      ])) {
        const condition = {
          column: "f_there",
          op,
          ...(value === undefined ? {} : { value }),
        };
        expect(await kept(condition), JSON.stringify(condition)).toEqual(
          await own(condition),
        );
      }
    }
  });

  it("refuses what the field does not compare by", () => {
    const column = engine.table.columns.find(({ name }) => name === "f_number");
    if (!column) throw new Error("no column");
    expect(() =>
      buildKeptRows({
        tableId,
        column,
        condition: { column: "f_number", op: "contains", value: "1" },
        weekStart: undefined,
        limit: 1,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_filter" }));
  });
});

/** The values to ask an operator for: none, a range, or each of `asked`. */
function valuesFor(
  op: FilterOperator,
  asked: readonly unknown[],
): Array<FilterValue | undefined> {
  if (op === "is_empty" || op === "is_not_empty") return [undefined];
  if (op === "is_between") {
    // A range of days is two dates, never a period.
    const [first] = asked;
    const end =
      typeof first === "string" || typeof first === "number"
        ? String(first)
        : "2020-02-29";
    return [[end, end]];
  }
  // A value the field cannot use narrows nothing, kept or not.
  return [undefined, ...(asked as readonly FilterValue[])];
}
