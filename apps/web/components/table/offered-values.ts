/** The values a text of an automation can put in, where it stands. */
import {
  type AutomationAction,
  actionsDone,
  CREATED_KEYS,
  hasScript,
  isResponseKey,
  LINK_KEY,
  DASHBOARD_KEY,
  readsDashboards,
  makesCalls,
  makesLinks,
  makesRows,
} from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";

/** A value of a day away from the run's, any number of them. */
export const DAY_AHEAD = "today_plus_14";

/** What an action's texts can read, from where it stands. */
export type Offer = {
  /** The fields of the row it is about, a loop's own before the trigger's. */
  columns: readonly CatalogColumn[];
  /** What the run gives whatever it does: its row, its time, its call. */
  keys: readonly string[];
  /** The actions before it, whose values it can write. */
  before: readonly AutomationAction[];
  /** What the last trial was answered or returned, by key. */
  tried: ReadonlyArray<{ key: string; value: string }>;
};

/** One of them: a field by its label, or a key the screen has words for. */
export type OfferedValue = {
  key: string;
  field?: string;
  /** What it held at the last trial. */
  value?: string;
};

/** The offer of an action that comes after others of the same list. */
export function offerAfter(
  offer: Offer,
  actions: readonly AutomationAction[],
): Offer {
  return { ...offer, before: [...offer.before, ...actions] };
}

/** The offer inside a loop: its rows' own fields come first. */
export function offerInLoop(
  offer: Offer,
  columns: readonly CatalogColumn[],
  keys: readonly string[],
): Offer {
  const own = new Set(columns.map(({ name }) => name));
  return {
    ...offer,
    columns: [
      ...columns,
      ...offer.columns.filter(({ name }) => !own.has(name)),
    ],
    keys: [...new Set([...keys, ...offer.keys])],
  };
}

/**
 * What to choose from, each once, a field before a key of the same name: the
 * fields, what the actions before gave, then what the run knows.
 */
export function valuesOffered(offer: Offer): OfferedValue[] {
  // What a loop's actions give ends with each of its rows.
  const before = actionsDone(offer.before).filter(
    ({ type }) => type !== "for_each",
  );
  const called = makesCalls(before);
  const scripted = hasScript(before);
  const given = offer.tried.filter(
    ({ key }) =>
      (called && isResponseKey(key)) || (scripted && key.startsWith("script_")),
  );
  const tried = new Map(given.map(({ key, value }) => [key, value]));
  const keys = [
    ...(makesRows(before) ? CREATED_KEYS : []),
    ...(readsDashboards(before) ? [DASHBOARD_KEY] : []),
    ...(makesLinks(before) ? [LINK_KEY] : []),
    ...(called ? ["http_status", "response"] : []),
    ...tried.keys(),
    ...offer.keys,
  ];
  const fields = new Set(offer.columns.map(({ name }) => name));
  return [
    ...offer.columns.map(({ name, label }) => ({ key: name, field: label })),
    ...[...new Set(keys)]
      .filter((key) => !fields.has(key))
      .map((key) => {
        const value = tried.get(key);
        return { key, ...(value === undefined ? {} : { value }) };
      }),
  ];
}
