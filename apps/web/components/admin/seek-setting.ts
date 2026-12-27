import { useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";

/** A page that has not drawn the setting by then does not have it. */
const GIVE_UP_MS = 10_000;

let stopSeeking = () => {};

function land(id: string): boolean {
  const target = document.getElementById(id);
  if (!target) return false;
  // A section takes no focus of its own: it is given one to land on.
  if (target.tabIndex < 0) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "center" });
  return true;
}

/**
 * Brings a setting under the reader's eyes and keyboard, at once or when
 * its page has read what it shows. One the page does not hold (the choices
 * of a single sign-on that is not set up) leaves the page at its top.
 */
export function seekSetting(id: string): void {
  stopSeeking();
  if (land(id)) return;
  const watch = new MutationObserver(() => {
    if (land(id)) stopSeeking();
  });
  const late = setTimeout(() => stopSeeking(), GIVE_UP_MS);
  stopSeeking = () => {
    watch.disconnect();
    clearTimeout(late);
    stopSeeking = () => {};
  };
  watch.observe(document.body, { childList: true, subtree: true });
}

/** An address that names a setting (`/admin/security#policy-…`) lands on it. */
export function useSoughtSetting(): void {
  const { hash, pathname } = useRouterState({
    select: ({ location }) => location,
  });
  useEffect(() => {
    if (!hash) return;
    seekSetting(hash);
    return () => stopSeeking();
  }, [hash, pathname]);
}
