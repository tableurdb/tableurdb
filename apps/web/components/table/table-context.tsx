import type { FormatStyle, Locale } from "@tableurdb/core";
import { createContext, useContext } from "react";
import type { LinkValue } from "../../lib/format";
import type { CarriedPlace } from "../../lib/row-place";
import type {
  CatalogColumn,
  CatalogTable,
  Collaborator,
  Grant,
  RowItem,
  ViewItem,
} from "../../lib/types";
import type { RowStateChoice } from "../fields/use-row-states";

export type CellValue = string | number | boolean | null | string[];

export type TableContextValue = {
  baseId: string;
  table: CatalogTable;
  tables: readonly CatalogTable[];
  columns: readonly CatalogColumn[];
  role: Grant | null;
  view: ViewItem | null;
  people: ReadonlyMap<string, Collaborator>;
  /** The base's people could not be read: a picker says so, not that none matched. */
  peopleFailed: boolean;
  locale: Locale;
  search: string;
  /**
   * Writes cell values. Resolves once the server accepted them. `seen` is
   * what an editor showed when it opened: the write is refused if the
   * field holds something else by then (ADR 0103).
   */
  updateCells: (
    updates: Array<{
      rowId: string;
      values: Record<string, CellValue | LinkValue[]>;
      seen?: Record<string, CellValue>;
    }>,
  ) => Promise<boolean>;
  /**
   * Carries a row to another group or stack of the view, by the values that
   * put it there, then beside a row where one is named: one step to undo.
   */
  carryRow: (
    rowId: string,
    values: Record<string, CellValue>,
    to?: CarriedPlace,
  ) => Promise<void>;
  /** Sets a link cell's rows. Resolves once the server took them. */
  setLinks: (
    rowId: string,
    column: string,
    targetIds: string[],
  ) => Promise<void>;
  /**
   * Adds options to a list and gives the field with those it then has, null
   * once a refusal was said. Absent for who may not change the fields.
   */
  addOptions?:
    | ((
        column: CatalogColumn,
        names: readonly string[],
      ) => Promise<CatalogColumn | null>)
    | undefined;
  /**
   * Opens a row's panel: on the changes proposed to it when asked so, or on
   * the form that proposes one.
   */
  openRecord: (rowId: string, on?: "proposals" | "propose") => void;
  rowsById: ReadonlyMap<string, RowItem>;
  /**
   * A row as the page holds it at the moment asked, for what ends long after
   * it was drawn; undefined where no view has it.
   */
  rowNow: (rowId: string) => RowItem | undefined;
  /**
   * On a phone, a view's own choices wait with its settings, behind the bar's
   * button: `ViewChoices` draws nothing until it is pressed.
   */
  choicesFolded: boolean;
  /** Whether a write is in flight, for the active cell hint. */
  saveStatus: "idle" | "saving" | "saved" | "error";
  /**
   * The table's states in its circuit's order, each by its word for this
   * reader (ADR 0133): what a field of the row's state shows and chooses.
   */
  states: readonly RowStateChoice[];
  /** The style this view's format rules give a field of a row, if any. */
  formatOf?: (row: RowItem, column: string) => FormatStyle | undefined;
};

export const TableContext = createContext<TableContextValue | null>(null);

export function useTable(): TableContextValue {
  const value = useContext(TableContext);
  if (!value) {
    throw new Error("Table context missing");
  }
  return value;
}
