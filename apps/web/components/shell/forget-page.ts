import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { forgetFolds } from "../../lib/kept-folds";
import { forgetPlaces } from "../../lib/kept-places";
import type { Anew } from "../../lib/page-person";
import { forgetNames } from "../../lib/people";
import { forgetSearches } from "../../lib/remembered-search";
import { hasUnsentChanges, letUnsentGo } from "../../lib/unsent-changes";
import { unsentWords } from "../../lib/unsent-words";
import { copyBuffer } from "../grid/copy-buffer";
import { leaveGuards } from "./leave-guard-model";

/**
 * What the page holds of who was signed in, gone with their session: what
 * it read, what they copied, the rows they were on, what they folded, what
 * they filtered Administration by, and the notices still on the screen, which
 * may quote what they typed. The next at this screen may be someone else.
 */
export function forgetPage(queryClient: QueryClient): void {
  queryClient.clear();
  forgetDoings();
}

/** All of it but what the page read. */
export function forgetDoings(): void {
  copyBuffer.clear();
  forgetPlaces();
  forgetFolds();
  forgetNames();
  forgetSearches();
  toast.dismiss();
}

/**
 * Loads the page anew for somebody else, signed in from another tab. What the
 * person before typed here and had not sent goes with the rest, an answer
 * begun on a form included: it was theirs, and would be signed by the next.
 */
export function openForNext(queryClient: QueryClient): true {
  forgetPage(queryClient);
  try {
    window.sessionStorage.clear();
  } catch {
    // A store the browser refuses holds nothing.
  }
  letUnsentGo();
  window.location.reload();
  return true;
}

/**
 * Loads the page anew for its own account, which began to act as someone from
 * another tab, or whose time as them is over. The same person is at the
 * screen: what they typed stays there to be copied until they say so, a change
 * just refused included, since nothing of this page can be saved any more.
 * Unless it was asked about already. Answers whether the page goes.
 */
export function openForOneself({
  asked,
  lost,
}: Pick<Anew, "asked" | "lost">): boolean {
  const reload = () => {
    letUnsentGo();
    window.location.reload();
  };
  const holds =
    lost ||
    leaveGuards.holds() ||
    hasUnsentChanges() ||
    unsentWords.holdsComments();
  if (asked || !holds) {
    reload();
    return true;
  }
  toast.warning(i18n._(msg`Nothing more can be saved on this page.`), {
    id: "nothing-more-saved",
    duration: Number.POSITIVE_INFINITY,
    description: i18n._(
      msg`You started or stopped acting as someone. Copy what you typed here, then reload the page.`,
    ),
    action: { label: i18n._(msg`Reload the page`), onClick: reload },
  });
  return false;
}
