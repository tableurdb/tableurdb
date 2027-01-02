import type { TRPCLink } from "@trpc/client";
import type { AnyRouter } from "@trpc/server";
import { observable } from "@trpc/server/observable";
import { refusedAs } from "./errors";

/**
 * Tells when a call is refused for want of a session: it ended since the page
 * read it, which the page would else hear of some seconds later. Whoever
 * asked says what it has to, and the page goes to the sign-in by one way.
 */
export function sessionOverLink<Router extends AnyRouter>(
  over: () => void,
): TRPCLink<Router> {
  return () =>
    ({ op, next }) =>
      observable((observer) =>
        next(op).subscribe({
          next: (value) => observer.next(value),
          error: (error) => {
            if (refusedAs(error, "unauthenticated")) over();
            observer.error(error);
          },
          complete: () => observer.complete(),
        }),
      );
}
