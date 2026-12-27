import { useNavigate, useRouter } from "@tanstack/react-router";
import type { LinkedAddress } from "./linked-scope";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The row the address names was opened from the page before it. */
    rowOpenedHere?: boolean;
  }
}

/**
 * How the address goes from one row to another. The panel is one step from
 * the table, however many rows it shows in turn: the browser's button closes
 * it, and closing it goes back to the table's own step rather than adding a
 * second. One opened by a link has no such step behind it.
 */
export function rowStep(
  from: string | null,
  to: string | null,
  openedHere: boolean,
): "push" | "replace" | "back" {
  if (to === null) return openedHere ? "back" : "replace";
  return from === null ? "push" : "replace";
}

/**
 * Has the address name the row the panel goes to, or none: the page drawn
 * again shows the same row, and its address leads to it.
 */
export function useNameRow(
  params: {
    baseId: string;
    tableId: string;
    viewId: string | undefined;
  },
  linked: LinkedAddress,
): (rowId: string | null, from: string | null) => void {
  const router = useRouter();
  const navigate = useNavigate();
  return (rowId, from) => {
    const openedHere = router.history.location.state.rowOpenedHere ?? false;
    const step = rowStep(from, rowId, openedHere);
    if (step === "back") {
      router.history.back();
      return;
    }
    void navigate({
      to: "/b/$baseId/t/$tableId/{-$viewId}",
      params,
      search: rowId === null ? linked : { row: rowId, ...linked },
      state: (now) => ({
        ...now,
        rowOpenedHere: step === "push" || openedHere,
      }),
      replace: step === "replace",
    });
  };
}
