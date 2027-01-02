/**
 * Says of a page's call whose page it is: whose rights it was drawn with.
 * Somebody else may have signed in since, from another tab of the browser:
 * their session then answers nothing to this page and signs nothing it sends.
 * The refusal says under the same header whose session it met, and the page is
 * loaded anew for them.
 */
export const PAGE_PERSON_HEADER = "x-tableurdb-page-person";

/** Whose rights a session has: its account's, or the person's it acts as. */
export function personOfSession(session: {
  id: string;
  actingAs?: { id: string } | null;
}): string {
  return session.actingAs ? `${session.id}/${session.actingAs.id}` : session.id;
}

/**
 * Whether two sessions are of one account, which started or stopped acting as
 * someone between them: the same person is at the screen.
 */
export function sameAccount(person: string, other: string): boolean {
  return person.split("/")[0] === other.split("/")[0];
}
