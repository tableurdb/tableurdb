import {
  andFilters,
  AppError,
  cellText,
  describeColumns,
  type EngineCatalog,
  type EngineColumn,
  isRelationType,
  linkPieces,
  MAX_FILTER_CONDITIONS,
  MAX_LINKS_WRITTEN,
  MAX_READ_LIMIT,
  ownValue,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { readerEngine } from "./data/acl.js";
import {
  assertLinksInSelection,
  selectionFilter,
} from "./data/link-selection.js";
import { readPage, rowTitles, type RowRecord } from "./data/rows.js";
import {
  assertLinkAllowed,
  choosing,
  holdsOneKey,
  linkIds,
  type RowScope,
  type RowServiceDeps,
} from "./services/rows.js";

/** A number as a cell writes it. */
const NUMBER = /^-?\d+(?:\.\d+)?$/;

/** The rows each field of links holds, by the field's name. */
export type LinkedRows = Readonly<Record<string, readonly string[]>>;

/**
 * The fields of links a row is written with, besides its cells: all of them,
 * or, in a client's table, those its own columns hold (ADR 0006).
 */
export function linkColumns({ table }: EngineCatalog): EngineColumn[] {
  return table.columns.filter(
    (column) =>
      isRelationType(column.fieldType) &&
      (!table.external || holdsOneKey(column)),
  );
}

/** The rows a row leads to, as its reader is shown them. */
export function linkedRows(
  engine: EngineCatalog,
  row: RowRecord | null,
): LinkedRows {
  if (!row) return {};
  return Object.fromEntries(
    engine.table.columns
      .filter((column) => isRelationType(column.fieldType))
      .map(({ name }) => [name, linkIds(ownValue(row, name))]),
  );
}

/** A field of links as a step writes it: the rows it leads to from then on, each by its title too. */
export type WrittenLinks = {
  column: string;
  targetIds: string[];
  titles: string[];
};

/**
 * The rows a text names in a field of links: by identifier first, then by
 * title, among those its writer reads and the field offers. One that names
 * none, or a title that several share, is refused: a link is never guessed.
 */
export async function linksWritten(
  deps: RowServiceDeps,
  scope: RowScope,
  name: string,
  text: {
    template: string;
    values: Readonly<Record<string, string>>;
    linked: LinkedRows;
  },
  /** The rows the field leads to already: those stay, whatever it offers now. */
  held: readonly string[],
): Promise<WrittenLinks> {
  // Whether its writer reads the rows on the other side, before any is looked for.
  const column = await assertLinkAllowed(deps, scope, {
    column: name,
    targetIds: [],
  });
  const pieces = linkPieces(text.template, text.values, text.linked);
  const words = [
    ...new Set(
      pieces.flatMap((piece) =>
        "ids" in piece ? piece.ids : [piece.text, ...piece.items],
      ),
    ),
  ];
  if (words.length > 2 * MAX_LINKS_WRITTEN) {
    throw new AppError("invalid_value", column.label);
  }
  const { engine } = await readerEngine(
    deps.db,
    column.relation?.targetTableId ?? "",
    { userId: scope.actorId, bindings: scope.bindings },
  );
  const titles = await rowTitles(deps.db, engine, words);
  /** The row of this identifier; one of TableurDB's own may be in capitals. */
  const known = (word: string) =>
    [word, word.toLowerCase()].find((id) => titles.has(id));
  const asked = pieces.flatMap((piece) =>
    "ids" in piece || known(piece.text) || piece.items.every(known)
      ? []
      : [piece.text, ...piece.items].filter((word) => !known(word)),
  );
  const titled = await rowsTitled(deps.db, scope, column, engine, [
    ...new Set(asked),
  ]);
  const one = (word: string): string | undefined => {
    const id = known(word);
    if (id !== undefined) return id;
    const [only, ...others] = titled(word);
    if (others.length > 0) throw new AppError("ambiguous_link", column.label);
    if (only) titles.set(only.id, only.title);
    return only?.id;
  };
  const targetIds = [
    ...new Set(
      pieces.flatMap((piece) => {
        if ("ids" in piece) return piece.ids;
        const whole = one(piece.text);
        if (whole !== undefined) return [whole];
        return piece.items.map((item) => {
          const id = one(item);
          if (id === undefined)
            throw new AppError("link_unknown", column.label);
          return id;
        });
      }),
    ),
  ];
  if (targetIds.length > (holdsOneKey(column) ? 1 : MAX_LINKS_WRITTEN)) {
    throw new AppError("invalid_relation", column.label);
  }
  // The write asks it again: a trial, which writes nothing, says it too.
  await assertLinksInSelection(
    deps.db,
    scope.engine,
    column,
    targetIds.filter((id) => !held.includes(id)),
    choosing(scope),
  );
  return {
    column: name,
    targetIds,
    titles: targetIds.map((id) => titles.get(id) ?? id),
  };
}

type Titled = { id: string; title: string };

/**
 * The rows a field offers that go by each of these titles: those written the
 * same, letter for letter, or failing that in other capitals. A table whose
 * rows are named by neither a text nor a number is asked by identifier alone.
 */
async function rowsTitled(
  db: Database,
  scope: RowScope,
  column: EngineColumn,
  target: EngineCatalog,
  words: readonly string[],
): Promise<(word: string) => Titled[]> {
  const named = target.table.primaryColumn;
  const kind = describeColumns(target).find(
    ({ name, error }) => name === named && !error,
  )?.kind;
  const asked =
    kind === "text"
      ? words
      : kind === "number"
        ? words.filter((word) => NUMBER.test(word))
        : [];
  if (named === undefined || asked.length === 0) return () => [];
  if (asked.length > MAX_FILTER_CONDITIONS) {
    throw new AppError("invalid_value", column.label);
  }
  const offered = await selectionFilter(db, column, target, choosing(scope));
  const { rows } = await readPage(
    db,
    target,
    {
      ...offered,
      fields: [named],
      filter: andFilters(offered.filter, {
        conjunction: "or",
        conditions: asked.map((value) => ({ column: named, op: "is", value })),
      }),
      limit: MAX_READ_LIMIT,
      timeZone: "UTC",
    },
    { total: false, groups: "none" },
  );
  // More than a page of them: one of these titles is shared, whichever it is.
  if (rows.length === MAX_READ_LIMIT) {
    throw new AppError("ambiguous_link", column.label);
  }
  const held = rows.map((row) => ({
    id: row.id,
    title: cellText(ownValue(row, named)),
  }));
  const same = (word: string, title: string) =>
    kind === "number"
      ? Number(word) === Number(title)
      : word.toLowerCase() === title.toLowerCase();
  return (word) => {
    const exact = held.filter(({ title }) => title === word);
    return exact.length > 0
      ? exact
      : held.filter(({ title }) => same(word, title));
  };
}
