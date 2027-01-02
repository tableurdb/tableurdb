import type { AggregateFn } from "@tableurdb/core";
import { cn, Tooltip } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Plus,
} from "lucide-react";
import { useRef } from "react";
import { AGGREGATE_LABELS } from "../../lib/aggregate-labels";
import { useRowDrop } from "../../lib/drag";
import { formatAggregate, formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { raw } from "../../lib/known-text";
import type { CatalogColumn } from "../../lib/types";
import { GridFigure } from "./grid-figure";
import { figureInset, groupIndent, groupTitleRoom } from "./grid-geometry";
import type { Line } from "./grid-rows";
import type { GridItem } from "./group-layout";

/** A header's own buttons: shown under the pointer, always on a touch screen. */
const HEADER_BUTTON =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-100 hover:bg-card hover:text-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/group:opacity-100 focus-visible:opacity-100";

/**
 * A group's header: its value, how many rows it holds, whether it is folded,
 * and its figures, each under the field it is of, as the grid's last line
 * gives them for every row. A group of the first level also folds or opens
 * them all.
 */
export function GridGroupRow(props: {
  item: Extract<GridItem, { type: "group" }>;
  /** What the header says of its value (`useGroupWords`). */
  title: string;
  /** How many rows it has, which may not be those drawn under it. */
  count: number;
  line: Line;
  columns: readonly CatalogColumn[];
  widths: readonly number[];
  offsets: readonly number[];
  /** The row gutter's width (`gutterWidth`). */
  gutter: number;
  frozenCount: number;
  virtualColumns: readonly number[];
  padStart: number;
  /** The figure under each field, by its name. */
  asked: ReadonlyMap<string, AggregateFn>;
  /** This group's; none before they are read, or past the groups read. */
  values: ReadonlyMap<string, unknown> | undefined;
  failed: boolean;
  folded: boolean;
  onFold: () => void;
  allFolded: boolean;
  onFoldAll: () => void;
  /** Adds a row to the group; unset where none can be. */
  onAdd: (() => void) | undefined;
  /** A row is being added: another press waits for it. */
  adding: boolean;
  /** Takes a row dropped on the header to the group; unset where none goes. */
  onTake: ((rowId: string, seen: string | undefined) => void) | undefined;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const { item, line, folded, columns, asked, onAdd, onTake } = props;
  const ref = useRef<HTMLDivElement>(null);
  const { dropProps, isDropTarget } = useRowDrop(
    ref,
    (rowId, _from, { seen }) => onTake?.(rowId, seen),
    { enabled: onTake !== undefined },
  );
  const first = columns.findIndex((column) => asked.has(column.name));
  const beside = columns[0];
  const fnBeside = beside && asked.get(beside.name);
  const firstFigure =
    fnBeside && props.values && !props.failed
      ? formatAggregate(props.values.get(beside.name), fnBeside, beside, locale)
      : undefined;
  const titleRoom = groupTitleRoom(
    props.offsets,
    props.widths,
    first,
    item.depth,
    firstFigure,
  );
  const Arrow = folded ? ChevronRight : ChevronDown;
  const FoldAll = props.allFolded ? ChevronsUpDown : ChevronsDownUp;
  const foldAll = props.allFolded ? t`Expand all` : t`Collapse all`;
  const add = t`Add a row to ${{ group: props.title }}`;
  function figure(index: number) {
    const column = columns[index];
    if (!column) return null;
    const fn = asked.get(column.name);
    const frozen = index < props.frozenCount;
    const place = {
      width: props.widths[index],
      left: frozen ? props.offsets[index] : undefined,
    };
    const kept = frozen && "sticky z-gutter bg-head";
    if (!fn) {
      return (
        <div
          key={column.name}
          aria-hidden
          className={cn("shrink-0", kept)}
          style={place}
        />
      );
    }
    return (
      <div
        key={column.name}
        role="gridcell"
        aria-colindex={index + 2}
        className={cn(
          "flex shrink-0 items-center justify-end px-2 text-xs",
          kept,
        )}
        style={
          index === 0 && titleRoom !== undefined
            ? {
                ...place,
                paddingLeft: figureInset(
                  titleRoom,
                  props.offsets[0] ?? 0,
                  props.widths[0] ?? 0,
                ),
              }
            : place
        }
      >
        <span className="sr-only">{t(AGGREGATE_LABELS[fn] ?? raw(fn))}</span>
        {props.values || props.failed ? (
          <GridFigure
            column={column}
            fn={fn}
            value={props.values?.get(column.name)}
            failed={props.failed}
          />
        ) : null}
      </div>
    );
  }
  return (
    <div
      {...(onTake ? dropProps : {})}
      ref={ref}
      role="row"
      className="group/group absolute left-0 flex border-b border-rule bg-head text-sm font-medium"
      style={{ top: line.top, height: line.height, width: line.width }}
    >
      {/* Over the line rather than in it: the figures keep their fields'
          places, and slide under the title as the sheet scrolls. */}
      <div
        role="gridcell"
        aria-colindex={1}
        aria-colspan={(first < 0 ? columns.length : first) + 1}
        className="sticky left-0 z-frozen w-0 shrink-0"
      >
        <div
          className="absolute inset-y-0 left-0 flex w-max items-center bg-head pr-1"
          style={{
            paddingLeft: groupIndent(item.depth),
            maxWidth: titleRoom,
          }}
        >
          {/* Named by what it shows; folded or not, it says. */}
          <button
            type="button"
            aria-expanded={!folded}
            className="flex h-full min-w-0 items-center gap-2 pr-1"
            onClick={props.onFold}
          >
            <Arrow className="h-4 w-4 shrink-0" aria-hidden />
            <span
              title={props.title}
              className={cn(
                "min-w-0 truncate",
                item.color &&
                  `opt-${item.color} contrast-edge rounded-full px-2 text-xs`,
              )}
            >
              {props.title}
            </span>
            <span className="shrink-0 text-xs font-normal text-muted-foreground">
              {formatNumber(props.count, locale)}
            </span>
          </button>
          {onAdd ? (
            <Tooltip content={add}>
              <button
                type="button"
                aria-label={add}
                aria-disabled={props.adding || undefined}
                className={HEADER_BUTTON}
                onClick={onAdd}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden />
              </button>
            </Tooltip>
          ) : null}
          {item.depth === 0 ? (
            <Tooltip content={foldAll}>
              <button
                type="button"
                aria-label={foldAll}
                className={HEADER_BUTTON}
                onClick={props.onFoldAll}
              >
                <FoldAll className="h-3.5 w-3.5" aria-hidden />
              </button>
            </Tooltip>
          ) : null}
        </div>
      </div>
      {first < 0 ? null : (
        <>
          <div
            aria-hidden
            className="shrink-0"
            style={{ width: props.gutter }}
          />
          {Array.from({ length: props.frozenCount }, (_, index) =>
            figure(index),
          )}
          <div
            aria-hidden
            className="shrink-0"
            style={{ width: props.padStart }}
          />
          {props.virtualColumns.map((index) => figure(index))}
        </>
      )}
      {isDropTarget ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 z-mark border-2 border-primary"
        />
      ) : null}
    </div>
  );
}
