import { type RefObject, useEffect, useRef } from "react";
import { z } from "zod";
import { GESTURES } from "./gestures";
import { browserSession, type SearchMemory } from "./remembered-search";
import { sumOf } from "./sum-of";

/** Where the tab keeps the places of its views. */
const STORED_AS = "tableurdb_places";
/** Places kept: the ones left longest ago are forgotten. */
const MOST = 50;

const placeSchema = z.object({
  /** The line at the top of what was shown; for a page without, pixels. */
  line: z.number().int().nonnegative(),
  /** How far across, in pixels. */
  left: z.number().nonnegative(),
  /** The cell the keyboard was on: its row, where that stood, its field. */
  cell: z
    .object({
      line: z.number().int().nonnegative(),
      rowId: z.string(),
      column: z.string(),
    })
    .optional(),
});

export type Place = z.infer<typeof placeSchema>;

/** A row chosen in a search, and the field its cell was of, if any. */
export type FoundRow = { rowId: string; column?: string };

/** A view, and what it reads now (`RowsState.reading`). */
export type PlaceOf = {
  view: string;
  reading: string;
  /** The search just cleared, whose row chosen is gone to. */
  cleared?: ClearedSearch | undefined;
};

/** A search cleared: what it read, the last first, and the row it opened. */
export type ClearedSearch = {
  readings: readonly string[];
  openRow: string | undefined;
};

/** What a view shows, and what was searched in it on the way. */
export type SearchCourse = {
  view: string | undefined;
  reading: string;
  /** What has been read since the search began, the last first. */
  searched: readonly string[];
  /** The row that was open when it began: nothing the search found. */
  openBefore: string | undefined;
  /** The search cleared to read this. */
  cleared: ClearedSearch | undefined;
};

/** Readings kept of one search: each pause in the typing makes one. */
const MOST_READINGS = 20;

/** The course of a view's search, once the view reads something else. */
export function searchCourse(
  before: SearchCourse | undefined,
  now: {
    view: string | undefined;
    reading: string;
    searching: boolean;
    openRow: string | undefined;
  },
): SearchCourse {
  const { view, reading, openRow } = now;
  const searched = before?.view === view ? (before?.searched ?? []) : [];
  if (now.searching) {
    return {
      view,
      reading,
      searched: [reading, ...searched].slice(0, MOST_READINGS),
      openBefore: searched.length > 0 ? before?.openBefore : openRow,
      cleared: undefined,
    };
  }
  return {
    view,
    reading,
    searched: [],
    openBefore: undefined,
    cleared:
      searched.length > 0
        ? {
            readings: searched,
            openRow: openRow === before?.openBefore ? undefined : openRow,
          }
        : undefined,
  };
}

/**
 * The name of a view and what it reads. A search or a filter may hold
 * someone's name: a sum of it is compared, and the words are never written
 * to the tab's store.
 */
function nameOf({ view, reading }: PlaceOf): string {
  return `${view}:${sumOf(reading)}`;
}

/**
 * Where one was in each view of the tab, as each sheet of a workbook keeps
 * its place: one comes back to the same rows, by whichever way, and after
 * the page is drawn again. A search, a filter or an order has a place of
 * its own, so that clearing it leads back to where one was before.
 */
export class KeptPlaces {
  private readonly places: Map<string, Place>;
  /** The searches cleared whose row was given: each is gone to once. */
  private readonly given = new WeakSet<ClearedSearch>();

  constructor(private readonly memory: SearchMemory) {
    this.places = new Map(this.stored());
  }

  private stored() {
    try {
      const raw: unknown = JSON.parse(this.memory.getItem(STORED_AS) ?? "[]");
      return z.array(z.tuple([z.string(), placeSchema])).parse(raw);
    } catch {
      // Written by another version, or by hand: every view opens at its top.
      return [];
    }
  }

  of(at: PlaceOf): Place | null {
    return this.places.get(nameOf(at)) ?? null;
  }

  /** The row last chosen in the search just cleared, once. */
  foundBy({ view, cleared }: PlaceOf): FoundRow | undefined {
    if (!cleared || this.given.has(cleared)) return undefined;
    this.given.add(cleared);
    for (const reading of cleared.readings) {
      const cell = this.of({ view, reading })?.cell;
      if (cell) return { rowId: cell.rowId, column: cell.column };
    }
    return cleared.openRow === undefined
      ? undefined
      : { rowId: cleared.openRow };
  }

  /** `top`: its top is a place too, for a view that opens elsewhere. */
  note(at: PlaceOf, seen: Partial<Place>, top = false): void {
    const name = nameOf(at);
    const place = { line: 0, left: 0, ...this.places.get(name), ...seen };
    this.places.delete(name);
    if (!top && place.line === 0 && place.left === 0 && !place.cell) return;
    this.places.set(name, place);
    for (const oldest of this.places.keys()) {
      if (this.places.size <= MOST) break;
      this.places.delete(oldest);
    }
  }

  /** Forgets them all, the tab's store included. */
  forget(): void {
    this.places.clear();
    try {
      this.memory.removeItem(STORED_AS);
    } catch {
      // Refused: nothing was kept there.
    }
  }

  /** Writes them to the tab's store, for the page drawn after this one. */
  readonly store = (): void => {
    try {
      this.memory.setItem(STORED_AS, JSON.stringify([...this.places]));
    } catch {
      // Refused, or full: the places last as long as the page.
    }
  };
}

