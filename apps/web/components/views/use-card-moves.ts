import { useLingui } from "@lingui/react/macro";
import { isBlankCell, type StatusCircuit } from "@tableurdb/core";
import { toast } from "sonner";
import type { RowPlace } from "../../lib/row-place";
import { type CatalogColumn, grants, type RowItem } from "../../lib/types";
import type { Keep } from "../../lib/undo-stack";
import { whileUnsent } from "../../lib/unsent-changes";
import { rowStateWord } from "../fields/use-row-states";
import { groupLevels, groupValuesOf, joinPath } from "../grid/group-layout";
import { useGroupRefusal } from "../grid/group-refusal";
import { groupTakes, valuesForGroup, valuesToMove } from "../grid/group-values";
import { circuitWord } from "../record/circuit-labels";
import { allowedTransitions, rowLets } from "../record/row-status-model";
import { useTakeStep } from "../record/take-step";
import { cellLets } from "../table/cell-lets";
import { useMovedSince } from "../table/moved-since";
import { type CellValue, useTable } from "../table/table-context";
import type { StackEnd } from "./card-menu";
import { type CarriedCard, withCarried } from "./carried-cards";
import { partsOf, stackIn, valuesThere } from "./kanban-lanes";
import { type KanbanStack, stackId, type StackPlace } from "./kanban-stacks";
import type { Sending } from "./kanban-stack";
import { useCarriedCards } from "./use-carried-cards";
import type { ViewProps } from "./view-common";

/** What is written along with a step stays with it: it is undone by none. */
const withStep: Keep = () => undefined;

/** What a board is laid out by. */
export type BoardFields = {
  stack: CatalogColumn;
  /** Set on a board in lanes. */
  lane: CatalogColumn | undefined;
  /** The circuit of the rows' states, on a board stacked by them. */
  circuit: StatusCircuit | undefined;
};

/**
 * What moves the cards of a board, by the pointer, the keyboard or a menu, and
 * the order they are drawn in while they are on their way. A place is a stack,
 * in its lane where the board has some, by its id (`stackIn`): what puts a row
 * there is what the rows there hold. Stacked by the row's state, a card moves
 * to another by a step of its circuit, which whoever may take steps takes; a
 * new row starts in the first state.
 */
