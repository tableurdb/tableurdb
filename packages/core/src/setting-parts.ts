/**
 * A change of a setting that holds several things names those it changes, and
 * them alone (ADR 0311): two people who each change another one both keep
 * theirs. What it does not name stays, and `null` takes one out.
 */
import { z } from "zod";
import { sameDocument } from "./canonical-json";
import { ownValue } from "./own-value";

type Parts = Record<string, unknown>;

/** How a setting is parted: its parts by name, and those parted in their turn. */
export type Parting = {
  split: (setting: unknown) => Parts;
  /** The setting made of these parts, over what was `stored`; null for none. */
  join: (parts: Parts, stored: unknown) => unknown;
  /** How the part so named is parted; one that is not goes whole. */
  within: (name: string) => Parting | undefined;
  /** Parts of a change that the others already lead to are left out of it. */
  needed?: (change: Parts, was: unknown, now: unknown) => Parts;
};

const isParts = (value: unknown): value is Parts =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const orNone = <Held extends object>(held: Held, count: number) =>
  count > 0 ? held : null;

/** One whose parts are named as it is stored: a width by field, a form. */
export function byName(within: Parting["within"] = () => undefined): Parting {
  return {
    split: (setting) => (isParts(setting) ? setting : {}),
    join: (parts) => orNone(parts, Object.keys(parts).length),
    within,
  };
}

/** A set of names, each there or not. */
export const ofNames: Parting = {
  split: (names) =>
    Object.fromEntries(
      Array.isArray(names) ? names.map((name) => [String(name), true]) : [],
    ),
  join: (parts) => orNone(Object.keys(parts), Object.keys(parts).length),
  within: () => undefined,
};

/** A change of a set of names: each one in, or out (`null`); or all of them. */
export const namesChange = <List extends z.ZodType, Name extends string>(
  list: List,
  name: z.ZodType<Name, string>,
) =>
  z.union([
    list,
    z.partialRecord(name as z.ZodType<Name, Name>, z.literal(true).nullable()),
  ]);

/** The names that came in, and those that went (`null`), from one set to another. */
export const namesChanged = <Name extends string>(
  was: readonly Name[],
  now: readonly Name[],
) => partsChanged(ofNames, was, now) as Partial<Record<Name, true | null>>;

/** A set of names once `change` was made to it. */
export const withNames = <Name extends string>(
  stored: readonly Name[],
  change: readonly Name[] | Partial<Record<Name, true | null>>,
): Name[] => (withParts(ofNames, stored, change) as Name[] | null) ?? [];

/** What an item of a list is made of, each set by itself. */
const ITEMS = byName(() => byName());

/**
 * A list whose items have a key each: every item by its key (`items`), what it
 * is made of part by part, and their order (`order`) apart. One that someone
 * added meanwhile stays after the one it followed; one they took out is not
 * brought back by a change of it.
 */
export function ofItems(keyOf: (item: never) => unknown): Parting {
  const listed = (list: unknown): unknown[] =>
    Array.isArray(list) ? list : [];
  const keysOf = (list: unknown) =>
    listed(list).map((item) => String(keyOf(item as never)));
  const parting: Parting = {
    split: (list) => {
      const order = keysOf(list);
      const items = listed(list).map((item, at) => [order[at], item]);
      return { items: Object.fromEntries(items), order };
    },
    join: (parts, stored) => {
      const items = isParts(parts.items) ? parts.items : {};
      // An item no longer there has no name of its own left.
      const there = (key: string) => {
        const item = ownValue(items, key);
        return isParts(item) && keyOf(item as never) === key;
      };
      const order = listed(parts.order).map(String).filter(there);
      const kept = reinsert(keysOf(stored), order, there, Object.is);
      const keys = new Set([...kept, ...Object.keys(items).filter(there)]);
      return orNone(
        [...keys].map((key) => items[key]),
        keys.size,
      );
    },
    within: (name) => (name === "items" ? ITEMS : undefined),
    needed: ({ order, ...items }, was, now) =>
      sameDocument(keysOf(withParts(parting, was, items)), keysOf(now))
        ? items
        : { ...items, order },
  };
  return parting;
}

/** The change that leads from one state of a setting to another; {} for none. */
export function partsChanged(
  parting: Parting,
  was: unknown,
  now: unknown,
): Parts {
  const [from, to] = [parting.split(was), parting.split(now)];
  const change = Object.fromEntries(
    Object.keys({ ...from, ...to }).flatMap((name): [string, unknown][] => {
      const [before, after] = [ownValue(from, name), ownValue(to, name)];
      if (sameDocument(before, after)) return [];
      const inner = after === undefined ? undefined : parting.within(name);
      return [
        [name, inner ? partsChanged(inner, before, after) : (after ?? null)],
      ];
    }),
  );
  return parting.needed?.(change, was, now) ?? change;
}

/** A setting once `change` was made to it; null where nothing is left of it. */
export function withParts(
  parting: Parting,
  stored: unknown,
  change: unknown,
): unknown {
  // Taken away, or given whole.
  if (!isParts(change)) return change;
  const parts = parting.split(stored);
  const changed = Object.entries(change).map(([name, part]) => {
    const inner = parting.within(name);
    return [name, inner ? withParts(inner, ownValue(parts, name), part) : part];
  });
  const next = Object.entries({
    ...parts,
    ...(Object.fromEntries(changed) as Parts),
  }).filter(([, part]) => part !== null && part !== undefined);
  return parting.join(Object.fromEntries(next), stored);
}

/** One change after another, as one. */
export function partsJoined(
  parting: Parting,
  one: unknown,
  next: unknown,
): unknown {
  if (!isParts(next)) return next;
  const both = isParts(one) ? one : {};
  return {
    ...both,
    ...Object.fromEntries(
      Object.entries(next).map(([name, part]) => {
        const inner = parting.within(name);
        return [
          name,
          inner ? partsJoined(inner, ownValue(both, name), part) : part,
        ];
      }),
    ),
  };
}

/**
 * What is left of a change once `saved` is stored: a part changed again
 * meanwhile keeps its newer value. Undefined where nothing is.
 */
export function partsLeft(
  parting: Parting | undefined,
  waiting: unknown,
  saved: unknown,
): unknown {
  if (!parting || !isParts(waiting) || !isParts(saved)) {
    return waiting === saved ? undefined : waiting;
  }
  const left = Object.entries(waiting).flatMap(([name, part]) => {
    if (!Object.hasOwn(saved, name)) return [[name, part]];
    const still = partsLeft(parting.within(name), part, saved[name]);
    return still === undefined ? [] : [[name, still]];
  });
  return left.length > 0 ? (Object.fromEntries(left) as Parts) : undefined;
}

/**
 * `next`, with the items of `stored` that `keep` picks and `next` lacks,
 * each after the nearest item it followed that `next` still has.
 */
export function reinsert<T>(
  stored: readonly T[],
  next: readonly T[],
  keep: (item: T) => boolean,
  same: (left: T, right: T) => boolean,
): T[] {
  const result = [...next];
  stored.forEach((item, index) => {
    if (!keep(item) || result.some((other) => same(other, item))) return;
    let at = 0;
    for (let before = index - 1; before >= 0; before -= 1) {
      const previous = stored[before];
      const found =
        previous === undefined
          ? -1
          : result.findIndex((other) => same(other, previous));
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    result.splice(at, 0, item);
  });
  return result;
}