/** Where the tab keeps the days its calendars and timelines are on. */
const DAYS_STORED_AS = "tableurdb_days";
const daysSchema = z.array(z.tuple([z.string(), z.iso.date()]));

/**
 * The day each table's calendar and timeline are opened on, for the tab. Today
 * is not noted: it is another once it has passed.
 */
export class KeptDays {
  private readonly days: Map<string, string>;

  constructor(private readonly memory: SearchMemory) {
    this.days = new Map(this.stored());
  }

  private stored() {
    try {
      const raw: unknown = JSON.parse(
        this.memory.getItem(DAYS_STORED_AS) ?? "[]",
      );
      return daysSchema.parse(raw);
    } catch {
      // Written by another version, or by hand: each opens on today.
      return [];
    }
  }

  of(name: string): string | undefined {
    return this.days.get(name);
  }

  note(name: string, day: string | undefined): void {
    if (day === undefined) this.days.delete(name);
    else this.days.set(name, day);
    try {
      this.memory.setItem(DAYS_STORED_AS, JSON.stringify([...this.days]));
    } catch {
      // Refused, or full: the days last as long as the page.
    }
  }

  /** Forgets them all, the tab's store included. */
  forget(): void {
    this.days.clear();
    try {
      this.memory.removeItem(DAYS_STORED_AS);
    } catch {
      // Refused: nothing was kept there.
    }
  }
}

const places = new KeptPlaces(browserSession());
/** What a table's calendars and timelines show is found again. */
export const keptDays = new KeptDays(browserSession());

/** Forgets where one was in every view: a place names the row it is on. */
export function forgetPlaces(): void {
  places.forget();
  keptDays.forget();
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", places.store);
}

/**
 * Keeps where one is in a view, and goes back there when the view is drawn
 * again. Rows read for the first time are shown from the first one, whatever
 * was scrolled to before in the same place; the fields in sight stay, unless
 * the view is another.
 */
export function useKeptPlace(input: {
  /** Unset where nothing is kept. */
  at: PlaceOf | undefined;
  scroller: RefObject<HTMLElement | null>;
  /** The line at the top of what is shown. */
  topLine: () => number;
  /** Goes to a line; false while the view does not hold it yet. */
  goTo: (line: number) => boolean;
  /**
   * With no place kept it opens by itself, and elsewhere than at its top: where
   * that is, is no place of the person's until a gesture of theirs in it.
   */
  opensItself?: boolean;
  /** How far across it was is not kept: that is the view's to say. */
  linesOnly?: boolean;
  /**
   * Told once the view is where it was, or at its top (null), and whether
   * it is the view shown before, which reads other rows. `found` is the row
   * chosen in the search that was just cleared.
   */
  onBack?: (
    place: Place | null,
    sameView: boolean,
    found: FoundRow | undefined,
  ) => void;
}): {
  noteCell: (cell: Place["cell"]) => void;
  /** Where the view goes by itself from now on is not the person's place. */
  goesItself: () => void;
} {
  const { at, scroller, topLine, goTo, onBack } = input;
  const opensItself = input.opensItself === true;
  const linesOnly = input.linesOnly === true;
  /**
   * What has been given its place, and is followed since; the view alone while
   * what it now reads waits for its own.
   */
  const followed = useRef<{ view: string; reading?: string } | null>(null);
  /** Where one is there, is where the person went. */
  const byHand = useRef(false);
  /** That has been noted, since they scrolled there. */
  const noted = useRef(false);
  const isFollowed = () =>
    at !== undefined &&
    followed.current?.view === at.view &&
    followed.current.reading === at.reading;
  useEffect(() => {
    if (!at || isFollowed()) return;
    const node = scroller.current;
    const place = places.of(at);
    const opened = opensItself && place === null;
    const sameView = followed.current?.view === at.view;
    if (!node || (!opened && !goTo(place?.line ?? 0))) {
      // Left before it has come, it may lead back to what was followed, which
      // is then drawn anew and is to be given its place again.
      followed.current = sameView ? { view: at.view } : null;
      return;
    }
    followed.current = at;
    byHand.current = !opensItself;
    noted.current = false;
    if (!opened && !linesOnly && (place || !sameView)) {
      node.scrollTo({ left: place?.left ?? 0 });
    }
    onBack?.(place, sameView, places.foundBy(at));
  });
  useEffect(() => {
    const node = scroller.current;
    if (!at || !node) return;
    const note = () => {
      if (isFollowed() && byHand.current) {
        const left = linesOnly ? 0 : node.scrollLeft;
        places.note(at, { line: topLine(), left }, opensItself);
        noted.current = true;
      }
    };
    const moved = () => {
      byHand.current = true;
    };
    // The rows drawn since it was scrolled take their height, and others come to
    // its top: no scroll says so.
    if (noted.current) note();
    // Before the lazy list's own listener: it draws the view again at once,
    // which puts this one away before its turn would come.
    const first = { capture: true, passive: true };
    node.addEventListener("scroll", note, first);
    for (const gesture of GESTURES) {
      node.addEventListener(gesture, moved, first);
    }
    return () => {
      node.removeEventListener("scroll", note, first);
      for (const gesture of GESTURES) {
        node.removeEventListener(gesture, moved, first);
      }
    };
  });
  return {
    noteCell: (cell) => {
      if (at && isFollowed()) places.note(at, { cell });
    },
    goesItself: () => {
      byHand.current = false;
      noted.current = false;
    },
  };
}
