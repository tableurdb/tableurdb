import { randomBytes } from "node:crypto";
import {
  AppError,
  buildAddForeignKeyColumn,
  buildCreateJunction,
  buildCreateTable,
  buildReadRows,
  describeColumns,
  evaluateFilter,
  filterOperatorsFor,
  heldIn,
  parseFormula,
  type EngineCatalog,
  type EngineColumn,
  type EngineTable,
  type FilterCondition,
  type FilterValue,
} from "@tableurdb/core";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { runRows, withAudit } from "./audit-context.js";

/**
 * A view's colour rules and a form's conditions are read in the application
 * (`evaluateFilter`), a view's filter by the database. Both are written in
 * one editor, so both must keep the same rows: every operator of every kind
 * is asked of both here, over the same rows, each value among them blank.
 */
const suffix = randomBytes(6).toString("hex");
const targetId = "aaaaaaaa-0000-4000-8000-000000000011";
const tableId = "aaaaaaaa-0000-4000-8000-000000000012";
const ME = "bbbbbbbb-0000-4000-8000-000000000001";
const OTHER = "bbbbbbbb-0000-4000-8000-000000000002";
const ACME = "cccccccc-0000-4000-8000-000000000001";
const BETA = "cccccccc-0000-4000-8000-000000000002";
const BLANK = "cccccccc-0000-4000-8000-000000000003";
const ZONE = "Pacific/Auckland";

const stored = (
  name: string,
  fieldType: EngineColumn["fieldType"],
): EngineColumn => ({
  id: `c_${name}`,
  name,
  label: name,
  fieldType,
  config: {},
});

/** What the rows linked through `partners` hold in their field `target`. */
const partners = (name: string, target: string): EngineColumn => ({
  ...stored(name, "lookup"),
  config: { relation: "partners", target },
});

const target: EngineTable = {
  id: targetId,
  storage: "native",
  physicalName: `t_target_${suffix}`,
  primaryColumn: "name",
  columns: [
    stored("name", "text"),
    stored("score", "number"),
    stored("born", "date"),
    stored("active", "boolean"),
    stored("met", "datetime"),
    stored("holders", "user"),
    stored("labels", "multi_select"),
  ],
};

const own: EngineColumn[] = [
  stored("title", "text"),
  stored("amount", "number"),
  stored("done", "boolean"),
  stored("due", "date"),
  stored("at", "datetime"),
  stored("tags", "multi_select"),
  stored("people", "user"),
];

const table: EngineTable = {
  id: tableId,
  storage: "native",
  physicalName: `t_filtered_${suffix}`,
  primaryColumn: "title",
  columns: [
    ...own,
    stored("maker", "created_by"),
    {
      ...stored("client", "relation_one_to_many"),
      relation: {
        kind: "one_to_many",
        direction: "forward",
        targetTableId: targetId,
        fkColumn: "client",
      },
    },
    {
      ...stored("partners", "relation_many_to_many"),
      relation: {
        kind: "many_to_many",
        direction: "forward",
        targetTableId: targetId,
        junction: `j_filtered_${suffix}`,
      },
    },
    partners("partner_names", "name"),
    partners("partner_scores", "score"),
    partners("partner_births", "born"),
    partners("partner_active", "active"),
    partners("partner_met", "met"),
    partners("partner_holders", "holders"),
    partners("partner_labels", "labels"),
    {
      ...stored("double", "formula"),
      config: {
        expr: parseFormula(
          "{amount} * 2",
          own.map((column) => ({ name: column.name, label: column.label })),
        ),
      },
    },
  ],
};

const PERIODS = [
  "today",
  "yesterday",
  "tomorrow",
  "this_week",
  "last_week",
  "next_week",
  "past_week",
  "this_month",
  "last_month",
  "next_month",
  "past_month",
  "this_year",
  "last_year",
  "next_year",
  "past_year",
] as const;
const DATES = [
  "",
  "2026-02-28",
  "not a day",
  ...PERIODS.map((mode) => ({ mode })),
  ...(["days_ago", "days_from_now", "past_days", "next_days"] as const).flatMap(
    (mode) => [{ mode, days: 3 }, { mode }],
  ),
  { mode: "exact", date: "2026-02-28" },
  ["2026-01-01", "2026-12-31"],
  ["", "2026-02-28"],
  ["2026-02-28", ""],
] as FilterValue[];
const TEXTS: FilterValue[] = [
  "",
  "Acme",
  "acme",
  "c",
  "%",
  "_",
  "\\",
  "50%",
  "vip",
  "VIP",
  "me",
  ["me"],
  [ME],
  7,
  ["Acme", "vip"],
  ["acme"],
  [],
];
const IDS: FilterValue[] = [
  "",
  "me",
  ME,
  OTHER,
  ACME,
  ["me", OTHER],
  [ACME, BETA],
  [OTHER],
];

