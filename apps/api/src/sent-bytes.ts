/**
 * A request's body as it was sent, beside what it says: a signature is made
 * over its bytes, and a body read then written again is another one.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { formFields } from "./http.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Its body's bytes, on a route that keeps them (`keepSentBytes`). */
    sentBytes?: Buffer;
  }
}

/**
 * Has the routes of `scope` keep the bytes of each body, read otherwise as
 * the application reads any: JSON with the same protections, a form, a text.
 */
export function keepSentBytes(scope: FastifyInstance): void {
  const json = scope.getDefaultJsonParser("error", "error");
  type Done = (error: Error | null, body?: unknown) => void;
  const reads: Record<
    string,
    (request: FastifyRequest, body: string, done: Done) => void
  > = {
    "application/json": (request, body, done) => void json(request, body, done),
    "application/x-www-form-urlencoded": (_request, body, done) => {
      done(null, formFields(body));
    },
    "text/plain": (_request, body, done) => {
      done(null, body);
    },
  };
  scope.removeAllContentTypeParsers();
  for (const [type, parse] of Object.entries(reads)) {
    scope.addContentTypeParser(
      type,
      { parseAs: "buffer" },
      (request, sent, done) => {
        request.sentBytes = Buffer.from(sent);
        parse(request, request.sentBytes.toString("utf8"), done);
      },
    );
  }
}
