import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "../errors";
import {
  filterOperatorsFor,
  type FilterCondition,
  type FilterGroup,
  type FilterKind,
} from "../filter";
import type { FieldType } from "../field-types";
import { PROPERTY_TIMEOUT, propertyRuns } from "../property.test-helpers";
import type { EngineCatalog, EngineColumn, EngineTable } from "./engine";
import { buildAggregates, buildReadRows, describeColumns } from "./read";
import { HISTORY_ORIGIN } from "./zone-history";

vi.setConfig({ testTimeout: PROPERTY_TIMEOUT });

const ENGINES = [
  "postgres",
  "mysql",
  "mariadb",
  "sqlserver",
  "oracle",
] as const;
type Engine = (typeof ENGINES)[number];

const FIELDS: ReadonlyArray<readonly [string, FieldType]> = [
  ["title", "text"],
  ["amount", "number"],
  ["due", "date"],
  ["at", "datetime"],
  ["done", "boolean"],
  ["stage", "single_select"],
  ["tags", "multi_select"],
  ["owner", "user"],
];

const CLIENT_TYPES: Record<
  Exclude<Engine, "postgres">,
  Partial<Record<FieldType, string>>
> = {
  mysql: {
    text: "varchar(200)",
    number: "decimal(20,6)",
    date: "date",
    datetime: "datetime(6)",
    boolean: "tinyint(1)",
  },
  mariadb: {
    text: "varchar(200)",
    number: "decimal(20,6)",
    date: "date",
    datetime: "datetime(6)",
    boolean: "tinyint(1)",
  },
  sqlserver: {
    text: "nvarchar(200)",
    number: "decimal(20,6)",
    date: "date",
    datetime: "datetime2",
    boolean: "bit",
  },
  oracle: {
    text: "VARCHAR2(200)",
    number: "NUMBER(20,6)",
    date: "DATE",
    datetime: "TIMESTAMP(6)",
    boolean: "NUMBER(1)",
  },
};

function catalogOn(engine: Engine): EngineCatalog {
  const physical = engine === "postgres" ? undefined : CLIENT_TYPES[engine];
  const columns: EngineColumn[] = FIELDS.filter(
    ([, type]) => physical === undefined || physical[type] !== undefined,
  ).map(([name, fieldType]) => ({
    id: name,
    name,
    label: name,
    fieldType,
    config:
      fieldType === "single_select" || fieldType === "multi_select"
        ? { options: [{ name: "Open", color: "green" }] }
        : {},
    ...(physical
      ? { physical: { name, type: physical[fieldType] ?? "", zone: "UTC" } }
      : {}),
  }));
  const table: EngineTable = {
    id: "00000000-0000-4000-8000-0000000000e1",
    storage: physical ? "external" : "native",
    physicalName: "t_ledger",
    primaryColumn: "title",
    columns,
    ...(physical
      ? {
          external: {
            sourceId: "s",
            dialect: engine as Exclude<Engine, "postgres">,
            schema: "app",
            name: "ledger",
            key: ["title"],
          },
        }
      : {}),
  };
  return { table, tables: new Map([[table.id, table]]), readable: () => true };
}

/** What every value a reader sends starts with, so that the SQL text can be searched for it. */
const MARK = "Zq9x";

const marked = fc
  .string({
    unit: fc.oneof(
      fc.constantFrom(
        "'",
        '"',
        "\\",
        "%",
        "_",
        ";",
        "--",
        "$1",
        "$'",
        "\u0000",
        " ",
        "é",
      ),
      fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 }),
    ),
    maxLength: 10,
  })
  .map((text) => `${MARK}${text}`);

/**
 * Days and numbers no SQL text holds on its own: MySQL counts the changes of
 * a zone's clock from a day of its own, in seconds of ten digits.
 */
const markedDay = fc
  .date({
    min: new Date("1001-01-01T00:00:00Z"),
    max: new Date("1899-12-31T00:00:00Z"),
    noInvalidDate: true,
  })
  .map((day) => day.toISOString().slice(0, 10))
  .filter((day) => !HISTORY_ORIGIN.startsWith(day));
