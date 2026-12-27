import { type RefObject, useEffect, useRef } from "react";
import { z } from "zod";
import { browserSession, type SearchMemory } from "./remembered-search";

/** Where the tab keeps the places of its views. */
const STORED_AS = "tableurdb_places";
/** Places kept: the ones left longest ago are forgotten. */
const MOST = 50;

const placeSchema = z.object({
  /** The line at the top of what was shown. */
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
  let sum = 2_166_136_261;
  for (let at = 0; at < reading.length; at += 1) {
    sum = Math.imul(sum ^ reading.charCodeAt(at), 16_777_619);
  }
  return `${view}:${(sum >>> 0).toString(36)}`;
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

  note(at: PlaceOf, seen: Partial<Place>): void {
    const name = nameOf(at);
    const place = { line: 0, left: 0, ...this.places.get(name), ...seen };
    this.places.delete(name);
    if (place.line === 0 && place.left === 0 && !place.cell) return;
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

/**
 * The month each table's calendar and timeline show, as long as the page
 * lasts. The current one is not noted: it is another once it has passed.
 */
export class KeptMonths {
  private readonly months = new Map<string, Date>();

  constructor(private readonly current: () => Date) {}

  of(name: string): Date {
    return this.months.get(name) ?? this.current();
  }

  note(name: string, month: Date): void {
    if (month.getTime() === this.current().getTime()) this.months.delete(name);
    else this.months.set(name, month);
  }
}

const places = new KeptPlaces(browserSession());

/** Forgets where one was in every view: a place names the row it is on. */
export function forgetPlaces(): void {
  places.forget();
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
   * Told once the view is where it was, or at its top (null), and whether
   * it is the view shown before, which reads other rows. `found` is the row
   * chosen in the search that was just cleared.
   */
  onBack?: (
    place: Place | null,
    sameView: boolean,
    found: FoundRow | undefined,
  ) => void;
}): { noteCell: (cell: Place["cell"]) => void } {
  const { at, scroller, topLine, goTo, onBack } = input;
  /** What has been given its place, and is followed since. */
  const followed = useRef<PlaceOf | null>(null);
  const isFollowed = () =>
    at !== undefined &&
    followed.current?.view === at.view &&
    followed.current.reading === at.reading;
  useEffect(() => {
    const node = scroller.current;
    if (!at || !node || isFollowed()) return;
    const place = places.of(at);
    if (!goTo(place?.line ?? 0)) return;
    const sameView = followed.current?.view === at.view;
    followed.current = at;
    if (place || !sameView) node.scrollTo({ left: place?.left ?? 0 });
    onBack?.(place, sameView, places.foundBy(at));
  });
  useEffect(() => {
    const node = scroller.current;
    if (!at || !node) return;
    const note = () => {
      if (isFollowed()) {
        places.note(at, { line: topLine(), left: node.scrollLeft });
      }
    };
    // Before the lazy list's own listener: it draws the view again at once,
    // which puts this one away before its turn would come.
    const first = { capture: true, passive: true };
    node.addEventListener("scroll", note, first);
    return () => node.removeEventListener("scroll", note, first);
  });
  return {
    noteCell: (cell) => {
      if (at && isFollowed()) places.note(at, { cell });
    },
  };
}
