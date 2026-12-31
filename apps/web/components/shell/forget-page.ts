import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { forgetFolds } from "../../lib/kept-folds";
import { forgetPlaces } from "../../lib/kept-places";
import { forgetNames } from "../../lib/people";
import { forgetSearches } from "../../lib/remembered-search";
import { copyBuffer } from "../grid/copy-buffer";

/**
 * What the page holds of who was signed in, gone with their session: what
 * it read, what they copied, the rows they were on, what they folded, what
 * they filtered Administration by, and the notices still on the screen, which
 * may quote what they typed. The next at this screen may be someone else.
 */
export function forgetPage(queryClient: QueryClient): void {
  queryClient.clear();
  copyBuffer.clear();
  forgetPlaces();
  forgetFolds();
  forgetNames();
  forgetSearches();
  toast.dismiss();
}
