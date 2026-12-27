import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { convertCell, restoredCell } from "./cell-conversion";
import {
  assertCellValue,
  type CellColumn,
  type CellRefusal,
  readCellValue,
  peopleByName,
} from "./cell-values";
import type { ColumnConfig } from "./field-config";
import { FIELD_TYPES, WRITABLE_TYPES, type WritableType } from "./field-types";
import { PROPERTY_TIMEOUT, propertyRuns } from "./property.test-helpers";

vi.setConfig({ testTimeout: PROPERTY_TIMEOUT });

const REFUSALS: ReadonlySet<CellRefusal["code"]> = new Set([
  "value_too_long",
  "value_out_of_range",
  "value_mismatch",
  "ambiguous_number",
  "ambiguous_point",
  "ambiguous_date",
  "ambiguous_person",
  "invalid_cell",
]);

/** Zones with summer time, offsets past the hour, the date line; one unknown. */
const ZONES = [
  "UTC",
  "Europe/Paris",
  "America/New_York",
  "Pacific/Chatham",
  "Asia/Kathmandu",
  "Australia/Lord_Howe",
  "America/St_Johns",
  "Etc/GMT+12",
  "Pacific/Kiritimati",
  "Etc/Unknown",
];

const PEOPLE = new Map([
  ["ada@example.org", "00000000-0000-4000-8000-0000000000a1"],
  ["Bob Example", "00000000-0000-4000-8000-0000000000b2"],
]);

const optionNames = fc.uniqueArray(
  fc
    .string({
      unit: fc.constantFrom("a", "B", "é", ",", ";", " ", "1", "😀"),
      maxLength: 6,
    })
    .map((name) => name.trim())
    .filter((name) => name !== ""),
  { maxLength: 5 },
);

const decimal = fc
  .tuple(
    fc.constantFrom("", "-"),
    fc.bigInt({ min: 0n, max: 10n ** 12n }),
    fc.nat({ max: 999 }),
  )
  .map(([sign, whole, fraction]) =>
    fraction === 0
      ? `${sign}${whole}`
      : `${sign}${whole}.${String(fraction).padStart(3, "0").replace(/0+$/, "")}`,
  )
  .map((text) => (text === "-0" ? "0" : text));

function configOf(type: WritableType): fc.Arbitrary<ColumnConfig> {
  const date = fc.record(
    {
      format: fc.constantFrom("iso", "eu", "us", "long", "relative"),
      timeZone: fc.constantFrom(...ZONES),
    },
    { requiredKeys: [] },
  );
  switch (type) {
    case "text":
      return fc.record(
        {
          maxLength: fc.integer({ min: 1, max: 12 }),
          mask: fc.constantFrom("###", "AA-##", "\\#**", "(###) ###"),
        },
        { requiredKeys: [] },
      );
    case "number":
      return fc
        .tuple(
          fc.option(decimal, { nil: undefined }),
          fc.option(decimal, { nil: undefined }),
        )
        .map(([min, max]) => ({
          ...(min === undefined ? {} : { min }),
          ...(max === undefined ? {} : { max }),
        }));
    case "rating":
      return fc.record(
        { ratingMax: fc.integer({ min: 1, max: 10 }) },
        { requiredKeys: [] },
      );
    case "date":
    case "datetime":
      return fc.record({ date }, { requiredKeys: [] });
    case "single_select":
    case "multi_select":
      return optionNames.map((names) => ({
        options: names.map((name) => ({ name, color: "gray" as const })),
      }));
    case "user":
      return fc.record({ multiple: fc.boolean() }, { requiredKeys: [] });
    default:
      return fc.constant({});
  }
}

const column: fc.Arbitrary<CellColumn> = fc
  .constantFrom(...WRITABLE_TYPES)
  .chain((fieldType) =>
    fc.record({
      fieldType: fc.constant(fieldType),
      config: configOf(fieldType),
      instantDigits: fc.option(fc.integer({ min: 0, max: 6 }), {
        nil: undefined,
      }),
    }),
  )
  .map(({ instantDigits, ...rest }) =>
    instantDigits === undefined ? rest : { ...rest, instantDigits },
  );

/** Pieces of what people type in a cell: numbers, days, times, words, lists. */
const typed = fc.string({
  unit: fc.constantFrom(
    "0",
    "1",
    "2",
    "3",
    "9",
    "12",
    "2026",
    "/",
    "-",
    ".",
    ",",
    ";",
    " ",
    ":",
    "T",
    "Z",
    "+",
    "am",
    "PM",
    "e",
    "Jan",
    "mars",
    "1st",
    "\n",
    "\r\n",
    "€",
    "%",
    "★",
    "#",
    "a",
    "B",
    "é",
    "true",
    "oui",
    "x",
    "1d",
    "ada@example.org",
    "Bob Example",
    "{",
    "}",
    "[",
    "]",
    '"',
    "\u0000",
    "\uD800",
  ),
  maxLength: 12,
});

