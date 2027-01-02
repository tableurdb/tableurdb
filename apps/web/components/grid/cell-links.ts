/**
 * How long a link opened from its cell waits for a second click, in ms: two
 * edit the cell, and open nothing. What a system waits itself, as it comes.
 */
export const SECOND_CLICK_MS = 500;

/**
 * Whether a click is a pointer's, rather than a key's or a screen reader's:
 * that one counts no press. Firefox counts one, and names no pointer.
 */
export function byPointer(click: {
  detail: number;
  pointerType?: string;
}): boolean {
  return click.detail > 0 && click.pointerType !== "";
}

/**
 * What a click on the link a cell shows does. The first one chooses the
 * cell, as anywhere else on it; the next opens the link, unless it is the
 * first of two. With Ctrl or Cmd, from the keyboard or by a screen reader,
 * the link opens at once.
 */
export function linkClick(click: {
  /** Whether the cell was the one chosen before this press. */
  chosen: boolean;
  /** Its rank among clicks in a row. */
  count: number;
  /** Whether a pointer made it (`byPointer`). */
  pointed: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}): "opens" | "waits" | "chooses" {
  if (!click.pointed || click.ctrlKey || click.metaKey) return "opens";
  return click.chosen && click.count === 1 ? "waits" : "chooses";
}
