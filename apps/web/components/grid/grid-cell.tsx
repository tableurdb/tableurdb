import { rowError, rowHidden } from "@tableurdb/core";
import { formatClass } from "../table/cell-format";
import { cn } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { EyeOff } from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useRef,
} from "react";
import { drawnBefore } from "../../lib/caret-place";
import { useFileDrop } from "../../lib/file-drop";
import { shownText } from "../../lib/formatted-text";
import type { Presence } from "../../lib/presence";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { ButtonCell, buttonOf } from "../fields/button-cell";
import { CellEditor } from "../fields/cell-editor";
import { CellValueView } from "../fields/cell-value";
import { booleanAppearance } from "../fields/field-appearance";
import { editingOf } from "../fields/field-editing";
import { cellLets } from "../table/cell-lets";
import { type TableContextValue, useTable } from "../table/table-context";
import { byPointer } from "./cell-links";
import { isEditableColumn } from "./grid-clipboard";
import { isEditableLink } from "./grid-links";
import {
  ACTIVE,
  CORNER,
  EDITING,
  FILLING,
  SELECTED,
  cellId,
  useCellFlags,
  type Cell,
  type GridSelection,
} from "./selection";

export type EditDirection = "down" | "right" | "left" | undefined;

/** The words a cell is read by: those it shows, a button's own included. */
function wordsOf(
  value: unknown,
  column: CatalogColumn,
  table: TableContextValue,
): string {
  if (column.fieldType === "button") return buttonOf(column)?.label ?? "";
  return shownText(value, column, table.locale, table.people);
}

/**
 * One cell of the ARIA grid. It reads its own selection flags, so a move
 * of the selection re-renders this cell only when its look changes.
 */
