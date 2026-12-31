import { useEffect, useRef } from "react";
import { GESTURES } from "../grid/found-row";
import type { RowsState } from "../grid/use-rows";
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
 * Reads the page that holds the row open in the panel, asked for once: opened
 * by its link, a row may be far below what a view that reads its rows page by
 * page (`paged`) has read, and only a row read is brought into view.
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
    });
  }, [openRowId, unread, placeOf, ensure]);
}

/** Whether a gesture is made in the view, and not in the row's panel. */
const inView = ({ target }: Event) =>
  !(target instanceof Element && target.closest("aside"));

/**
 * Brings the row open in the panel into view as it is opened, by "Next" or a
 * link: `goTo` is told its place in the order read, once the view has read
 * it. Changed or moved meanwhile, it is not followed, nor is it gone to once
 * the person has gone on in the view: the page would leave what they are
 * looking at.
 */
export function useOpenRowInView(
  indexOfRow: ((rowId: string) => number | undefined) | undefined,
  goTo: (place: number, rowId: string) => void,
): void {
  const { openRowId } = useTable();
  const brought = useRef<string>(undefined);
  // Asked at each drawing until it is known: `indexOfRow` stays the same
  // function while the rows it looks among are read.
  useEffect(() => {
    if (!openRowId) brought.current = undefined;
    if (!openRowId || brought.current === openRowId) return;
    const place = indexOfRow?.(openRowId);
    if (place !== undefined) {
      brought.current = openRowId;
      goTo(place, openRowId);
      return;
    }
    const waiting = new AbortController();
    for (const gesture of GESTURES) {
      window.addEventListener(
        gesture,
        (event) => {
          if (!inView(event)) return;
          brought.current = openRowId;
          waiting.abort();
        },
        { capture: true, passive: true, signal: waiting.signal },
      );
    }
    return () => waiting.abort();
  });
}
