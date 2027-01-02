import { useLingui } from "@lingui/react/macro";
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { unsentLetGo } from "../../lib/unsent-changes";
import { ConfirmDialog } from "./dialogs";
import { leaveGuards, leavesPage } from "./leave-guard-model";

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
 * the browser's back, by closing the tab, or by what changes who asks
 * (`leaveGuards`). A move between the page's own steps is not leaving it.
 * `release` lets the page go once what it held is saved, before the state
 * that says so is drawn.
 */
export function useLeaveGuard(dirty: boolean) {
  const { t } = useLingui();
  const released = useRef(false);
  const [asked, setAsked] = useState<{ answer: (leaves: boolean) => void }>();
  const holds = () => dirty && !released.current;
  const ask = () =>
    new Promise<boolean>((answer) => {
      setAsked({ answer });
    });
  useBlocker({
    shouldBlockFn: async ({ current, next }) =>
      holds() &&
      !leaveAgreed() &&
      leavesPage(current.pathname, next.pathname) &&
      !(await ask()),
    enableBeforeUnload: () => holds() && !unsentLetGo(),
  });
  const holdsNow = useEffectEvent(holds);
  const askNow = useEffectEvent(ask);
  useEffect(
    () => leaveGuards.add({ holds: () => holdsNow(), ask: () => askNow() }),
    [],
  );
  const answered = (leaves: boolean) => {
    setAsked(undefined);
    asked?.answer(leaves);
  };
  const guard = asked ? (
    <ConfirmDialog
      open
      danger
      onOpenChange={(open) => {
        if (!open) answered(false);
      }}
      title={t`Leave without saving?`}
      description={t`What you changed on this page is not saved, and is lost if you leave it.`}
      confirmLabel={t`Leave`}
      onConfirm={() => {
        agreeToLeave();
        answered(true);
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
