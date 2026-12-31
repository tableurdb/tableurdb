import { canStackBy, stackField } from "@tableurdb/core";
import { Checkbox, cn, DragHandle, Loading, SkeletonRows } from "@tableurdb/ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronsDownUp, ChevronsUpDown, Plus } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { toast } from "sonner";
import {
  type DropPoint,
  useRowDrag,
  useRowDrop,
  useRowPlaceDrop,
} from "../../lib/drag";
import { useKeptPlace } from "../../lib/kept-places";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { formerPlace, placeAmong, type RowPlace } from "../../lib/row-place";
import { type CatalogColumn, grants, type RowItem } from "../../lib/types";
import { optionsOf } from "../fields/cell-value";
import { groupLevels, groupValuesOf } from "../grid/group-layout";
import { valuesForGroup, valuesToMove } from "../grid/group-values";
import { useGroupWords } from "../grid/group-words";
import { cellLets } from "../table/cell-lets";
import { type TableContextValue, useTable } from "../table/table-context";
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
import { CardOpener } from "./card-opener";
import {
  cardColumns,
  CardFields,
  CardFieldsPicker,
  ColumnPicker,
  TitlePicker,
  useRowTitle,
  useTitleFormat,
  VIEW_BODY,
  ViewChoices,
  type ViewProps,
  ViewSetupPrompt,
} from "./view-common";
import { useLingui } from "@lingui/react/macro";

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
  tint,
  onPlace,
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
  tint?: string;
  /** A card dropped on this one: where it goes, and where it was. */
  onPlace?: (rowId: string, place: RowPlace, from: number | undefined) => void;
}) {
  const { t } = useLingui();
  const table = useTable();
  const title = useRowTitle(titleColumn);
  const titleFormat = useTitleFormat(titleColumn);
  const name = title(row);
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
        className={cn(
          "relative rounded-sm border border-border bg-card p-2.5 pr-7 text-sm hover:border-strong-border",
          isDragging && "opacity-50",
          tint && `row-tint-${tint}`,
        )}
      >
        <CardOpener
          twoLines={narrow}
          name={name}
          onOpen={() => table.openRecord(row.id)}
          className={titleFormat(row)}
        />
        <CardFields row={row} columns={fields} />
        {draggable ? (
          <DragHandle
            {...dragButtonProps}
            label={t`Move ${name}`}
            className="absolute top-1.5 right-1"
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
  ensure,
  fields,
  canEdit,
  movable,
  collapsed,
  titleColumn,
  tintOf,
  figures,
  onToggle,
  onAdd,
  onMove,
  onPlace,
}: {
  id: string;
  label: string;
  color?: string;
  /** Where the stack's rows start in the view's grouped order. */
  start: number;
  /** The stack's rows, as the database counts them. */
  count: number;
  rowAt: (index: number) => RowItem | undefined;
  ensure: (start: number, end: number) => void;
  fields: readonly CatalogColumn[];
  canEdit: boolean;
  /** Whether a row's card can be carried elsewhere at all. */
  movable: (row: RowItem) => boolean;
  /** Folded to a narrow strip; cards can still be dropped on it. */
  collapsed: boolean;
  titleColumn?: string;
  tintOf?: (row: RowItem) => string | undefined;
  /** What the stack's rows add up to, under its name. */
  figures: ReactNode;
  onToggle: () => void;
  /** Adds a card to this stack; unset where none can be added. */
  onAdd?: () => void;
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
}) {
  const { t } = useLingui();
  const narrow = useNarrowScreen();
  const ref = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { dropProps, isDropTarget } = useRowDrop(ref, (rowId, _from, at) => {
    const from = at.carried?.rowId === rowId ? at.carried : undefined;
    const own = from?.list === id;
    const place =
      onPlace && canEdit ? placeIn(at, own ? from.index : undefined) : null;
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
  /**
   * Where a card dropped on the stack and on none of its cards goes: between
   * the two the pointer is between, or last. From the keyboard, last.
   */
  function placeIn(at: DropPoint, from: number | undefined): RowPlace | null {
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
    const last = rowAt(start + count - 1);
    if (!at.pointed) {
      return last && start + count - 1 !== from ? { after: last.id } : null;
    }
    return placeAmong(drawn, at.down, from);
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
    label,
    color,
    count,
    onToggle,
    className: cn(DROP_FOCUS, isDropTarget && "outline-2 outline-primary"),
  };
  if (collapsed) return <FoldedStack {...place} />;
  return (
    <OpenStack {...place} figures={figures}>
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
                    tint={tintOf?.(row)}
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
      </div>
      {onAdd ? (
        <button
          type="button"
          onClick={onAdd}
          className="mt-2 flex items-center gap-1 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-card"
        >
          <Plus className="h-4 w-4" aria-hidden />
          {t`Add a card`}
        </button>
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
  // The board goes across: which of its stacks were in view.
  const board = useRef<HTMLDivElement>(null);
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
  const placed = stackPlaces(props.groups);
  const stacks = byState
    ? stateStacks(table.states)
    : kanbanStacks(
        offeredStacks(stack, table),
        [...placed].map(([id, { value }]) => ({
          id,
          value,
          label: groupWords.title({ column: stack.name, value, label: id }),
        })),
      );
  // An empty table keeps its columns: hiding every empty one would leave
  // nowhere to add the first card.
  const { drawn: visible, cut } = stacksDrawn(
    stacks,
    (id) => placed.get(id)?.count ?? 0,
    hideEmpty && props.total > 0,
  );
  // A card's stack is a group of the view's rows by one field: what puts a
  // row there is what puts it in that group.
  const levels = groupLevels([{ column: stack.name }], props.allColumns);
  const held = new Map(stacks.map(({ id, value }) => [id, value]));
  const allFolded =
    visible.length > 0 && visible.every((item) => folded.has(item.id));
  function setAllFolded(fold: boolean) {
    foldTo(fold ? visible.map((item) => item.id) : []);
  }
  /** Takes the step from a row's state to `target`, or says there is none. */
  function stepTo(row: RowItem, target: string) {
    const from =
      typeof row.tableurdb_status === "string" ? row.tableurdb_status : "";
    if (from === target) return;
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
      return;
    }
    steps.take(row, circuit, step);
  }
  /** The stack a row is in, by its id. */
  const stackOf = (row: RowItem) =>
    byState ? row.tableurdb_status : stackId(groupValuesOf(row, levels)[0]);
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
  function move(rowId: string, target: string) {
    const row = props.rows.find((item) => item.id === rowId);
    if (row && byState) {
      stepTo(row, target);
      return;
    }
    if (!row || stackOf(row) === target) return;
    const values = valuesTo(row, target);
    if (values) void table.carryRow(rowId, values);
  }
  /** What a card added to a stack holds; none where it cannot be put there. */
  function valuesIn(target: string) {
    if (byState) return target === firstState ? {} : null;
    const values = valuesForGroup([held.get(target)], levels, props.allColumns);
    // A field nobody writes by hand is left to be empty on a new row.
    return values ?? (target === "" ? {} : null);
  }
  const onMoveRows = props.onMoveRows;
  // A card dropped beside another: into that card's stack first, when it
  // came from another, then at its place there.
  function place(
    rowId: string,
    target: string,
    to: RowPlace,
    from: number | undefined,
  ) {
    if (!onMoveRows) return;
    const row = props.rows.find((item) => item.id === rowId);
    // Into another state's stack, the step is the move: its card takes the
    // place the database gives it there.
    if (row && byState && stackOf(row) !== target) {
      stepTo(row, target);
      return;
    }
    const values =
      row !== undefined && stackOf(row) !== target ? valuesTo(row, target) : {};
    if (!values) return;
    void table.carryRow(rowId, values, {
      place: to,
      back: formerPlace(
        from,
        props.rowAt,
        (next) => row !== undefined && stackOf(next) === stackOf(row),
      ),
    });
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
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
        {visible.map((item) => {
          const added = props.canAdd ? valuesIn(item.id) : null;
          return (
            <Stack
              key={item.id || "__empty"}
              id={item.id}
              label={item.label}
              color={item.color}
              start={placed.get(item.id)?.start ?? 0}
              count={placed.get(item.id)?.count ?? 0}
              rowAt={props.rowAt}
              ensure={props.ensure}
              fields={fields}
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
              tintOf={props.tintOf}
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
                  }
                : {})}
              onMove={move}
              {...(onMoveRows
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
