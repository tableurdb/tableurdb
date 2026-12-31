import {
  canStackBy,
  type FilterGroup,
  filterKeepsOut,
  stackField,
} from "@tableurdb/core";
import { Checkbox, cn, DragHandle, Loading, SkeletonRows } from "@tableurdb/ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { toast } from "sonner";
import { useRowDrag, useRowDrop, useRowPlaceDrop } from "../../lib/drag";
import { useKeptPlace } from "../../lib/kept-places";
import { onceMenuGivesBack } from "../../lib/menu-focus";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { formerPlace, placeAmong, type RowPlace } from "../../lib/row-place";
import { type CatalogColumn, grants, type RowItem } from "../../lib/types";
import { whileUnsent } from "../../lib/unsent-changes";
import { optionsOf } from "../fields/cell-value";
import { groupLevels, groupValuesOf } from "../grid/group-layout";
import { groupTakes, valuesForGroup, valuesToMove } from "../grid/group-values";
import { useGroupWords } from "../grid/group-words";
import { cellLets } from "../table/cell-lets";
import { TellOrder } from "../table/drawn-order";
import {
  type CellValue,
  type TableContextValue,
  useTable,
} from "../table/table-context";
import { awaitStack, useAwaitedStack } from "./awaited-stack";
import { type CarriedCard, withCarried } from "./carried-cards";
import { FoldedStack, OpenStack, StacksLeftOut } from "./kanban-parts";
import { FiguresPicker, StackFigures } from "./stack-figures";
import { aggregatePatch } from "../table/field-menu";
import {
  type KanbanStack,
  kanbanStacks,
  optionStacks,
  peopleStacks,
  stackId,
  stackPlaces,
  stacksDrawn,
  stateStacks,
} from "./kanban-stacks";
import { allowedTransitions, rowLets } from "../record/row-status-model";
import { useTakeStep } from "../record/take-step";
import { useTableCircuit } from "../record/use-table-circuit";
import { LoadFailed } from "../shell/load-failed";
import { rowStateWord } from "../fields/use-row-states";
import { CoverChoice, coverFiles, CoverImage, coverOf } from "./card-cover";
import { useCardChanges } from "./card-changes";
import { cardColumns } from "./card-fields";
import {
  CardMenu,
  type CardMoves,
  type CardWays,
  type StackEnd,
} from "./card-menu";
import { CardOpener } from "./card-opener";
import { namedRow, type NamedRow } from "./named-row";
import { ComingCards, NewCard } from "./new-card";
import { OPEN_CARD, useOpenRowInView } from "./open-row";
import {
  filterToOnly,
  filterWithout,
  mayBeLeftOut,
  namesStacks,
} from "./stack-filter";
import { StackMenu } from "./stack-menu";
import { useComingRows } from "./title-form";
import { useCarriedCards } from "./use-carried-cards";
import {
  CardFields,
  CardFieldsPicker,
  ColumnPicker,
  titleField,
  TitlePicker,
  useRowTitle,
  useTitleFormat,
  VIEW_BODY,
  ViewChoices,
  type ViewProps,
  ViewSetupPrompt,
} from "./view-common";
import { useLingui } from "@lingui/react/macro";

/** How a card is sent somewhere without a pointer that carries it. */
type Sending = {
  /** Whether its menu has anything to offer. */
  open: (row: RowItem) => boolean;
  waysOf: (row: RowItem, place: number) => CardWays;
  /**
   * Sends it to an end of a stack, from its place in the view's order, and
   * says whether it went.
   */
  send: (
    row: RowItem,
    from: number | undefined,
    to: { stack: string; end: StackEnd },
  ) => Promise<boolean>;
};

/** The field of files a card shows a picture of, and how the picture fits. */
type Cover = {
  column: string | undefined;
  fit: ViewProps["config"]["coverFit"];
};

/** A place to drop a card shows that the keyboard is on it. */
const DROP_FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring";

