import { joinPath, splitPath } from "../grid/group-layout";
import type { Groups } from "../grid/use-rows";
import type { StackPlace } from "./kanban-stacks";

/**
 * The lanes of a kanban: its stacks drawn once more for each value of another
 * field, a person's or a project's. A stack in a lane holds the rows that hold
 * both values.
 */

/** The id of a stack in a lane; of the stack itself on a board without. */
export function stackIn(lane: string | undefined, stack: string): string {
  return lane === undefined ? stack : joinPath([lane, stack]);
}

/** The lane and the stack that an id names (`stackIn`). */
export function partsOf(
  id: string,
  laned: boolean,
): { lane: string | undefined; stack: string } {
  if (!laned) return { lane: undefined, stack: id };
  const [lane = "", stack = ""] = splitPath(id);
  return { lane, stack };
}

/**
 * The places of a board from the nearest to one, itself first: those of its
 * lane, the stacks after it before those it comes after, then those of the
 * lanes under it, and of the lanes over it.
 */
export function placesNear(
  id: string,
  stacks: readonly string[],
  lanes: readonly string[] | undefined,
): string[] {
  const own = partsOf(id, lanes !== undefined);
  const from = (all: readonly string[], one: string) => {
    const at = all.indexOf(one);
    return [
      one,
      ...all.slice(at + 1),
      ...all.slice(0, Math.max(0, at)).toReversed(),
    ];
  };
  const down = lanes ? from(lanes, own.lane ?? "") : [undefined];
  const across = from(stacks, own.stack);
  return down.flatMap((lane) => across.map((stack) => stackIn(lane, stack)));
}

/**
 * What the rows of a place hold in each field a board is laid out by, from
 * the ids of its parts and the values the board has for each. A part it has
 * none for is no empty value: a row there keeps what it holds (`own`), read
 * before a lane was drawn for it, or told apart from it by its case alone.
 */
export function valuesThere(
  parts: readonly {
    id: string | undefined;
    values: ReadonlyMap<string, unknown>;
  }[],
  own: readonly unknown[],
): unknown[] {
  return parts.map(({ id = "", values }, at) =>
    values.has(id) ? values.get(id) : own[at],
  );
}

/** What a board's rows are, told by its lanes and by its stacks. */
export type Tally = {
  lanes: ReadonlyMap<string, number>;
  stacks: ReadonlyMap<string, number>;
};

/** How many rows each lane holds, and each stack over every lane. */
export function tallyOf(
  places: ReadonlyMap<string, Pick<StackPlace, "count">>,
  laned: boolean,
): Tally {
  const lanes = new Map<string, number>();
  const stacks = new Map<string, number>();
  for (const [id, { count }] of places) {
    const { lane, stack } = partsOf(id, laned);
    stacks.set(stack, (stacks.get(stack) ?? 0) + count);
    if (lane !== undefined) lanes.set(lane, (lanes.get(lane) ?? 0) + count);
  }
  return { lanes, stacks };
}

/**
 * The groups of a board in lanes, as far as whole lanes were counted. A read
 * tells so many groups and no more (`most`), in the order of the rows: the
 * lane it stopped in is left out, unless it is the only one, and `cut` says
 * so. A lane that is not told is then not known to be empty.
 */
export function wholeLanes(
  groups: Groups,
  most: number,
): { groups: Groups; cut: boolean } {
  if (groups.length < most) return { groups, cut: false };
  const from = Math.max(
    0,
    ...groups.flatMap(({ depth, start }) => (depth === 1 ? [start ?? 0] : [])),
  );
  return {
    groups:
      from === 0
        ? groups
        : groups.filter(({ start }) => start !== undefined && start < from),
    cut: true,
  };
}

/** What a board in lanes is laid out by, in rem. */
const OPEN = 18;
const STRIP = 2.5;
const GAP = 0.75;
const SIDES = 2;

/**
 * How wide a board's stacks are side by side, in rem, from whether each is
 * folded. Every lane is so wide, folded or not drawn yet: its name stays in
 * sight across the board, and one comes back to the columns one was on.
 */
export function lanesWidth(folded: readonly boolean[]): number {
  const stacks = folded.reduce((sum, one) => sum + (one ? STRIP : OPEN), 0);
  return SIDES + stacks + GAP * Math.max(0, folded.length - 1);
}
