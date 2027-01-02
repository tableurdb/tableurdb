import { Paperclip, Plus } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { observeDown, useEndKeys } from "../../lib/scrolled-down";
import { type OnPlace, useRowDrag, useRowPlaceDrop } from "../../lib/drag";
import type { RowPlace } from "../../lib/row-place";
import { useKeptPlace } from "../../lib/kept-places";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { groupedLines, plainLines } from "./gallery-lines";
import { useRegroup } from "../grid/use-regroup";
import { useGroupWords } from "../grid/group-words";
import { rowKeys } from "../grid/row-keys";
import { useRowsInView } from "../grid/rows-in-view";
import { GroupHeader, GroupLimit, useGroupedItems } from "./grouped-items";
import { useTable } from "../table/table-context";
import { cn, DragHandle } from "@tableurdb/ui";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { useCardChanges } from "./card-changes";
import { CoverChoice, coverFiles, CoverImage, coverOf } from "./card-cover";
import { cardColumns } from "./card-fields";
import { CardMenu } from "./card-menu";
import { CardOpener } from "./card-opener";
import { LIST_FOCUS, useCardLeft } from "./keyboard-left";
import { OPEN_CARD, useCardHeld, useOpenRowInView } from "./open-row";
import {
  CardFields,
  CardFieldsPicker,
  TitlePicker,
  useRowTitle,
  useTitleFormat,
  VIEW_BODY,
  ViewChoices,
  type ViewProps,
} from "./view-common";
import { useLingui } from "@lingui/react/macro";
import { rowLets } from "../record/row-status-model";

/** The gallery's cards, as one list to move rows within. */
const GALLERY_LIST = "gallery";

/**
 * A card that can be moved by hand: dragged by its handle, and a place to
 * drop another, which lands before or after it (a rule at its side).
 */
function MovableCard(props: {
  rowId: string;
  index: number;
  /** The group it is in (`ListSlot`). */
  seen: string;
  label: string;
  /** Locked and signed rows stay where they are; others can come beside them. */
  draggable: boolean;
  onPlace: OnPlace | undefined;
  /** Whether a card dropped on it lands beside it, or only in its group. */
  beside: boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const slot = { list: GALLERY_LIST, index: props.index, seen: props.seen };
  const movable = props.onPlace !== undefined;
  const draggable = movable && props.draggable;
  const { dragProps, dragButtonProps, isDragging } = useRowDrag(
    props.rowId,
    props.label,
    draggable,
    slot,
  );
  const ref = useRef<HTMLDivElement>(null);
  const { dropProps, side } = useRowPlaceDrop(
    ref,
    { ...slot, rowId: props.rowId },
    (rowId, place, seen) => props.onPlace?.(rowId, place, seen),
    movable,
  );
  return (
    <div
      ref={ref}
      // A place to drop a card, reached with Tab while one is carried:
      // it takes the keyboard and says which card it is beside.
      {...(movable
        ? {
            ...dropProps,
            role: "group",
            "aria-label": props.label,
            tabIndex: -1,
          }
        : {})}
      className={cn(
        "relative flex min-w-0 flex-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
        isDragging && "opacity-50",
      )}
    >
      {side ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute",
            props.beside
              ? cn(
                  "top-0 bottom-0 w-0.5 rounded-full bg-primary",
                  side === "before" ? "-left-[9px]" : "-right-[9px]",
                )
              : "inset-0 z-lifted rounded-sm border-2 border-primary",
          )}
        />
      ) : null}
      {/* The handle sits in what it drags: a pointer on it carries the card. */}
      <div
        {...(draggable ? dragProps : {})}
        className="relative flex min-w-0 flex-1"
      >
        {props.children}
        {draggable ? (
          <DragHandle
            {...dragButtonProps}
            label={t`Move ${{ name: props.label }}`}
            className="absolute top-1.5 right-1 bg-card/80"
          />
        ) : null}
      </div>
    </div>
  );
}

