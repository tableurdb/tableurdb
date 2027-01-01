import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import type { Presence } from "../../lib/presence";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { type EditDirection, GridCell } from "./grid-cell";
import { marginColumn } from "./margin-column";
import type { Cell, GridSelection } from "./selection";

/** What the cells of every row share: the fields, where they stand, what a cell does. */
export type CellLayout = {
  selection: GridSelection;
  /** The grid's id, which each cell's id starts with. */
  grid: string;
  columns: readonly CatalogColumn[];
  widths: readonly number[];
  /** The left edge of each column. */
  offsets: readonly number[];
  frozenCount: number;
  /** The columns drawn among those that scroll, by index. */
  scrolled: readonly number[];
  /** The room before the first of them, past the frozen columns. */
  padStart: number;
  height: number;
  wrap: boolean;
  canEdit: boolean;
  /** Someone else on the cell, if anyone. */
  peerAt: (rowId: string, column: string) => Presence | undefined;
  /** How many comments of an open thread are on the cell. */
  commentsAt: (rowId: string, column: string) => number;
  onPointerDown: (event: ReactPointerEvent, cell: Cell) => void;
  onPointerEnter: (event: ReactPointerEvent, cell: Cell) => void;
  onValueClick: (event: ReactMouseEvent) => void;
  onFiles: ((cell: Cell, files: File[]) => void) | undefined;
  onEdit: (cell: Cell, text?: string, clickedAfter?: string) => void;
  onEditDone: (cell: Cell, direction: EditDirection) => void;
  onFillStart: () => void;
};

/**
 * A row's cells: the frozen ones, then those of the columns that scroll
 * which are drawn. The field being edited stays drawn when it scrolls out
 * of the columns drawn, at its own place.
 */
export function GridRowCells(props: {
  layout: CellLayout;
  row: RowItem | undefined;
  position: number;
  /** The row edited on this line; unset on a second line of the same. */
  edits: string | undefined;
  /** The column whose editor is open on this row, or -1. */
  editedColumn: number;
}) {
  const { layout, row, position, edits, editedColumn } = props;
  const { frozenCount } = layout;
  const held =
    editedColumn >= frozenCount && !layout.scrolled.includes(editedColumn);
  const cell = (columnIndex: number, heldAt?: number) => {
    const column = layout.columns[columnIndex];
    if (!column) return null;
    return (
      <GridCell
        key={column.name}
        selection={layout.selection}
        grid={layout.grid}
        row={row}
        position={position}
        edits={edits}
        columnIndex={columnIndex}
        column={column}
        width={layout.widths[columnIndex] ?? 180}
        left={
          columnIndex < frozenCount ? layout.offsets[columnIndex] : undefined
        }
        {...(heldAt === undefined ? {} : { heldAt })}
        margin={columnIndex === marginColumn(frozenCount)}
        height={layout.height}
        wrap={layout.wrap}
        canEdit={layout.canEdit}
        peer={row ? layout.peerAt(row.id, column.name) : undefined}
        comments={row ? layout.commentsAt(row.id, column.name) : 0}
        onPointerDown={layout.onPointerDown}
        onPointerEnter={layout.onPointerEnter}
        onValueClick={layout.onValueClick}
        onFiles={layout.onFiles}
        onEdit={layout.onEdit}
        onEditDone={layout.onEditDone}
        onFillStart={layout.onFillStart}
      />
    );
  };
  return (
    <>
      {Array.from({ length: frozenCount }, (_, columnIndex) =>
        cell(columnIndex),
      )}
      <div
        aria-hidden
        className="shrink-0"
        style={{ width: layout.padStart }}
      />
      {[
        ...layout.scrolled.map((columnIndex) => cell(columnIndex)),
        ...(held ? [cell(editedColumn, layout.offsets[editedColumn])] : []),
      ]}
    </>
  );
}
