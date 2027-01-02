import { type FilterGroup, filterKeepsOut, MAX_GROUPS } from "@tableurdb/core";
import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { byName } from "../../lib/format";
import { useFolds, useVisit } from "../../lib/kept-folds";
import { atGesture } from "../../lib/gestures";
import { useKeptPlace } from "../../lib/kept-places";
import { onceMenuGivesBack } from "../../lib/menu-focus";
import { bringIntoSight, OwnScrolls } from "../../lib/own-scrolls";
import { useSteadyScroll } from "../../lib/steady-scroll";
import type { CatalogColumn } from "../../lib/types";
import { optionsOf } from "../fields/cell-value";
import { useGroupWords } from "../grid/group-words";
import { rowKeys } from "../grid/row-keys";
import { TellOrder } from "../table/drawn-order";
import { useTable } from "../table/table-context";
import {
  awaitedStacks,
  awaitStack,
  useAwaitedStack,
  useStackLeft,
} from "./awaited-stack";
import { cardColumns } from "./card-fields";
import { useCardHeight } from "./card-heights";
import { KanbanBar } from "./kanban-bar";
import { KanbanLane } from "./kanban-lane";
import {
  lanesWidth,
  partsOf,
  placesNear,
  stackIn,
  tallyOf,
  wholeLanes,
} from "./kanban-lanes";
import { LANES, LanesLeftOut, StacksLeftOut } from "./kanban-parts";
import { type Cover, type SoughtCard, Stack } from "./kanban-stack";
import {
  type KanbanStack,
  kanbanStacks,
  optionStacks,
  peopleStacks,
  stackPlaces,
  stacksDrawn,
  stateStacks,
} from "./kanban-stacks";
import { namedRow } from "./named-row";
import { useOpenRowInView } from "./open-row";
import { StackFigures } from "./stack-figures";
import {
  filterToOnly,
  filterWithout,
  mayBeLeftOut,
  namesStacks,
} from "./stack-filter";
import { StackMenu } from "./stack-menu";
import { type BoardFields, useCardMoves } from "./use-card-moves";
import { titleField, VIEW_BODY, type ViewProps } from "./view-common";

/**
 * The stacks of a field, or its lanes: those it offers before any row is
 * read, then those of the rows that hold anything else, by their `found`
 * values. Read lane after lane, these come in no order (`scattered`).
 */
function useStacksOf(
  allColumns: readonly CatalogColumn[],
): (
  column: CatalogColumn,
  found: ReadonlyMap<string, unknown>,
  scattered?: boolean,
) => KanbanStack[] {
  const { people, locale, states } = useTable();
  const words = useGroupWords(allColumns);
  return (column, found, scattered) => {
    if (column.fieldType === "row_state") return stateStacks(states);
    const offered =
      column.fieldType === "user"
        ? peopleStacks(people.members, locale)
        : optionStacks(optionsOf(column));
    const others = [...found].map(([id, value]) => ({
      id,
      value,
      label: words.title({ column: column.name, value, label: id }),
    }));
    return kanbanStacks(
      offered,
      scattered
        ? others.toSorted(
            (a, b) =>
              byName(a.label, b.label, locale) || (a.id < b.id ? -1 : 1),
          )
        : others,
    );
  };
}

