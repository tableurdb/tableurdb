import { MAX_LINKS_WRITTEN, peopleByName, rowHidden } from "@tableurdb/core";
import { getLocalTimeZone } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from "react";
import { toast } from "sonner";
import { readingInCell, useRefusedText } from "../../lib/cell-reading";
import { copyText } from "../../lib/clipboard";
import { filesPasted } from "../../lib/pasted-files";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { isComputedField } from "../fields/field-meta";
import type { NewOptions } from "../fields/new-options";
import type { CellUpdate, HeldValue } from "../table/row-writes";
import { useTable } from "../table/table-context";
import { copyBuffer } from "./copy-buffer";
import {
  copiedCells,
  isEditableColumn,
  parseClipboard,
  pasteArea,
  pasteWarnings,
  planPaste,
  type PasteRefusal,
  textPasted,
} from "./grid-clipboard";
import {
  clearUpdates,
  fillDownUpdates,
  fillSeriesUpdates,
  MAX_RANGE_ROWS,
  MAX_SERIES_ROWS,
  type RangeEdit,
} from "./grid-edits";
import { isReplaceable } from "./grid-replace";
import { isSharedLink, type LinkRefusal } from "./grid-links";
import type { NewOptionsAnswer } from "./new-options-dialog";
import type { Cell, Chosen, GridSelection, Range } from "./selection";
import type { RowsToReplace } from "./replace-dialog";
import type { RowsState } from "./use-rows";

/**
 * Writes a paste over cells, then the rows it adds, which it gives; null when
 * its cells were not all saved.
 */
export type PasteCells = (
  updates: CellUpdate[],
  added: Array<Record<string, HeldValue>>,
  /** The number the view gives the first row added. */
  firstNumber: number,
) => Promise<string[] | null>;

/** How many rows of a long selection are read at once, ten pages. */
const READ_AT_ONCE = 1_000;

/** Reads rows from one place to another, some at a time; says if it could. */
async function readInSteps(
  first: number,
  last: number,
  waitFor: (from: number, to: number) => Promise<boolean>,
): Promise<boolean> {
  for (let from = first; from <= last; from += READ_AT_ONCE) {
    const to = Math.min(from + READ_AT_ONCE - 1, last);
    if (!(await waitFor(from, to))) return false;
  }
  return true;
}

/**
 * What a range of the grid does to its cells: clear them, fill them down
 * or with a series, copy them, and take a paste. Each first reads the rows
 * it writes, those the page has not read yet included, and refuses with a
 * toast when they cannot be read.
 */
