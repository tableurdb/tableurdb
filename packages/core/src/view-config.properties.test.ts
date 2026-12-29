import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { FilterCondition, FilterGroup } from "./filter";
import { evaluateFilter } from "./filter-eval";
import { PROPERTY_TIMEOUT, propertyRuns } from "./property.test-helpers";
import { keepUnseenParts, viewConfigForReader } from "./view-config";

vi.setConfig({ testTimeout: PROPERTY_TIMEOUT });

const HIDDEN = ["pay", "bonus"];
const SEEN = ["team", "city", "grade"];
/** The field a change names, which no filter names before. */
const CHOSEN = "site";
const FIELDS = [...HIDDEN, ...SEEN, CHOSEN];

const on = (column: string): FilterCondition => ({
  column,
  op: "is",
  value: "yes",
});

type Node = FilterGroup["conditions"][number];

const { filter } = fc.letrec<{ node: Node; filter: FilterGroup }>((tie) => ({
  node: fc.oneof(
    { maxDepth: 2, depthIdentifier: "filter" },
    fc.constantFrom(...HIDDEN, ...SEEN).map(on),
    tie("filter"),
  ),
  filter: fc.record(
    {
      conjunction: fc.constantFrom("and" as const, "or" as const),
      conditions: fc.array(tie("node"), {
        minLength: 1,
        maxLength: 3,
        depthIdentifier: "filter",
      }),
    },
    { noNullPrototype: true },
  ),
}));

/** The filter with its `at`th condition on a field seen put through `change`. */
function changing(
  group: FilterGroup,
  at: number,
  change: (node: Node) => Node[],
): FilterGroup {
  let met = -1;
  const walk = (one: FilterGroup): FilterGroup => ({
    ...one,
    conditions: one.conditions.flatMap((node) => {
      if ("conjunction" in node) {
        const inner = walk(node);
        return inner.conditions.length > 0 ? [inner] : [];
      }
      if (HIDDEN.includes(node.column)) return [node];
      met += 1;
      return met === at ? change(node) : [node];
    }),
  });
  return walk(group);
}

const ROWS = Array.from({ length: 2 ** FIELDS.length }, (_, bits) =>
  Object.fromEntries(
    FIELDS.map((name, index) => [name, (bits >> index) & 1 ? "yes" : "no"]),
  ),
);
const context = {
  kinds: new Map(FIELDS.map((name) => [name, "text" as const])),
  timeZone: "UTC",
  weekStart: undefined,
};

/** The rows a filter keeps, by their place in `ROWS`; all without one. */
const rowsOf = (group: FilterGroup | undefined) =>
  ROWS.flatMap((row, index) =>
    group && evaluateFilter(group, row, context) === false ? [] : [index],
  );

const hidden = new Set(HIDDEN);

/** What is stored once a reader who does not see `HIDDEN` sends a change. */
function saved(stored: FilterGroup, meant: FilterGroup) {
  const sent = viewConfigForReader({ filter: meant }, hidden);
  return keepUnseenParts(
    { filter: stored },
    sent,
    { hidden, trashed: new Set(), fields: FIELDS },
    ["filter"],
  ).filter;
}

/** The fields seen that a filter names, one for each condition. */
const seenNames = (group: FilterGroup): string[] =>
  group.conditions.flatMap((node) =>
    "conjunction" in node
      ? seenNames(node)
      : SEEN.filter((name) => name === node.column),
  );

describe("a filter changed by someone who does not see all of it", () => {
  const cases = fc
    .tuple(filter, fc.nat({ max: 26 }))
    .map(([stored, pick]) => {
      const seen = seenNames(stored).length;
      return { stored, at: seen === 0 ? -1 : pick % seen };
    })
    .filter(({ at }) => at >= 0);

  it("means what the whole filter would, a condition changed", async () => {
    await fc.assert(
      fc.property(cases, ({ stored, at }) => {
        const meant = changing(stored, at, () => [on(CHOSEN)]);
        expect(rowsOf(saved(stored, meant))).toEqual(rowsOf(meant));
      }),
      propertyRuns(600),
    );
  });

  it("lets in no row the whole filter would keep out, a condition taken out", async () => {
    await fc.assert(
      fc.property(
        // Of two that look the same to them, nothing says which one went.
        cases.filter(({ stored }) => {
          const names = seenNames(stored);
          return new Set(names).size === names.length;
        }),
        ({ stored, at }) => {
          const meant = changing(stored, at, () => []);
          const direct = new Set(rowsOf(meant));
          const kept = rowsOf(saved(stored, meant));
          expect(kept.filter((row) => !direct.has(row))).toEqual([]);
        },
      ),
      propertyRuns(600),
    );
  });
});