const isoLike = fc
  .tuple(
    fc.integer({ min: 0, max: 10_000 }),
    fc.integer({ min: 0, max: 13 }),
    fc.integer({ min: 0, max: 32 }),
    fc.option(
      fc.tuple(
        fc.integer({ min: 0, max: 25 }),
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 0, max: 61 }),
        fc.constantFrom("", ".5", ".123456", ".1234567"),
        fc.constantFrom("Z", "+00:00", "+05:45", "-12:00", "+14:00", "+2", ""),
      ),
      { nil: undefined },
    ),
  )
  .map(([year, month, day, time]) => {
    const pad = (value: number, size = 2) => String(value).padStart(size, "0");
    const dayText = `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
    if (!time) return dayText;
    const [hour, minute, second, fraction, zone] = time;
    return `${dayText}T${pad(hour)}:${pad(minute)}:${pad(second)}${fraction}${zone}`;
  });

const generic = fc.oneof(
  { weight: 4, arbitrary: typed },
  { weight: 2, arbitrary: isoLike },
  fc.string(),
  fc.double(),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.oneof(typed, fc.integer(), fc.constant(null)), { maxLength: 4 }),
  fc.jsonValue({ maxDepth: 2 }),
);

const hex = fc.string({
  unit: fc.constantFrom(..."0123456789abcdefABCDEFg".split("")),
  minLength: 2,
  maxLength: 7,
});
const degrees = fc
  .tuple(
    fc.constantFrom("", "-", "+"),
    fc.integer({ min: 0, max: 200 }),
    fc.option(fc.nat({ max: 99_999_999 }), { nil: undefined }),
    fc.constantFrom(".", ","),
  )
  .map(
    ([sign, whole, decimals, mark]) =>
      `${sign}${String(whole)}${decimals === undefined ? "" : `${mark}${String(decimals)}`}`,
  );
const uuid = fc
  .uuid()
  .chain((id) => fc.constantFrom(id, id.toUpperCase(), ` ${id} `));
const grouped = fc
  .tuple(
    fc.constantFrom("", "-", "+", "€", "$ "),
    fc.array(fc.nat({ max: 999 }), { minLength: 1, maxLength: 4 }),
    fc.constantFrom(",", ".", " ", ""),
    fc.option(fc.nat({ max: 9999 }), { nil: undefined }),
    fc.constantFrom(".", ","),
  )
  .map(
    ([sign, groups, separator, decimals, mark]) =>
      `${sign}${groups.map((group, at) => (at === 0 ? String(group) : String(group).padStart(3, "0"))).join(separator)}${decimals === undefined ? "" : `${mark}${String(decimals)}`}`,
  );
const day = fc
  .tuple(
    fc.integer({ min: 1, max: 31 }),
    fc.integer({ min: 1, max: 12 }),
    fc.integer({ min: 1, max: 9999 }),
    fc.constantFrom("/", ".", "-"),
  )
  .map(
    ([first, second, year, separator]) =>
      `${String(first)}${separator}${String(second)}${separator}${String(year).padStart(4, "0")}`,
  );
const clock = fc
  .tuple(
    fc.integer({ min: 0, max: 24 }),
    fc.integer({ min: 0, max: 59 }),
    fc.constantFrom("", ":30", ":59.999999", ":00.1234567"),
    fc.constantFrom("", " am", " PM", "p.m."),
  )
  .map(
    ([hour, minute, second, meridiem]) =>
      `${String(hour)}:${String(minute).padStart(2, "0")}${second}${meridiem}`,
  );

/** Input aimed at the field: what its own readers are made to take. */
function aimedAt(target: CellColumn): fc.Arbitrary<unknown> {
  const names = (target.config.options ?? []).map((option) => option.name);
  const name =
    names.length === 0
      ? fc.constant("none")
      : fc
          .constantFrom(...names)
          .chain((option) =>
            fc.constantFrom(option, option.toUpperCase(), ` ${option} `),
          );
  switch (target.fieldType) {
    case "number":
    case "rating":
    case "duration":
      return fc.oneof(
        grouped,
        fc.constantFrom("★★★", "⭐", "1d 2:03", "12:30:15.5"),
      );
    case "date":
    case "datetime":
      return fc.oneof(
        day,
        isoLike,
        fc.tuple(day, clock).map(([on, at]) => `${on} ${at}`),
        fc.tuple(isoLike, clock).map(([on, at]) => `${on.slice(0, 10)}T${at}`),
        fc.constantFrom("March 3rd, 2026", "3 mars 2026", "1er janv. 2026"),
      );
    case "single_select":
      return name;
    case "multi_select":
      return fc.oneof(
        fc.array(name, { maxLength: 3 }),
        fc.array(name, { maxLength: 3 }).map((list) => list.join(", ")),
      );
    case "user":
      return fc.oneof(
        fc.array(fc.oneof(uuid, fc.constantFrom(...PEOPLE.keys())), {
          maxLength: 3,
        }),
        uuid,
        fc.constantFrom(...PEOPLE.keys()),
      );
    case "attachment":
      return fc.array(
        fc
          .string({
            unit: fc.constantFrom("a", "Z", "0", "_", "-"),
            minLength: 19,
            maxLength: 24,
          })
          .map((key) => `att${key}`),
        { maxLength: 3 },
      );
    case "color":
      return hex.chain((digits) =>
        fc.constantFrom(digits, `#${digits}`, ` #${digits} `),
      );
    case "email":
      return fc
        .tuple(
          fc.constantFrom("ada", "a.b+c", "", "x y"),
          fc.constantFrom("example.org", "mail.test", "test", "a..b.example"),
        )
        .map(([local, domain]) => `${local}@${domain}`);
    case "url":
      return fc
        .tuple(
          fc.constantFrom(
            "https://",
            "http://",
            "ftp://",
            "https://someone@",
            "//",
          ),
          fc.webPath(),
        )
        .map(([scheme, path]) => `${scheme}example.org${path}`);
    case "place":
      return fc
        .tuple(degrees, fc.constantFrom(",", ", ", ";", " ", "  "), degrees)
        .map(
          ([latitude, separator, longitude]) =>
            `${latitude}${separator}${longitude}`,
        );
    case "phone":
      return fc.string({
        unit: fc.constantFrom("+", "3", "0", " ", "(", ")", ".", "-", "x"),
        maxLength: 34,
      });
    default:
      return typed;
  }
}

