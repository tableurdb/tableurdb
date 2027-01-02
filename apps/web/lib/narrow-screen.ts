import { useSyncExternalStore } from "react";
import { endEdit } from "./edit-ends-on-back";

/** Under this width a page holds one thing at a time: a phone. */
const NARROW_SCREEN = "(max-width: 767px)";

/**
 * Under this width the navigation folds away: a phone, a tablet held
 * upright, a narrow window. Beside it, a page of 768 pixels had 528 left,
 * where a month's days, a form's editor and a list's names were crushed:
 * a page is now never narrower than that, unless the window is.
 */
export const FOLDED_NAVIGATION = "(max-width: 1023px)";

/**
 * Under this width a table's bar folds the view's settings behind one
 * button: beside the navigation, the whole bar no longer holds on one
 * line, and a second one is taken from the rows.
 */
export const FOLDED_TOOLS = "(max-width: 1279px)";

/** A media query, to follow with `useSyncExternalStore`. */
export function watched(query: string, before?: () => void) {
  return {
    subscribe: (onChange: () => void): (() => void) => {
      const media = window.matchMedia(query);
      const changed = () => {
        before?.();
        onChange();
      };
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    matches: () => window.matchMedia(query).matches,
  };
}

// A phone turned on its side is a wide screen: what is drawn there is drawn
// anew, and the field one was writing in went without having saved its words.
const narrowScreen = watched(NARROW_SCREEN, () => endEdit(document));
const foldedNavigation = watched(FOLDED_NAVIGATION);
const foldedTools = watched(FOLDED_TOOLS);

/**
 * Where the navigation stands: beside the page on a wide screen; under
 * that, folded away, or open over the page.
 */
export type NavigationMode = "docked" | "closed" | "open";

/**
 * The navigation is open only on the page it was opened on, so going to
 * another page closes it, and a wide screen never has it open or closed.
 */
export function navigationMode(
  folded: boolean,
  openedOn: string | null,
  page: string,
): NavigationMode {
  if (!folded) return "docked";
  return openedOn === page ? "open" : "closed";
}

/** Whether the window is narrow now; follows the window as it changes. */
export function useNarrowScreen(): boolean {
  return useSyncExternalStore(
    narrowScreen.subscribe,
    narrowScreen.matches,
    () => false,
  );
}

/** Whether the navigation folds away now; follows the window. */
export function useFoldedNavigation(): boolean {
  return useSyncExternalStore(
    foldedNavigation.subscribe,
    foldedNavigation.matches,
    () => false,
  );
}

/** Whether a table's bar folds the view's settings, now. */
export function useFoldedTools(): boolean {
  return useSyncExternalStore(
    foldedTools.subscribe,
    foldedTools.matches,
    () => false,
  );
}
