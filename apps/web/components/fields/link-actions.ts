import { coerceCellValue } from "@tableurdb/core";
import type { Reading } from "../../lib/cell-reading";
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

export type LinkItem = { id: string; label: string };

/**
 * What a link picker lists for what is typed: the linked rows that match,
 * then the others the last search found. Until the search answers for what
 * is typed, `found` is what it gave for the words before: only its rows that
 * match are listed, and no row is said to be new. A list that offered to
 * create one meanwhile had it under Enter, and the row being looked for was
 * made a second time.
 */
export function linkChoices(input: {
  picked: readonly LinkItem[];
  found: readonly LinkItem[];
  typed: string;
  /** The search has answered for what is typed. */
  answered: boolean;
}): { rows: LinkItem[]; isNew: boolean } {
  const typed = input.typed.trim().toLowerCase();
  const matches = ({ label }: LinkItem) => label.toLowerCase().includes(typed);
  const linked = new Set(input.picked.map(({ id }) => id));
  return {
    rows: [
      ...input.picked.filter(matches),
      ...input.found.filter(
        (item) => !linked.has(item.id) && (input.answered || matches(item)),
      ),
    ],
    isNew:
      input.answered &&
      typed !== "" &&
      !input.found.some(({ label }) => label.trim().toLowerCase() === typed),
  };
}
