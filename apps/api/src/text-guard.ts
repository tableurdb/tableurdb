import {
  type AppError,
  invalidInputAt,
  unwritableTextAt,
} from "@tableurdb/core";
import type { FastifyInstance } from "fastify";

/** A record of a batch, and its field, by the steps that lead to a value. */
const OF_A_RECORD = /(?:^|\.)records\.(\d+)(?:\.fields(?:\.(\w+))?)?(?:\.|$)/;

/**
 * The refusal of a text nothing can keep: where it stands in what was sent,
 * and, in a batch, which record and which field, as any value refused says.
 */
export function unwritableAt(path: readonly (string | number)[]): AppError {
  const refusal = invalidInputAt(path);
  const [, record, field] = OF_A_RECORD.exec(refusal.detail ?? "") ?? [];
  if (record !== undefined) refusal.record = Number(record);
  refusal.field = field;
  return refusal;
}

/**
 * Refuses a text nothing can keep, on every route that is not a procedure:
 * those ask where their input is read (`trpc/init.ts`). The status rides on
 * the error for the routes that answer failures in their own terms.
 */
export function registerTextGuard(app: FastifyInstance): void {
  app.addHook("preHandler", (request, _reply, done) => {
    const at = request.url.startsWith("/trpc/")
      ? undefined
      : (unwritableTextAt(request.query) ??
        unwritableTextAt(request.params) ??
        unwritableTextAt(request.body));
    done(at && Object.assign(unwritableAt(at), { statusCode: 400 }));
  });
}
