import { useEffect, useRef } from "react";
import { GESTURES } from "../../lib/gestures";
import type { OwnScrolls } from "../../lib/own-scrolls";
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
  rows: Pick<RowsState, "apart" | "loading" | "placeOf" | "ensure">,
  paged: boolean,
): void {
  const { apart, loading, placeOf, ensure } = rows;
  const unread = paged && !loading && apart?.rowId === openRowId;
  const asked = useRef<string>(undefined);
  useEffect(() => {
    if (!openRowId) asked.current = undefined;
    if (!openRowId || !unread || asked.current === openRowId) return;
    asked.current = openRowId;
    void placeOf(openRowId).then((place) => {
      if (typeof place === "number") ensure(place, place);
      else if (asked.current === openRowId) asked.current = undefined;
    });
  }, [openRowId, unread, placeOf, ensure]);
}

/** Whether a gesture is made in the view, and not in the row's panel. */
const inView = ({ target }: Event) =>
  !(target instanceof Element && target.closest("aside"));

/** Acts at the next gesture made in the view, unless told not to any more. */
export function atGesture(act: () => void): () => void {
  const waiting = new AbortController();
  for (const gesture of GESTURES) {
    window.addEventListener(
      gesture,
      (event) => {
        if (!inView(event)) return;
        waiting.abort();
        act();
      },
      { capture: true, passive: true, signal: waiting.signal },
    );
  }
  return () => waiting.abort();
}

/**
 * Acts once something in a view is scrolled elsewhere than where the view has
 * put it, unless told not to any more: what scrolls a page may make no gesture
 * in it. Heard before what is scrolled, which would draw itself first.
 */
export function atOthersScroll(
  view: HTMLElement | null,
  scrolls: OwnScrolls,
  act: () => void,
): () => void {
  const waiting = new AbortController();
  window.addEventListener(
    "scroll",
    ({ target }) => {
      if (!(target instanceof Element) || !view?.contains(target)) return;
      if (!scrolls.left(target)) return;
      waiting.abort();
      act();
    },
    { capture: true, passive: true, signal: waiting.signal },
  );
  return () => waiting.abort();
}

/**
 * Brings the row open in the panel into view as it is opened, by "Next" or a
 * link: `goTo` is told what `find` gives of it, its place in the order read,
 * once the view has read it. Changed or moved meanwhile, it is not followed,
 * nor is it gone to once the person has gone on in the view: the page would
 * leave what they are looking at.
 */
export function useOpenRowInView<Found>(
  find: ((rowId: string) => Found | undefined) | undefined,
  goTo: (found: Found, rowId: string) => void,
): void {
  const { openRowId } = useTable();
  const brought = useRef<string>(undefined);
  // Asked at each drawing until it is known: `find` may stay the same function
  // while the rows it looks among are read.
  useEffect(() => {
    if (!openRowId) brought.current = undefined;
    if (!openRowId || brought.current === openRowId) return;
    const found = find?.(openRowId);
    if (found !== undefined) {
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
