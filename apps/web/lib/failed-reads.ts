import type { QueryClient, UseQueryResult } from "@tanstack/react-query";
import { refusedAs, unreached } from "./errors";

/**
 * Asks again every read on screen that failed. A database or a network
 * that went away fails a page's reads all at once, and parts of the page
 * drawn by components of their own each hold one: trying again brings the
 * page back whole, not only the read that drew the message. A read no
 * screen shows is left until one does. `which` keeps to the failures it
 * accepts.
 */
export function retryFailedReads(
  queryClient: QueryClient,
  which: (error: unknown) => boolean = () => true,
): Promise<void> {
  return queryClient.refetchQueries({
    type: "active",
    predicate: (query) =>
      query.state.status === "error" && which(query.state.error),
  });
}

/**
 * Whether a read leaves nothing to show but its failure: it never
 * answered, or it failed for a reason of its own, and what it had may be
 * there no longer, or no longer this reader's. Read again in vain while
 * the server is away or in maintenance, it keeps what it had: the line
 * above the page says so already. `kept` says which failures leave it,
 * where the page tells of others by itself. So does the end of the session:
 * the page is leaving for the sign-in, with what is being written in it.
 */
export function unreadable<Read extends UseQueryResult<unknown, unknown>>(
  read: Read,
  kept: (error: unknown) => boolean = serverAway,
): read is Extract<Read, { isLoadingError: true }> {
  if (!read.isError) return false;
  if (read.data === undefined) return true;
  return !kept(read.error) && !refusedAs(read.error, "unauthenticated");
}

/** Whether a read failed for want of a server, not for a reason of its own. */
export function serverAway(error: unknown): boolean {
  return unreached(error) || refusedAs(error, "instance_maintenance");
}

/**
 * Whether it failed for a reason that says nothing of what was asked, and
 * passes: no server, no database behind it or one that is busy, or too many
 * reads this minute.
 */
export function answersLater(error: unknown): boolean {
  return (
    serverAway(error) ||
    refusedAs(error, "database_unreachable", "database_busy", "rate_limited")
  );
}