const markedNumber = fc
  .integer({ min: 100_000_000_007, max: 999_999_999_999 })
  .chain((whole) =>
    fc.constantFrom(whole, -whole, whole + 0.25, `${String(whole)}.125`),
  );

/** A hostile name, which must be refused before it reaches SQL. */
const hostileName = fc.constantFrom(
  'title"; drop table t_ledger; --',
  "Title",
  "tableurdb_seq",
  "__proto__",
  "constructor",
  "t i t l e",
  "",
);

function valueFor(
  kind: FilterKind,
  op: string,
): fc.Arbitrary<FilterCondition["value"]> {
  if (op === "is_empty" || op === "is_not_empty") return fc.constant(undefined);
  if (op === "is_between") {
    return kind === "number"
      ? fc
          .tuple(markedNumber, markedNumber)
          .map(([from, to]) => [String(from), String(to)])
      : fc.tuple(markedDay, markedDay).map(([from, to]) => [from, to]);
  }
  switch (kind) {
    case "number":
      return markedNumber;
    case "boolean":
      return fc.boolean();
    case "date":
    case "datetime":
      return fc.oneof(
        markedDay,
        markedDay.map((date) => ({ mode: "exact" as const, date })),
        fc.record({
          mode: fc.constantFrom(
            "today",
            "past_days",
            "next_days",
            "this_month",
            "days_ago",
          ),
          days: fc.integer({ min: 0, max: 36_500 }),
        }),
      );
    case "text":
      return op === "is_any_of" || op === "is_none_of"
        ? fc.array(marked, { minLength: 1, maxLength: 3 })
        : marked;
    default:
      return op === "contains" || op === "not_contains"
        ? marked
        : fc.array(marked, { minLength: 1, maxLength: 3 });
  }
}

function conditionOn(catalog: EngineCatalog): fc.Arbitrary<FilterCondition> {
  const kinds = new Map(
    describeColumns(catalog).map((column) => [column.name, column.kind]),
  );
  return fc.constantFrom(...kinds.keys()).chain((column) => {
    const kind = kinds.get(column) ?? "text";
    return fc
      .constantFrom(...filterOperatorsFor(kind))
      .chain((op) =>
        fc.record({
          column: fc.constant(column),
          op: fc.constant(op),
          value: valueFor(kind, op),
        }),
      )
      .map(({ value, ...rest }) =>
        value === undefined ? rest : { ...rest, value },
      );
  });
}

function filterOn(catalog: EngineCatalog): fc.Arbitrary<FilterGroup> {
  const condition = fc.oneof(
    { weight: 9, arbitrary: conditionOn(catalog) },
    hostileName.map((column) => ({
      column,
      op: "is" as const,
      value: `${MARK}x`,
    })),
  );
  return fc.letrec<{ group: FilterGroup }>((tie) => ({
    group: fc.record({
      conjunction: fc.constantFrom<"and" | "or">("and", "or"),
      conditions: fc.array(
        fc.oneof({ depthSize: "small" }, condition, tie("group")),
        { maxLength: 4 },
      ),
    }),
  })).group;
}

/**
 * The days and the whole parts of the numbers a filter sends: none of
 * them is a text a statement holds on its own.
 */
function sentIn(group: FilterGroup): string[] {
  return group.conditions.flatMap((node): string[] => {
    if ("conditions" in node) return sentIn(node);
    const { value } = node;
    const items = Array.isArray(value)
      ? value
      : value !== null && typeof value === "object"
        ? "date" in value && value.date !== undefined
          ? [value.date]
          : []
        : [value];
    return items.flatMap((item) => {
      const text = String(item);
      const day = /^1[0-8]\d\d-\d\d-\d\d$/.exec(text)?.[0];
      const whole = /^-?([1-9]\d{8})(?:\.\d+)?$/.exec(text)?.[1];
      return [day, whole].filter((found) => found !== undefined);
    });
  });
}

