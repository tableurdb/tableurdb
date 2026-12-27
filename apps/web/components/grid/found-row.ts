import type { FoundRow } from "../../lib/kept-places";
import type { RowsState } from "./use-rows";

/** What says that the person has gone on in the grid by themselves. */
const GESTURES = ["wheel", "pointerdown", "keydown", "touchmove"] as const;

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
    /** Makes a cell of the row active; false if the row is another. */
    choose: (index: number, found: FoundRow) => boolean;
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
  const shown = index !== undefined && free() && grid.show(index);
  const read = shown && (await grid.rows.waitFor(index, index));
  looking.abort();
  return read && free() && grid.choose(index, found);
}
