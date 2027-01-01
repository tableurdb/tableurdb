import { type FilterGroup, filterKeepsOut, MAX_GROUPS } from "@tableurdb/core";
import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { byName } from "../../lib/format";
import { useFolds } from "../../lib/kept-folds";
import { useKeptPlace } from "../../lib/kept-places";
import { onceMenuGivesBack } from "../../lib/menu-focus";
import { OwnScrolls } from "../../lib/own-scrolls";
import { useSteadyScroll } from "../../lib/steady-scroll";
import type { CatalogColumn } from "../../lib/types";
import { optionsOf } from "../fields/cell-value";
import { useGroupWords } from "../grid/group-words";
import { TellOrder } from "../table/drawn-order";
import { useTable } from "../table/table-context";
import {
  awaitedStacks,
  awaitStack,
  useAwaitedStack,
  useStackLeft,
} from "./awaited-stack";
import { cardColumns } from "./card-fields";
import { CardHeights } from "./card-heights";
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
import { LanesLeftOut, StacksLeftOut } from "./kanban-parts";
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
import { atGesture, atOthersScroll, useOpenRowInView } from "./open-row";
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
  const [scrolls] = useState(() => new OwnScrolls());
  const holdLane = useSteadyScroll(scroller, "[data-lane]", () =>
    scrolls.note(scroller.current),
  );
  const [heights] = useState(() => new CardHeights());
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
  // The board brings it, and not its stacks: one drawn later, or that takes a
  // card sent there, would take the board away from what one is looking at.
  const [sought, setSought] = useState<{
    rowId: string;
    place: number;
    stack: string;
  }>();
  useOpenRowInView(props.indexOfRow && indexOfRow, (place, rowId) => {
    const at = [...placed].find(
      ([, { start, count }]) => place >= start && place < start + count,
    );
    setSought(at && { rowId, place, stack: at[0] });
  });
  // Put elsewhere since, it is not followed there.
  if (
    sought &&
    (sought.rowId !== table.openRowId ||
      (indexOfRow(sought.rowId) ?? sought.place) !== sought.place)
  )
    setSought(undefined);
  const bringing = useRef(0);
  // Nor is it gone to once the person has gone on in the view.
  useEffect(() => {
    if (!sought) return;
    const letGo = () => {
      cancelAnimationFrame(bringing.current);
      setSought(undefined);
    };
    const stops = [
      atGesture(letGo),
      atOthersScroll(scroller.current, scrolls, () => flushSync(letGo)),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [sought, scrolls]);
  const bringStack = (section: HTMLElement) => {
    // A board is wider than its screen: its column too comes into view.
    section.scrollIntoView({ block: "nearest", inline: "nearest" });
    const note = () => {
      scrolls.note(scroller.current);
      scrolls.note(section.querySelector("[data-list]"));
    };
    note();
    if (!laned) return;
    // A stack may be taller than the board: the card too comes into view, once
    // its stack has gone to it.
    const bring = () => {
      const card = section
        .querySelector("[data-opens-card][aria-current]")
        ?.closest("[data-card]");
      card?.scrollIntoView({ block: "nearest", inline: "nearest" });
      holdLane(laneAround(section));
      note();
    };
    bring();
    cancelAnimationFrame(bringing.current);
    bringing.current = requestAnimationFrame(bring);
  };
  const soughtIn = (id: string): SoughtCard | undefined =>
    sought?.stack === id
      ? {
          place: sought.place,
          bring: bringStack,
          settled: () => setSought(undefined),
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
  // A filter put aside would hide nothing.
  const choosable =
    visible.length > 1 && !filtersDisabled && namesStacks(stack);
  /**
   * Filters the view by its stacks from the place `id`, and leaves the
   * keyboard on the nearest that is there next: a lane may go with a stack.
   */
  function choose(
    asked: FilterGroup,
    id: string,
    stays: (stackId: string) => boolean,
  ) {
    const next = near(id).filter((one) => stays(partsOf(one, laned).stack));
    onceMenuGivesBack(() => {
      awaitStack(next);
      props.onPatch({ filter: asked });
    });
  }

  const folded = new Set(props.config.collapsedStacks);
  /**
   * The columns folded, kept with the field they are the values of: an option
   * renamed is then renamed here, and another field first in the view does
   * not take them for its own.
   */
  function foldTo(ids: readonly string[]) {
    props.onPatch({
      collapsedStacks: ids.length > 0 ? [...ids] : null,
      stackColumn: stack.name,
    });
  }
  function toggle(id: string) {
    const next = new Set(folded);
    if (!next.delete(id)) next.add(id);
    foldTo([...next]);
  }
  const folding = laned
    ? {
        ids: across.map(({ id }) => id),
        has: laneFolds.has,
        only: laneFolds.only,
      }
    : {
        ids: visible.map(({ id }) => id),
        has: (id: string) => folded.has(id),
        only: foldTo,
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
          indexOfRow={props.indexOfRow && indexOfRow}
          ensure={props.ensure}
          fields={cards.fields}
          mayChange={props.canEdit}
          canEdit={moves.mayCarry}
          movable={moves.movable}
          collapsed={folded.has(item.id)}
          titleColumn={props.config.titleColumn}
          cover={cards.cover}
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
                          id,
                          (stackId) => stackId !== item.id,
                        )
                    : undefined
                }
                onOnly={() =>
                  choose(
                    filterToOnly(filter, stack, item),
                    id,
                    (stackId) => stackId === item.id,
                  )
                }
              />
            ) : null
          }
          figures={
            <StackFigures
              columns={measured}
              asked={asked}
              values={props.figures?.groups.values?.get(id)}
              read={props.figures?.groups.values !== undefined}
              failed={props.figures?.groups.failed === true}
            />
          }
          onToggle={() => toggle(item.id)}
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
          scrolls={scrolls}
          heights={heights}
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
                  folded.has(item.id) ||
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
          // What is brought into view stays clear of its lane's name.
          laned
            ? "overflow-auto scroll-pt-12 [overflow-anchor:none]"
            : "flex gap-3 overflow-x-auto p-4",
        )}
      >
        {nothing}
        {laned ? (
          <div
            style={{
              // Folded all, they have nothing across to go to.
              minWidth: allFolded
                ? undefined
                : `max(100%, ${String(lanesWidth(visible.map(({ id }) => folded.has(id))))}rem)`,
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
                    folded.has(id)
                      ? 0
                      : (placed.get(stackIn(item.id, id))?.count ?? 0),
                  ),
                )}
                folded={laneFolds.has(item.id)}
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
