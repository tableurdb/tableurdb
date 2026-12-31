import { type Locale, MAX_KANBAN_COLUMNS } from "@tableurdb/core";
import { byName } from "../../lib/format";
import { groupPath } from "../grid/group-layout";
import type { Groups } from "../grid/use-rows";

/** Where a stack's rows start, how many there are, and what they hold. */
export type StackPlace = { start: number; count: number; value: unknown };

export type KanbanStack = {
  /** What tells it from the others: "" for the rows that hold nothing. */
  id: string;
  /** What a row holds to be in it. */
  value: unknown;
  /** Its name; none for the rows that hold nothing. */
  label: string;
  color?: string;
};

/** The id of the stack of the rows that hold `value` (`groupPath`). */
export function stackId(value: unknown): string {
  return groupPath([value]);
}

/**
 * Where each stack's rows start in the view's grouped order, and how many
 * there are, by the stack's id: the database groups them. At `depth` 2, where
 * they are grouped in lanes first, by the id of the stack in its lane
 * (`stackIn`).
 */
export function stackPlaces(
  groups: Groups | undefined,
  depth: 1 | 2 = 1,
): Map<string, StackPlace> {
  const places = new Map<string, StackPlace>();
  for (const group of groups ?? []) {
    if (group.depth !== depth || group.start === undefined) continue;
    const values = group.keys.slice(0, depth);
    places.set(groupPath(values), {
      start: group.start,
      count: group.count,
      value: values[depth - 1] ?? null,
    });
  }
  return places;
}

/** A stack for each option of a list, in the list's order. */
export function optionStacks(
  options: ReadonlyArray<{ name: string; color?: string }>,
): KanbanStack[] {
  return options.map(({ name, color }) => ({
    id: stackId(name),
    value: name,
    label: name,
    ...(color ? { color } : {}),
  }));
}

/** A stack for each person a field of people may name, by their names. */
export function peopleStacks(
  people: Iterable<{ id: string; displayName: string }>,
  locale: Locale,
): KanbanStack[] {
  return [...people]
    .map(({ id, displayName }) => ({
      id: stackId([id]),
      value: [id],
      label: displayName,
    }))
    .toSorted((a, b) => byName(a.label, b.label, locale));
}

/**
 * The stacks a kanban shows: no value first, then those its field offers, in
 * their order, then those of the rows that hold anything else: an option
 * taken out of its list, a person who left, a linked row.
 */
export function kanbanStacks(
  offered: readonly KanbanStack[],
  found: readonly KanbanStack[],
): KanbanStack[] {
  const known = new Set(["", ...offered.map(({ id }) => id)]);
  return [
    { id: "", value: null, label: "" },
    ...offered,
    ...found.filter(({ id }) => !known.has(id)),
  ];
}

/**
 * The stacks of a kanban by the row's state: its circuit's states, in its
 * order, each by its word. A row is always in one: no stack of none.
 */
export function stateStacks(
  states: ReadonlyArray<{ key: string; label: string }>,
): KanbanStack[] {
  return states.map(({ key, label }) => ({ id: key, value: key, label }));
}

/**
 * The stacks a board draws among those it has, in their order, and whether it
 * leaves some out: those its view's filter keeps empty (`closed`), the empty
 * ones when its view hides them, and what is past the number it draws, where
 * those that hold cards go first. A filter that closes them all leaves them:
 * a board of nothing would say less.
 */
export function stacksDrawn(
  all: readonly KanbanStack[],
  countOf: (id: string) => number,
  hideEmpty: boolean,
  closed: (stack: KanbanStack) => boolean = () => false,
): { drawn: KanbanStack[]; cut: boolean } {
  const most = MAX_KANBAN_COLUMNS + 1;
  const open = all.filter((stack) => countOf(stack.id) > 0 || !closed(stack));
  const stacks = open.length > 0 ? open : all;
  const held = new Set(
    stacks.filter(({ id }) => countOf(id) > 0).map(({ id }) => id),
  );
  const empty = hideEmpty
    ? []
    : stacks.filter(({ id }) => !held.has(id)).map(({ id }) => id);
  const kept = new Set([...held, ...empty].slice(0, most));
  return {
    drawn: stacks.filter(({ id }) => kept.has(id)),
    cut: held.size + empty.length > most,
  };
}