export function KanbanBoard({
  view: props,
  fields: board,
}: {
  view: ViewProps;
  fields: BoardFields;
}) {
  const { t } = useLingui();
  const table = useTable();
  const { stack, lane } = board;
  const laned = lane !== undefined;
  // The board goes across, and down its lanes: what was in view.
  const scroller = useRef<HTMLDivElement>(null);
  const drawnLanes = () => [
    ...(scroller.current?.querySelectorAll<HTMLElement>("[data-lane]") ?? []),
  ];
  const topOf = (element: Element | null) =>
    element?.getBoundingClientRect().top ?? 0;
  const laneAround = (element: Element | null | undefined) =>
    element?.closest("[data-lane]");
  // The card of the row open in the panel, kept in sight by the board, and not
  // by its stacks: one drawn later, or that takes a card sent there, would take
  // the board away from what one is looking at.
  const [sought, setSought] = useState<{
    rowId: string;
    place: number;
    stack: string;
    scrolls: OwnScrolls;
  }>();
  const holdLane = useSteadyScroll(scroller, "[data-lane]", (move) => {
    if (sought && scroller.current) sought.scrolls.move(scroller.current, move);
    else move();
  });
  useKeptPlace({
    at: props.placeOf,
    scroller,
    topLine: () => {
      const top = topOf(scroller.current);
      // A place is rounded to the screen's own pixels, a height is not.
      const under = drawnLanes().findIndex(
        (one) => one.getBoundingClientRect().bottom > top + 1,
      );
      return Math.max(0, under);
    },
    goTo: (line) => {
      if (line > 0) holdLane(drawnLanes()[line], 0);
      else if (laned && scroller.current) scroller.current.scrollTop = 0;
      return true;
    },
  });
  // Once the board is where it was: what is awaited comes into view.
  const [awaited] = useState(awaitedStacks);
  useAwaitedStack(scroller, (section) => holdLane(laneAround(section)));
  const laneFolds = useFolds(props.placeOf?.view, `lanes ${lane?.name ?? ""}`);
  const kept = new Set(props.config.collapsedStacks);
  /**
   * The columns folded, kept with the field they are the values of: an option
   * renamed is then renamed here, and another field first in the view does
   * not take them for its own.
   */
  const keepFolded = (ids: readonly string[]) =>
    props.onPatch({
      collapsedStacks: ids.length > 0 ? [...ids] : null,
      stackColumn: stack.name,
    });
  const stackFolds = useVisit(
    {
      has: (id) => kept.has(id),
      toggle: (id) =>
        keepFolded(
          kept.has(id) ? [...kept].filter((one) => one !== id) : [...kept, id],
        ),
      only: keepFolded,
    },
    stack.name,
  );
  const stacksOf = useStacksOf(props.allColumns);

  const { groups, cut: untold } = laned
    ? wholeLanes(props.groups ?? [], MAX_GROUPS)
    : { groups: props.groups, cut: false };
  const read = stackPlaces(groups, laned ? 2 : 1);
  const found = new Map(
    [...read].map(([id, { value }]) => [partsOf(id, laned).stack, value]),
  );
  const stacks = stacksOf(stack, found, laned);
  const lanes = lane
    ? stacksOf(
        lane,
        new Map([...stackPlaces(groups)].map(([id, { value }]) => [id, value])),
      )
    : [];
  const moves = useCardMoves(props, { ...board, stacks, lanes, places: read });
  const { placed, rowAt, indexOfRow } = moves;
  const stackAt = (place: number) =>
    [...placed].find(
      ([, { start, count }]) => place >= start && place < start + count,
    )?.[0];
  useOpenRowInView(
    props.indexOfRow && indexOfRow,
    (place, rowId) => {
      const at = stackAt(place);
      setSought(
        at === undefined
          ? undefined
          : { rowId, place, stack: at, scrolls: new OwnScrolls() },
      );
    },
    (place) => {
      const at = stackAt(place);
      if (at === undefined) return false;
      const held = partsOf(at, laned);
      const inLane = laneFolds.show(held.lane === undefined ? [] : [held.lane]);
      return stackFolds.show([held.stack]) || inLane;
    },
  );
  // Put elsewhere since, it is not followed there.
  if (
    sought &&
    (sought.rowId !== table.openRowId ||
      (indexOfRow(sought.rowId) ?? sought.place) !== sought.place)
  )
    setSought(undefined);
  // Nor is it kept in sight once the person has gone on in the view.
  const letGo = () => setSought(undefined);
  useEffect(() => {
    if (sought) return atGesture(() => setSought(undefined));
  }, [sought]);
  const bringStack = (section: HTMLElement) => {
    // A board is wider than its screen: its column too comes into view. One of
    // lanes may have a stack taller than itself: its card is then what does.
    bringIntoSight(
      section,
      section
        .querySelector("[data-opens-card][aria-current]")
        ?.closest("[data-card]"),
    );
    if (!laned) return;
    holdLane(laneAround(section));
  };
  const soughtIn = (id: string): SoughtCard | undefined =>
    sought?.stack === id
      ? {
          place: sought.place,
          scrolls: sought.scrolls,
          bring: bringStack,
          letGo,
        }
      : undefined;

  const exclude = lane ? [stack.name, lane.name] : [stack.name];
  const cards = {
    fields: cardColumns(props.config, props.columns, exclude),
    cover: {
      column: props.config.coverColumn,
      fit: props.config.coverFit,
    } satisfies Cover,
  };
  const title = titleField(table.table.columns, props.config.titleColumn);
  const cardHeight = useCardHeight(
    JSON.stringify([
      title?.name,
      cards.cover.column,
      ...cards.fields.map(({ name }) => name),
    ]),
  );
  const keyOf = rowKeys(props.rows, indexOfRow);
  // A field the view hides tells no figure either, as in a grid.
  const measured = props.columns.filter(({ name }) => !exclude.includes(name));
  const asked = new Map(
    measured.flatMap(({ name }) => {
      const fn = props.figures?.groups.asked.get(name);
      return fn ? [[name, fn] as const] : [];
    }),
  );

  const { filter, filtersDisabled } = props.config;
  const hideEmpty = props.config.hideEmptyStacks === true;
  const tally = tallyOf(placed, laned);
  // An empty table keeps its columns: hiding every empty one would leave
  // nowhere to add the first card.
  const drawnOf = (
    all: readonly KanbanStack[],
    counts: ReadonlyMap<string, number>,
    { name }: CatalogColumn,
  ) =>
    stacksDrawn(
      all,
      (id) => counts.get(id) ?? 0,
      hideEmpty && props.total > 0,
      ({ value }) =>
        !filtersDisabled &&
        filter !== undefined &&
        filterKeepsOut(filter, name, value, table.reading),
    );
  const { drawn: visible, cut } = drawnOf(stacks, tally.stacks, stack);
  const { drawn: across, cut: lanesCut } = lane
    ? drawnOf(
        // One the read did not come to is not known to be empty.
        untold ? lanes.filter(({ id }) => tally.lanes.has(id)) : lanes,
        tally.lanes,
        lane,
      )
    : { drawn: [], cut: false };
  /** Whether the board has a place, drawn or not. */
  const has = (id: string) => {
    const parts = partsOf(id, laned);
    return (
      visible.some((item) => item.id === parts.stack) &&
      (!laned || across.some((item) => item.id === parts.lane))
    );
  };
  const near = (id: string) =>
    placesNear(
      id,
      visible.map((item) => item.id),
      laned ? across.map((item) => item.id) : undefined,
    );
  const leaves = useStackLeft(scroller, has);
  /**
   * Filters the view by its stacks or its lanes, and leaves the keyboard on
   * the first of `next` that is there then.
   */
  function choose(asked: FilterGroup, next: readonly string[]) {
    onceMenuGivesBack(() => {
      awaitStack(next);
      props.onPatch({ filter: asked });
    });
  }
  /**
   * What hides one of `all`, the stacks or the lanes drawn, or shows it alone:
   * none for the only one, nor where the filter is put aside and would hide
   * nothing. `nearest` are the places the keyboard may go to next, among those
   * whose stack, or lane, stays.
   */
  const menuOf = (
    of: "column" | "lane",
    column: CatalogColumn,
    all: readonly KanbanStack[],
    item: KanbanStack,
    nearest: (stays: (id: string) => boolean) => string[],
  ) =>
    all.length > 1 && !filtersDisabled && namesStacks(column) ? (
      <StackMenu
        of={of}
        label={item.label}
        onHide={
          mayBeLeftOut(column, item)
            ? () =>
                choose(
                  filterWithout(filter, column, item),
                  nearest((id) => id !== item.id),
                )
            : undefined
        }
        onOnly={() =>
          choose(
            filterToOnly(filter, column, item),
            nearest((id) => id === item.id),
          )
        }
      />
    ) : null;
  /** The figures of a place or of a lane, told by the database. */
  const figuresOf = (id: string, across?: boolean) => (
    <StackFigures
      columns={measured}
      asked={asked}
      values={props.figures?.groups.values?.get(id)}
      read={props.figures?.groups.values !== undefined}
      failed={props.figures?.groups.failed === true}
      across={across}
    />
  );

  const folding = laned
    ? {
        ids: across.map(({ id }) => id),
        has: laneFolds.has,
        only: laneFolds.only,
      }
    : {
        ids: visible.map(({ id }) => id),
        has: stackFolds.has,
        only: stackFolds.only,
      };
  const allFolded =
    folding.ids.length > 0 && folding.ids.every((id) => folding.has(id));

  const open = props.rows.find(({ id }) => id === table.openRowId);
  const openIn = open && moves.placeOf(open);
  // The stack the panel was opened from: its card is given the keyboard back
  // once the panel closes, wherever one has gone from there.
  const [from, setFrom] = useState({ row: table.openRowId, stack: openIn });
  if (from.row !== table.openRowId) {
    setFrom({
      row: table.openRowId,
      stack: from.row === undefined ? openIn : from.stack,
    });
  }
  /** The stacks drawn wherever they are, for what is to be found in them. */
  const wanted = new Set([openIn, from.stack, awaited.find(has)]);
  const wantedLanes = new Set(
    [...wanted].map((id) => id !== undefined && partsOf(id, laned).lane),
  );

  /** The stacks drawn, in one lane where the board has some. */
  const row = (inLane: KanbanStack | undefined) =>
    visible.map((item) => {
      const id = stackIn(inLane?.id, item.id);
      const run = placed.get(id);
      const added = props.canAdd ? moves.valuesIn(id) : null;
      return (
        <Stack
          key={item.id || "__empty"}
          id={id}
          label={item.label}
          lane={inLane && (inLane.label || t`No value`)}
          color={item.color}
          start={run?.start ?? 0}
          count={run?.count ?? 0}
          rowAt={rowAt}
          keyOf={keyOf}
          indexOfRow={props.indexOfRow && indexOfRow}
          ensure={props.ensure}
          fields={cards.fields}
          mayChange={props.canEdit}
          canEdit={moves.mayCarry}
          movable={moves.movable}
          collapsed={stackFolds.has(item.id)}
          titleColumn={props.config.titleColumn}
          cover={cards.cover}
          tintOf={props.tintOf}
          // A lane may go with a stack: the keyboard then goes to another's.
          menu={menuOf("column", stack, visible, item, (stays) =>
            near(id).filter((one) => stays(partsOf(one, laned).stack)),
          )}
          figures={figuresOf(id)}
          onToggle={() => stackFolds.toggle(item.id)}
          {...(added
            ? {
                onAdd: () => void props.onCreate(added),
                named: namedRow(props, title, added),
              }
            : {})}
          readsEnd={props.readsEnd}
          findPlace={props.findPlace}
          seenIn={moves.placeOf}
          onMove={(rowId, seen) => moves.move(rowId, id, seen)}
          onLast={(rowId, seen) => moves.last(rowId, id, seen)}
          sending={moves.sending}
          board={scroller}
          wanted={wanted.has(id)}
          sought={soughtIn(id)}
          cardHeight={cardHeight}
          onLeaving={() => leaves(id, near(id))}
          onPlace={
            moves.placesIn(id)
              ? (rowId, place, seen) => moves.place(rowId, id, place, seen)
              : undefined
          }
        />
      );
    });

  const nothing =
    hideEmpty && visible.length === 0 && props.total > 0 ? (
      <p className="text-sm text-muted-foreground">
        {t`Every column is empty.`}
      </p>
    ) : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TellOrder
        tell={props.onOrder}
        order={{
          runs: (laned ? across : [undefined]).flatMap((inLane) =>
            visible.map((item) => {
              // The order the rows are read in, which the panel goes through.
              const run = read.get(stackIn(inLane?.id, item.id));
              return {
                start: run?.start ?? 0,
                count: run?.count ?? 0,
                folded:
                  stackFolds.has(item.id) ||
                  (inLane !== undefined && laneFolds.has(inLane.id)),
              };
            }),
          ),
        }}
      />
      <KanbanBar
        props={props}
        board={board}
        measured={measured}
        asked={asked}
        folding={
          folding.ids.length > 1
            ? {
                all: allFolded,
                set: (fold) => folding.only(fold ? folding.ids : []),
              }
            : undefined
        }
      />
      <div
        ref={scroller}
        className={cn(
          VIEW_BODY,
          laned ? LANES : "flex gap-3 overflow-x-auto p-4",
        )}
      >
        {nothing}
        {lane ? (
          <div
            style={{
              // Folded all, they have nothing across to go to.
              minWidth: allFolded
                ? undefined
                : `max(100%, ${String(lanesWidth(visible.map(({ id }) => stackFolds.has(id))))}rem)`,
            }}
          >
            {across.map((item) => (
              <KanbanLane
                key={item.id || "__empty"}
                lane={item}
                count={tally.lanes.get(item.id) ?? 0}
                tallest={Math.max(
                  0,
                  ...visible.map(({ id }) =>
                    stackFolds.has(id)
                      ? 0
                      : (placed.get(stackIn(item.id, id))?.count ?? 0),
                  ),
                )}
                folded={laneFolds.has(item.id)}
                menu={menuOf("lane", lane, across, item, (stays) =>
                  placesNear(
                    item.id,
                    across.map(({ id }) => id),
                    undefined,
                  ).filter(stays),
                )}
                figures={asked.size > 0 ? figuresOf(item.id, true) : null}
                onToggle={() => laneFolds.toggle(item.id)}
                onDrop={(rowId, seen) => moves.toLane(rowId, item.id, seen)}
                board={scroller}
                wanted={wantedLanes.has(item.id)}
              >
                {() => row(item)}
              </KanbanLane>
            ))}
          </div>
        ) : (
          row(undefined)
        )}
        {cut ? <StacksLeftOut /> : null}
        {lanesCut || untold ? <LanesLeftOut /> : null}
      </div>
      {moves.dialogs}
    </div>
  );
}
