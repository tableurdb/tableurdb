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

type BoardStack = Pick<KanbanStack, "id" | "label" | "color"> & {
  count: number;
};

/**
 * The stacks a link's board shows, each with its rows' count: the app's
 * own, in their order, and whether it leaves some out. Those no option names
 * come by their names, in the reader's language: they are counted in no order.
 * Nothing is carried on a link, so the stack of no value has no use while it
 * holds no row; an option's keeps its place, unless its view hides the empty
 * ones or its filter closes it.
 */
export function boardStacks(
  options: ReadonlyArray<{ name: string; color?: string }>,
  counted: ReadonlyArray<{ value: string; label: string; count: number }>,
  leaves: { hideEmpty: boolean; closed: readonly string[] },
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
    leaves.hideEmpty,
    ({ id }) => leaves.closed.includes(id),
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

/**
 * The fields a card shows under its row's name: those its view names, in
 * its order, else the first the link shows. Never the name's own field;
 * nor, unless the view names it, the one the card's stack already says.
 */
export function boardCardFields<Column extends { name: string }>(
  columns: readonly Column[],
  card: {
    title: Column | undefined;
    stack: string;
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
    .filter((column) => column !== card.title && column.name !== card.stack)
    .slice(0, CARD_FIELDS);
}