export function GridCell(props: {
  selection: GridSelection;
  /** Prefix of cell ids, unique to the grid. */
  grid: string;
  row: RowItem | undefined;
  position: number;
  /** The row edited here; unset on a second line of the same. */
  edits: string | undefined;
  columnIndex: number;
  column: CatalogColumn;
  width: number;
  /** Offset of a frozen column; undefined for one that scrolls. */
  left: number | undefined;
  /**
   * Where a cell that scrolled out of the columns drawn stands in its row:
   * it stays while it is edited, or its editor would close.
   */
  heldAt?: number;
  /** Whether its right rule is the ledger's margin (`marginColumn`). */
  margin: boolean;
  height: number;
  wrap: boolean;
  canEdit: boolean;
  peer: Presence | undefined;
  /** How many comments of an open thread are on it. */
  comments: number;
  onPointerDown: (event: ReactPointerEvent, cell: Cell) => void;
  onPointerEnter: (event: ReactPointerEvent, cell: Cell) => void;
  /** A click on what the cell shows, before the link it may be on has it. */
  onValueClick: (event: ReactMouseEvent) => void;
  /** Files are let go on it; absent where its reader changes nothing. */
  onFiles: ((cell: Cell, files: File[]) => void) | undefined;
  onEdit: (cell: Cell, text?: string, clickedAfter?: string) => void;
  onEditDone: (cell: Cell, direction: EditDirection) => void;
  onFillStart: () => void;
}) {
  const table = useTable();
  const { row, column, position, columnIndex, selection } = props;
  const flags = useCellFlags(
    selection,
    position,
    columnIndex,
    props.edits,
    column.name,
  );
  const cell = { r: position, c: columnIndex };
  const selected = (flags & SELECTED) !== 0;
  const active = (flags & ACTIVE) !== 0;
  const editing = (flags & EDITING) !== 0 && row !== undefined;
  const editable = isEditableColumn(column) || isEditableLink(column);
  const value = row ? row[column.name as keyof RowItem] : undefined;
  const error = row ? rowError(row, column.name) : null;
  // A field the reader sees on other rows and not on this one (ADR 0144).
  const hiddenHere = row ? rowHidden(row, column.name) : false;
  const painted =
    row && !hiddenHere ? table.formatOf?.(row, column.name) : undefined;
  const chosen = selected || (flags & FILLING) !== 0;
  const { onFiles } = props;
  const { over, dropProps } = useFileDrop(
    onFiles && ((files) => onFiles(cell, files)),
  );
  const appearance = booleanAppearance(column);
  const boxed =
    row !== undefined &&
    props.canEdit &&
    error === null &&
    editingOf(column.fieldType).by === "checkbox" &&
    appearance !== "yes_no" &&
    cellLets(row, column, table.states);
  const { t } = useLingui();
  return (
    <div // NOSONAR: the grid holds the focus and names the active cell (aria-activedescendant)
      id={cellId(props.grid, position, columnIndex)}
      role="gridcell"
      // The row header is column 1.
      aria-colindex={columnIndex + 2}
      aria-selected={selected}
      aria-readonly={!props.canEdit || !editable || hiddenHere}
      // While it is edited, the editor inside names itself.
      aria-label={
        editing
          ? undefined
          : row
            ? `${column.label}: ${
                hiddenHere
                  ? t`hidden on this row`
                  : error === null
                    ? wordsOf(value, column, table)
                    : t`error, ${error}`
              }${
                props.comments > 0
                  ? `, ${plural(props.comments, {
                      one: "# comment",
                      other: "# comments",
                    })}`
                  : ""
              }`
            : column.label
      }
      data-column={column.name}
      data-fill={painted?.fill}
      data-bold={painted?.bold ? "true" : undefined}
      className={cn(
        "relative flex shrink-0 items-start overflow-visible border-r border-b border-rule px-2 py-1.5 text-sm leading-5",
        // While editing, sit above later rows so the panel receives clicks
        // (virtualized rows paint in document order otherwise).
        editing
          ? cn("z-editing bg-card", props.left !== undefined && "sticky")
          : props.left !== undefined
            ? "sticky z-sticky"
            : "",
        !editing && !chosen && painted?.fill
          ? formatClass({ fill: painted.fill })
          : !editing && "bg-card",
        props.margin && "border-r-2 border-r-margin",
        chosen && "bg-selection",
        column.kind === "number" && "justify-end",
        !editable && !painted?.fill && "text-muted-foreground",
        painted?.bold && "font-semibold",
        painted?.italic && "italic",
        // The line keeps its height: the text stays in the middle of its row.
        painted?.size === "small" && "text-xs/5",
        painted?.size === "large" && "text-base/5",
        boxed && "group/cell",
      )}
      style={{
        width: props.width,
        height: props.height,
        left: props.heldAt ?? props.left,
        ...(props.heldAt === undefined ? {} : { position: "absolute" }),
      }}
      onPointerDown={(event) => props.onPointerDown(event, cell)}
      onPointerEnter={(event) => props.onPointerEnter(event, cell)}
      {...dropProps}
      // Edited, the cell is its editor's, and the dialogs' that one opens: a
      // right click there is the browser's, to paste or to mend a word, and a
      // double click chooses a word.
      onContextMenu={editing ? (event) => event.stopPropagation() : undefined}
      onDoubleClick={(event) => {
        if (hiddenHere || editing) return;
        props.onEdit(cell, undefined, drawnBefore(event.currentTarget, event));
      }}
    >
      {row ? (
        <div
          className={cn(
            "flex min-w-0 flex-1 overflow-hidden",
            props.wrap ? "items-start" : "items-center",
            // A button is taller than a line of text: it takes the cell's own
            // margin rather than be cut at the bottom of a short row.
            column.fieldType === "button" && "-my-1",
            boxed && "-my-0.5 -ml-1",
            // A click on a link opens it from the cell already chosen.
            !active && "[&_a]:cursor-default",
          )}
          onClickCapture={props.onValueClick}
          onMouseDown={(event) => {
            // The keyboard stays on the grid, and the browser drags neither
            // the link nor the picture pressed on: a range is drawn.
            if (event.button === 0 && column.fieldType !== "button") {
              event.preventDefault();
            }
          }}
        >
          {hiddenHere ? (
            <HiddenHere />
          ) : column.fieldType === "button" ? (
            <ButtonCell column={column} row={row} />
          ) : boxed ? (
            <TickBox
              name={column.label}
              ticked={value === true}
              // A switch turned off is drawn; a box not ticked is a blank.
              shown={
                active ||
                value === true ||
                (value === false && appearance === "switch")
              }
              onTick={() => props.onEdit(cell)}
            >
              <CellValueView
                value={value ?? false}
                column={column}
                locale={table.locale}
                people={table.people}
                unticked
              />
            </TickBox>
          ) : (
            <CellValueView
              value={value}
              column={column}
              locale={table.locale}
              people={table.people}
              search={table.search}
              wrap={props.wrap}
              error={error}
            />
          )}
        </div>
      ) : (
        <span className="h-3 w-2/3 animate-pulse rounded bg-muted" />
      )}
      {props.comments > 0 && !editing ? (
        // Its corner, turned as a sheet of paper's: something is said of it.
        <span
          data-commented
          aria-hidden
          className="pointer-events-none absolute top-0 right-0 h-2 w-2 bg-primary [clip-path:polygon(0_0,100%_0,100%_100%)]"
        />
      ) : null}
      {active ? (
        <span
          className={cn(
            "pointer-events-none absolute inset-0 z-mark border-2",
            table.saveStatus === "saving"
              ? "border-primary/60"
              : table.saveStatus === "error"
                ? "border-danger"
                : "border-primary",
          )}
        />
      ) : null}
      {active && table.saveStatus === "saving" ? (
        <span
          role="status"
          className="pointer-events-none absolute top-0.5 right-0.5 z-handle h-1.5 w-1.5 rounded-full bg-primary"
          aria-label={t`Saving…`}
        />
      ) : null}
      {over && column.fieldType === "attachment" && editable ? (
        // Where the files held over it go.
        <span className="pointer-events-none absolute inset-0 z-mark border-2 border-dashed border-primary" />
      ) : null}
      {props.peer && !active ? (
        // A colleague's cell: the purple of the options' palette, its
        // label at AA contrast in both themes. Over the cell; inside it on
        // the first row, where the fields' names would cover it.
        <span className="pointer-events-none absolute inset-0 z-mark border-2 border-dashed border-[var(--tdb-series-7)]">
          <span
            className={cn(
              "opt-purple absolute rounded-sm px-1 text-micro leading-4 font-medium",
              position === 0 ? "top-0 right-0" : "-top-4 left-0",
            )}
          >
            {props.peer.name}
          </span>
        </span>
      ) : null}
      {(flags & CORNER) !== 0 && props.canEdit ? (
        <span
          role="presentation"
          className="absolute -right-1 -bottom-1 z-handle h-2.5 w-2.5 cursor-ns-resize border border-card bg-primary"
          onPointerDown={(event) => {
            event.stopPropagation();
            props.onFillStart();
          }}
        />
      ) : null}
      {editing ? (
        <CellEditor
          column={column}
          row={row}
          initialText={selection.getState().editing?.text}
          clickedAfter={selection.getState().editing?.clickedAfter}
          onDraft={(read) => selection.holdDraft(read)}
          onDone={(direction) => props.onEditDone(cell, direction)}
        />
      ) : null}
    </div>
  );
}

