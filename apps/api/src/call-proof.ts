/**
 * Whether a call to an automation's address proves who sends it (ADR 0288):
 * read over the bytes it sent, before any of them is acted on, and compared
 * in the same time whatever it holds.
 */
import { createHmac, hash, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { CallProof } from "@tableurdb/core";
import { signingKey } from "./outbound/signed.js";

/** How far from now a signed call may say it left, either way: past it, it is an old one sent again. */
const TOLERANCE_S = 5 * 60;

/** A call as it was sent. */
export type SentCall = { headers: IncomingHttpHeaders; bytes: Buffer };

function sameBytes(given: Buffer, expected: Buffer): boolean {
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** A header as sent, or nothing when it is not there. */
function headerOf({ headers }: SentCall, name: string): string | undefined {
  const value = headers[name.toLowerCase()];
  return typeof value === "string" ? value : undefined;
}

/** A digest as a header writes it: in hexadecimal or in base64, its algorithm before it or not. */
function digestGiven(value: string): Buffer {
  const digest = value.trim().replace(/^sha256=/i, "");
  return /^[0-9a-f]{64}$/i.test(digest)
    ? Buffer.from(digest, "hex")
    : Buffer.from(digest, "base64");
}

function signedNow(call: SentCall, secret: string, now: Date): boolean {
  // Many services still name the same three as they did before the standard.
  const said = (name: string) =>
    headerOf(call, `webhook-${name}`) ?? headerOf(call, `svix-${name}`);
  const [id, at, signatures] = [
    said("id"),
    said("timestamp"),
    said("signature"),
  ];
  if (!id || !at || !signatures || !/^\d{1,12}$/.test(at)) return false;
  if (Math.abs(now.getTime() / 1000 - Number(at)) > TOLERANCE_S) return false;
  const expected = createHmac("sha256", signingKey(secret))
    .update(`${id}.${at}.`)
    .update(call.bytes)
    .digest();
  // Several while a secret is replaced: one of them is enough.
  return signatures
    .split(" ")
    .filter((one) => one.startsWith("v1,"))
    .some((one) => sameBytes(Buffer.from(one.slice(3), "base64"), expected));
}

/** Whether a call gives the proof that is asked, with the secret both sides hold. */
export function provesSender(
  proof: CallProof,
  secret: string,
  call: SentCall,
  now = new Date(),
): boolean {
  if (proof.type === "signed") return signedNow(call, secret, now);
  const given = headerOf(call, proof.header);
  if (given === undefined) return false;
  if (proof.type === "body_signed") {
    const expected = createHmac("sha256", secret).update(call.bytes).digest();
    return sameBytes(digestGiven(given), expected);
  }
  // Their digests: the same length, whatever was given. A header is read a
  // byte a character: its bytes are those of the secret, typed in UTF-8.
  const digest = (value: Buffer) => hash("sha256", value, "buffer");
  return sameBytes(
    digest(Buffer.from(given, "latin1")),
    digest(Buffer.from(secret, "utf8")),
  );
}