/** What a card shows of its row: its picture, its name, its fields. */
function CardFace({
  row,
  name,
  nameFormat,
  fields,
  mayChange,
  onAsk,
  cover,
  fit,
  tint,
  narrow,
}: {
  row: RowItem;
  name: string;
  nameFormat: string | undefined;
  fields: readonly CatalogColumn[];
  /** Whether the fields it shows may be changed on it. */
  mayChange: boolean;
  /** One of them is about to be changed. */
  onAsk: () => void;
  cover: string | undefined;
  fit: ViewProps["config"]["coverFit"];
  tint: string | undefined;
  narrow: boolean;
}) {
  const table = useTable();
  const changes = useCardChanges(row, fields, mayChange, onAsk);
  const menu = changes.columns.length > 0;
  const files = coverFiles(row, cover);
  const image = coverOf(files);
  const current = table.openRowId === row.id;
  return (
    <div
      data-card={row.id}
      className={cn(
        "group/card relative flex w-full flex-col overflow-hidden rounded-sm border border-border bg-card hover:border-strong-border",
        tint && `row-tint-${tint}`,
        current && OPEN_CARD,
      )}
    >
      {cover ? (
        <div className="flex h-36 shrink-0 items-center justify-center overflow-hidden bg-muted text-muted-foreground">
          {image ? (
            <CoverImage file={image} fit={fit} className="h-full" />
          ) : (
            <>
              <Paperclip className="h-4 w-4" aria-hidden />
              {files.length > 0 ? (
                <span className="ml-1 text-xs">{files.length}</span>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      <div className="p-3">
        <CardOpener
          twoLines={narrow}
          current={current}
          name={name}
          onOpen={() => table.openRecord(row.id)}
          // Clear of the handle at the card's corner, and of its menu where
          // that is always there.
          className={cn("pr-5", menu && "pointer-coarse:pr-12", nameFormat)}
        />
        <CardFields row={row} columns={fields} changes={changes} />
      </div>
      {menu ? (
        <CardMenu
          name={name}
          changes={changes.columns}
          onChange={changes.fromMenu}
          className="top-1.5 right-7"
        />
      ) : null}
      {changes.editor}
    </div>
  );
}

const CARD_MIN = 240;
const CARD_GAP = 16;

/** How many cards a row takes in what shows them, its margins aside. */
function lanesIn(element: HTMLElement): number {
  const width = element.clientWidth - 32;
  return Math.max(1, Math.floor((width + CARD_GAP) / (CARD_MIN + CARD_GAP)));
}
const NO_LEVELS: never[] = [];

export function GalleryView(props: ViewProps) {
  const { t } = useLingui();
  const table = useTable();
  const narrow = useNarrowScreen();
  const titleName = props.config.titleColumn;
  const title = useRowTitle(titleName);
  const titleFormat = useTitleFormat(titleName);
  const cover = props.config.coverColumn;
  const exclude = cover ? [cover] : [];
  const fields = cardColumns(props.config, props.columns, exclude);
  const cardFields = props.config.cardFields;
  const scrollRef = useRef<HTMLDivElement>(null);
  // How many cards a line takes, known once the view is drawn.
  const [measured, setLanes] = useState<number | null>(null);
  const lanes = measured ?? 1;
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setLanes(lanesIn(element));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const groupBy = props.config.groupBy ?? NO_LEVELS;
  const grouped = groupBy.length > 0;
  // Every row of the view has its place; the card that adds one comes last.
  const { total, canAdd } = props;
  const words = useGroupWords(props.allColumns);
  const { items, levels, collapsed, toggle, unfold, readOn } = useGroupedItems(
    // Without groups, a line is worked out as it is drawn.
    grouped ? props : { ...props, total: 0 },
    groupBy,
    props.placeOf?.view,
  );
  const layout = useMemo(
    () =>
      grouped ? groupedLines(items, lanes) : plainLines(total, lanes, canAdd),
    [grouped, items, lanes, total, canAdd],
  );
  // Rows of cards, each measured once drawn: a card is as tall as its
  // fields make it, and the cards of a row share the tallest one's height,
  // as in a plain grid.
  // TanStack Virtual hands back a mutable instance, so the React Compiler
  // leaves this component as written; its manual memoization stays.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: layout.count,
    getScrollElement: () => scrollRef.current,
    estimateSize: (line) =>
      layout.at(line)?.type === "group" ? 32 : cover ? 280 : 140,
    getItemKey: layout.keyOf,
    observeElementOffset: observeDown,
    overscan: 4,
    gap: CARD_GAP,
    // The list is set in from its edges: a card gone to clears both.
    scrollPaddingEnd: 2 * CARD_GAP,
  });
  const lines = virtualizer.getVirtualItems();
  const { rows, indexOfRow } = props;
  const rowKey = useMemo(() => rowKeys(rows, indexOfRow), [rows, indexOfRow]);
  // The rows of the cards drawn are read as they come into view.
  const drawn = lines.flatMap((virtual) => {
    const line = layout.at(virtual.index);
    return line?.type === "cards" ? line.places : [];
  });
  const drawnRead = drawn.every((place) => props.rowAt(place));
  useEndKeys(virtualizer, drawnRead);
  const endInView =
    (lines.at(-1)?.index ?? 0) >= layout.count - 1 - (canAdd ? 1 : 0);
  useRowsInView(props.ensure, drawn, endInView ? readOn : undefined);
  /** The first card in sight. */
  const topCard = () =>
    layout.rowFrom(
      virtualizer.getVirtualItemForOffset(scrollRef.current?.scrollTop ?? 0)
        ?.index ?? 0,
    );
  useKeptPlace({
    at: props.placeOf,
    scroller: scrollRef,
    topLine: topCard,
    goTo: (card) => {
      if (measured === null) return false;
      const line = card > 0 ? layout.lineOf(card) : 0;
      if (line > 0) virtualizer.scrollToIndex(line, { align: "start" });
      else virtualizer.scrollToOffset(0);
      return true;
    },
  });
  const goToCard = (place: number, align: "auto" | "start") =>
    virtualizer.scrollToIndex(layout.lineOf(place), { align });
  useCardHeld({
    lanes: measured,
    read: drawnRead,
    find: props.indexOfRow,
    first: topCard,
    goTo: goToCard,
  });
  useOpenRowInView(
    measured === null ? undefined : props.indexOfRow,
    (place) => goToCard(place, "auto"),
    unfold,
  );
  const leaves = useCardLeft(
    scrollRef,
    (rowId) => props.indexOfRow?.(rowId),
    () => scrollRef.current?.querySelector("button"),
  );
  const regroup = useRegroup({
    levels,
    columns: props.allColumns,
    canEdit: props.canEdit,
    ordered: props.onMoveRows !== undefined,
  });
  const onMoveRows = props.canEdit ? props.onMoveRows : undefined;
  const placeAmong = onMoveRows
    ? (rowId: string, to: RowPlace) => void onMoveRows([rowId], to)
    : undefined;
  // Among groups, a card carried to another group takes its values.
  const groupedPlace = regroup.canTake ? regroup.drop : undefined;
  const place = grouped ? groupedPlace : placeAmong;
  const add = (values: Record<string, unknown>) => void props.onCreate(values);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-4 border-b border-border px-4 py-1.5 empty:hidden">
        <ViewChoices>
          <TitlePicker
            label={t`Card title`}
            value={titleName}
            columns={props.columns}
            onPatch={props.onPatch}
          />
          <CoverChoice
            config={props.config}
            columns={props.allColumns}
            onPatch={props.onPatch}
          />
          <CardFieldsPicker
            columns={props.columns}
            exclude={exclude}
            value={cardFields}
            onChange={(next) => props.onPatch({ cardFields: next })}
          />
        </ViewChoices>
      </div>
      <div
        ref={scrollRef}
        tabIndex={-1}
        className={cn(VIEW_BODY, LIST_FOCUS, "overflow-y-auto p-4")}
      >
        <div
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {/* The lines drawn share one grid, each card a cell of it: a
              card keeps its place in the page when the lines are cut
              otherwise (the row's panel opening beside them), and with
              it the keyboard, its picture, and a drag under way. */}
          <div
            className="absolute top-0 left-0 grid w-full gap-4"
            style={{
              transform: `translateY(${String(lines[0]?.start ?? 0)}px)`,
              gridTemplateColumns: `repeat(${String(lanes)}, minmax(0, 1fr))`,
            }}
          >
            {lines.flatMap((virtual) => {
              const line = layout.at(virtual.index);
              if (!line) return [];
              if (line.type !== "cards") {
                const group = line.type === "group" ? line.group : undefined;
                const known =
                  group && canAdd ? regroup.valuesIn(group.values) : null;
                return [
                  <div
                    key={
                      line.type === "group"
                        ? `group-${line.group.key}`
                        : "limit"
                    }
                    data-index={virtual.index}
                    ref={virtualizer.measureElement}
                    className="col-span-full"
                  >
                    {group ? (
                      <GroupHeader
                        group={group}
                        title={words.title(group)}
                        collapsed={collapsed.has(group.key)}
                        onToggle={() => toggle(group.key)}
                        onAdd={known ? () => add(known) : undefined}
                        onTake={
                          regroup.canTake
                            ? (rowId, seen) =>
                                regroup.take(rowId, group.values, seen)
                            : undefined
                        }
                      />
                    ) : (
                      <GroupLimit />
                    )}
                  </div>,
                ];
              }
              // A line is as tall as its first cell, which the grid
              // stretches to the tallest card of the line. That one starts
              // it: the cards of a group may not fill the line above.
              const cellAt = (at: number) => ({
                "data-index": virtual.index,
                ref: at === 0 ? virtualizer.measureElement : undefined,
                className: cn("flex min-w-0", at === 0 && "col-start-1"),
              });
              const cards = line.places.map((index, at) => {
                const cell = cellAt(at);
                const row = props.rowAt(index);
                if (row === undefined) {
                  return (
                    <div key={`waiting-${String(index)}`} {...cell} aria-hidden>
                      <div className="flex min-h-32 flex-1 flex-col gap-2 rounded-sm border border-border p-3">
                        <span className="h-3 w-2/3 animate-pulse rounded-sm bg-muted" />
                        <span className="h-2.5 w-1/2 animate-pulse rounded-sm bg-muted" />
                      </div>
                    </div>
                  );
                }
                const locked = !rowLets(row, table.states, { fields: [] });
                return (
                  <div key={rowKey(row, index)} {...cell}>
                    <MovableCard
                      rowId={row.id}
                      index={index}
                      seen={regroup.seenIn(row)}
                      label={title(row)}
                      draggable={!locked}
                      onPlace={place}
                      beside={onMoveRows !== undefined}
                    >
                      <CardFace
                        row={row}
                        name={title(row)}
                        nameFormat={titleFormat(row)}
                        fields={fields}
                        mayChange={props.canEdit}
                        onAsk={() => leaves(row.id)}
                        cover={cover}
                        fit={props.config.coverFit}
                        tint={props.tintOf?.(row)}
                        narrow={narrow}
                      />
                    </MovableCard>
                  </div>
                );
              });
              if (!line.adds) return cards;
              return [
                ...cards,
                <div key="add" {...cellAt(cards.length)}>
                  <button
                    type="button"
                    onClick={() => add({})}
                    className="flex min-h-32 flex-1 items-center justify-center gap-1 rounded-sm border border-dashed border-border text-sm text-muted-foreground hover:bg-muted"
                  >
                    <Plus className="h-4 w-4" aria-hidden />
                    {t`Add a card`}
                  </button>
                </div>,
              ];
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
