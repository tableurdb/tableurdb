import { cn, DragHandle } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import {
  defaultRangeExtractor,
  elementScroll,
  measureElement,
  useVirtualizer,
} from "@tanstack/react-virtual";
import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import {
  type ListSlot,
  type OnPlace,
  useRowDrag,
  useRowDrop,
  useRowPlaceDrop,
} from "../../lib/drag";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useNear } from "../../lib/near";
import type { OwnScrolls } from "../../lib/own-scrolls";
import { placeAmong, type RowPlace } from "../../lib/row-place";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { useTable } from "../table/table-context";
import { useCardChanges } from "./card-changes";
import { coverFiles, CoverImage, coverOf } from "./card-cover";
import { type CardHeights, useCardEstimate } from "./card-heights";
import {
  CardMenu,
  type CardMoves,
  type CardWays,
  type StackEnd,
} from "./card-menu";
import { CardOpener } from "./card-opener";
import { FoldedStack, OpenStack } from "./kanban-parts";
import { useCardLeft } from "./keyboard-left";
import type { NamedRow } from "./named-row";
import { ComingCards, NewCard } from "./new-card";
import { OPEN_CARD } from "./open-row";
import { useComingRows } from "./title-form";
import {
  CardFields,
  useRowTitle,
  useTitleFormat,
  type ViewProps,
} from "./view-common";

/** How a card is sent somewhere without a pointer that carries it. */
export type Sending = {
  /** Whether its menu has anything to offer. */
  open: (row: RowItem) => boolean;
  waysOf: (row: RowItem, place: number) => CardWays;
  /** Sends it to an end of a stack, and says whether it went. */
  send: (
    row: RowItem,
    to: { stack: string; end: StackEnd },
  ) => Promise<boolean>;
};

/** A card to keep in view in its stack, by its place in the view's order. */
export type SoughtCard = {
  place: number;
  /** Brings its stack into view on the board. */
  bring: (stack: HTMLElement) => void;
  /** Nothing is left to read or to measure that would move it. */
  settled: () => void;
};

/** What a stack far from the screen draws of its cards. */
const NO_CARDS = (): number[] => [];

/** The field of files a card shows a picture of, and how the picture fits. */
export type Cover = {
  column: string | undefined;
  fit: ViewProps["config"]["coverFit"];
};

/** A place to drop a card shows that the keyboard is on it. */
export const DROP_FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring";

