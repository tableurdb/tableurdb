/**
 * Six-digit codes mailed to an account as its second factor (ADR 0085), or
 * to the address it moves to (ADR 0270).
 * A code is kept as an HMAC under the instance's key, one at a time for
 * an account and a purpose, ten minutes, five guesses. A mailbox is sent
 * one code a minute and five an hour at most.
 */
import { randomInt, timingSafeEqual } from "node:crypto";
import { AppError, ceilingOf } from "@tableurdb/core";
import type { Database, EmailOtpPurpose } from "@tableurdb/db";
import { sign, signatures, type KeyRing } from "./key-ring.js";

export const EMAIL_OTP_TTL_MS = ceilingOf("protocol.email_code_ms");
export const EMAIL_OTP_ATTEMPT_LIMIT = ceilingOf("auth.email_code_attempts");
/** A code a minute at most, and five an hour, for an account and a purpose. */
export const EMAIL_OTP_SEND_GAP_MS = ceilingOf("protocol.email_code_gap_ms");
export const EMAIL_OTP_SEND_HOUR_LIMIT = ceilingOf("auth.email_codes_per_hour");
const HOUR_MS = 60 * 60_000;

/** What a code is for: a second factor, or the address the account moves to. */
export type AskedCode = "enroll" | "login" | { newAddress: string };

export function generateEmailOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashEmailOtp(code: string, key: KeyRing): string {
  return sign(key, "email-otp", code.trim()).toString("hex");
}

/** A code under the current key and under the earlier ones still read. */
function matches(stored: string, code: string, key: KeyRing): boolean {
  const kept = Buffer.from(stored, "hex");
  let found = false;
  for (const candidate of signatures(key, "email-otp", code.trim())) {
    if (kept.length === candidate.length && timingSafeEqual(kept, candidate)) {
      found = true;
    }
  }
  return found;
}

/** Whether the account has confirmed its address as a second factor. */
export async function hasEmailFactor(
  db: Database,
  userId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom("emailFactors")
    .select("userId")
    .where("userId", "=", userId)
    .executeTakeFirst();
  return row !== undefined;
}

/** Why no code may leave now for this purpose; null when one may. */
async function sendRefused(
  db: Database,
  userId: string,
  purpose: EmailOtpPurpose,
  now: Date,
): Promise<"email_otp_hour_limit" | "email_otp_rate_limited" | null> {
  const sent = await db
    .selectFrom("emailOtpCodes")
    .select(["sendCount", "windowStart", "sentAt"])
    .where("userId", "=", userId)
    .where("purpose", "=", purpose)
    .executeTakeFirst();
  if (!sent) return null;
  const ago = (at: Date) => now.getTime() - at.getTime();
  // Told apart: past the hour's last code, the minute's wait is for nothing.
  if (
    ago(sent.windowStart) < HOUR_MS &&
    sent.sendCount >= EMAIL_OTP_SEND_HOUR_LIMIT
  ) {
    return "email_otp_hour_limit";
  }
  return ago(sent.sentAt) < EMAIL_OTP_SEND_GAP_MS
    ? "email_otp_rate_limited"
    : null;
}

/**
 * Refuses a code that would not leave, before the proof it asks is taken:
 * an authenticator's code proves once, and a backup code is gone.
 */
export async function assertCodeMayLeave(
  db: Database,
  userId: string,
  purpose: EmailOtpPurpose,
  now: Date = new Date(),
): Promise<void> {
  const refusal = await sendRefused(db, userId, purpose, now);
  if (refusal) throw new AppError(refusal);
}

/** What a code asked for is kept as. */
export const purposeOf = (asked: AskedCode): EmailOtpPurpose =>
  typeof asked === "string" ? asked : "address";

/**
 * Makes a new code for this purpose, in place of the one before, and
 * gives its guesses back. Refused with `email_otp_rate_limited` when a
 * code was sent in the last minute, or five in the last hour. One
 * statement decides: two requests at once send one code.
 */
export async function issueEmailOtp(
  db: Database,
  userId: string,
  asked: AskedCode,
  key: KeyRing,
  now: Date = new Date(),
): Promise<{ code: string; expiresAt: Date }> {
  const purpose = purposeOf(asked);
  const newAddress = typeof asked === "string" ? null : asked.newAddress;
  const code = generateEmailOtp();
  const expiresAt = new Date(now.getTime() + EMAIL_OTP_TTL_MS);
  const codeHash = hashEmailOtp(code, key);
  const hourAgo = new Date(now.getTime() - HOUR_MS);
  const minuteAgo = new Date(now.getTime() - EMAIL_OTP_SEND_GAP_MS);
  const written = await db
    .insertInto("emailOtpCodes")
    .values({
      userId,
      purpose,
      newAddress,
      codeHash,
      expiresAt,
      attempts: 0,
      sendCount: 1,
      windowStart: now,
      sentAt: now,
    })
    .onConflict((conflict) =>
      conflict
        .columns(["userId", "purpose"])
        .doUpdateSet((eb) => ({
          newAddress,
          codeHash,
          expiresAt,
          attempts: 0,
          sentAt: now,
          // The hour starts again once the one before is over.
          sendCount: eb
            .case()
            .when("emailOtpCodes.windowStart", "<=", hourAgo)
            .then(1)
            .else(eb("emailOtpCodes.sendCount", "+", 1))
            .end(),
          windowStart: eb
            .case()
            .when("emailOtpCodes.windowStart", "<=", hourAgo)
            .then(now)
            .else(eb.ref("emailOtpCodes.windowStart"))
            .end(),
        }))
        .where("emailOtpCodes.sentAt", "<=", minuteAgo)
        .where((eb) =>
          eb.or([
            eb("emailOtpCodes.windowStart", "<=", hourAgo),
            eb("emailOtpCodes.sendCount", "<", EMAIL_OTP_SEND_HOUR_LIMIT),
          ]),
        ),
    )
    .returning("userId")
    .executeTakeFirst();
  if (!written) {
    throw new AppError(
      (await sendRefused(db, userId, purpose, now)) ?? "email_otp_rate_limited",
    );
  }
  return { code, expiresAt };
}