const cell = column.chain((target) =>
  fc.tuple(fc.constant(target), fc.oneof(generic, aimedAt(target))),
);

const context = fc.record(
  {
    decimalMark: fc.constantFrom<"." | ",">(".", ","),
    dayOrder: fc.constantFrom<"day-first" | "month-first">(
      "day-first",
      "month-first",
    ),
    timeZone: fc.constantFrom(...ZONES),
  },
  { requiredKeys: [] },
);

const people = peopleByName(
  [...PEOPLE].map(([displayName, id]) => ({ id, displayName })),
);

describe("reading what a person types into a cell", () => {
  it("answers a value its field keeps or a refusal it names, and never throws", async () => {
    await fc.assert(
      fc.property(cell, context, ([target, input], reader) => {
        const reading = readCellValue(target, input, {
          ...reader,
          people,
        });
        if ("refused" in reading) {
          expect(REFUSALS).toContain(reading.refused.code);
        } else {
          expect(() => assertCellValue(target, reading.value)).not.toThrow();
        }
      }),
      propertyRuns(3000),
    );
  });

  it("reads a value it gave as that same value", async () => {
    const pointReader = context.map(({ decimalMark: _comma, ...rest }) => ({
      ...rest,
      // A comma's reader reads `1.234` two ways, and a kept number is
      // written with a point: only a point's reader takes one back.
      decimalMark: "." as const,
    }));
    await fc.assert(
      fc.property(cell, pointReader, ([target, input], reader) => {
        const first = readCellValue(target, input, { ...reader, people });
        if (!("value" in first)) return;
        const again = readCellValue(target, first.value, {
          ...reader,
          people,
        });
        // An empty list is a blank cell, as `null` is (`isBlankCell`).
        const blank = (value: unknown) =>
          Array.isArray(value) && value.length === 0 ? null : value;
        expect("value" in again ? blank(again.value) : again).toEqual(
          blank(first.value),
        );
      }),
      propertyRuns(3000),
    );
  });
});

describe("a value converted to another field's type", () => {
  const stored = fc.oneof(
    { weight: 4, arbitrary: typed },
    isoLike,
    day,
    grouped,
    fc.string(),
    fc.boolean(),
    fc.array(typed, { maxLength: 4 }),
  );

  it("is one the field keeps, nothing, or said not to fit; never a throw", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...FIELD_TYPES),
        column.chain((target) =>
          fc.tuple(
            fc.constant(target),
            fc.oneof(
              stored,
              aimedAt(target).filter(
                (value): value is string | string[] =>
                  typeof value === "string" ||
                  (Array.isArray(value) &&
                    value.every((item) => typeof item === "string")),
              ),
            ),
          ),
        ),
        fc.option(fc.constantFrom(...ZONES), { nil: undefined }),
        (from, [target, value], zone) => {
          const converted = convertCell(from, target, value, zone);
          if (converted !== undefined && converted !== null) {
            expect(() => assertCellValue(target, converted)).not.toThrow();
          }
          expect(() => restoredCell(target, value)).not.toThrow();
        },
      ),
      propertyRuns(3000),
    );
  });
});
