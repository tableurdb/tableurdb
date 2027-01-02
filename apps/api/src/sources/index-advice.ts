import type { SourceEngine } from "@tableurdb/core";
import type { SourceTable } from "./types.js";

/** Rows under which an engine reads a table whole as fast as by an index. */
const ROWS_WORTH_AN_INDEX = 1000;

/** Rows under which it sorts them for a page in a millisecond or two. */
const ROWS_WORTH_AN_ORDER = 10_000;

/** What a table is read without: an index for its links, or for a view's sort. */
type Need = { serves: "link" | "sort"; columns: string[] };

/** An index a client's table lacks, and what its administrator would run. */
export type IndexAdvice = Need & { statement: string };

/** How an engine writes a name, and the longest one it takes, in bytes. */
const backticks = {
  quote: (name: string) => `\`${name.replaceAll("`", "``")}\``,
  longest: 64,
};
const NAMES: Record<
  SourceEngine,
  { quote: (name: string) => string; longest: number }
> = {
  postgres: { quote: (name) => `"${name.replaceAll('"', '""')}"`, longest: 63 },
  mysql: backticks,
  mariadb: backticks,
  sqlserver: {
    quote: (name) => `[${name.replaceAll("]", "]]")}]`,
    longest: 128,
  },
  oracle: { quote: (name) => `"${name}"`, longest: 128 },
};

/** `IX_<table>_<columns>`, numbered where the engine would cut it. */
function indexName(
  table: string,
  columns: readonly string[],
  longest: number,
  position: number,
): string {
  const name = ["IX", table, ...columns].join("_");
  if (Buffer.byteLength(name) <= longest) return name;
  const end = `_${String(position)}`;
  let kept = Array.from(name);
  while (Buffer.byteLength(kept.join("") + end) > longest) {
    kept = kept.slice(0, -1);
  }
  return kept.join("") + end;
}

/**
 * Whether a name may stand in a statement given to copy. What an
 * administrator pastes it into may act on a line of its own, were it in the
 * middle of a name; TableurDB reads no such name either.
 */
const printable = (name: string) => !/\p{Cc}/u.test(name);

/** Whether an index begins with these columns, in their order. */
const begins = (index: readonly string[], columns: readonly string[]) =>
  columns.every((column, at) => index[at] === column);

/**
 * The indexes a client's table lacks: for its links, whose rows are found by
 * reading the whole table without them, and for the sorts of its views, which
 * sort it whole at each page (`clientSortIndexOf`). Nothing for a small table,
 * nor for a key that makes no link (one of several columns, or one `linked`
 * refuses), nor for a name with a control character. TableurDB never makes
 * one: it is the client's database, and its administrator's choice.
 */
export function indexAdvice(
  engine: SourceEngine,
  table: SourceTable,
  asked: {
    linked: (key: SourceTable["foreignKeys"][number]) => boolean;
    /** The columns its views sort by, a list for each index they would use. */
    sorted?: readonly string[][];
  },
): IndexAdvice[] {
  if (![table.schema, table.name].every(printable)) return [];
  const { quote, longest: atMost } = NAMES[engine];
  // Without statistics nothing says it is small.
  const rows = table.estimatedRows ?? Infinity;
  const links = rows < ROWS_WORTH_AN_INDEX ? [] : table.foreignKeys;
  const sorts =
    rows < ROWS_WORTH_AN_ORDER || table.kind === "view"
      ? []
      : (asked.sorted ?? []);
  // A sort by several columns, before what its index would serve too.
  const longest = (a: Need, b: Need) => b.columns.length - a.columns.length;
  const needs: Need[] = [
    ...links
      .filter((key) => key.columns.length === 1 && asked.linked(key))
      .map(({ columns }) => ({ serves: "link" as const, columns })),
    ...sorts
      .map((columns) => ({ serves: "sort" as const, columns }))
      .sort(longest),
  ];
  // PostgreSQL sorts by the others the few rows that hold the same first.
  const firstIsEnough = engine === "postgres";
  if (!firstIsEnough) needs.sort(longest);
  const lacking: Need[] = [];
  for (const need of needs) {
    if (!need.columns.every(printable)) continue;
    const enough = firstIsEnough ? need.columns.slice(0, 1) : need.columns;
    if (table.indexes.some((index) => begins(index, enough))) continue;
    const one = lacking.find((other) => begins(other.columns, enough));
    if (!one) lacking.push(need);
    // It is told for the link, whose rows are found one key at a time.
    else if (need.serves === "link") one.serves = "link";
  }
  return lacking.map((need, at) => {
    const name = quote(indexName(table.name, need.columns, atMost, at + 1));
    // Oracle makes an index in the schema of the account that runs this,
    // where the others make it beside its table.
    const home = engine === "oracle" ? `${quote(table.schema)}.` : "";
    // PostgreSQL builds one without holding writes up, except on a table cut
    // into partitions, which refuses it.
    const how =
      engine === "postgres" && !table.partitioned
        ? "index concurrently"
        : "index";
    return {
      ...need,
      statement: `create ${how} ${home}${name} on ${quote(table.schema)}.${quote(table.name)} (${need.columns.map(quote).join(", ")});`,
    };
  });
}
