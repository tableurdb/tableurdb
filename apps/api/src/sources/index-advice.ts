import type { SourceEngine } from "@tableurdb/core";
import type { SourceTable, TableName } from "./types.js";

/** Rows under which an engine reads a table whole as fast as by an index. */
const ROWS_WORTH_AN_INDEX = 1000;

/** An index a client's table lacks, and what its administrator would run. */
export type IndexAdvice = { columns: string[]; statement: string };

/** How an engine writes a name, and the longest one it takes, in bytes. */
const NAMES: Partial<
  Record<SourceEngine, { quote: (name: string) => string; longest: number }>
> = {
  postgres: { quote: (name) => `"${name.replaceAll('"', '""')}"`, longest: 63 },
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

/** An index serves a key whose columns are the first it holds, in any order. */
function serves(index: readonly string[], columns: readonly string[]): boolean {
  const first = new Set(index.slice(0, columns.length));
  return columns.every((column) => first.has(column));
}

/**
 * The indexes a client's table lacks for its links: finding the rows that
 * point to one reads the whole table without them. Nothing for a small
 * table, for a key whose table is not shown beside it (`linked`), nor on an
 * engine that indexes its foreign keys by itself, whose tables name none
 * (`SourceTable.indexes`). TableurDB never makes one: it is the client's
 * database, and its administrator's choice.
 */
export function indexAdvice(
  engine: SourceEngine,
  table: SourceTable,
  linked: (target: TableName) => boolean,
): IndexAdvice[] {
  const names = NAMES[engine];
  const { indexes } = table;
  if (!names || !indexes) return [];
  if ((table.estimatedRows ?? ROWS_WORTH_AN_INDEX) < ROWS_WORTH_AN_INDEX) {
    return [];
  }
  const { quote, longest } = names;
  const lacking = table.foreignKeys
    .filter((key) => linked(key.target))
    .map((key) => key.columns)
    .filter((columns) => !indexes.some((index) => serves(index, columns)));
  // Two constraints may stand on the same columns.
  const asked = lacking.filter(
    (columns, at) => !lacking.slice(0, at).some((one) => serves(one, columns)),
  );
  return asked.map((columns, at) => {
    const name = quote(indexName(table.name, columns, longest, at + 1));
    // PostgreSQL builds one without holding writes up, except on a table cut
    // into partitions, which refuses it.
    const how =
      engine === "postgres" && !table.partitioned
        ? "index concurrently"
        : "index";
    return {
      columns,
      statement: `create ${how} ${name} on ${quote(table.schema)}.${quote(table.name)} (${columns.map(quote).join(", ")});`,
    };
  });
}
