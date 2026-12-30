import { expect } from "vitest";
import { signedHeaders } from "./signed.js";

/**
 * A call as its receiver checks it (ADR 0207): signed with the secret over
 * its id, the time it left and its body, within the minute. With each of the
 * `former` ones too, in that order, and with no other.
 */
export function expectSigned(
  call: { headers: Readonly<Record<string, unknown>>; body: string },
  secret: string,
  ...former: string[]
): void {
  const id = String(call.headers["webhook-id"]);
  const seconds = Number(call.headers["webhook-timestamp"]);
  expect(Math.abs(Date.now() / 1000 - seconds)).toBeLessThan(60);
  const at = new Date(seconds * 1000);
  expect(call.headers).toMatchObject(
    signedHeaders({ secret, former, id, body: call.body, at }),
  );
}
