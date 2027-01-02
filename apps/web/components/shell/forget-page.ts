import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { forgetFolds } from "../../lib/kept-folds";
import { forgetPlaces } from "../../lib/kept-places";
import { forgetNames } from "../../lib/people";
import { forgetSearches } from "../../lib/remembered-search";
import { letUnsentGo } from "../../lib/unsent-changes";
import { copyBuffer } from "../grid/copy-buffer";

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
export function openForNext(queryClient: QueryClient): void {
  forgetPage(queryClient);
  try {
    window.sessionStorage.clear();
  } catch {
    // A store the browser refuses holds nothing.
  }
  letUnsentGo();
  window.location.reload();
}
