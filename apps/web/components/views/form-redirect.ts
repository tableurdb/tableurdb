import { isReplyAddress } from "@tableurdb/core";

/** Navigates away after a successful form submit, when an address is set. */
export function formRedirectAfterSubmit(url: string | undefined): boolean {
  if (url === undefined || !isReplyAddress(url)) return false;
  window.location.assign(url);
  return true;
}
