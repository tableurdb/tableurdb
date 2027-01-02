import type { RouterHistory } from "@tanstack/react-router";

/** What a person writes in: the edit is saved as the keyboard leaves it. */
export const WRITTEN_IN =
  "input:focus, textarea:focus, [contenteditable]:focus";

/** Ends the edit under way, as a click elsewhere does; gives its field. */
export function endEdit(
  page: Pick<Document, "querySelector">,
): HTMLElement | null {
  const field = page.querySelector<HTMLElement>(WRITTEN_IN);
  field?.blur();
  return field;
}

/**
 * Has the browser's Back and Forward end the edit under way, as a click
 * elsewhere does. They take the keyboard from nothing: the page is drawn
 * again without the field, which never knew it had to save its words.
 *
 * Called before the page is first drawn, it hears of the new address before
 * the router does, while the field is still there. A listener of the
 * window's own `popstate` would not: Chromium calls those in the order they
 * were added, whatever their phase, and the router's history comes first.
 */
export function endEditsOnBack(
  history: Pick<RouterHistory, "subscribe">,
  page: Pick<Document, "querySelector">,
): void {
  history.subscribe(({ action }) => {
    if (action.type === "PUSH" || action.type === "REPLACE") return;
    endEdit(page);
  });
}
