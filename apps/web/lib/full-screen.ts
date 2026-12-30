import { useEffect, useSyncExternalStore } from "react";

/**
 * The whole page takes the screen, not a part of it: menus, dialogs and what
 * is said in passing are drawn beside the page's content, and a part alone
 * on the screen would hide them.
 */
function subscribe(changed: () => void): () => void {
  document.addEventListener("fullscreenchange", changed);
  return () => document.removeEventListener("fullscreenchange", changed);
}

/** Whether a page has the screen: nowhere does it where a phone knows of no such thing. */
export function hasScreen(
  page: Partial<Pick<Document, "fullscreenElement">>,
): boolean {
  return Boolean(page.fullscreenElement);
}

/** Whether the page has the whole screen, because it asked for it. */
export function useFullScreen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => hasScreen(document),
    () => false,
  );
}

/** What gives a page the screen and takes it back; null where none may. */
export function useScreenSwitch(): (() => void) | null {
  useEffect(
    () => () => {
      // The page after it was not asked for on the whole screen.
      if (document.fullscreenElement) void document.exitFullscreen();
    },
    [],
  );
  // A phone gives the screen to a film alone, and a site to no frame.
  if (!document.fullscreenEnabled) return null;
  return () => {
    // Refused, the page stays as it is: the browser says why, if it does.
    const turned = document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen();
    turned.catch(() => undefined);
  };
}
