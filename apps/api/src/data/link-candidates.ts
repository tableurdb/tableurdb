import {
  AppError,
  buildReadRows,
  cellText,
  cutTo,
  type EngineCatalog,
  type EngineColumn,
  type EngineTable,
  type FieldType,
  ownValue,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { patience, Unheard } from "../patience.js";
import { type Reader, readerEngine } from "./acl.js";
import { rulesOwner } from "./acting-context.js";
import { selectionFilter } from "./link-selection.js";
import { guardingLongJoins, readTransaction, visibleFields } from "./rows.js";

/** Fields whose value tells one row from another in a few words. */
const TELLING_TYPES: ReadonlySet<FieldType> = new Set<FieldType>([
  "text",
  "email",
  "phone",
  "url",
  "number",
  "date",
  "datetime",
  "single_select",
  "multi_select",
  "user",
  "relation_one_to_many",
]);

/** How many of them stand under a row's name. */
const TELLING_FIELDS = 3;

/**
 * How long the rows found by name wait for those found by a detail. The
 * search ends then in TableurDB's own database; in a client's, it ends at
 * its source's limit, and what it finds after this is left aside.
 */
const DETAILS_WAIT_MS = 5_000;

/** The most a detail says of a text. */
const DETAIL_CHARS = 120;

/** A row a link may take: its name, and what tells it from its namesakes. */
export type LinkCandidate = {
  id: string;
  label: string;
  details: Array<{ field: string; value: unknown }>;
  /** Found by one of its details: its name does not hold the text searched. */
  byDetail?: true;
};

/**
 * A text long by its type alone: PostgreSQL's `text` says nothing of a
 * length, and is what most of a client's short columns are.
 */
function isUnsizedText(table: EngineTable, column: EngineColumn): boolean {
  return (
    column.fieldType === "long_text" &&
    table.external?.dialect === "postgres" &&
    column.physical?.type.toLowerCase() === "text"
  );
}

/**
 * A column of a client's key that only the database reads: a number it
 * counted, an identifier it drew. A key that people write (an article's code)
 * says something.
 */
function isBareKey(table: EngineTable, column: EngineColumn): boolean {
  const { physical } = column;
  return (
    physical !== undefined &&
    table.external?.key.includes(physical.name) === true &&
    (column.fieldType === "number" ||
      /^(uuid|uniqueidentifier)$/i.test(physical.type))
  );
}

/**
 * The first fields of a table, beside the one that names its rows, that its
 * reader sees and that say something in a few words. A link to one row counts
 * (a contact's company); a list of rows does not.
 */
export function tellingFields(engine: EngineCatalog): string[] {
  const { columns, primaryColumn } = engine.table;
  const names = columns
    .filter(
      (column) =>
        column.name !== primaryColumn &&
        (TELLING_TYPES.has(column.fieldType) ||
          isUnsizedText(engine.table, column)) &&
        !isBareKey(engine.table, column) &&
        // The other side of a client's key has the type of a link to one row.
        column.relation?.direction !== "inverse" &&
        // Read apart from its row, or not yet in the copy that is read.
        !column.physical?.controlPlane &&
        !column.physical?.missing,
    )
    .map((column) => column.name);
  return [...(visibleFields(engine, names) ?? names)].slice(0, TELLING_FIELDS);
}

/**
 * What a read gives, or nothing once it has taken too long: a table so large
 * that its details cannot be searched is still searched by name.
 */
export async function unlessTooLong<T>(read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await patience(DETAILS_WAIT_MS, 0).hear(read);
  } catch (error) {
    if (
      error instanceof Unheard ||
      (error instanceof AppError &&
        (error.code === "read_timeout" || error.code === "source_timeout"))
    ) {
      return [];
    }
    throw error;
  }
}

function detailsOf(
  row: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): LinkCandidate["details"] {
  return fields.flatMap((field) => {
    const value = ownValue(row, field);
    if (value === null || value === undefined || value === "") return [];
    if (Array.isArray(value) && value.length === 0) return [];
    return [
      {
        field,
        value: typeof value === "string" ? cutTo(value, DETAIL_CHARS) : value,
      },
    ];
  });
}

/**
 * Rows of the linked table to pick from, for whoever picks. A search
 * looks in what is shown of a row: those whose name holds its words come
 * first, whatever their number, then those that hold one in a detail.
 */
export async function linkCandidates(
  db: Database,
  engine: EngineCatalog,
  column: EngineColumn,
  reader: Reader,
  asked: {
    search?: string | undefined;
    /** The most rows a search gives; those named are all looked for. */
    limit: number;
    /** The rows named, where the link offers them: what a link's page knows
        by their ids alone. */
    ids?: readonly string[] | undefined;
    /** Neither shown nor searched beyond their names. */
    namesOnly?: boolean;
  },
): Promise<LinkCandidate[]> {
  const { search, ids } = asked;
  const limit = ids?.length ?? asked.limit;
  if (ids?.length === 0) return [];
  const targetId = column.relation?.targetTableId;
  if (
    targetId === undefined ||
    !engine.readable(targetId) ||
    !engine.tables.has(targetId)
  ) {
    return [];
  }
  // Its own engine, and not this one turned to it: the tables that its links
  // lead to are read too, for the names they show.
  const { engine: target } = await readerEngine(db, targetId, reader);
  const primary = target.table.primaryColumn;
  const named = primary ? [primary] : [];
  const telling = asked.namesOnly ? [] : tellingFields(target);
  // Only the rows the field's selection keeps (a view, a filter).
  const kept = await selectionFilter(
    db,
    column,
    target,
    rulesOwner(reader.userId),
  );
  // In the client's database for a client's table, where the rows live.
  const read = (searched: readonly string[], timeout?: string) =>
    guardingLongJoins(target, (guarded) =>
      readTransaction(
        db,
        guarded,
        (run) =>
          run(
            buildReadRows(guarded, {
              limit,
              search,
              searched,
              fields: [...named, ...telling],
              ...(ids ? { rowIds: ids } : {}),
              ...kept,
            }),
          ),
        timeout,
      ),
    );
  const byName = await read(named);
  const room = limit - byName.length;
  const known = new Set(byName.map((row) => String(row.id)));
  const byDetail =
    search && room > 0 && telling.length > 0
      ? (
          await unlessTooLong(() =>
            read([...named, ...telling], `${String(DETAILS_WAIT_MS)}ms`),
          )
        )
          .filter((row) => !known.has(String(row.id)))
          .slice(0, room)
      : [];
  const candidate = (row: Record<string, unknown>): LinkCandidate => {
    const text = cellText(primary ? ownValue(row, primary) : null);
    return {
      id: String(row.id),
      label: text === "" ? String(row.id) : text,
      details: detailsOf(row, telling),
    };
  };
  return [
    ...byName.map(candidate),
    ...byDetail.map((row) => ({ ...candidate(row), byDetail: true as const })),
  ];
}
