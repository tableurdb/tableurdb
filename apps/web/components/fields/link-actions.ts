import {
  coerceCellValue,
  type Locale,
  mustBeAnswered,
  type NamesOfPeople,
} from "@tableurdb/core";
import { t } from "@lingui/core/macro";
import type { Reading } from "../../lib/cell-reading";
import { cellDisplay } from "../../lib/format";
import { holdsSearch } from "../../lib/found-parts";
import { grants, type CatalogColumn, type CatalogTable } from "../../lib/types";
import type { CellValue } from "../table/table-context";

/** Field types whose typed text names a new row well. */
const NAMING_TYPES = new Set([
  "text",
  "long_text",
  "email",
  "url",
  "phone",
  "number",
  "single_select",
]);

/** The table a link field points to, when the reader can open it. */
export function linkTarget(
  column: CatalogColumn,
  tables: readonly CatalogTable[],
): CatalogTable | undefined {
  const id = column.relation?.targetTableId;
  return id ? tables.find((table) => table.id === id) : undefined;
}

/** Whether a link's cell names a row the reader sees. */
export function namesRows(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/**
 * The row a link picker creates from what was typed: the text goes into the
 * other table's primary field. Undefined when that table is a client's
 * (a new row there is checked as a whole), when the reader cannot add rows
 * to it, when its primary field cannot take the text, or when the field
 * offers only the rows of a view or a filter: a new row may fall outside
 * them, and the link would be refused.
 */
export function linkedRowDraft(
  column: CatalogColumn,
  tables: readonly CatalogTable[],
  text: string,
  reading?: Reading,
): { tableId: string; values: Record<string, CellValue> } | undefined {
  const typed = text.trim();
  const target = linkTarget(column, tables);
  const limited = column.config.selectFrom !== undefined;
  if (
    !typed ||
    limited ||
    !target ||
    target.external ||
    !grants(target.role, "rows.write")
  ) {
    return undefined;
  }
  const primary = target.columns.find((item) => item.isPrimary);
  if (
    !primary ||
    primary.access === "read" ||
    primary.error ||
    !NAMING_TYPES.has(primary.fieldType)
  ) {
    return undefined;
  }
  const value = coerceCellValue(
    { fieldType: primary.fieldType, config: primary.config },
    typed,
    reading,
  );
  if (value === undefined || value === null) return undefined;
  return { tableId: target.id, values: { [primary.name]: value } };
}

/**
 * Whether a table asks for more than these values before it takes a row: for
 * another field it requires, which nothing else fills.
 */
export function asksMore(
  target: Pick<CatalogTable, "columns">,
  values: Readonly<Record<string, CellValue>>,
): boolean {
  return target.columns.some(
    (column) => mustBeAnswered(column) && !Object.hasOwn(values, column.name),
  );
}

/** What tells a row from its namesakes: a few of its fields, as they are kept. */
export type LinkDetail = { field: string; value?: unknown };

export type LinkItem = {
  id: string;
  label: string;
  details?: readonly LinkDetail[] | undefined;
  /** Found by one of its details: its name does not hold what is typed. */
  byDetail?: true | undefined;
};

/**
 * What a link picker lists for what is typed: the linked rows whose name
 * matches, then the others the last search found by their name (`named`),
 * then those it found by a detail (`others`). What is typed can be made a
 * row between the two: a row whose name is not what was typed is never under
 * Enter before it. Until the search answers for what is typed, `found` is
 * what it gave for the words before: only its rows that match are listed,
 * and no row is said to be new. A list that offered to create one meanwhile
 * had it under Enter, and the row being looked for was made a second time.
 */
export function linkChoices(input: {
  picked: readonly LinkItem[];
  found: readonly LinkItem[];
  typed: string;
  /** The search has answered for what is typed. */
  answered: boolean;
}): { named: LinkItem[]; others: LinkItem[]; isNew: boolean } {
  const typed = input.typed.trim().toLowerCase();
  const matches = ({ label }: LinkItem) => holdsSearch(label, typed);
  const linked = new Set(input.picked.map(({ id }) => id));
  // A cell holds the names of its rows alone.
  const known = new Map(input.found.map((item) => [item.id, item]));
  const named = [
    ...input.picked
      .filter(matches)
      .map((item) => ({ ...item, details: known.get(item.id)?.details })),
    ...input.found.filter(
      (item) =>
        !linked.has(item.id) &&
        (input.answered ? !item.byDetail : matches(item)),
    ),
  ];
  const listed = new Set(named.map(({ id }) => id));
  return {
    named,
    others: input.answered
      ? input.found.filter((item) => item.byDetail && !listed.has(item.id))
      : [],
    isNew:
      input.answered &&
      typed !== "" &&
      !input.found.some(({ label }) => label.trim().toLowerCase() === typed),
  };
}

/**
 * A row's details on one line, each as its field shows it. A number says
 * which field it is of; a place, a name or a day speaks for itself.
 */
export function linkDetailText(
  details: readonly LinkDetail[] | undefined,
  target: CatalogTable | undefined,
  shown: {
    locale: Locale;
    people: NamesOfPeople;
  },
): string {
  return (details ?? [])
    .map(({ field, value }) => {
      const column = target?.columns.find((item) => item.name === field);
      if (!column) return "";
      const text = cellDisplay(value, column, shown.locale, shown.people);
      return column.fieldType === "number" && text !== ""
        ? t`${{ field: column.label }}: ${{ value: text }}`
        : text;
    })
    .filter((text) => text !== "")
    .join(" · ");
}
