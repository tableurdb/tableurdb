import { ownValue } from "@tableurdb/core";
import type { ViewPatch } from "./view-toolbar";
import { withoutSaved } from "./view-patch";

/** A view whose settings are as stored. */
const NOTHING: ViewPatch = {};

/**
 * What a table's page holds of its views beyond what is stored: what was
 * changed on each, and the views someone sets for themselves alone, though
 * they may change them for everyone, until they save it or give it up.
 */
export type UnstoredSettings = {
  changes: Readonly<Record<string, ViewPatch>>;
  tried: ReadonlySet<string>;
};

export const NONE_UNSTORED: UnstoredSettings = {
  changes: {},
  tried: new Set(),
};

/** What was changed on a view and is not stored. */
export const unstoredOf = (held: UnstoredSettings, viewId: string): ViewPatch =>
  ownValue(held.changes, viewId) ?? NOTHING;

const withChanges = (
  held: UnstoredSettings,
  viewId: string,
  changes: ViewPatch,
): UnstoredSettings => ({
  ...held,
  changes: { ...held.changes, [viewId]: changes },
});

/** A setting changed: shown at once, stored or not. */
export const changed = (
  held: UnstoredSettings,
  viewId: string,
  change: ViewPatch,
): UnstoredSettings =>
  withChanges(held, viewId, { ...unstoredOf(held, viewId), ...change });

/** A change stored: what was changed again meanwhile stays. */
export const stored = (
  held: UnstoredSettings,
  viewId: string,
  change: ViewPatch,
): UnstoredSettings =>
  withChanges(held, viewId, withoutSaved(unstoredOf(held, viewId), change));

/** The view set for oneself alone from now on, or no longer. */
export function trying(
  held: UnstoredSettings,
  viewId: string,
  alone: boolean,
): UnstoredSettings {
  const tried = new Set(held.tried);
  if (alone) tried.add(viewId);
  else tried.delete(viewId);
  return { ...held, tried };
}

/** The view's own filter set aside, for oneself alone. */
export const filterAside = (
  held: UnstoredSettings,
  viewId: string,
): UnstoredSettings =>
  changed(trying(held, viewId, true), viewId, { filtersDisabled: true });

/** What was changed for oneself alone given up: the view is as stored. */
export const givenUp = (
  held: UnstoredSettings,
  viewId: string,
): UnstoredSettings =>
  withChanges(trying(held, viewId, false), viewId, NOTHING);

/**
 * A view its reader may change is left: it is as stored when it is opened
 * again, unless they were setting it for themselves alone.
 */
export const left = (
  held: UnstoredSettings,
  viewId: string,
): UnstoredSettings =>
  held.tried.has(viewId) ? held : withChanges(held, viewId, NOTHING);
