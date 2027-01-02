import { dialogOpen, onDialogsClosed } from "@tableurdb/ui";
import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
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
export function watched(query: string) {
  return {
    subscribe: (onChange: () => void): (() => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    matches: () => window.matchMedia(query).matches,
  };
}

/**
 * A width the page takes another shape at, where part of it is drawn anew. A
 * dialog goes with what opened it, and so would what is typed in it: under an
 * open one the page stays as it is, and takes its shape once it is closed.
 * `turn` is what is done around the drawing.
 */
export function pageShape(
  query: string,
  turn: (draw: () => void) => void = (draw) => draw(),
) {
  const width = watched(query);
  const drawn = new Set<() => void>();
  let narrow: boolean | undefined;
  let leave: () => void;
  const follow = () => {
    if (width.matches() === narrow || dialogOpen()) return;
    turn(() => {
      narrow = width.matches();
      for (const draw of [...drawn]) draw();
    });
  };
  return {
    subscribe: (onChange: () => void): (() => void) => {
      if (drawn.size === 0) {
        narrow = width.matches();
        const offWidth = width.subscribe(follow);
        // Once the page is drawn without the dialog, or with the next one.
        const offDialogs = onDialogsClosed(() => queueMicrotask(follow));
        leave = () => {
          offWidth();
          offDialogs();
          narrow = undefined;
        };
      }
      drawn.add(onChange);
      return () => {
        drawn.delete(onChange);
        if (drawn.size === 0) leave();
      };
    },
    matches: () => narrow ?? width.matches(),
  };
}

/**
 * A phone turned on its side is a wide screen. The field one is writing in is
 * left first, or it would go without having saved its words; still there once
 * the page is drawn, it has the keyboard again.
 */
export function keepingWords(draw: () => void): void {
  const field = endEdit(document);
  flushSync(draw);
  if (field?.isConnected) field.focus({ preventScroll: true });
}

const narrowScreen = pageShape(NARROW_SCREEN, keepingWords);
const foldedNavigation = pageShape(FOLDED_NAVIGATION);
const foldedTools = pageShape(FOLDED_TOOLS);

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