function Card({
  row,
  stack,
  index,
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
  stack: string;
  index: number;
  fields: readonly CatalogColumn[];
  draggable: boolean;
  /** On a phone, whose columns are narrow: a name takes two lines. */
  narrow: boolean;
  titleColumn?: string;
  cover: Cover;
  tint?: string;
  /** A card dropped on this one: where it goes, and where it was. */
  onPlace?: (rowId: string, place: RowPlace, from: number | undefined) => void;
  /** Whether the fields it shows may be changed on it. */
  mayChange: boolean;
  /** A field is about to be changed from its menu. */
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
  const changes = useCardChanges(row, fields, mayChange);
  const menu = moves !== undefined || changes.columns.length > 0;
  const slot = { list: stack, index };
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
    (rowId, place, from) => onPlace?.(rowId, place, from),
    onPlace !== undefined,
  );
  return (
    <div
      ref={ref}
      data-card=""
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
            onChange={(column, button) => {
              onAsk();
              changes.fromMenu(column, button);
            }}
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

function Stack({
  id,
  label,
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
  onMove,
  onPlace,
  onLast,
  sending,
}: {
  id: string;
  label: string;
  color?: string;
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
  /** A card was dropped here: put row `rowId` in stack `stackId`. */
  onMove: (rowId: string, stackId: string) => void;
  /**
   * A card was dropped on another of stack `stackId`: put it there, beside
   * that card. `from` is where it was among the view's rows. Unset where
   * cards keep no order of their own.
   */
  onPlace?: (
    rowId: string,
    stackId: string,
    place: RowPlace,
    from: number | undefined,
  ) => void;
  /** A card put in the stack from the keyboard, and where it was. */
  onLast: (rowId: string, from: number | undefined) => void;
  sending: Sending;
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
      onLast(rowId, from?.index);
      return;
    }
    const place =
      onPlace && canEdit
        ? placeIn(at.down, own ? from.index : undefined)
        : null;
    if (place) onPlace?.(rowId, id, place, from?.index);
    else if (!own) onMove(rowId, id);
  });
  // Every card of the stack has its place, read as it comes into view, and
  // is measured once drawn: its height follows its fields.
  // TanStack Virtual hands back a mutable instance, so the React Compiler
  // leaves this component as written; its manual memoization stays.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: collapsed ? 0 : count,
    getScrollElement: () => listRef.current,
    estimateSize: () => 88,
    overscan: 8,
    gap: 8,
    getItemKey: (index) => rowAt(start + index)?.id ?? `waiting-${index}`,
  });
  const cards = virtualizer.getVirtualItems();
  useOpenRowInView(indexOfRow, (place) => {
    if (collapsed || place < start || place >= start + count) return;
    virtualizer.scrollToIndex(place - start, { align: "auto" });
    // A board is wider than its screen: its column too comes into view.
    ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  // A card that its menu sends away, or changes so that the view has it no
  // more, takes the keyboard with it: the one that comes in its place has it
  // next, so that a stack is gone through.
  const sent = useRef<{ rowId: string; place: number } | null>(null);
  useEffect(() => {
    const left = sent.current;
    if (!left) return;
    const holds = document.activeElement;
    // Its menu closes, or what its step asks is answered, first.
    if (holds?.closest("[role=menu], [role=dialog], [role=alertdialog]"))
      return;
    if (rowAt(left.place)?.id === left.rowId) {
      // Still there, and the keyboard has gone on elsewhere.
      if (holds !== document.body && !listRef.current?.contains(holds))
        sent.current = null;
      return;
    }
    sent.current = null;
    if (holds !== document.body) return;
    const drawn = [
      ...(listRef.current?.querySelectorAll<HTMLElement>("[data-index]") ?? []),
    ];
    const next =
      drawn.find((card) => Number(card.dataset.index) === left.place - start) ??
      drawn.at(-1);
    (next?.querySelector<HTMLElement>("button") ?? ref.current)?.focus();
  });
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
    color,
    count,
    onToggle,
    className: cn(DROP_FOCUS, isDropTarget && "outline-2 outline-primary"),
  };
  if (collapsed) return <FoldedStack {...place} />;
  // One read in its place already is drawn there.
  const waiting = coming.filter(
    ({ rowId }) => rowId === undefined || indexOfRow?.(rowId) === undefined,
  );
  return (
    <OpenStack {...place} menu={menu} figures={figures}>
      <div ref={listRef} className="min-h-12 flex-1 overflow-y-auto">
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
                    stack={id}
                    index={start + virtual.index}
                    onPlace={
                      onPlace && canEdit
                        ? (rowId, place, from) =>
                            onPlace(rowId, id, place, from)
                        : undefined
                    }
                    fields={fields}
                    titleColumn={titleColumn}
                    cover={cover}
                    tint={tintOf?.(row)}
                    mayChange={mayChange}
                    onAsk={() => {
                      const place = start + virtual.index;
                      sent.current = { rowId: row.id, place };
                    }}
                    moves={
                      sending.open(row)
                        ? {
                            ways: () =>
                              sending.waysOf(row, start + virtual.index),
                            onSend: (to) => {
                              const place = start + virtual.index;
                              const leaving = { rowId: row.id, place };
                              sent.current = leaving;
                              void sending
                                .send(
                                  row,
                                  place,
                                  "stack" in to
                                    ? { stack: to.stack.id, end: "bottom" }
                                    : { stack: id, end: to.end },
                                )
                                .then((went) => {
                                  // Refused, it is back: nothing took its place.
                                  if (!went && sent.current === leaving)
                                    sent.current = null;
                                });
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

/** The stacks a board's field offers before any row is read. */
function offeredStacks(
  stack: CatalogColumn,
  { people, locale }: Pick<TableContextValue, "people" | "locale">,
): KanbanStack[] {
  if (stack.fieldType === "user") return peopleStacks(people.members, locale);
  return optionStacks(optionsOf(stack));
}

export function KanbanView(props: ViewProps) {
  const { t, i18n } = useLingui();
  const table = useTable();
  const groupWords = useGroupWords(props.allColumns);
  const circuitRead = useTableCircuit(table.table.id);
  const circuit = circuitRead.data;
  const steps = useTakeStep();
  const { carried, carry } = useCarriedCards(props.readsEnd);
  // The board goes across: which of its stacks were in view.
  const board = useRef<HTMLDivElement>(null);
  useAwaitedStack(board);
  useKeptPlace({
    at: props.placeOf,
    scroller: board,
    topLine: () => 0,
    goTo: () => true,
  });
  const stackable = props.allColumns.filter(canStackBy);
  const stack = stackField(props.config, props.allColumns);
  const exclude = stack ? [stack.name] : [];
  const fields = cardColumns(props.config, props.columns, exclude);
  const cardFields = props.config.cardFields;
  const titleName = props.config.titleColumn;
  const cover: Cover = {
    column: props.config.coverColumn,
    fit: props.config.coverFit,
  };
  // A field the view hides tells no figure either, as in a grid.
  const measured = props.columns.filter(
    (column) => !exclude.includes(column.name),
  );
  const asked = new Map(
    measured.flatMap(({ name }) => {
      const fn = props.figures?.groups.asked.get(name);
      return fn ? [[name, fn] as const] : [];
    }),
  );
  const hideEmpty = props.config.hideEmptyStacks === true;
  const folded = new Set(props.config.collapsedStacks);
  function toggle(id: string) {
    const next = new Set(folded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    foldTo([...next]);
  }
  /**
   * The columns folded, kept with the field they are the values of: an option
   * renamed is then renamed here, and another field first in the view does
   * not take them for its own.
   */
  function foldTo(stacks: readonly string[]) {
    props.onPatch({
      collapsedStacks: stacks.length > 0 ? [...stacks] : null,
      ...(stack ? { stackColumn: stack.name } : {}),
    });
  }
  if (!stack) {
    // A list is there, kept in TableurDB beside a client's rows: it
    // cannot stack them, and another one added would not either.
    return props.allColumns.some(
      (column) => column.fieldType === "single_select",
    ) ? (
      <ViewSetupPrompt
        title={t`A field kept in TableurDB cannot arrange the rows of a live client table in columns.`}
        description={t`A kanban needs a single select field, or a link to one row, that the client's database holds.`}
      />
    ) : (
      <ViewSetupPrompt
        title={t`Add a single select field to arrange cards in columns.`}
        description={t`A field of one person, or a link to one row, arranges them too.`}
        onAddField={
          props.onOpenFieldEditor &&
          (() => props.onOpenFieldEditor?.("single_select"))
        }
      />
    );
  }
  // Stacked by the row's state, a card moves by a step of its circuit,
  // which whoever may take steps takes; a new row starts in the first state.
  const byState = stack.fieldType === "row_state";
  if (byState && circuitRead.isPending) {
    return (
      <Loading className="flex-1 overflow-hidden p-3">
        <SkeletonRows rows={8} columns={4} />
      </Loading>
    );
  }
  if (byState && circuitRead.isError && !circuitRead.data) {
    return <LoadFailed error={circuitRead.error} />;
  }
  const mayStep = byState && grants(table.role, "rows.transition");
  const firstState = circuit?.states.find((state) => state.isInitial)?.key;
  const read = stackPlaces(props.groups);
  // What is drawn: a card sent somewhere is there while it is saved.
  const {
    places: placed,
    rowAt,
    indexOfRow,
  } = withCarried(
    {
      rows: props.rows,
      places: read,
      rowAt: props.rowAt,
      indexOfRow: props.indexOfRow ?? (() => undefined),
    },
    carried,
  );
  const stacks = byState
    ? stateStacks(table.states)
    : kanbanStacks(
        offeredStacks(stack, table),
        [...read].map(([id, { value }]) => ({
          id,
          value,
          label: groupWords.title({ column: stack.name, value, label: id }),
        })),
      );
  const { filter, filtersDisabled } = props.config;
  // An empty table keeps its columns: hiding every empty one would leave
  // nowhere to add the first card.
  const { drawn: visible, cut } = stacksDrawn(
    stacks,
    (id) => placed.get(id)?.count ?? 0,
    hideEmpty && props.total > 0,
    ({ value }) =>
      !filtersDisabled &&
      filter !== undefined &&
      filterKeepsOut(filter, stack.name, value, table.reading),
  );
  // A filter put aside would hide nothing.
  const choosable =
    visible.length > 1 && !filtersDisabled && namesStacks(stack);
  /** Filters the view by its stacks, and leaves the keyboard on `next`. */
  function choose(asked: FilterGroup, next: KanbanStack | undefined) {
    onceMenuGivesBack(() => {
      if (next) awaitStack(next.id);
      props.onPatch({ filter: asked });
    });
  }
  // A card's stack is a group of the view's rows by one field: what puts a
  // row there is what puts it in that group.
  const levels = groupLevels([{ column: stack.name }], props.allColumns);
  const held = new Map(stacks.map(({ id, value }) => [id, value]));
  const allFolded =
    visible.length > 0 && visible.every((item) => folded.has(item.id));
  function setAllFolded(fold: boolean) {
    foldTo(fold ? visible.map((item) => item.id) : []);
  }
  /** The stack a row is in by what it holds. */
  const heldIn = (row: RowItem) =>
    byState
      ? String(row.tableurdb_status)
      : stackId(groupValuesOf(row, levels)[0]);
  /** What puts a row in its stack, as the person sees it (ADR 0103). */
  const seenIn = (row: RowItem): Record<string, CellValue> => ({
    [stack.name]: row[stack.name as keyof RowItem] as CellValue,
  });
  /** The stack a row's card is drawn in: where it was last sent, if it was. */
  const stackOf = (row: RowItem) =>
    carried.findLast((card) => card.rowId === row.id)?.to ?? heldIn(row);
  const onMoveRows = props.onMoveRows;
  /** Whether a stack's cards take a place by hand: not where rows are sealed. */
  const placesIn = (target: string) =>
    onMoveRows !== undefined &&
    (!byState ||
      rowLets({ tableurdb_status: target }, table.states, { fields: [] }));
  /**
   * Takes the step from a row's state to `target`, or says there is none. Its
   * card waits there for what the step asks, then takes its place. Says
   * whether it was taken.
   */
  async function stepTo(
    row: RowItem,
    target: string,
    place: CarriedCard["place"],
    placeThere: () => Promise<RowPlace | undefined>,
  ): Promise<boolean> {
    const from = stackOf(row);
    if (from === target) return false;
    const step =
      circuit && mayStep
        ? allowedTransitions(circuit, from, table.role).find(
            (item) => item.toStateKey === target,
          )
        : undefined;
    if (!circuit || !step) {
      toast.error(
        t`No step you may take leads from ${{ from: rowStateWord(table.states, from, i18n) }} to ${{ to: rowStateWord(table.states, target, i18n) }}.`,
      );
      return false;
    }
    return carry(row, { to: target, place }, async () => {
      const to = await placeThere();
      const take = async () => {
        if (!(await steps.take(row, circuit, step))) return null;
        // After the step: the state it leaves may let no row be moved.
        if (!to || !(await onMoveRows?.([row.id], to, null)))
          void props.readAgain?.();
        return { tableurdb_status: target };
      };
      // A page left between the two would lose its place.
      return to ? whileUnsent(take) : take();
    });
  }
  /** What takes a row to a stack; says so where its field takes no value. */
  function valuesTo(row: RowItem, target: string) {
    const values = valuesToMove(
      row,
      [held.get(target)],
      levels,
      props.allColumns,
    );
    if (!values) toast.error(t`This field is read-only`);
    return values;
  }
  /**
   * Puts a row in a stack, at a place there when one is said, and draws its
   * card there at once. The server is told what the person saw it hold, and
   * refuses to undo what someone else has made of it since.
   */
  function carryTo(
    row: RowItem,
    target: string,
    place: CarriedCard["place"],
    from: number | undefined,
    placeThere: () => Promise<RowPlace | undefined>,
  ): Promise<boolean> {
    const back = placeBefore(row, from);
    return carry(row, { to: target, place }, async (known) => {
      const to = await placeThere();
      const values = heldIn(known) === target ? {} : valuesTo(known, target);
      if (!values) return null;
      const went = await table.carryRow(
        row.id,
        values,
        to && { place: to, back },
        seenIn(known),
      );
      return went ? values : null;
    });
  }
  function move(rowId: string, target: string) {
    const row = props.rows.find((item) => item.id === rowId);
    const nowhere = () => Promise.resolve(undefined);
    if (row && byState) {
      void stepTo(row, target, undefined, nowhere);
      return;
    }
    if (!row || stackOf(row) === target || !valuesTo(row, target)) return;
    void carryTo(row, target, undefined, undefined, nowhere);
  }
  /** What a card added to a stack holds; none where it cannot be put there. */
  function valuesIn(target: string) {
    if (byState) return target === firstState ? {} : null;
    const values = valuesForGroup([held.get(target)], levels, props.allColumns);
    // A field nobody writes by hand is left to be empty on a new row.
    return values ?? (target === "" ? {} : null);
  }
  const title = titleField(table.table.columns, titleName);
  /** Whether a card may leave its stack for another. */
  const goesTo = (row: RowItem, target: KanbanStack): boolean => {
    const own = stackOf(row);
    if (own === target.id) return false;
    if (byState) {
      return (
        circuit !== undefined &&
        mayStep &&
        allowedTransitions(circuit, own, table.role).some(
          (step) => step.toStateKey === target.id,
        )
      );
    }
    return (
      props.canEdit &&
      cellLets(row, stack, table.states) &&
      groupTakes(
        row,
        [target.value],
        levels,
        props.allColumns,
        table.people.members,
      )
    );
  };
  /** Whether a card may take another place in its stack, by hand. */
  const mayPlace = (row: RowItem) =>
    onMoveRows !== undefined &&
    props.canEdit &&
    rowLets(row, table.states, { fields: [] });
  /**
   * Sends a card to an end of a stack, whose card there is read first when
   * it is far below. Without an order kept by hand, the view's own places it.
   * Says whether it went.
   */
  async function sendTo(
    row: RowItem,
    from: number | undefined,
    { stack: target, end }: { stack: string; end: StackEnd },
  ): Promise<boolean> {
    const own = stackOf(row) === target;
    if (!own && !byState && !valuesTo(row, target)) return false;
    const run = placesIn(target) ? placed.get(target) : undefined;
    if (own && !run) return false;
    const last = run && (end === "top" ? run.start : run.start + run.count - 1);
    const beside = last === undefined ? undefined : rowAt(last);
    if (beside?.id === row.id) return false;
    const placeThere = async (): Promise<RowPlace | undefined> => {
      if (last === undefined) return undefined;
      if (!beside) await props.waitFor?.(last, last);
      const there = beside ?? props.rowAt(last);
      if (!there || (!beside && stackOf(there) !== target)) return undefined;
      return end === "top" ? { before: there.id } : { after: there.id };
    };
    return byState && !own
      ? stepTo(row, target, run && end, placeThere)
      : carryTo(row, target, run && end, from, placeThere);
  }
  /** Where a card was among those of its stack, for undo. */
  const placeBefore = (row: RowItem, from: number | undefined) =>
    formerPlace(from, rowAt, (next) => stackOf(next) === stackOf(row));
  const sending: Sending = {
    open: (row) =>
      mayPlace(row) || stacks.some((target) => goesTo(row, target)),
    waysOf: (row, at) => {
      const run = placed.get(stackOf(row));
      const ends: StackEnd[] = [];
      if (run && mayPlace(row)) {
        if (at > run.start) ends.push("top");
        if (at < run.start + run.count - 1) ends.push("bottom");
      }
      return { stacks: stacks.filter((target) => goesTo(row, target)), ends };
    },
    send: async (row, from, to) => {
      const own = stackOf(row) === to.stack;
      const went = await sendTo(row, from, to);
      // From a menu, the stack may be far from here, or not drawn at all.
      if (went && !own) {
        const name =
          stacks.find(({ id }) => id === to.stack)?.label || t`No value`;
        toast.success(t`Moved to ${{ name: name }}`);
      }
      return went;
    },
  };
  // A card dropped beside another: into that card's stack first, when it
  // came from another, then at its place there.
  function place(
    rowId: string,
    target: string,
    to: RowPlace,
    from: number | undefined,
  ) {
    const row = props.rows.find((item) => item.id === rowId);
    const there = () => Promise.resolve(to);
    if (row && byState && stackOf(row) !== target) {
      void stepTo(row, target, to, there);
      return;
    }
    if (!row || (stackOf(row) !== target && !valuesTo(row, target))) return;
    void carryTo(row, target, to, from, there);
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TellOrder
        tell={props.onOrder}
        order={{
          runs: visible.map(({ id }) => ({
            // The order the rows are read in, which the panel goes through.
            start: read.get(id)?.start ?? 0,
            count: read.get(id)?.count ?? 0,
            folded: folded.has(id),
          })),
        }}
      />
      <div className="flex flex-wrap items-center gap-4 border-b border-border px-4 py-1.5 empty:hidden">
        <ViewChoices>
          <ColumnPicker
            label={t`Columns by`}
            value={stack.name}
            columns={stackable}
            onChange={(value) =>
              // The columns folded were the other field's.
              props.onPatch({ stackColumn: value, collapsedStacks: null })
            }
          />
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
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Checkbox
              checked={hideEmpty}
              onChange={(event) =>
                props.onPatch({
                  hideEmptyStacks: event.target.checked ? true : null,
                })
              }
            />
            {t`Hide empty columns`}
          </label>
          <CardFieldsPicker
            columns={props.columns}
            exclude={exclude}
            value={cardFields}
            onChange={(next) => props.onPatch({ cardFields: next })}
          />
          <FiguresPicker
            columns={measured}
            asked={asked}
            onChange={(column, fn) =>
              props.onPatch(aggregatePatch(props.config, column, fn))
            }
          />
        </ViewChoices>
        {visible.length > 1 ? (
          // Every stack folded to its name and count, or opened again:
          // what a grid's groups offer, for a board of many stacks.
          <button
            type="button"
            className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setAllFolded(!allFolded)}
          >
            {allFolded ? (
              <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden />
            )}
            {allFolded ? t`Expand all` : t`Collapse all`}
          </button>
        ) : null}
      </div>
      <div
        ref={board}
        className={cn(VIEW_BODY, "flex gap-3 overflow-x-auto p-4")}
      >
        {hideEmpty && visible.length === 0 && props.total > 0 ? (
          <p className="text-sm text-muted-foreground">
            {t`Every column is empty.`}
          </p>
        ) : null}
        {visible.map((item, at) => {
          const added = props.canAdd ? valuesIn(item.id) : null;
          return (
            <Stack
              key={item.id || "__empty"}
              id={item.id}
              label={item.label}
              color={item.color}
              start={placed.get(item.id)?.start ?? 0}
              count={placed.get(item.id)?.count ?? 0}
              rowAt={rowAt}
              indexOfRow={props.indexOfRow && indexOfRow}
              ensure={props.ensure}
              fields={fields}
              mayChange={props.canEdit}
              canEdit={byState ? mayStep : props.canEdit}
              // A sealed row's values stay; its state still moves by a step.
              // Its place among the cards is the row's, not the field's.
              movable={(row) =>
                byState ||
                cellLets(row, stack, table.states) ||
                (onMoveRows !== undefined &&
                  rowLets(row, table.states, { fields: [] }))
              }
              collapsed={folded.has(item.id)}
              titleColumn={titleName}
              cover={cover}
              tintOf={props.tintOf}
              menu={
                choosable ? (
                  <StackMenu
                    label={item.label}
                    onHide={
                      mayBeLeftOut(stack, item)
                        ? () =>
                            choose(
                              filterWithout(filter, stack, item),
                              visible[at + 1] ?? visible[at - 1],
                            )
                        : undefined
                    }
                    onOnly={() =>
                      choose(filterToOnly(filter, stack, item), item)
                    }
                  />
                ) : null
              }
              figures={
                <StackFigures
                  columns={measured}
                  asked={asked}
                  values={props.figures?.groups.values?.get(item.id)}
                  read={props.figures?.groups.values !== undefined}
                  failed={props.figures?.groups.failed === true}
                />
              }
              onToggle={() => toggle(item.id)}
              {...(added
                ? {
                    onAdd: () =>
                      void props
                        .onCreate(added)
                        .then((id) => id && table.openRecord(id)),
                    named: namedRow(props, title, added),
                  }
                : {})}
              readsEnd={props.readsEnd}
              findPlace={props.findPlace}
              onMove={move}
              onLast={(rowId, from) => {
                const row = props.rows.find((one) => one.id === rowId);
                if (row) {
                  void sendTo(row, from, { stack: item.id, end: "bottom" });
                }
              }}
              sending={sending}
              {...(placesIn(item.id)
                ? {
                    onPlace: (
                      rowId: string,
                      target: string,
                      to: RowPlace,
                      from: number | undefined,
                    ) => {
                      place(rowId, target, to, from);
                    },
                  }
                : {})}
            />
          );
        })}
        {cut ? <StacksLeftOut /> : null}
      </div>
      {steps.dialogs}
    </div>
  );
}
