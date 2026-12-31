import type { FoundRow } from "../../lib/kept-places";
import type { RowsState } from "./use-rows";

/** What says that the person has gone on in the grid by themselves. */
export const GESTURES = [
  "wheel",
  "pointerdown",
  "keydown",
  "touchmove",
] as const;

/** Makes a cell of a row active; false if the row is another. */
type Choose = (index: number, found: FoundRow) => boolean;

/**
 * Chooses a cell once its row is read. Not once the view reads something
 * else: the row waited for is no longer the one at that place.
 */
export async function chooseOnceRead(
  index: number,
  found: FoundRow,
  grid: { rows: Pick<RowsState, "waitFor">; choose: Choose },
): Promise<boolean> {
  return (await grid.rows.waitFor(index, index)) && grid.choose(index, found);
}

/**
 * Goes to the row chosen in a search, once the search is cleared, so that it
 * is seen among those around it. False when the view does not hold it, or
 * shows it in no line, or when the person went on while it was looked for:
 * the view then stays where it is.
 */
export async function goToFoundRow(
  found: FoundRow,
  grid: {
    node: Pick<HTMLElement, "addEventListener"> | null;
    rows: Pick<RowsState, "placeOf" | "waitFor">;
    /** Brings a row in sight; false where no line shows it. */
    show: (index: number) => boolean;
    choose: Choose;
  },
): Promise<boolean> {
  if (!grid.node) return false;
  const looking = new AbortController();
  const { signal } = looking;
  const person = { wentOn: false };
  const free = () => !person.wentOn;
  for (const gesture of GESTURES) {
    grid.node.addEventListener(
      gesture,
      () => {
        person.wentOn = true;
      },
      { capture: true, passive: true, once: true, signal },
    );
  }
  const index = await grid.rows.placeOf(found.rowId);
  const shown = typeof index === "number" && free() && grid.show(index);
  const read = shown && (await grid.rows.waitFor(index, index));
  looking.abort();
  return read && free() && grid.choose(index, found);
}