export function useRangeEdits(input: {
  selection: GridSelection;
  grid: RefObject<HTMLElement | null>;
  /** The view's rows, those of folded groups included. */
  rows: RowsState;
  columns: readonly CatalogColumn[];
  /** How many rows the view shows, folded groups aside. */
  rowCount: number;
  /** The row shown at a place, if it is read. */
  rowAt: (position: number) => RowItem | undefined;
  /** Reads the rows shown from one place to another. */
  waitFor: (from: number, to: number) => Promise<boolean>;
  canEdit: boolean;
  /** Whether a paste may add the rows it needs below the last. */
  canInsert: boolean;
  onPasteCells: PasteCells;
}) {
  const { t } = useLingui();
  const table = useTable();
  const refusedText = useRefusedText();
  /** The notice of the values a paste refused, which stays until closed. */
  const refusalShown = useRef<string | number | null>(null);
  /** The options a paste would make, while it waits to be told. */
  const [asked, setAsked] = useState<{
    newOptions: readonly NewOptions[];
    resolve: (answer: NewOptionsAnswer) => void;
  } | null>(null);
  const { selection, columns, rowCount, rowAt, waitFor, canEdit } = input;
  const external = table.table.external !== null;

  function selectedRows(): RowItem[] {
    const range = selection.getRange();
    if (!range) return [];
    const list: RowItem[] = [];
    for (let r = range.r1; r <= range.r2; r += 1) {
      const row = rowAt(r);
      if (row) list.push(row);
    }
    return list;
  }

  /** The fields of a range, first to last. */
  const columnsOf = (range: Range) => columns.slice(range.c1, range.c2 + 1);

  /** The rows shown from one place to another, a hole for one not read. */
  const rowsBetween = (from: number, to: number) =>
    Array.from({ length: Math.max(to - from + 1, 0) }, (_, offset) =>
      rowAt(from + offset),
    );

  /**
   * How many rows the selection covers, read or not: those deleted under it
   * since it was made are no longer of it.
   */
  function selectedCount(): number {
    const range = selection.getRange();
    return range
      ? Math.max(Math.min(range.r2, rowCount - 1) - range.r1 + 1, 0)
      : 0;
  }

  /**
   * Every row of the selection, those not read yet read first: what is done
   * to a selection is done to all of it. Null when it holds more rows than
   * the grid reads at once, or when they cannot be read, which it says.
   */
  async function readSelected(): Promise<RowItem[] | null> {
    const range = selection.getRange();
    if (!range) return [];
    if (selectedCount() > MAX_RANGE_ROWS) {
      toast.error(
        plural(MAX_RANGE_ROWS, {
          one: "Select # row at most. To take more out, export the view.",
          other: "Select # rows at most. To take more out, export the view.",
        }),
      );
      return null;
    }
    const asked = selection.rowsAt(range.r1, range.r2);
    if (
      !(await readInSteps(range.r1, range.r2, waitFor)) ||
      !selection.stillAt(asked)
    ) {
      toast.error(t`Could not load the rows selected`);
      return null;
    }
    return rowsBetween(range.r1, range.r2).filter((row) => row !== undefined);
  }

  /**
   * The rows a replacement looks in: those selected as it was asked, or every
   * row of the view, a folded group's too. Its dialog says why there are none.
   */
  async function rowsToReplace(selected?: Chosen): Promise<RowsToReplace> {
    if (selected && !selection.stillHeld(selected)) return "moved";
    const range = selection.getRange();
    const { rows } = input;
    const count = selected ? selectedCount() : rows.total;
    if (count > MAX_RANGE_ROWS || (!selected && rows.totalEstimated)) {
      return "too_many";
    }
    const first = selected ? (range?.r1 ?? 0) : 0;
    const last = first + count - 1;
    const asked = selection.rowsAt(first, selected ? last : first - 1);
    if (
      !(await readInSteps(first, last, selected ? waitFor : rows.waitFor)) ||
      !selection.stillAt(asked)
    ) {
      return "unread";
    }
    return Array.from({ length: count }, (_, offset) =>
      selected ? rowAt(first + offset) : rows.rowAt(first + offset),
    ).filter((row) => row !== undefined);
  }

  /** The selected cells, when they are more than one. */
  function selectedCells() {
    const range = selection.getRange();
    const chosen = selection.held();
    if (!range || !chosen) return null;
    const there = columnsOf(range);
    const cells = selectedCount() * there.length;
    return cells > 1 && there.some(isReplaceable)
      ? { cells, columns: there, chosen }
      : null;
  }

  /** Writes a replacement, one step to undo, and says how far it went. */
  async function replaceCells(updates: CellUpdate[], cells: number) {
    if (!(await table.updateCells(updates))) return;
    toast.success(
      plural(cells, {
        one: "Replaced in # cell",
        other: "Replaced in # cells",
      }),
    );
  }

  /** Why a link keeps the rows it names. */
  function whyKept(field: string, refusal: LinkRefusal): string {
    switch (refusal) {
      case "readOnly":
        return t`“${field}” can only be read`;
      case "exclusive":
        return t`“${field}”: each row it names goes with one row only, and a copy would take them from it`;
      case "many":
        return plural(MAX_LINKS_WRITTEN, {
          one: `“${field}” names more than # row here: change it in the cell`,
          other: `“${field}” names more than # rows here: change it in the cell`,
        });
      case "one":
        return t`“${field}” takes one row only`;
      case "elsewhere":
        return t`“${field}” links to another table than the cell copied`;
      case "inCell":
        return t`“${field}” is a link: choose its rows in the cell`;
    }
  }

  /** Writes what a gesture makes of a range, and says which links it left. */
  async function writeEdit({ updates, kept }: RangeEdit) {
    if (updates.length > 0 && !(await table.updateCells(updates))) return;
    if (kept.size === 0) return;
    toast.warning(t`Some links were left as they were`, {
      description: [...kept]
        .map(([column, refusal]) => whyKept(column.label, refusal))
        .join("\n"),
    });
  }

  async function clearRange() {
    const range = selection.getRange();
    if (!range || !canEdit) return;
    const selected = await readSelected();
    if (!selected) return;
    await writeEdit(clearUpdates(selected, columnsOf(range), external));
  }

  async function fillDown(target: Range) {
    if (!canEdit) return;
    const ready = await waitFor(target.r1, target.r2);
    if (!ready) {
      toast.error(t`Could not load the rows to fill`);
      return;
    }
    await writeEdit(
      fillDownUpdates(
        rowsBetween(target.r1, target.r2),
        columnsOf(target),
        external,
      ),
    );
  }

  async function applyFill(to: number) {
    const held = selection.getState();
    const range = selection.getRange();
    if (!range) return;
    const count = to - range.r2;
    if (count <= 0) return;
    const ready = await waitFor(range.r1, range.r2 + count);
    if (!ready) {
      toast.error(t`Could not load the rows to fill`);
      return;
    }
    const written = selection.rowsAt(range.r1, range.r2 + count);
    await writeEdit(
      fillSeriesUpdates(
        rowsBetween(range.r1, range.r2).filter((row) => row !== undefined),
        rowsBetween(range.r2 + 1, range.r2 + count),
        columnsOf(range),
        getLocalTimeZone(),
        external,
      ),
    );
    // The range grows over what it filled.
    selection.updateIfStill(held, written, {
      anchor: { r: range.r1, c: range.c1 },
      active: { r: range.r2 + count, c: range.c2 },
    });
  }

  /** How many rows under the selection a series can reach. */
  function seriesRoom() {
    const range = selection.getRange();
    const fillable = (column: CatalogColumn) =>
      isEditableColumn(column) || isSharedLink(column);
    if (!range || !columnsOf(range).some(fillable)) return 0;
    return Math.min(Math.max(rowCount - 1 - range.r2, 0), MAX_SERIES_ROWS);
  }

  /**
   * Carries on the series of what was selected as it was asked: rows that
   * came among them since, or went, would make it another.
   */
  async function continueSeries(asked: Chosen, count: number) {
    const range = selection.getRange();
    if (!range || !selection.stillHeld(asked) || count > seriesRoom()) {
      toast.error(t`The rows changed meanwhile. Nothing was filled.`);
      return;
    }
    await applyFill(range.r2 + count);
  }

  /** What a copy writes, the stored cells kept for a paste in this tab. */
  function toCopy(rows: RowItem[], range: Range, how?: { named: boolean }) {
    const { text, html, cells } = copiedCells(
      rows,
      columnsOf(range),
      table.locale,
      table.people,
      how,
    );
    copyBuffer.keep(text, cells);
    return { text, html };
  }

  function sayCopied(rows: number, range: Range) {
    const cells = rows * (range.c2 - range.c1 + 1);
    toast.success(
      plural(cells, { one: "# cell copied", other: "# cells copied" }),
    );
  }

  /**
   * Copies the selection, once every row of it is read; `named`, under the
   * names of its fields.
   */
  async function copyRange(how?: { named: boolean }) {
    const range = selection.getRange();
    if (!range) return;
    const selected = await readSelected();
    if (!selected) return;
    const { text, html } = toCopy(selected, range, how);
    if (await copyText(text, html)) {
      sayCopied(selected.length, range);
    } else {
      // Some browsers let a page copy only as the key is pressed.
      toast.warning(t`These rows are ready now: copy them again.`);
    }
  }

  function onCopy(event: ClipboardEvent) {
    const range = selection.getRange();
    const clipboard = event.clipboardData;
    if (selection.getState().editing || !range || !clipboard) return;
    event.preventDefault();
    const read = selectedRows();
    if (read.length < selectedCount()) {
      void copyRange();
      return;
    }
    const { text, html } = toCopy(read, range);
    clipboard.setData("text/plain", text);
    if (html !== undefined) clipboard.setData("text/html", html);
    sayCopied(read.length, range);
  }

  /** The rows a paste writes, from its first: none when one cannot be read. */
  async function pasteRows(
    start: number,
    needed: number,
  ): Promise<RowItem[] | null> {
    const end = Math.min(start + needed - 1, Math.max(rowCount - 1, 0));
    if (end >= start && !(await waitFor(start, end))) return null;
    const loaded: RowItem[] = [];
    for (let r = start; r < start + needed; r += 1) {
      const row = rowAt(r);
      if (row) loaded[r - start] = row;
      else if (r < rowCount) return null;
    }
    return loaded;
  }

  /** Why a field did not take a pasted value. */
  function whyRefused({ column, refused, link }: PasteRefusal): string {
    const field = column.label;
    if (link) return whyKept(field, link);
    if (refused) return refusedText(field, refused, column.fieldType);
    return isComputedField(column.fieldType)
      ? t`“${field}” is calculated and takes no value`
      : t`“${field}” can only be read`;
  }

  /** Adds files to those of a cell, or says why it takes none. */
  async function giveFiles(cell: Cell, files: File[]) {
    const column = columns[cell.c];
    if (!column || cell.r < 0) return;
    if (column.fieldType !== "attachment") {
      toast.info(t`Nothing was added: a file goes into a field of files`);
      return;
    }
    const readOnly = () => {
      toast.warning(whyKept(column.label, "readOnly"));
    };
    if (!isEditableColumn(column)) {
      readOnly();
      return;
    }
    // The row under the cell as the files were given, whatever comes of it.
    const row =
      rowAt(cell.r) ??
      ((await waitFor(cell.r, cell.r)) ? rowAt(cell.r) : undefined);
    if (!row) {
      toast.error(t`Could not load the rows to paste into`);
      return;
    }
    if (rowHidden(row, column.name)) readOnly();
    else await table.addFiles(row, column, files);
  }

  /** Files let go on a cell, which becomes the one chosen. */
  function dropFiles(cell: Cell, files: File[]) {
    if (!selection.getState().editing && cell.r >= 0)
      selection.update({ anchor: null, active: cell });
    void giveFiles(cell, files);
  }

  async function onPaste(event: ClipboardEvent) {
    const held = selection.getState();
    const { active, editing } = held;
    const range = selection.getRange();
    const clipboard = event.clipboardData;
    if (editing || !active || !canEdit || !clipboard) return;
    event.preventDefault();
    const files = filesPasted(clipboard);
    if (files.length > 0) {
      await giveFiles(active, files);
      return;
    }
    const pasted = textPasted(clipboard);
    if (pasted === null) {
      toast.info(t`Nothing was pasted: what was copied holds no text`);
      return;
    }
    const matrix = parseClipboard(pasted);
    const exact = copyBuffer.recall(pasted);
    const start = range ? { r: range.r1, c: range.c1 } : active;
    // Repeated over the cells chosen, among the rows there are: only what was
    // copied adds some.
    const chosen = {
      rows: Math.max(selectedCount(), 1),
      columns: range ? range.c2 - range.c1 + 1 : 1,
    };
    const area = pasteArea(matrix, chosen);
    const loadedRows = await pasteRows(start.r, area.rows);
    if (!loadedRows) {
      toast.error(t`Could not load the rows to paste into`);
      return;
    }
    const planOn = (fields: readonly CatalogColumn[]) =>
      planPaste({
        matrix,
        exact,
        reading: readingInCell(table.locale),
        canInsert: input.canInsert,
        external,
        rows: loadedRows,
        columns: fields,
        startRow: 0,
        startColumn: start.c,
        area,
        people: peopleByName(table.people.members),
        mayAddOptions: table.addOptions !== undefined,
      });
    let plan = planOn(columns);
    if (table.addOptions && plan.newOptions.length > 0) {
      const { newOptions } = plan;
      const answer = await new Promise<NewOptionsAnswer>((resolve) => {
        setAsked({ newOptions, resolve });
      });
      if (answer === null) return;
      if (answer === "create") {
        const grown = new Map<string, CatalogColumn>();
        for (const { column, names } of newOptions) {
          const made = await table.addOptions(column, names);
          if (!made) return;
          grown.set(column.name, made);
        }
        plan = planOn(columns.map((item) => grown.get(item.name) ?? item));
      }
    }
    // One step, however many rows: undone at once, and asked for one
    // reason. Refused, or its reason not given, it adds no row below.
    const added = await input.onPasteCells(
      plan.updates,
      plan.inserts,
      start.r + loadedRows.length + 1,
    );
    if (!added) return;
    // What the paste before could not do gives way to this one's.
    if (refusalShown.current !== null) toast.dismiss(refusalShown.current);
    refusalShown.current = null;
    for (const notice of pasteWarnings(plan, start.r + 1, whyRefused)) {
      const shown = toast.warning(notice.said, {
        ...(notice.reasons.length > 0
          ? { description: notice.reasons.join("\n") }
          : {}),
        ...(notice.stays ? { duration: Infinity } : {}),
      });
      if (notice.stays) refusalShown.current = shown;
    }
    if (area.uneven) {
      toast.info(
        t`Pasted once: what was copied does not fill the selected cells evenly`,
      );
    }
    if (added.length > 0) void sayLeftOut(added);
    // What was pasted becomes the selection, where it is not already: the rows
    // that were there, then those added too, once they are read, where they
    // come right after.
    if (area.rows === chosen.rows && area.columns === chosen.columns) return;
    const below = start.r + loadedRows.length;
    const c = Math.min(columns.length - 1, start.c + area.columns - 1);
    const written = {
      from: start.r,
      ids: loadedRows.map(({ id }) => id),
      count: undefined,
    };
    const choose = (before: typeof held, last: number) => {
      const r = Math.max(last, start.r);
      const patch = { anchor: start, active: { r, c } };
      return selection.updateIfStill(before, written, patch)
        ? selection.getState()
        : null;
    };
    const over = choose(held, below - 1);
    if (over && added.length > 0 && (await standFrom(below, added)))
      choose(over, below + added.length - 1);
  }

  /**
   * Says how many of the rows a paste added the view does not show, and opens
   * the one that is alone.
   */
  async function sayLeftOut(added: readonly string[]) {
    const shown = await input.rows.shownAmong(added);
    const leftOut = added.filter((id) => shown?.has(id) === false);
    const [only, ...more] = leftOut;
    if (only === undefined) return;
    toast.info(
      plural(leftOut.length, {
        one: "# row added is not shown by this view",
        other: "# rows added are not shown by this view",
      }),
      more.length === 0
        ? {
            action: { label: t`Open`, onClick: () => table.openRecord(only) },
          }
        : {},
    );
  }

  /**
   * Whether rows just added stand one after the other from a place of the
   * view: its order, or a row of someone else's, may put them elsewhere.
   */
  async function standFrom(place: number, added: readonly string[]) {
    const { rows } = input;
    await rows.readsEnd();
    const last = added.length - 1;
    const [from, to] = await Promise.all(
      [0, last].map((at) => rows.placeOf(added[at] ?? "")),
    );
    return (
      from === place &&
      to === place + last &&
      added.every(
        (id, at) => (rows.indexOfRow(id) ?? place + at) === place + at,
      )
    );
  }

  const copied = useEffectEvent(onCopy);
  const pasted = useEffectEvent(onPaste);
  const { grid } = input;
  // Heard on the page: where no text can be selected, Firefox sends both to
  // its body, whatever holds the keyboard.
  useEffect(() => {
    const ofGrid = ({ target }: ClipboardEvent) =>
      grid.current?.contains(
        target === document.body ? document.activeElement : (target as Node),
      );
    const copy = (event: ClipboardEvent) => {
      if (ofGrid(event)) copied(event);
    };
    const paste = (event: ClipboardEvent) => {
      if (ofGrid(event)) void pasted(event);
    };
    document.addEventListener("copy", copy);
    document.addEventListener("paste", paste);
    return () => {
      document.removeEventListener("copy", copy);
      document.removeEventListener("paste", paste);
    };
  }, [grid]);

  return {
    selectedRows,
    selectedCount,
    readSelected,
    rowsToReplace,
    selectedCells,
    replaceCells,
    clearRange,
    fillDown,
    applyFill,
    continueSeries,
    seriesRoom,
    copyRange,
    dropFiles,
    newOptions: asked?.newOptions ?? null,
    answerNewOptions: (answer: NewOptionsAnswer) => {
      asked?.resolve(answer);
      setAsked(null);
    },
  };
}