/** What an editor, or an API, may leave as a condition's value, by kind. */
const VALUES: Record<string, FilterValue[]> = {
  text: TEXTS,
  number: [
    "",
    0,
    7,
    "7",
    "7.50",
    "-1",
    1e-7,
    "x",
    ["1", "7"],
    ["", "7"],
    ["7", ""],
    ["", ""],
  ],
  boolean: [true, false, ""],
  date: DATES,
  datetime: DATES,
  options: [...TEXTS, ["vip", "new"], ["new", "vip"], ["vip"]],
  users: IDS,
  user: IDS,
  links: [...IDS, "Acme", "acme", "cm", "%", "eta"],
  array: [
    ...TEXTS,
    "5",
    "7.5",
    "2026",
    "2026-02-28",
    ["5"],
    ["7.5", "1"],
    "true",
    "f",
    ["true"],
    ["true", "false"],
    "08:30:15.25",
    ...IDS,
  ],
};

describe("a filter read in the application keeps the rows PostgreSQL keeps", () => {
  let catalog: EngineCatalog = {
    table,
    tables: new Map([[targetId, target]]),
    readable: () => true,
  };
  let pool: pg.Pool;
  let close: (() => Promise<void>) | undefined;

  const read = async (condition?: FilterCondition) => {
    const statement = buildReadRows(catalog, {
      limit: 1000,
      timeZone: ZONE,
      me: ME,
      ...(condition
        ? { filter: { conjunction: "and", conditions: [condition] } }
        : {}),
    });
    const { rows } = await pool.query<Record<string, unknown>>(statement.text, [
      ...statement.values,
    ]);
    // As a page receives them.
    return JSON.parse(JSON.stringify(rows)) as Record<string, unknown>[];
  };

  /** The ids a condition keeps, or null when its value is refused. */
  const keptBy = async (condition: FilterCondition) => {
    try {
      return new Set((await read(condition)).map((row) => row.id));
    } catch (error) {
      if (error instanceof AppError && error.code === "invalid_filter") {
        return null;
      }
      throw error;
    }
  };

  beforeAll(async () => {
    const created = await createTestDatabase("filtereval");
    pool = created.pool;
    await created.db
      .insertInto("users")
      .values([
        { id: ME, email: "me@example.org", displayName: "Me" },
        { id: OTHER, email: "other@example.org", displayName: "Other" },
      ])
      .execute();
    const write = (id: string, text: string) =>
      withAudit(created.db, { userId: ME, tableId: id }, (tx) =>
        runRows(tx, { text, values: [] }),
      );
    close = created.close;
    for (const statement of [
      ...buildCreateTable({
        table: target.physicalName,
        columns: target.columns,
      }),
      ...buildCreateTable({ table: table.physicalName, columns: own }),
      buildAddForeignKeyColumn({
        table: table.physicalName,
        column: "client",
        targetTable: target.physicalName,
      }),
      ...buildCreateJunction({
        junction: `j_filtered_${suffix}`,
        leftTable: table.physicalName,
        rightTable: target.physicalName,
      }),
    ]) {
      await pool.query(statement.text, [...statement.values]);
    }
    await write(
      targetId,
      `insert into "${target.physicalName}" (id, name, score, born, active, met, holders, labels) values
        ('${ACME}', 'Acme', 5, '2026-02-28', true, '2026-02-28T11:00:00Z', '{${ME}}', '{me}'),
        ('${BETA}', 'BETA 50%', 7.5, null, false, '2026-01-05T08:30:15.25Z', '{${OTHER}}', '{vip,new}'),
        ('${BLANK}', '', null, null, null, null, null, null)`,
    );
    await write(
      tableId,
      `insert into "${table.physicalName}"
        (title, amount, done, due, at, tags, people, client, tableurdb_created_by)
      select * from (values
        (null::text, null::numeric, null::boolean, null::date,
          null::timestamptz, null::text[], null::uuid[], null::uuid, null::uuid),
        ('', 0, false, '2026-02-28', '2026-02-28T10:59:59Z', '{}', '{}',
          null, null),
        ('Acme', 7, true, '2026-03-01', '2026-02-28T11:00:00Z', '{vip}',
          '{${ME}}', '${ACME}', '${ME}'),
        ('ACME 50%', 7.5, true, '2024-02-29', '2026-02-27T11:00:00Z',
          '{vip,new}', '{${ME},${OTHER}}', '${BETA}', '${OTHER}'),
        ('a_b\\c', -1, false, '2026-12-31', now(), '{Acme,new}', '{${OTHER}}',
          null, '${ME}'),
        ('7', 0.0000001, true, '2026-01-01', '2027-01-01T00:00:00Z',
          '{50%}', null, null, null),
        ('me', 1, true, '2026-01-01', '2027-01-01T00:00:00Z',
          '{me}', null, null, null)
      ) v`,
    );
    // A row on each day around today, and on the days its periods turn.
    await write(
      tableId,
      `insert into "${table.physicalName}" (title, due, at)
      select 'day ' || n, day, day::timestamp at time zone '${ZONE}'
      from (select n, (now() at time zone '${ZONE}')::date + n as day
        from generate_series(-800, 800) n) d
      where abs(n) <= 40 or extract(day from day) in (1, 2, 28, 29, 30, 31)
        or to_char(day, 'MMDD') = to_char(now() at time zone '${ZONE}', 'MMDD')`,
    );
    await write(
      tableId,
      `insert into "j_filtered_${suffix}"
      select r.id, t.id from "${table.physicalName}" r, "${target.physicalName}" t
      where (r.title = 'Acme' and t.id = '${ACME}')
        or (r.title = 'ACME 50%')
        or (r.title = 'a_b\\c' and t.id = '${BLANK}')`,
    );
  });

  afterAll(async () => {
    await close?.();
  });

  it("over every operator of every kind, and every value an editor leaves", async () => {
    const columns = describeColumns(catalog);
    const kinds = new Map(columns.map((item) => [item.name, item.kind]));
    const people = new Set(
      table.columns
        .filter((column) => heldIn(catalog, column)?.keys === "people")
        .map((column) => column.name),
    );
    expect(people).toContain("partner_holders");
    const rows = await read();
    // Blanks alone are nothing: the row says so, and so does its cell.
    const blanks = rows.find((row) => row.title === "a_b\\c");
    expect(blanks?.partner_scores).toEqual([null]);
    // Every row is on the page: none is compared against a cut page.
    expect(rows.length).toBeGreaterThan(300);
    expect(rows.length).toBeLessThan(1000);
    const differences: string[] = [];
    for (const { name, kind } of columns) {
      for (const op of filterOperatorsFor(kind)) {
        const blank = op === "is_empty" || op === "is_not_empty";
        for (const value of blank ? [undefined] : (VALUES[kind] ?? [])) {
          const condition = { column: name, op, value } as FilterCondition;
          const alone = {
            conjunction: "and" as const,
            conditions: [condition],
          };
          const kept = await keptBy(condition);
          const now = new Date();
          const off = rows.filter((row) => {
            const read = evaluateFilter(alone, row, {
              kinds,
              people,
              timeZone: ZONE,
              weekStart: undefined,
              me: ME,
              now,
            });
            // A value the database refuses constrains nothing here.
            return kept === null
              ? read !== null
              : (read ?? true) !== kept.has(row.id);
          });
          if (off.length > 0) {
            differences.push(
              `${name} (${kind}) ${op} ${JSON.stringify(value)}: ${String(off.length)}, as ${JSON.stringify(off[0]?.title)} ${JSON.stringify(off[0]?.[name])}, kept by the database: ${String(kept?.has(off[0]?.id))}`,
            );
          }
        }
      }
    }
    expect(differences).toEqual([]);
  }, 300_000);

  it.each(["monday", "sunday", "saturday"] as const)(
    "over the weeks of an instance whose weeks start on a %s",
    async (weekStart) => {
      const rows = await read();
      const whole = catalog;
      catalog = { ...catalog, weekStart };
      try {
        for (const column of ["due", "at"]) {
          const kinds = new Map(
            describeColumns(catalog).map((item) => [item.name, item.kind]),
          );
          for (const mode of ["this_week", "last_week", "next_week"] as const) {
            const condition = { column, op: "is" as const, value: { mode } };
            const kept = await keptBy(condition);
            const alone = {
              conjunction: "and" as const,
              conditions: [condition],
            };
            const context = { kinds, timeZone: ZONE, me: ME, weekStart };
            const here = rows.filter((row) =>
              evaluateFilter(alone, row, context),
            );
            // Seven days at least: the rows around today are one a day.
            expect(here.length).toBeGreaterThan(6);
            expect(new Set(here.map((row) => row.id))).toEqual(kept);
          }
        }
      } finally {
        catalog = whole;
      }
    },
  );
});