function Card({
  row,
  slot,
  fields,
  draggable,
  narrow,
  titleColumn,
  cover,
  tint,
  onPlace,
  mayChange,
  onAsk,
  moves,
}: {
  row: RowItem;
  /** The stack the card is in, and its place in the view's order. */
  slot: ListSlot;
  fields: readonly CatalogColumn[];
  draggable: boolean;
  /** On a phone, whose columns are narrow: a name takes two lines. */
  narrow: boolean;
  titleColumn?: string;
  cover: Cover;
  tint?: string;
  /** A card dropped on this one: where it goes. */
  onPlace?: OnPlace | undefined;
  /** Whether the fields it shows may be changed on it. */
  mayChange: boolean;
  /** One of its fields is about to be changed. */
  onAsk: () => void;
  /** What moves it without carrying it. */
  moves: CardMoves | undefined;
}) {
  const { t } = useLingui();
  const table = useTable();
  const title = useRowTitle(titleColumn);
  const titleFormat = useTitleFormat(titleColumn);
  const name = title(row);
  const current = table.openRowId === row.id;
  const picture = coverOf(coverFiles(row, cover.column));
  const changes = useCardChanges(row, fields, mayChange, onAsk);
  const menu = moves !== undefined || changes.columns.length > 0;
  const { dragProps, dragButtonProps, isDragging } = useRowDrag(
    row.id,
    name,
    draggable,
    slot,
  );
  const ref = useRef<HTMLDivElement>(null);
  const { dropProps, side } = useRowPlaceDrop(
    ref,
    { ...slot, rowId: row.id },
    (rowId, place, seen) => onPlace?.(rowId, place, seen),
    onPlace !== undefined,
  );
  return (
    <div
      ref={ref}
      data-card={row.id}
      // A place to drop a card, reached with Tab while one is carried:
      // it takes the keyboard and says which card it is beside.
      {...(onPlace
        ? { ...dropProps, role: "group", "aria-label": name, tabIndex: -1 }
        : {})}
      className={cn("relative rounded-sm", DROP_FOCUS)}
    >
      {side ? (
        // Where the card dropped would land: in the gap above or below.
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute right-0 left-0 h-0.5 rounded-full bg-primary",
            side === "before" ? "-top-[5px]" : "-bottom-[5px]",
          )}
        />
      ) : null}
      <div
        {...dragProps}
        // What moves the card stays beside its name, under its picture.
        data-pictured={picture ? "" : undefined}
        className={cn(
          "group/card relative rounded-sm border border-border bg-card p-2.5 pr-7 text-sm hover:border-strong-border",
          menu && "pointer-coarse:pr-14",
          picture && "pt-[8.125rem]",
          isDragging && "opacity-50",
          tint && `row-tint-${tint}`,
          current && OPEN_CARD,
        )}
      >
        {picture ? (
          <CoverImage
            file={picture}
            fit={cover.fit}
            className={cn(
              "absolute top-0 left-0 h-[7.5rem] rounded-t-sm bg-muted",
              // Clear of the row's colour, down the card's left.
              tint && "left-[3px] w-[calc(100%-3px)] rounded-tl-none",
            )}
          />
        ) : null}
        <CardOpener
          twoLines={narrow}
          current={current}
          name={name}
          onOpen={() => table.openRecord(row.id)}
          className={titleFormat(row)}
        />
        <CardFields
          row={row}
          // The files the picture is of are not told again under it.
          columns={
            picture
              ? fields.filter((field) => field.name !== cover.column)
              : fields
          }
          changes={changes}
        />
        {menu ? (
          <CardMenu
            name={name}
            changes={changes.columns}
            onChange={changes.fromMenu}
            moves={moves}
            className="top-1.5 right-7 group-data-pictured/card:top-[7.875rem]"
          />
        ) : null}
        {changes.editor}
        {draggable ? (
          <DragHandle
            {...dragButtonProps}
            label={t`Move ${name}`}
            className="absolute top-1.5 right-1 group-data-pictured/card:top-[7.875rem]"
          />
        ) : null}
      </div>
    </div>
  );
}

