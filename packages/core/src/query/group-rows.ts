import type { SqlDialect } from "./dialect";

/** The names of a source's group keys: `"k0"`, `"k1"`. */
export function groupKeyNames(keys: number): string[] {
  return Array.from({ length: keys }, (_, index) => `"k${String(index)}"`);
}

/** `groupedRows` where the engine compares a key as it is. */
export const groupedByKeys: SqlDialect["groupedRows"] = ({
  keys,
  source,
  figures,
}) => {
  const names = groupKeyNames(keys).join(", ");
  return `select ${names}, ${figures} from (${source}) q group by ${names}`;
};

/** `rank` over the groups, those without a value last. */
function greatestFirst(value: string): string {
  return `(case when ${value} is null then 1 else 0 end), ${value} desc`;
}

/**
 * The groups a chart draws, chosen where the rows live: the first
 * `categories` of `order`, each with its greatest `series`. The engine
 * weighs every group before any is left out, so the greatest of a hundred
 * thousand is found, a category's figure holds every series, and what is
 * not drawn is counted.
 *
 * `grouped` gives a row for each group: `k0` (and `k1` when `two`), the
 * figure `r0`, the number `v0` it is weighed by, and `b0`, by which the
 * field's own order puts `k0`. The result keeps them and adds:
 *
 * - `p0` and `p1`, a category's place and a series', from 1;
 * - `n0` and `n1`, how many of each there are;
 * - `t0`, the figure of all of them, when it `addsUp`;
 * - `a0`, the group's figure. The series past `series` are one row, which
 *   holds their sum when it `addsUp`, and are left out otherwise.
 */
export function rankedGroups(
  d: Pick<SqlDialect, "groupKeyOrder">,
  input: {
    grouped: string;
    two: boolean;
    addsUp: boolean;
    order: "value" | "own" | "latest";
    categories: number;
    series: number;
  },
): string {
  const { two, addsUp } = input;
  const categories = String(Math.trunc(input.categories));
  const series = Math.trunc(input.series);
  const keyed = `select g0.*, ${d.groupKeyOrder(`g0."k0"`)} as "o0"${
    two ? `, ${d.groupKeyOrder(`g0."k1"`)} as "o1"` : ""
  } from (${input.grouped}) g0`;
  // A category weighs what its series do together or, when the figure does
  // not add up, as much as the greatest of them.
  const weighed = two
    ? `select g1.*, ${addsUp ? "sum" : "max"}("v0") over (partition by "o0") as "w0", min("b0") over (partition by "o0") as "c0", sum(abs("v0")) over (partition by "o1") as "w1" from (${keyed}) g1`
    : `select g1.*, "v0" as "w0", "b0" as "c0" from (${keyed}) g1`;
  const own = `(case when "c0" is null then 1 else 0 end), "c0", "o0"`;
  const by =
    input.order === "value"
      ? `${greatestFirst(`"w0"`)}, ${own}`
      : input.order === "own"
        ? own
        : // What holds no date is one group, kept beside the latest ones.
          `(case when "c0" is null then 0 else 1 end), "c0" desc, "o0"`;
  const placed = `select g2.*, dense_rank() over (order by ${by}) as "p0", ${
    two ? `dense_rank() over (order by ${greatestFirst(`"w1"`)}, "o1")` : "1"
  } as "p1" from (${weighed}) g2`;
  const folded = `"p0", (case when "p1" <= ${String(series)} then "p1" else ${String(series + 1)} end)`;
  const counted = `select g3.*, max("p0") over () as "n0", max("p1") over () as "n1", ${
    addsUp ? `sum("r0") over ()` : "null"
  } as "t0", ${
    two && addsUp ? `sum("r0") over (partition by ${folded})` : `"r0"`
  } as "a0", ${
    two && addsUp
      ? `row_number() over (partition by ${folded} order by "p1")`
      : "1"
  } as "f0" from (${placed}) g3`;
  const kept = addsUp ? `"f0" = 1` : `"p1" <= ${String(series)}`;
  return `select * from (${counted}) g4 where "p0" <= ${categories}${two ? ` and ${kept}` : ""}`;
}
