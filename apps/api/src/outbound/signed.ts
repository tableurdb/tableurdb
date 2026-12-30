/**
 * How every call the instance signs says whose it is (ADR 0207): the three
 * headers of Standard Webhooks, an open convention whose check is already
 * written for most languages. The signature covers the call's id and the
 * time it left, so that one kept by someone else cannot be sent again later
 * as if it were new.
 */
import { createHmac, randomBytes } from "node:crypto";

/** A secret as the convention writes one: its bytes in base64, marked. */
const MARKED = /^whsec_([A-Za-z0-9+/]+={0,2})$/;

/** A signing secret made here: 32 random bytes, as the convention writes them. */
export function newSigningSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

/**
 * The key a secret stands for. One that is marked is its bytes; one an
 * administrator typed, or made before 0.29.0, is its own characters.
 */
export function signingKey(secret: string): Buffer {
  const marked = MARKED.exec(secret)?.[1];
  return marked === undefined
    ? Buffer.from(secret, "utf8")
    : Buffer.from(marked, "base64");
}

/**
 * The headers of one signed call. `id` names what is sent, the same at each
 * attempt, so that a receiver takes it once; the time is this attempt's. Each
 * former secret still kept signs it too, after the one that took its place: a
 * receiver takes the call when one of the signatures is its own.
 */
export function signedHeaders(call: {
  secret: string;
  former?: readonly string[];
  id: string;
  body: string;
  at?: Date;
}): Record<"webhook-id" | "webhook-timestamp" | "webhook-signature", string> {
  const at = String(Math.floor((call.at ?? new Date()).getTime() / 1000));
  const signatures = [call.secret, ...(call.former ?? [])].map((secret) => {
    const signature = createHmac("sha256", signingKey(secret))
      .update(`${call.id}.${at}.${call.body}`)
      .digest("base64");
    return `v1,${signature}`;
  });
  return {
    "webhook-id": call.id,
    "webhook-timestamp": at,
    "webhook-signature": signatures.join(" "),
  };
}
