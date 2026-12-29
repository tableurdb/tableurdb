/**
 * A proof a signed-in person gives again (ADR 0162): to sign a row or a
 * step, before a change in Administration, before a second factor or the
 * password changes, to delete one's own account. Each is a guess to
 * whoever holds the session without being its person, so each is held as
 * a sign-in is, by this one rule: guesses at one account take turns, a
 * locked account's is not compared, and a wrong one counts toward the
 * lock and is on the sign-in trail. A right one clears nothing: only a
 * sign-in does, which proves every factor the account has.
 */
import { AppError, type ProofPurpose } from "@tableurdb/core";
import { actingUserId } from "../data/acting-context.js";
import { readGateSettings } from "../settings.js";
import type { Context } from "../trpc/context.js";
import { verifyPassword } from "./argon2.js";
import { recordAuthEvent } from "./auth-events.js";
import { inTurn } from "./guess-turns.js";
import { alertLock } from "./lock-alerts.js";
import { countFailure, lockOf } from "./lockout.js";
import { sendSecurityNotice } from "./security-mail.js";
import { sessionStartedAt } from "./own-account-proof.js";
import { SESSION_COOKIE } from "./session.js";
import { proveSignature } from "./signature-proof.js";
import { logFault } from "../http.js";

/** What a person gives: a password, a code, or both. */
export type GivenProof = {
  password?: string | undefined;
  factorCode?: string | undefined;
};

/** Whether a proof was given: one left out guesses nothing. */
export function hasProof(given: GivenProof): boolean {
  return given.password !== undefined || given.factorCode !== undefined;
}

/**
 * What comparing a proof found: `missing` when it was left out (nothing
 * was guessed), `wrong` when one was given and is not the account's,
 * `stale` when the sign-in is too old to stand for one.
 */
export type ProofFound = "ok" | "missing" | "wrong" | "stale";

/**
 * A wrong password or code for a known account: one more toward its lock
 * (ADR 0043). The lock that this one sets is mailed to the person.
 */
export async function failedAttempt(
  ctx: Context,
  userId: string,
): Promise<void> {
  const policy = await readGateSettings(ctx.db);
  if (!(await countFailure(ctx.db, userId, policy, ctx.req.ip))) return;
  const lock = await lockOf(ctx.db, userId, policy);
  const until = lock.locked ? lock.until : null;
  const failures = policy.lockoutThreshold;
  await sendSecurityNotice(
    { db: ctx.db, env: ctx.env, log: ctx.req.log },
    userId,
    { kind: "locked", failures, until },
  );
  // Administrators hear of it too (ADR 0044), unless turned off.
  await alertLock(
    { db: ctx.db, bus: ctx.bus, env: ctx.env, log: ctx.req.log },
    { userId, failures, until },
  ).catch((error: unknown) => {
    logFault(ctx.req, error, "lock alert failed");
  });
}

/**
 * Compares a proof as the rule above says, and says what it found. A
 * sign-in's second step already holds its account's turn: it does not
 * call this.
 */
export function compareProof(
  ctx: Context,
  userId: string,
  purpose: ProofPurpose,
  given: GivenProof,
  compare: () => Promise<ProofFound>,
): Promise<ProofFound> {
  return inTurn(`account:${userId}`, async () => {
    const policy = await readGateSettings(ctx.db);
    if ((await lockOf(ctx.db, userId, policy)).locked) {
      throw new AppError("account_locked");
    }
    const found = await compare();
    if (found === "wrong") {
      ctx.req.log.warn("proof refused");
      await recordAuthEvent(ctx.db, {
        action: "proof_failed",
        userId,
        method: factorOf(given),
        detail: purpose,
        ip: ctx.req.ip,
      });
      await failedAttempt(ctx, userId);
    }
    return found;
  });
}

/** Which of the two was refused, when one alone was given. */
function factorOf(given: GivenProof): "password" | "totp" | null {
  if (given.factorCode === undefined) return "password";
  return given.password === undefined ? "totp" : null;
}

/**
 * Whoever signs proves it is them, as `proveSignature` says (ADR 0171). A
 * wrong or missing proof is `invalid_credentials`, a sign-in too old to
 * stand for one `fresh_sign_in_required`. A signature is its signer's own
 * proof: a token signs nothing, nor does an administrator acting as
 * someone, whose session is theirs (ADR 0091).
 */
export async function proveSigner(
  ctx: Context,
  userId: string,
  signature: "password" | "step_up",
  given: GivenProof,
): Promise<void> {
  if (ctx.tokenScope) throw new AppError("signature_in_app");
  if (actingUserId()) throw new AppError("acting_signs_nothing");
  const startedAt = await sessionStartedAt(
    ctx.db,
    ctx.req.cookies[SESSION_COOKIE],
  );
  const found = await compareProof(ctx, userId, "signature", given, () =>
    proveSignature(ctx.db, ctx.env.AUTH_ENCRYPTION_KEY, {
      userId,
      signature,
      startedAt,
      proof: given,
    }),
  );
  if (found === "stale") throw new AppError("fresh_sign_in_required");
  if (found !== "ok") throw new AppError("invalid_credentials");
}

/** The account's own password; an account that has none leaves it out. */
export async function ownPassword(
  ctx: Context,
  userId: string,
  password: string | undefined,
): Promise<ProofFound> {
  if (!password) return "missing";
  const stored = await ctx.db
    .selectFrom("passwordHashes")
    .select("hash")
    .where("userId", "=", userId)
    .executeTakeFirst();
  if (!stored) return "missing";
  return (await verifyPassword(stored.hash, password)) ? "ok" : "wrong";
}
