import { useEffect, useRef } from "react";
import { atGesture } from "../../lib/gestures";
import type { RowsState } from "../grid/use-rows";
import type { RowItem } from "../../lib/types";
import { useTable } from "../table/table-context";

/**
 * How the card of the row open in the panel is told from the others. An
 * outline: a card's shadow is the colour its view gives the row.
 */
export const OPEN_CARD =
  "border-primary outline-1 outline-primary hover:border-primary";

/**
 * The same, for a row drawn as a line: a bar on the side of the panel, the
 * other edge being the row's colour. The line is positioned.
 */
export const OPEN_LINE =
  "bg-accent after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-[3px] after:bg-primary";

/**
 * Reads the page that holds the row open in the panel, asked for until it is
 * found: opened by its link, a row may be far below what a view that reads its
 * rows page by page (`paged`) has read, and only a row read is brought into
 * view. One of other days than those read is asked for again with its own.
 */
export function useOpenRowRead(
  openRowId: string | undefined,
  rows: Pick<RowsState, "apart" | "loading" | "placeOf" | "waitFor">,
  paged: boolean,
): void {
  const { apart, loading, placeOf, waitFor } = rows;
  const unread = paged && !loading && apart?.rowId === openRowId;
  const asked = useRef<string>(undefined);
  useEffect(() => {
    if (openRowId === undefined) asked.current = undefined;
    if (openRowId === undefined || !unread || asked.current === openRowId)
      return;
    asked.current = openRowId;
    void placeOf(openRowId).then((place) => {
      if (typeof place === "number") void waitFor(place, place);
      else if (asked.current === openRowId) asked.current = undefined;
    });
  }, [openRowId, unread, placeOf, waitFor]);
}

/**
 * Brings the row open in the panel into view as it is opened, by "Next" or a
 * link: `goTo` is told what `find` gives of it, its place in the order read,
 * once the view has read it. Changed or moved meanwhile, it is not followed,
 * nor is it gone to once the person has gone on in the view: the page would
 * leave what they are looking at. `unfold` opens what holds it, and says whether
 * any was folded: the row then has its line at the next drawing. Folded again
 * under the row still open, it stays so.
 */
export function useOpenRowInView<Found>(
  find: ((rowId: string) => Found | undefined) | undefined,
  goTo: (found: Found, rowId: string) => void,
  unfold?: (found: Found, rowId: string) => boolean,
): void {
  const { openRowId } = useTable();
  const brought = useRef<string>(undefined);
  // Asked at each drawing until it is known: `find` may stay the same function
  // while the rows it looks among are read.
  useEffect(() => {
    if (openRowId === undefined) brought.current = undefined;
    if (openRowId === undefined || brought.current === openRowId) return;
    const found = find?.(openRowId);
    if (found !== undefined && !unfold?.(found, openRowId)) {
      brought.current = openRowId;
      goTo(found, openRowId);
      return;
    }
    return atGesture(() => {
      brought.current = openRowId;
    });
  });
}

/**
 * Keeps in sight the card one is on, in a view whose lines hold as many cards as
 * its width takes: the panel opens or closes beside them, and every card goes to
 * another line. It is the one open in the panel, or that was last, until the
 * person goes on in the view; the first in sight, else.
 */
export function useCardHeld({
  lanes,
  read,
  find,
  first,
  goTo,
}: {
  /** How many cards a line holds; null before the view is measured. */
  lanes: number | null;
  /** Whether the cards drawn are read: each is then as tall as it says. */
  read: boolean;
  find: ((rowId: string) => number | undefined) | undefined;
  /** The place of the first card in sight. */
  first: () => number;
  goTo: (place: number, align: "auto" | "start") => void;
}): void {
  const { openRowId } = useTable();
  const opened = useRef<string>(undefined);
  /** The card opened last, until the person goes on. */
  const on = useRef<string>(undefined);
  /** How the cards were at the last drawing, and which was gone to. */
  const was = useRef<{
    lanes: number;
    read: boolean;
    on: string | undefined;
    first: number;
  }>(undefined);
  useEffect(() => {
    if (openRowId !== opened.current) {
      opened.current = openRowId;
      if (openRowId !== undefined) on.current = openRowId;
    }
    if (lanes !== null) {
      const before = was.current;
      const cut = before !== undefined && before.lanes !== lanes;
      const place = on.current === undefined ? undefined : find?.(on.current);
      if (place === undefined) {
        if (cut && before.first > 0) goTo(before.first, "start");
      } else if (
        !before ||
        before.on !== on.current ||
        cut ||
        (read && !before.read)
      ) {
        // Those over it take their height as they are read, and push it down.
        goTo(place, "auto");
      }
      was.current = {
        lanes,
        read,
        on: place === undefined ? undefined : on.current,
        first: first(),
      };
    }
    return atGesture(() => {
      on.current = undefined;
    });
  });
}

/**
 * Has a view of some days show those of the row open in the panel, where it is
 * opened on others: by its link, or from another view. `show` is given the day
 * it starts on. One added while the person went on to other days leaves the view
 * on those.
 */
export function useOpenRowDays(
  days: { from: string; to: string },
  daysOfRow: (row: RowItem) => { from: string; to: string } | null,
  show: (day: string) => void,
): void {
  const { rowsById, openRowLeft } = useTable();
  useOpenRowInView(
    (rowId) => rowsById.get(rowId),
    (row) => {
      const own = daysOfRow(row);
      if (!own || openRowLeft) return;
      if (own.to < days.from || own.from > days.to) show(own.from);
    },
  );
}
