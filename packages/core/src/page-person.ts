/**
 * Says of a page's call whose page it is: whose rights it was drawn with.
 * Somebody else may have signed in since, from another tab of the browser:
 * their session then answers nothing to this page and signs nothing it sends.
 * The refusal carries the same header, and the page is loaded anew for them.
 */
export const PAGE_PERSON_HEADER = "x-tableurdb-page-person";

/** Whose rights a session has: the person it acts as, or its own account. */
export function personOfSession(session: {
  id: string;
  actingAs?: { id: string } | null;
}): string {
  return session.actingAs?.id ?? session.id;
}
