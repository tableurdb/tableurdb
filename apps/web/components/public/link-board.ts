import type { Locale } from "@tableurdb/core";
import { byName } from "../../lib/format";
import {
  type KanbanStack,
  kanbanStacks,
  optionStacks,
  stacksDrawn,
} from "../views/kanban-stacks";

/**
 * How a kanban's link lays out its board, worked out from what it read:
 * which stacks it shows, and which fields a card shows of its row.
 */

/** How many fields a card shows under its name when its view names none. */
const CARD_FIELDS = 4;

export type BoardStack = Pick<KanbanStack, "id" | "label" | "color"> & {
  count: number;
};

/**
 * The stacks a link's board shows, or its lanes, each with its rows' count:
 * the app's own, in their order, and whether it leaves some out. Those no
 * option names come by their names, in the reader's language: they are counted
 * in no order. Nothing is carried on a link, so the one of no value has no use
 * while it holds no row; an option's keeps its place, unless its view hides the
 * empty ones. One that the view's filter closes is not among those the link
 * gives.
 */
export function boardStacks(
  options: ReadonlyArray<{ name: string; color?: string }>,
  counted: ReadonlyArray<{ value: string; label: string; count: number }>,
  hideEmpty: boolean,
  locale: Locale,
): { stacks: BoardStack[]; cut: boolean } {
  const counts = new Map(counted.map(({ value, count }) => [value, count]));
  const countOf = (id: string) => counts.get(id) ?? 0;
  const { drawn, cut } = stacksDrawn(
    kanbanStacks(
      optionStacks(options),
      counted
        .map(({ value, label }) => ({ id: value, value, label: label || "—" }))
        .toSorted((a, b) => byName(a.label, b.label, locale)),
    ),
    countOf,
    hideEmpty,
  );
  return {
    stacks: drawn
      .filter(({ id }) => id !== "" || countOf(id) > 0)
      .map(({ id, label, color }) => ({
        id,
        label,
        ...(color ? { color } : {}),
        count: countOf(id),
      })),
    cut,
  };
}

/** How many rows each stack of a board holds in one of its lanes. */
export function countsIn(
  places: ReadonlyArray<{ lane: string; stack: string; count: number }>,
  lane: string,
): ReadonlyMap<string, number> {
  return new Map(
    places.flatMap((place) =>
      place.lane === lane ? [[place.stack, place.count] as const] : [],
    ),
  );
}

/**
 * The fields a card shows under its row's name: those its view names, in
 * its order, else the first the link shows. Never the name's own field;
 * nor, unless the view names it, one that the card's stack or its lane says.
 */
export function boardCardFields<Column extends { name: string }>(
  columns: readonly Column[],
  card: {
    title: Column | undefined;
    /** The fields its stack and its lane are values of. */
    said: readonly string[];
    named: readonly string[] | undefined;
  },
): Column[] {
  if (card.named?.length) {
    return card.named
      .map((name) => columns.find((column) => column.name === name))
      .filter((column): column is Column => column !== undefined)
      .filter((column) => column !== card.title);
  }
  return columns
    .filter(
      (column) => column !== card.title && !card.said.includes(column.name),
    )
    .slice(0, CARD_FIELDS);
}
