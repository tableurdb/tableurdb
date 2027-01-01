import { rowHidden } from "@tableurdb/core";
import { ContextMenuItem, ContextMenuSeparator } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  Copy,
  CopyPlus,
  Expand,
  GitPullRequestArrow,
  History,
  LayoutTemplate,
  Link as LinkIcon,
  ListOrdered,
  MessageSquare,
  Replace,
  TableProperties,
  Trash2,
} from "lucide-react";
import { rowLink } from "../../lib/address-search";
import { useCopy } from "../../lib/clipboard";
import type { RowPlace } from "../../lib/row-place";
import { tableAddress } from "../../lib/table-address";
import { type CatalogColumn, grants, type RowItem } from "../../lib/types";
import { linkTarget, namesRows } from "../fields/link-actions";
import { keepsHistory } from "../record/field-notes";
import { proposesOnly } from "../record/row-proposal-model";
import { linkedAddress } from "../table/linked-scope";
import { useTable } from "../table/table-context";
import { isFixed } from "./grid-rows";
import { type GridSelection, useSelectionState } from "./selection";

/**
 * The context menu's items. They mount when the menu opens, and read the
 * selection then: the grid itself does not re-render when it moves.
 */
export function GridMenuItems(props: {
  selection: GridSelection;
  rowAtPosition: (position: number) => RowItem | undefined;
  /** The field at a place of the row, as the selection counts them. */
  columnAtPosition: (position: number) => CatalogColumn | undefined;
  /** How many comments of an open thread are on a cell. */
  commentsAt: (rowId: string, column: string) => number;
  canAdd: boolean;
  canDelete: boolean;
  onInsertBeside: ((place: RowPlace) => void) | undefined;
  onMove: ((rowId: string, place: RowPlace) => void) | undefined;
  /** How many rows under the selection a series can reach. */
  seriesRoom: () => number;
  /** Unset for a reader who cannot change the cells. */
  onContinueSeries: ((room: number) => void) | undefined;
  /** `named` puts the fields' names over the cells. */
  onCopy: (how?: { named: boolean }) => void;
  /** Unset where no cell takes a text. */
  onReplace: (() => void) | undefined;
  /** How many rows "Duplicate" and "Delete" act on: their names say it. */
  count: number;
  onDuplicate: () => void;
  /** Unset for who may not write what a new row starts from. */
  onSaveTemplate: ((row: RowItem) => void) | undefined;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  const copy = useCopy();
  const table = useTable();
  const navigate = useNavigate();
  const { active } = useSelectionState(props.selection);
  const row = active ? props.rowAtPosition(active.r) : undefined;
  // A cell of links that names a row at least, in a table the reader opens.
  const field = active ? props.columnAtPosition(active.c) : undefined;
  const link = field && row && namesRows(row[field.name]) ? field : undefined;
  const target = link ? linkTarget(link, table.tables) : undefined;
  // What is said of the cell, and what it held (ADR 0248).
  const cell = field && row && !rowHidden(row, field.name) ? field : undefined;
  const comments = cell && row ? props.commentsAt(row.id, cell.name) : 0;
  const above = active ? props.rowAtPosition(active.r - 1) : undefined;
  const below = active ? props.rowAtPosition(active.r + 1) : undefined;
  const onInsertBeside = props.canAdd ? props.onInsertBeside : undefined;
  const onMove = row && !isFixed(row, table.states) ? props.onMove : undefined;
  const { onContinueSeries, onSaveTemplate } = props;
  const room = props.seriesRoom();
  return (
    <>
      {row ? (
        <ContextMenuItem onSelect={() => table.openRecord(row.id)}>
          <Expand className="h-4 w-4" aria-hidden />
          {t`Expand row`}
        </ContextMenuItem>
      ) : null}
      {row && link && target ? (
        <ContextMenuItem
          onSelect={() =>
            void navigate({
              to: "/b/$baseId/t/$tableId/{-$viewId}",
              params: tableAddress(table.baseId, target.id),
              search: linkedAddress(link, row.id),
            })
          }
        >
          <ArrowUpRight className="h-4 w-4" aria-hidden />
          {t`Open these rows in ${{ table: target.name }}`}
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem onSelect={() => props.onCopy()}>
        <Copy className="h-4 w-4" aria-hidden />
        {t`Copy`}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => props.onCopy({ named: true })}>
        <TableProperties className="h-4 w-4" aria-hidden />
        {t`Copy with the field names`}
      </ContextMenuItem>
      {row ? (
        <ContextMenuItem
          onSelect={() =>
            copy(rowLink(window.location, row.id), t`Link copied`)
          }
        >
          <LinkIcon className="h-4 w-4" aria-hidden />
          {t`Copy row link`}
        </ContextMenuItem>
      ) : null}
      {row && proposesOnly(table.role, table.table) ? (
        // Who may not write a cell finds here how to ask for its change.
        <ContextMenuItem
          onSelect={() =>
            table.openRecord(row.id, { tab: "proposals", propose: true })
          }
        >
          <GitPullRequestArrow className="h-4 w-4" aria-hidden />
          {t`Propose a change…`}
        </ContextMenuItem>
      ) : null}
      {row && cell && (comments > 0 || grants(table.role, "rows.comment")) ? (
        <ContextMenuItem
          onSelect={() =>
            table.openRecord(row.id, { tab: "comments", field: cell.name })
          }
        >
          <MessageSquare className="h-4 w-4" aria-hidden />
          {comments > 0
            ? t`Comments on this cell (${{ count: comments }})`
            : t`Comment on this cell…`}
        </ContextMenuItem>
      ) : null}
      {row && cell && keepsHistory(cell) ? (
        <ContextMenuItem
          onSelect={() =>
            table.openRecord(row.id, { tab: "history", field: cell.name })
          }
        >
          <History className="h-4 w-4" aria-hidden />
          {t`History of this cell`}
        </ContextMenuItem>
      ) : null}
      {row && (onInsertBeside || onMove) ? <ContextMenuSeparator /> : null}
      {row && onInsertBeside ? (
        <>
          <ContextMenuItem onSelect={() => onInsertBeside({ before: row.id })}>
            <BetweenHorizontalStart className="h-4 w-4" aria-hidden />
            {t`Insert a row above`}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onInsertBeside({ after: row.id })}>
            <BetweenHorizontalEnd className="h-4 w-4" aria-hidden />
            {t`Insert a row below`}
          </ContextMenuItem>
        </>
      ) : null}
      {row && onMove && above ? (
        <ContextMenuItem onSelect={() => onMove(row.id, { before: above.id })}>
          <ArrowUp className="h-4 w-4" aria-hidden />
          {t`Move the row up`}
        </ContextMenuItem>
      ) : null}
      {row && onMove && below ? (
        <ContextMenuItem onSelect={() => onMove(row.id, { after: below.id })}>
          <ArrowDown className="h-4 w-4" aria-hidden />
          {t`Move the row down`}
        </ContextMenuItem>
      ) : null}
      {row && onContinueSeries ? (
        <ContextMenuItem
          disabled={room === 0}
          onSelect={() => onContinueSeries(room)}
        >
          <ListOrdered className="h-4 w-4" aria-hidden />
          {t`Continue the series…`}
        </ContextMenuItem>
      ) : null}
      {props.onReplace ? (
        <ContextMenuItem onSelect={props.onReplace}>
          <Replace className="h-4 w-4" aria-hidden />
          {t`Find and replace…`}
        </ContextMenuItem>
      ) : null}
      {props.canAdd || props.canDelete ? <ContextMenuSeparator /> : null}
      {props.canAdd ? (
        <ContextMenuItem onSelect={props.onDuplicate}>
          <CopyPlus className="h-4 w-4" aria-hidden />
          {props.count > 1
            ? plural(props.count, {
                one: "Duplicate # row",
                other: "Duplicate # rows",
              })
            : t`Duplicate row`}
        </ContextMenuItem>
      ) : null}
      {row && onSaveTemplate && props.count === 1 ? (
        <ContextMenuItem onSelect={() => onSaveTemplate(row)}>
          <LayoutTemplate className="h-4 w-4" aria-hidden />
          {t`Save as a template…`}
        </ContextMenuItem>
      ) : null}
      {props.canDelete ? (
        <ContextMenuItem danger onSelect={props.onDelete}>
          <Trash2 className="h-4 w-4" aria-hidden />
          {props.count > 1
            ? plural(props.count, {
                one: "Delete # row",
                other: "Delete # rows",
              })
            : t`Delete row`}
        </ContextMenuItem>
      ) : null}
    </>
  );
}
