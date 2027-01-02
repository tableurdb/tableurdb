import { AppError, PAGE_PERSON_HEADER } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { FastifyInstance } from "fastify";
import { sessionCalling } from "./auth/access.js";
import { metByAnother, SESSION_COOKIE } from "./auth/session.js";
import { runActing } from "./data/acting-context.js";

/**
 * On the REST API, attachments and transfers, a session acting as someone
 * reads by that person's rules and names them on what it writes (ADR 0091),
 * and one that is not whose page it was drawn for answers it nothing.
 * The app's procedures ask for themselves: each is one call of a batch.
 */
export function registerActingRequests(
  app: FastifyInstance,
  db: Database,
): void {
  app.addHook("preHandler", (request, reply, done) => {
    if (!request.url.startsWith("/api/")) {
      done();
      return;
    }
    sessionCalling(
      db,
      request.headers.authorization,
      request.cookies[SESSION_COOKIE],
    ).then(
      (user) => {
        const met = user && metByAnother(request.headers, user);
        if (met) {
          reply.header(PAGE_PERSON_HEADER, met);
          done(new AppError("unauthenticated"));
          return;
        }
        const acting = user?.actingAs
          ? { actorId: user.id, personId: user.actingAs.id }
          : null;
        runActing(acting, () => {
          done();
        });
      },
      (error: unknown) => {
        done(error instanceof Error ? error : new Error("session lookup"));
      },
    );
  });
}
