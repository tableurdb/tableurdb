/**
 * What an API token may call, by what a procedure is rather than by a list
 * of what it may not do: a procedure added later is covered without a word.
 */
import type { TokenScope } from "../auth/tokens.js";

/**
 * The one change a read-only token may ask for: an export of what it can
 * read, which runs as a job and is a read for everything but its name.
 */
const READ_ONLY_CALLS: ReadonlySet<string> = new Set(["jobs.startExport"]);

/**
 * Refused to every token: what brings the account into a base, an address
 * that goes on serving rows once the token is revoked, the list of the
 * account's tokens, which names the bases each one reaches, and a view's
 * print, made for a person at a screen (a token exports instead).
 */
const SESSION_ONLY: ReadonlySet<string> = new Set([
  "auth.tokens",
  "auth.pendingInvitations",
  "auth.answerInvitation",
  "auth.acceptInvitation",
  "catalog.createShare",
  "catalog.createBaseShare",
  "catalog.createDashboardShare",
  "catalog.createRowShare",
  "catalog.changeShare",
  "catalog.showFieldsOnShare",
  "catalog.renewCalendarFeed",
  "catalog.revokeCalendarFeed",
  "rows.print",
]);

/**
 * What takes rows away with what holds them: a field's values, a table, a
 * base, the trash, a restore point. A token kept from deleting rows deletes
 * none of these either. Each procedure that deletes is here, or is said by
 * the test to take no row with it.
 */
const DELETES_ROWS: ReadonlySet<string> = new Set([
  "catalog.deleteColumn",
  "catalog.deleteTable",
  "catalog.deleteBase",
  "catalog.deleteRestorePoint",
  "catalog.purgeTrash",
]);

/** What lists or changes the whole account, every base together. */
const WHOLE_ACCOUNT = /^(notifications|shortcuts)\./;

/** Why a token may not make this call, or null when it may. */
export function tokenRefusal(
  scope: TokenScope,
  type: "query" | "mutation" | "subscription",
  path: string,
): "access_denied" | "token_cannot_delete" | null {
  if (SESSION_ONLY.has(path)) return "access_denied";
  if (scope.baseIds && WHOLE_ACCOUNT.test(path)) return "access_denied";
  if (scope.readOnly && type !== "query" && !READ_ONLY_CALLS.has(path)) {
    return "access_denied";
  }
  return !scope.allowDelete && DELETES_ROWS.has(path)
    ? "token_cannot_delete"
    : null;
}
