/**
 * Whether a dialog is open over the page. What opened it takes it along when
 * it is drawn anew, and with it what is typed there: a page that changes its
 * shape waits for it to close.
 */
const open = new Set<symbol>();
const waiting = new Set<() => void>();

/** A dialog is open, until the function given is called. */
export function holdDialog(): () => void {
  const dialog = Symbol("dialog");
  open.add(dialog);
  return () => {
    if (open.delete(dialog) && open.size === 0)
      for (const closed of [...waiting]) closed();
  };
}

export const dialogOpen = (): boolean => open.size > 0;

/** Calls `closed` each time the last dialog open closes. */
export function onDialogsClosed(closed: () => void): () => void {
  waiting.add(closed);
  return () => {
    waiting.delete(closed);
  };
}