/**
 * Counts a guess and answers the code's hash when it is the right one. The
 * guess is counted before it is compared, in one statement, so guesses sent
 * together are each counted: the fifth wrong one leaves a code that takes no
 * more.
 */
async function guess(
  db: Database,
  userId: string,
  purpose: EmailOtpPurpose,
  code: string,
  key: KeyRing,
  now: Date,
): Promise<string | null> {
  const guessed = await db
    .updateTable("emailOtpCodes")
    .set((eb) => ({ attempts: eb("attempts", "+", 1) }))
    .where("userId", "=", userId)
    .where("purpose", "=", purpose)
    .where("expiresAt", ">", now)
    .where("attempts", "<", EMAIL_OTP_ATTEMPT_LIMIT)
    .returning("codeHash")
    .executeTakeFirst();
  return guessed && matches(guessed.codeHash, code, key)
    ? guessed.codeHash
    : null;
}

/**
 * Takes the code of a second factor, once: whether it was the right one. It
 * is deleted as it is taken, and of two requests that give it together one
 * is told so.
 */
export async function consumeEmailOtp(
  db: Database,
  userId: string,
  purpose: "enroll" | "login",
  code: string,
  key: KeyRing,
  now: Date = new Date(),
): Promise<boolean> {
  const codeHash = await guess(db, userId, purpose, code, key, now);
  if (codeHash === null) return false;
  const taken = await db
    .deleteFrom("emailOtpCodes")
    .where("userId", "=", userId)
    .where("purpose", "=", purpose)
    .where("codeHash", "=", codeHash)
    .returning("userId")
    .executeTakeFirst();
  return taken !== undefined;
}

/**
 * Takes the code mailed to the address the account moves to, once, and
 * answers that address: the one the code was sent to, never one said again.
 * What was sent stays counted, unlike a factor's: a code given back from
 * one's own mailbox would let five more leave for someone else's.
 */
export async function takeNewAddress(
  db: Database,
  userId: string,
  code: string,
  key: KeyRing,
  now: Date = new Date(),
): Promise<string | null> {
  const codeHash = await guess(db, userId, "address", code, key, now);
  if (codeHash === null) return null;
  const taken = await db
    .updateTable("emailOtpCodes")
    .set({ codeHash: "", expiresAt: now })
    .where("userId", "=", userId)
    .where("purpose", "=", "address")
    .where("codeHash", "=", codeHash)
    .returning("newAddress")
    .executeTakeFirst();
  return taken?.newAddress ?? null;
}

/**
 * Ends the codes sent and not used yet: the mailbox they went to is no
 * longer the account's. Their count stays, which bounds what is sent.
 */
export async function endEmailCodes(
  db: Database,
  userId: string,
): Promise<void> {
  await db
    .updateTable("emailOtpCodes")
    .set({ expiresAt: new Date() })
    .where("userId", "=", userId)
    .execute();
}

export async function confirmEmailFactor(
  db: Database,
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  await db
    .insertInto("emailFactors")
    .values({ userId, confirmedAt: now })
    .onConflict((conflict) =>
      conflict.column("userId").doUpdateSet({ confirmedAt: now }),
    )
    .execute();
}

export async function clearEmailFactor(
  db: Database,
  userId: string,
): Promise<void> {
  await db.deleteFrom("emailFactors").where("userId", "=", userId).execute();
  await db
    .deleteFrom("emailOtpCodes")
    .where("userId", "=", userId)
    .where("purpose", "in", ["enroll", "login"])
    .execute();
}

/**
 * Deletes the codes that take no guess any more, once their hour is over:
 * until then the row counts what was sent. One may hold the address of
 * someone who has no account here. Returns how many went.
 */
export async function purgeEmailCodes(
  db: Database,
  now: Date = new Date(),
): Promise<number> {
  const gone = await db
    .deleteFrom("emailOtpCodes")
    .where("expiresAt", "<", now)
    .where("windowStart", "<=", new Date(now.getTime() - HOUR_MS))
    .returning("userId")
    .execute();
  return gone.length;
}
