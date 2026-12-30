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
 * A form that may hold files (`multipart/form-data`) is taken as it is
 * elsewhere, with no field read, so that its size refuses nothing: its bytes
 * are kept up to `most`, and none past it.
 */
export function keepSentBytes(scope: FastifyInstance, most: number): void {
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
  scope.addContentTypeParser(
    "multipart/form-data",
    (request, payload, done: Done) => {
      const parts: Buffer[] = [];
      let size = 0;
      payload.on("data", (part: Buffer) => {
        size += part.length;
        if (size <= most) parts.push(part);
        else parts.length = 0;
      });
      payload.on("end", () => {
        request.sentBytes = Buffer.concat(parts);
        done(null);
      });
      payload.on("error", done);
    },
  );
}
