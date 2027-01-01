import { groupsRows } from "@tableurdb/core";
import type { ViewConfig } from "../../lib/types";
import { readKey } from "./view-patch";
import type { ViewPatch } from "./view-toolbar";

/** What a view may take from another, in the order the bar has its tools. */
export const SETTING_PARTS = [
  "fields",
  "filter",
  "sort",
  "groups",
  "size",
  "colours",
  "totals",
  "layout",
] as const;

export type SettingPart = (typeof SETTING_PARTS)[number];

type Setting = Exclude<keyof ViewConfig, "unreadable">;

/**
 * The part each setting of a view goes with. Every one is named: a setting
 * added to the views does not compile until it says whether another view
 * takes it, and with what. Null, it stays the view's own.
 */
const PART_OF: Record<Setting, SettingPart | null> = {
  hiddenFields: "fields",
  fieldOrder: "fields",
  filter: "filter",
  filtersDisabled: "filter",
  sort: "sort",
  groupBy: "groups",
  rowHeight: "size",
  columnWidths: "size",
  frozenColumns: "size",
  color: "colours",
  format: "colours",
  aggregations: "totals",
  stackColumn: "layout",
  laneColumn: "layout",
  hideEmptyStacks: "layout",
  collapsedStacks: "layout",
  coverColumn: "layout",
  coverFit: "layout",
  titleColumn: "layout",
  cardFields: "layout",
  startColumn: "layout",
  endColumn: "layout",
  colorColumn: "layout",
  timelineScale: "layout",
  calendarScale: "layout",
  hideWeekends: "layout",
  placeColumn: "layout",
  latitudeColumn: "layout",
  longitudeColumn: "layout",
  parentColumn: "layout",
  dependencyColumn: "layout",
  // What the view says of itself, and what a form asks and answers.
  search: null,
  description: null,
  form: null,
};

const settingsOf = (part: SettingPart): Setting[] =>
  (Object.keys(PART_OF) as Setting[]).filter((key) => PART_OF[key] === part);

/** A view with its settings as its page shows them. */
export type ViewSettings = {
  viewType: string;
  config: ViewConfig;
  /** The settings its reader is given short of what is stored. */
  partial?: readonly Setting[] | undefined;
};

/** Whether both views have the part: a calendar groups nothing. */
function bothHave(part: SettingPart, one: string, other: string): boolean {
  switch (part) {
    case "groups":
      return groupsRows(one) && groupsRows(other);
    case "size":
    case "totals":
      return one === "grid" && other === "grid";
    case "layout":
      return one === other;
    default:
      return true;
  }
}

/** A value that sets nothing: none, "off", or a list with nothing in it. */
function setsNothing(value: unknown): boolean {
  if (value === undefined || value === null || value === false) return true;
  if (typeof value !== "object") return false;
  if ("conditions" in value) return setsNothing(value.conditions);
  if ("mode" in value) return value.mode === "none";
  return Object.keys(value).length === 0;
}

/** What a view holds of a part: the settings that set something. */
function held(config: ViewConfig, part: SettingPart): ViewConfig {
  // Filters turned off are a setting of the filter, and say nothing alone.
  if (part === "filter" && setsNothing(config.filter)) return {};
  return Object.fromEntries(
    settingsOf(part).flatMap((key) => {
      // No field at all on its cards is a choice: unset, they show the first.
      const unset =
        key === "cardFields" ? !config[key] : setsNothing(config[key]);
      return unset ? [] : [[key, config[key]]];
    }),
  );
}

/** Whether a reader is shown a part as it is stored, whole. */
function shownWhole(view: ViewSettings, part: SettingPart): boolean {
  const short = new Set<Setting>([
    ...(view.config.unreadable ?? []),
    ...(view.partial ?? []),
  ]);
  return !settingsOf(part).some((key) => short.has(key));
}

export type TakeablePart = {
  part: SettingPart;
  /** The other view sets nothing there: taking it clears this one's. */
  clears: boolean;
};

/**
 * What a view can take from another: the parts both have and that differ.
 * One the reader is not shown whole there is not offered: it would be taken
 * without what they do not see.
 */
export function takeableParts(
  from: ViewSettings,
  to: ViewSettings,
): TakeablePart[] {
  return SETTING_PARTS.flatMap((part) => {
    if (!bothHave(part, from.viewType, to.viewType)) return [];
    if (!shownWhole(from, part)) return [];
    const theirs = held(from.config, part);
    const alike = readKey(theirs) === readKey(held(to.config, part));
    if (alike && shownWhole(to, part)) return [];
    return [{ part, clears: Object.keys(theirs).length === 0 }];
  });
}

/** The parts both views have, and that the reader is not shown whole there. */
export function withheldParts(
  from: ViewSettings,
  to: ViewSettings,
): SettingPart[] {
  return SETTING_PARTS.filter(
    (part) =>
      bothHave(part, from.viewType, to.viewType) && !shownWhole(from, part),
  );
}

/** The change that gives a view those parts as the other has them. */
export function takenPatch(
  from: ViewConfig,
  parts: readonly SettingPart[],
): ViewPatch {
  return Object.fromEntries(
    parts.flatMap((part) => {
      const theirs = held(from, part);
      return settingsOf(part).map((key) => [key, theirs[key] ?? null]);
    }),
  );
}

/** Whether a view has a page of rows to arrange: a form asks for one. */
export const arrangesRows = (view: { viewType: string }): boolean =>
  view.viewType !== "form";
