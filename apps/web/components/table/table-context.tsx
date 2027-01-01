import type { FilterEvalContext, FormatStyle, Locale } from "@tableurdb/core";
import { createContext, useContext } from "react";
import type { LinkValue } from "../../lib/format";
import type { RowPlace } from "../../lib/row-place";
import type {
  CatalogColumn,
  CatalogTable,
  Grant,
  RowItem,
  ViewItem,
} from "../../lib/types";
import type { RowStateChoice } from "../fields/use-row-states";
import type { PanelTab } from "../record/panel-tab";
import type { People } from "../../lib/people";
import type { Keep, UndoStack } from "../../lib/undo-stack";
import type { AddFiles } from "./cell-files";
import type { LinkCell, LinkChange } from "./row-writes";
import type { ReasonAnswer } from "./use-reason";

export type CellValue = string | number | boolean | null | string[];

/** What a button does once the question it asks is answered. */
export type AskedPress = {
  label: string;
  question: string;
  /** Throws what it could not do. */
  act: () => Promise<void>;
};

export type TableContextValue = {
  baseId: string;
  table: CatalogTable;
  tables: readonly CatalogTable[];
  columns: readonly CatalogColumn[];
  role: Grant | null;
  view: ViewItem | null;
  people: People;
  /** The base's people could not be read: a picker says so, not that none matched. */
  peopleFailed: boolean;
  locale: Locale;
  search: string;
  /**
   * Writes cell values. Resolves once the server accepted them. `seen` is
   * what an editor showed when it opened: the write is refused if the
   * field holds something else by then (ADR 0103). `carries` says that the
   * rows may go elsewhere in the view: its pages are read again.
   */
  updateCells: (
    updates: Array<{
      rowId: string;
      values: Record<string, CellValue | LinkValue[]>;
      seen?: Record<string, CellValue>;
    }>,
    how?: { carries?: boolean },
  ) => Promise<boolean>;
  /** Sends files and adds them to those of a cell, one step to undo. */
  addFiles: AddFiles;
  /**
   * Makes one step to undo of a gesture, from the moment it is made: for one
   * that waits for its turn, or that writes more than once.
   */
  gesture: UndoStack["gesture"];
  /**
   * Carries a row to another group or stack of the view, by the values that
   * put it there, then beside a row where one is named (`to`): one step to
   * undo, or part of the gesture whose `keep` it is given. `seen` is as in
   * `updateCells`, and `reason` what `askReason` was told, if it was asked
   * already. Whether its values were taken.
   */
  carryRow: (
    rowId: string,
    values: Record<string, CellValue | LinkValue[]>,
    how?: {
      to?: RowPlace | undefined;
      seen?: Record<string, CellValue> | undefined;
      reason?: string | undefined;
      keep?: Keep | undefined;
    },
  ) => Promise<boolean>;
  /** Asks why these fields change, where one of them wants to be told. */
  askReason: (touched: readonly string[]) => Promise<ReasonAnswer>;
  /** Changes the rows of a link cell, shown at once and saved behind. */
  setLinks: (cell: LinkCell, change: LinkChange) => Promise<void>;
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
  /** What a condition read on this page takes, of all the table's fields. */
  reading: FilterEvalContext;
  /** Asks what a button asks before it acts. */
  askFirst: (press: AskedPress) => void;
  /** Opens a row's panel, on one of its tabs when asked so. */
  openRecord: (rowId: string, on?: PanelTab) => void;
  /** The row open in the panel, which the view marks among its own. */
  openRowId: string | undefined;
  /** It was added on days the person has gone on from: the view stays. */
  openRowLeft: boolean;
  rowsById: ReadonlyMap<string, RowItem>;
  /**
   * A row as the page holds it at the moment asked, for what ends long after
   * it was drawn; undefined where no view has it.
   */
  rowNow: (rowId: string) => RowItem | undefined;
  /**
   * Keeps every row where the view has it until what it returns is called, for
   * an editor open on one of them that writes each choice as it is made.
   */
  holdPlaces: () => () => void;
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