export function Stack({
  id,
  label,
  lane,
  color,
  start,
  count,
  rowAt,
  indexOfRow,
  ensure,
  fields,
  mayChange,
  canEdit,
  movable,
  collapsed,
  titleColumn,
  cover,
  tintOf,
  menu,
  figures,
  onToggle,
  onAdd,
  named,
  readsEnd,
  findPlace,
  seenIn,
  onMove,
  onPlace,
  onLast,
  sending,
  board,
  wanted,
  sought,
  scrolls,
  heights,
  onLeaving,
}: {
  id: string;
  label: string;
  /** The name of the lane it is drawn in, on a board in lanes. */
  lane: string | undefined;
  color?: string | undefined;
  /** Where the stack's rows start in the view's grouped order. */
  start: number;
  /** The stack's rows, as the database counts them. */
  count: number;
  rowAt: (index: number) => RowItem | undefined;
  indexOfRow: ((rowId: string) => number | undefined) | undefined;
  ensure: (start: number, end: number) => void;
  fields: readonly CatalogColumn[];
  /** Whether a card's fields may be changed on it. */
  mayChange: boolean;
  /** Whether a card may be carried. */
  canEdit: boolean;
  /** Whether a row's card can be carried elsewhere at all. */
  movable: (row: RowItem) => boolean;
  /** Folded to a narrow strip; cards can still be dropped on it. */
  collapsed: boolean;
  titleColumn?: string;
  cover: Cover;
  tintOf?: (row: RowItem) => string | undefined;
  /** What chooses the stacks shown, where the view's filter may say it. */
  menu: ReactNode;
  /** What the stack's rows add up to, under its name. */
  figures: ReactNode;
  onToggle: () => void;
  /** Adds a card to this stack and opens it; unset where none can be added. */
  onAdd?: () => void;
  /** Adds one by its title alone, where that is enough for a row. */
  named?: NamedRow | undefined;
  readsEnd: (() => Promise<void>) | undefined;
  findPlace: ViewProps["findPlace"];
  /** What a row's card is drawn in (`ListSlot`). */
  seenIn: (row: RowItem) => string;
  /** A card was dropped here: it goes in this stack. */
  onMove: (rowId: string, seen: string | undefined) => void;
  /**
   * A card was dropped beside another of this stack. Unset where cards keep
   * no order of their own.
   */
  onPlace?: OnPlace | undefined;
  /** A card was put in the stack from the keyboard. */
  onLast: (rowId: string, seen: string | undefined) => void;
  sending: Sending;
  /** What the board scrolls across: far from there, it draws no card. */
  board: RefObject<HTMLElement | null>;
  /** Draws them wherever it is, for the one to be found there. */
  wanted: boolean;
  sought: SoughtCard | undefined;
  /** Where the board has put its scrollers, this one's included. */
  scrolls: OwnScrolls;
  /** How tall the board's cards are. */
  heights: CardHeights;
  /** A card is about to be sent away from it, or changed. */
  onLeaving: () => void;
}) {
  const table = useTable();
  const { coming, addTitle } = useComingRows(readsEnd);
  const narrow = useNarrowScreen();
  const ref = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { dropProps, isDropTarget } = useRowDrop(ref, (rowId, _from, at) => {
    const from = at.carried?.rowId === rowId ? at.carried : undefined;
    const own = from?.list === id;
    if (!at.pointed) {
      // From the keyboard, put in the stack and beside no card: last.
      onLast(rowId, at.seen);
      return;
    }
    const place =
      onPlace && canEdit
        ? placeIn(at.down, own ? from.index : undefined)
        : null;
    if (place) onPlace?.(rowId, place, at.seen);
    else if (!own) onMove(rowId, at.seen);
  });
  // Its lane, where it is in one, is near or not by its height. Folded, it is
  // drawn by another element.
  const { near } = useNear(ref, board, { across: true, drawnAs: collapsed });
  const estimate = useCardEstimate(heights);
  // Every card of the stack has its place, read as it comes into view, and
  // is measured once drawn: its height follows its fields. Far from the
  // screen it draws none, and keeps the height and the place it was left at.
  // TanStack Virtual hands back a mutable instance, so the React Compiler
  // leaves this component as written; its manual memoization stays.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: collapsed ? 0 : count,
    getScrollElement: () => listRef.current,
    estimateSize: () => estimate,
    measureElement: (card, entry, instance) => {
      const height = measureElement(card, entry, instance);
      const row = rowAt(start + instance.indexFromElement(card));
      if (row) heights.note(row.id, height);
      return height;
    },
    scrollToFn: (...to) => {
      elementScroll(...to);
      if (sought) scrolls.note(listRef.current);
    },
    overscan: 8,
    gap: 8,
    getItemKey: (index) => rowAt(start + index)?.id ?? `waiting-${index}`,
    rangeExtractor: near || wanted ? defaultRangeExtractor : NO_CARDS,
  });
  const cards = virtualizer.getVirtualItems();
  // Brought by the place its stack keeps for it, a card is pushed out of view
  // by those above, which take their own height as they are read and drawn, or
  // as the stack takes its own: it is brought again each time, until those
  // drawn around it are all read and measured, and two frames draw nothing.
  useEffect(() => {
    if (!sought || !ref.current) return;
    const at = sought.place - start;
    const to = virtualizer.getOffsetForIndex(at, "auto")?.[0];
    const there =
      to === undefined || Math.abs(to - (virtualizer.scrollOffset ?? 0)) < 1;
    if (!there) virtualizer.scrollToIndex(at, { align: "auto" });
    sought.bring(ref.current);
    const known = cards.every(
      ({ index, key }) =>
        rowAt(start + index) && virtualizer.itemSizeCache.has(key),
    );
    if (!there || !known || cards.length === 0) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(sought.settled);
    });
    return () => cancelAnimationFrame(frame);
  });
  // A card sent away, or changed so that the view has it no more, takes the
  // keyboard with it: the one that comes in its place has it next, so that a
  // stack is gone through.
  const leaves = useCardLeft(listRef, () => ref.current);
  /**
   * Where a card dropped on the stack and on none of its cards goes: between
   * the two the pointer is between, or last.
   */
  function placeIn(pointer: number, from: number | undefined): RowPlace | null {
    const top = ref.current?.getBoundingClientRect().top ?? 0;
    const drawn = [
      ...(listRef.current?.querySelectorAll<HTMLElement>("[data-index]") ?? []),
    ].flatMap((card) => {
      const index = start + Number(card.dataset.index);
      const row = rowAt(index);
      const box = card.getBoundingClientRect();
      return row
        ? [{ id: row.id, index, middle: box.top + box.height / 2 - top }]
        : [];
    });
    return placeAmong(drawn, pointer, from);
  }
  const first = start + (cards[0]?.index ?? 0);
  const last = start + (cards.at(-1)?.index ?? 0);
  const drawn = cards.length;
  useEffect(() => {
    if (drawn > 0) ensure(first, last);
  }, [ensure, first, last, drawn]);
  // Reached with Tab while a card is carried, and where the keyboard
  // stays once the card is dropped.
  const place = {
    ...dropProps,
    ref,
    tabIndex: -1,
    "data-stack": id,
    label,
    lane,
    color,
    count,
    onToggle,
    className: cn(
      DROP_FOCUS,
      isDropTarget && "outline-2 outline-primary",
      // As tall as its cards, up to where they scroll.
      lane !== undefined && "max-h-[26rem]",
    ),
  };
  if (collapsed) return <FoldedStack {...place} />;
  // One read in its place already is drawn there.
  const waiting = coming.filter(
    ({ rowId }) => rowId === undefined || indexOfRow?.(rowId) === undefined,
  );
  return (
    <OpenStack {...place} menu={menu} figures={figures}>
      <div
        ref={listRef}
        data-list=""
        className="min-h-12 flex-1 overflow-y-auto"
      >
        <div
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {cards.map((virtual) => {
            const row = rowAt(start + virtual.index);
            return (
              <div
                key={virtual.key}
                data-index={virtual.index}
                ref={virtualizer.measureElement}
                className="absolute top-0 left-0 w-full"
                style={{
                  transform: `translateY(${String(virtual.start)}px)`,
                }}
              >
                {row ? (
                  <Card
                    row={row}
                    slot={{
                      list: id,
                      index: start + virtual.index,
                      seen: seenIn(row),
                    }}
                    onPlace={canEdit ? onPlace : undefined}
                    fields={fields}
                    titleColumn={titleColumn}
                    cover={cover}
                    tint={tintOf?.(row)}
                    mayChange={mayChange}
                    onAsk={() => {
                      leaves(row.id);
                      onLeaving();
                    }}
                    moves={
                      sending.open(row)
                        ? {
                            ways: () =>
                              sending.waysOf(row, start + virtual.index),
                            onSend: (to) => {
                              leaves(row.id);
                              onLeaving();
                              void sending.send(
                                row,
                                "stack" in to
                                  ? { stack: to.stack.id, end: "bottom" }
                                  : { stack: id, end: to.end },
                              );
                            },
                          }
                        : undefined
                    }
                    draggable={canEdit && movable(row)}
                    narrow={narrow}
                  />
                ) : (
                  <div
                    aria-hidden
                    className="flex h-20 flex-col gap-2 rounded-sm border border-border bg-card p-2.5"
                  >
                    <span className="h-3 w-2/3 animate-pulse rounded-sm bg-muted" />
                    <span className="h-2.5 w-1/2 animate-pulse rounded-sm bg-muted" />
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <ComingCards titles={waiting.map(({ title }) => title)} />
      </div>
      {onAdd ? (
        <NewCard
          named={named}
          add={(text) =>
            named ? addTitle(text, named) : Promise.resolve(undefined)
          }
          onOpen={table.openRecord}
          onOpenEmpty={onAdd}
          findPlace={findPlace}
          listRef={listRef}
          drawn={count + waiting.length}
        />
      ) : null}
    </OpenStack>
  );
}