/** Runs a builder: its SQL, or the AppError it refused with; anything else fails. */
function built(build: () => { text: string; values: unknown[] }) {
  try {
    return build();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
}

describe("a page read", () => {
  const anyNumber = fc.oneof(
    fc.constantFrom(-1, 0, 1, 999, 1_000, 1_001, 10_000_000, 10_000_001),
    fc.integer({ min: -3, max: 1_003 }),
    fc.integer({ min: 9_999_990, max: 10_000_010 }),
    fc.double(),
    fc.constantFrom(Number.NaN, Infinity, -Infinity, 2 ** 53, 0.5, -0),
  );

  it("asks for 1 to 1,000 rows, as many as said, or is refused", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...ENGINES),
        anyNumber,
        fc.option(anyNumber, { nil: undefined }),
        (engine, limit, offset) => {
          const valid =
            Number.isInteger(limit) &&
            limit >= 1 &&
            limit <= 1_000 &&
            (offset === undefined ||
              (Number.isInteger(offset) &&
                offset >= 0 &&
                offset <= 10_000_000));
          const read = built(() =>
            buildReadRows(catalogOn(engine), {
              limit,
              ...(offset === undefined ? {} : { offset }),
            }),
          );
          if (read instanceof AppError) {
            expect(valid).toBe(false);
            expect(["invalid_limit", "invalid_offset"]).toContain(read.code);
            return;
          }
          expect(valid).toBe(true);
          // `-0 + 0` is 0: a page that skips minus nothing skips nothing.
          const skipped = (offset ?? 0) + 0;
          if (engine === "postgres") {
            expect(
              read.values.slice(-2).map((value) => Number(value) + 0),
            ).toEqual([limit, skipped]);
            expect(read.text).toMatch(
              / limit \$\d+ offset \$\d+\) q order by /,
            );
          } else {
            expect(read.text).toMatch(
              new RegExp(
                `( limit ${String(limit)} offset ${String(skipped)}| offset ${String(skipped)} rows fetch next ${String(limit)} rows only)`,
              ),
            );
          }
        },
      ),
      propertyRuns(2000),
    );
  });

  it("binds every value a reader sends, and refuses a name no field has", async () => {
    const spec = fc.constantFrom(...ENGINES).chain((engine) => {
      const catalog = catalogOn(engine);
      const names = catalog.table.columns.map((column) => column.name);
      return fc.record({
        engine: fc.constant(engine),
        filter: filterOn(catalog),
        search: fc.option(marked, { nil: undefined }),
        sort: fc.array(
          fc.record({
            column: fc.oneof(
              { weight: 9, arbitrary: fc.constantFrom(...names) },
              hostileName,
            ),
            direction: fc.constantFrom<"asc" | "desc">("asc", "desc"),
          }),
          { maxLength: 2 },
        ),
        timeZone: fc.constantFrom(
          "UTC",
          "Europe/Paris",
          "Pacific/Chatham",
          "Etc/Unknown",
          "Zq9x'zone",
        ),
      });
    });
    await fc.assert(
      fc.property(spec, ({ engine, filter, search, sort, timeZone }) => {
        const catalog = catalogOn(engine);
        const asked = {
          filter,
          sort,
          timeZone,
          me: `${MARK}-me`,
          ...(search === undefined ? {} : { search }),
        };
        const statements = [
          built(() => buildReadRows(catalog, { ...asked, limit: 50 })),
          built(() =>
            buildAggregates(catalog, asked, [
              { column: "title", fn: "count_unique" },
            ]),
          ),
        ];
        for (const statement of statements) {
          if (statement instanceof AppError) continue;
          expect(statement.text).not.toContain(MARK);
          for (const sent of sentIn(filter)) {
            expect(statement.text).not.toContain(sent);
          }
        }
      }),
      propertyRuns(1500),
    );
  });
});