export function useCardMoves(
  props: ViewProps,
  board: BoardFields & {
    /** All it has, drawn or not. */
    stacks: readonly KanbanStack[];
    lanes: readonly KanbanStack[];
    /** Where the rows of each place are read. */
    places: ReadonlyMap<string, StackPlace>;
  },
) {
  const { t, i18n } = useLingui();
  const table = useTable();
  const steps = useTakeStep();
  const movedSince = useMovedSince();
  const refusalOf = useGroupRefusal();
  const { carried, carry } = useCarriedCards(props.readsEnd);
  const { stack, lane, circuit, stacks, lanes } = board;
  const { allColumns, onMoveRows } = props;
  const laned = lane !== undefined;
  const byState = stack.fieldType === "row_state";
  const mayStep = byState && grants(table.role, "rows.transition");
  const firstState = circuit?.states.find((state) => state.isInitial)?.key;
  // What is drawn: a card sent somewhere is there while it is saved.
  const {
    places: placed,
    rowAt,
    indexOfRow,
  } = withCarried(
    {
      rows: props.rows,
      places: board.places,
      rowAt: props.rowAt,
      indexOfRow: props.indexOfRow ?? (() => undefined),
    },
    carried,
  );
  // The fields a card changes as it is moved: a state is no value.
  const written = [lane, byState ? undefined : stack].filter(
    (column) => column !== undefined,
  );
  const levels = groupLevels(
    written.map(({ name }) => ({ column: name })),
    allColumns,
  );
  const laneValues = new Map(lanes.map(({ id, value }) => [id, value]));
  const stackValues = new Map(stacks.map(({ id, value }) => [id, value]));
  /** What a row, or a new one, would hold in these fields in a place. */
  const groupOf = (place: string, row?: RowItem): unknown[] => {
    const parts = partsOf(place, laned);
    return valuesThere(
      [
        ...(laned ? [{ id: parts.lane, values: laneValues }] : []),
        ...(byState ? [] : [{ id: parts.stack, values: stackValues }]),
      ],
      row ? groupValuesOf(row, levels) : [],
    );
  };
  const stateIn = (place: string) => partsOf(place, laned).stack;
  /** The place a row is in by what it holds. */
  const heldIn = (row: RowItem) =>
    joinPath([
      ...groupValuesOf(row, levels).map((value) => stackId(value)),
      ...(byState ? [String(row.tableurdb_status)] : []),
    ]);
  /** What puts a row in its place, as the person sees it (ADR 0103). */
  const seenIn = (row: RowItem) =>
    Object.fromEntries(
      written.map(({ name }) => [name, row[name as keyof RowItem]]),
    ) as Record<string, CellValue>;
  /** Where a row's card is drawn: where it was last sent, if it was. */
  const placeOf = (row: RowItem) =>
    carried.findLast((card) => card.rowId === row.id)?.to ?? heldIn(row);
  /** Whether the cards there take a place by hand: not where rows are sealed. */
  const placesIn = (place: string) =>
    onMoveRows !== undefined &&
    (!byState ||
      rowLets({ tableurdb_status: stateIn(place) }, table.states, {
        fields: [],
      }));
  const stepsOn = (row: RowItem, target: string) =>
    byState && stateIn(placeOf(row)) !== stateIn(target);
  /** The steps that take a row's card to another state. */
  const stepsFrom = (row: RowItem) =>
    circuit && mayStep
      ? allowedTransitions(circuit, stateIn(placeOf(row)), table.role)
      : [];
  /** The one that takes it to the state of a place, if any does. */
  const stepFor = (row: RowItem, target: string) =>
    stepsFrom(row).find((step) => step.toStateKey === stateIn(target));
  /**
   * What will refuse a row the lane of a place once its step is taken: said
   * before the step, which may ask for a reason and is not taken back.
   */
  function laneRefused(row: RowItem, target: string): string | undefined {
    const group = groupOf(target, row);
    const values = valuesToMove(row, group, levels, allColumns);
    if (values && Object.keys(values).length === 0) return undefined;
    if (!values || !lane || !props.canEdit) return t`This field is read-only`;
    const state = stateIn(target);
    if (!cellLets({ ...row, tableurdb_status: state }, lane, table.states)) {
      return t`A row no longer changes lanes once it is ${{ state: rowStateWord(table.states, state, i18n) }}: change its lane first.`;
    }
    const step = stepFor(row, target);
    const wanted = step?.requireFields.includes(lane.name) === true;
    if (step && wanted && isBlankCell(row[lane.name as keyof RowItem])) {
      return t`“${{ step: circuitWord(i18n, "transition", step) }}” needs a value in ${{ field: lane.label }}: change its lane first.`;
    }
    return refusalOf(values);
  }
  /** Whether a card is drawn in the lane of a place, on its way or there. */
  const inLaneOf = (row: RowItem, target: string) =>
    partsOf(placeOf(row), laned).lane === partsOf(target, laned).lane;

  /** What takes a row somewhere; says so where a field takes no value. */
  function valuesTo(row: RowItem, target: string) {
    const group = groupOf(target, row);
    const values = valuesToMove(row, group, levels, allColumns);
    if (!values || (!props.canEdit && Object.keys(values).length > 0)) {
      toast.error(t`This field is read-only`);
      return null;
    }
    const refused = refusalOf(values);
    if (refused) toast.error(refused);
    return refused ? null : values;
  }

  /**
   * Takes the step from a row's state to that of `target`, or says there is
   * none. Its card waits there for what the step asks, then takes its place.
   * Going to another lane as well, it changes lanes after the step, which may
   * be given up. All of it is one gesture, which stays as the step does.
   * Says whether it was taken.
   */
  async function stepTo(
    row: RowItem,
    target: string,
    place: CarriedCard["place"],
    placeThere: () => Promise<RowPlace | undefined>,
  ): Promise<boolean> {
    const [from, state] = [stateIn(placeOf(row)), stateIn(target)];
    const step = stepFor(row, target);
    if (!circuit || !step) {
      toast.error(
        t`No step you may take leads from ${{ from: rowStateWord(table.states, from, i18n) }} to ${{ to: rowStateWord(table.states, state, i18n) }}.`,
      );
      return false;
    }
    const passes = (now: RowItem) => {
      const refused = laneRefused(now, target);
      if (refused) toast.error(refused);
      return !refused;
    };
    if (!inLaneOf(row, target) && !passes(row)) return false;
    return carry(row, { to: target, place }, async (known, keep) => {
      // Sent again while on its way, it may be in another lane by now.
      if (!passes(known)) return null;
      const values = valuesTo(known, target) ?? {};
      const crosses = Object.keys(values).length > 0;
      const to = await placeThere();
      const take = async () => {
        // Asked first, as all that may give the move up: a step taken stays.
        const reason = await table.askReason(Object.keys(values));
        if (reason === false) return null;
        if (!(await steps.take(known, circuit, step, keep))) return null;
        const left = { tableurdb_status: state };
        // After the step: the state it leaves may let no row be moved.
        const went = crosses
          ? await table.carryRow(row.id, values, {
              to,
              seen: seenIn(known),
              reason,
              keep: withStep,
            })
          : to && (await onMoveRows?.([row.id], to, withStep));
        if (!went) void props.readAgain?.();
        return went ? { ...left, ...values } : left;
      };
      // A page left between the two would lose its place, or its lane.
      return to || crosses ? whileUnsent(take) : take();
    });
  }

  /**
   * Puts a row somewhere, beside a card there when one is said, and draws its
   * card there at once. The server is told what the person saw it hold, and
   * refuses to undo what someone else has made of it since.
   */
  function carryTo(
    row: RowItem,
    target: string,
    place: CarriedCard["place"],
    placeThere: () => Promise<RowPlace | undefined>,
  ): Promise<boolean> {
    return carry(row, { to: target, place }, async (known, keep) => {
      // The step that was to bring it there was not taken, and has said so.
      if (byState && stateIn(heldIn(known)) !== stateIn(target)) return null;
      const to = await placeThere();
      const values = heldIn(known) === target ? {} : valuesTo(known, target);
      if (!values) return null;
      const went = await table.carryRow(row.id, values, {
        to,
        seen: seenIn(known),
        keep,
      });
      return went ? values : null;
    });
  }

  /**
   * Sends a card to an end of a place, whose card there is read first when it
   * is far below. Without an order kept by hand, the view's own places it.
   * Says whether it went.
   */
  async function sendTo(
    row: RowItem,
    { stack: target, end }: { stack: string; end: StackEnd },
  ): Promise<boolean> {
    const own = placeOf(row) === target;
    const steps = stepsOn(row, target);
    if (!own && !steps && !valuesTo(row, target)) return false;
    const run = placesIn(target) ? placed.get(target) : undefined;
    if (own && !run) return false;
    const last = run && (end === "top" ? run.start : run.start + run.count - 1);
    const beside = last === undefined ? undefined : rowAt(last);
    if (beside?.id === row.id) return false;
    const placeThere = async (): Promise<RowPlace | undefined> => {
      if (last === undefined) return undefined;
      if (!beside) await props.waitFor?.(last, last);
      const there = beside ?? props.rowAt(last);
      if (!there || (!beside && placeOf(there) !== target)) return undefined;
      return end === "top" ? { before: there.id } : { after: there.id };
    };
    return steps
      ? stepTo(row, target, run && end, placeThere)
      : carryTo(row, target, run && end, placeThere);
  }

  /** Whether a card may leave its place for another. */
  const goesTo = (row: RowItem, target: string): boolean => {
    if (placeOf(row) === target) return false;
    if (stepsOn(row, target)) {
      return (
        stepFor(row, target) !== undefined &&
        (inLaneOf(row, target) || laneRefused(row, target) === undefined)
      );
    }
    // From where it is drawn: on its way, its row holds what it did.
    const [own, there] = [placeOf(row), target].map((id) => partsOf(id, laned));
    const changed = written.filter((column) =>
      column === lane ? own?.lane !== there?.lane : own?.stack !== there?.stack,
    );
    return (
      props.canEdit &&
      changed.every((column) => cellLets(row, column, table.states)) &&
      groupTakes(
        row,
        groupOf(target, row),
        levels,
        allColumns,
        table.people.members,
      )
    );
  };
  /** Whether a card may take another place among those beside it, by hand. */
  const mayPlace = (row: RowItem) =>
    onMoveRows !== undefined &&
    props.canEdit &&
    rowLets(row, table.states, { fields: [] });
  /** The other stacks of its lane, and its stack in the other lanes. */
  const around = (row: RowItem) => {
    const own = partsOf(placeOf(row), laned);
    const there = (item: KanbanStack, id: string) => ({ ...item, id });
    return {
      stacks: stacks.map((item) => there(item, stackIn(own.lane, item.id))),
      lanes: lanes.map((item) => there(item, stackIn(item.id, own.stack))),
    };
  };
  const sending: Sending = {
    open: (row) => {
      const ways = around(row);
      return (
        mayPlace(row) ||
        [...ways.stacks, ...ways.lanes].some(({ id }) => goesTo(row, id))
      );
    },
    waysOf: (row, at) => {
      const run = placed.get(placeOf(row));
      const ends: StackEnd[] = [];
      if (run && mayPlace(row)) {
        if (at > run.start) ends.push("top");
        if (at < run.start + run.count - 1) ends.push("bottom");
      }
      const ways = around(row);
      return {
        stacks: ways.stacks.filter(({ id }) => goesTo(row, id)),
        lanes: ways.lanes.filter(({ id }) => goesTo(row, id)),
        ends,
      };
    },
    send: async (row, to) => {
      const own = placeOf(row);
      const ways = around(row);
      const went = await sendTo(row, to);
      // From a menu, where it goes may be far from here, or not drawn at all.
      if (went && own !== to.stack) {
        const name =
          [...ways.stacks, ...ways.lanes].find(({ id }) => id === to.stack)
            ?.label || t`No value`;
        toast.success(t`Moved to ${{ name: name }}`);
      }
      return went;
    },
  };

  /** The row of a card dropped, unless someone has moved it meanwhile. */
  const dropped = (rowId: string, target: string, seen: string | undefined) => {
    const row = props.rows.find(({ id }) => id === rowId);
    return row && !movedSince(seen, placeOf(row), target) ? row : undefined;
  };
  const nowhere = () => Promise.resolve(undefined);
  return {
    /** Where the cards are drawn, those on their way included. */
    placed,
    rowAt,
    indexOfRow,
    /** What the steps of a circuit ask. */
    dialogs: steps.dialogs,
    /** The place a row's card is drawn in. */
    placeOf,
    placesIn,
    sending,
    /** Whether the reader carries cards here, and this one. */
    mayCarry: byState ? mayStep || (laned && props.canEdit) : props.canEdit,
    // A sealed row's values stay; its state still moves by a step. Its place
    // among the cards is the row's, not the field's.
    movable: (row: RowItem) =>
      stepsFrom(row).length > 0 ||
      written.some((column) => cellLets(row, column, table.states)) ||
      (onMoveRows !== undefined && rowLets(row, table.states, { fields: [] })),
    /** What a row added there holds; none where it cannot be put there. */
    valuesIn: (place: string): Record<string, unknown> | null => {
      if (byState && stateIn(place) !== firstState) return null;
      const values = groupOf(place).map((value, at) => {
        const own = valuesForGroup(
          [value],
          levels.slice(at, at + 1),
          allColumns,
        );
        // A field nobody writes by hand is left to be empty on a new row.
        if (!own) return isBlankCell(value) ? {} : null;
        return refusalOf(own) ? null : own;
      });
      const all: Record<string, unknown> = {};
      for (const own of values) {
        if (!own) return null;
        Object.assign(all, own);
      }
      return all;
    },
    /** A card dropped on a place, beside none: the view's order places it. */
    move: (rowId: string, target: string, seen: string | undefined) => {
      const row = dropped(rowId, target, seen);
      if (!row || placeOf(row) === target) return;
      if (stepsOn(row, target)) {
        void stepTo(row, target, undefined, nowhere);
      } else if (valuesTo(row, target)) {
        void carryTo(row, target, undefined, nowhere);
      }
    },
    /**
     * A card dropped beside another: into that one's place first, when it came
     * from elsewhere, then beside it.
     */
    place: (
      rowId: string,
      target: string,
      to: RowPlace,
      seen: string | undefined,
    ) => {
      const row = dropped(rowId, target, seen);
      const there = () => Promise.resolve(to);
      if (!row) return;
      if (stepsOn(row, target)) void stepTo(row, target, to, there);
      else if (placeOf(row) === target || valuesTo(row, target))
        void carryTo(row, target, to, there);
    },
    /** A card put last in a place, from the keyboard. */
    last: (rowId: string, target: string, seen: string | undefined) => {
      const row = dropped(rowId, target, seen);
      if (row) void sendTo(row, { stack: target, end: "bottom" });
    },
    /** A card dropped on a lane's name: there, in the stack it is in. */
    toLane: (rowId: string, target: string, seen: string | undefined) => {
      const row = props.rows.find(({ id }) => id === rowId);
      if (!row) return;
      const own = partsOf(placeOf(row), laned);
      // Its stack is not what is changed: moved to another, it stays there.
      const from = seen === undefined ? seen : partsOf(seen, laned).lane;
      if (own.lane === target || movedSince(from, own.lane ?? "", target))
        return;
      const there = stackIn(target, own.stack);
      void sendTo(row, { stack: there, end: "bottom" });
    },
  };
}