/**
 * The box of a cell, ticked by a click on it: 24 pixels around what its
 * checkbox draws. An empty one shows where it is pointed at, or chosen. The
 * keyboard ticks it from the cell.
 */
function TickBox(props: {
  name: string;
  ticked: boolean;
  shown: boolean;
  onTick: () => void;
  children: ReactNode;
}) {
  // A finger's press that shows the box is not a press on it.
  const pressed = useRef(false);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={props.ticked}
      aria-label={props.name}
      tabIndex={-1}
      className={cn(
        "inline-flex h-6 shrink-0 items-center rounded-sm px-1 hover:bg-muted",
        !props.shown && "invisible group-hover/cell:visible",
      )}
      onPointerDown={() => {
        pressed.current = true;
      }}
      onClick={(event) => {
        const onBox = pressed.current || !byPointer(event.nativeEvent);
        pressed.current = false;
        // With Shift, the press took a range to this cell.
        if (onBox && !event.shiftKey) props.onTick();
      }}
      // Each of the two clicks ticked it already.
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {props.children}
    </button>
  );
}

/** What a cell shows of a field hidden on its row (ADR 0144). */
function HiddenHere() {
  const { t } = useLingui();
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <EyeOff className="h-3.5 w-3.5" aria-hidden />
      {t`Hidden`}
    </span>
  );
}
