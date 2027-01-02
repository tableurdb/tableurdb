import { useLingui } from "@lingui/react/macro";
import { useBlocker } from "@tanstack/react-router";
import { useRef } from "react";
import { unsentLetGo } from "../../lib/unsent-changes";
import { ConfirmDialog } from "./dialogs";
import { leavesPage } from "./leave-guard-model";

/**
 * Whether the person just said they leave. A page may hold several forms,
 * each with its guard, asked one after another: one answer is theirs all.
 */
let agreed = false;

function agreeToLeave(): void {
  agreed = true;
  // The other guards are asked before any timer runs.
  setTimeout(() => {
    agreed = false;
  }, 0);
}

const leaveAgreed = () => agreed;

/**
 * Asks before a page that holds what was not saved is left: by a link, by
 * the browser's back, or by closing the tab. A move between the page's
 * own steps is not leaving it. `release` lets the page go once what it
 * held is saved, before the state that says so is drawn.
 */
export function useLeaveGuard(dirty: boolean) {
  const { t } = useLingui();
  const released = useRef(false);
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      dirty &&
      !released.current &&
      !leaveAgreed() &&
      leavesPage(current.pathname, next.pathname),
    enableBeforeUnload: () => dirty && !released.current && !unsentLetGo(),
    withResolver: true,
  });
  const guard =
    blocker.status === "blocked" ? (
      <ConfirmDialog
        open
        danger
        onOpenChange={(open) => {
          if (!open) blocker.reset();
        }}
        title={t`Leave without saving?`}
        description={t`What you changed on this page is not saved, and is lost if you leave it.`}
        confirmLabel={t`Leave`}
        onConfirm={() => {
          agreeToLeave();
          blocker.proceed();
        }}
      />
    ) : null;
  return {
    guard,
    release: () => {
      released.current = true;
    },
    hold: () => {
      released.current = false;
    },
  };
}
