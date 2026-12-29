import { ceilingOf } from "@tableurdb/core";
import { z } from "zod";
import type { KeyRing } from "./key-ring.js";
import type { Database } from "@tableurdb/db";
import { factorMethods } from "./access.js";
import { verifyPassword } from "./argon2.js";
import { consumeBackupCode } from "./backup-store.js";
import type { ProofFound } from "./proofs.js";
import { hashSessionToken, isSessionToken } from "./session.js";
import { consumeTotpCode } from "./totp.js";

/** The proof itself: each part is asked when the account has it. */
export const ownAccountProofSchema = z.object({
  password: z.string().min(1).max(128).optional(),
  factorCode: z.string().min(1).max(64).optional(),
});

/** Where one's own account moves to, with that proof. */
export const newAddressSchema = ownAccountProofSchema.extend({
  email: z.email().max(254),
});

/** How old a sign-in may be to stand where nothing else can be asked. */
export const FRESH_SIGN_IN_MS = ceilingOf("protocol.erase_sign_in_ms");

/** When the session of this cookie began: its sign-in, not its last use. */
export async function sessionStartedAt(
  db: Database,
  token: string | undefined,
): Promise<Date | null> {
  if (!isSessionToken(token)) return null;
  const row = await db
    .selectFrom("sessions")
    .select("createdAt")
    .where("tokenHash", "=", hashSessionToken(token))
    .where("expiresAt", ">", new Date())
    .executeTakeFirst();
  return row?.createdAt ?? null;
}

/**
 * Deleting one's own account, or moving it to another address, asks what a
 * sensitive action asks: the password, when the account has one; a code
 * from its authenticator (or a backup code), when it has one; and a
 * sign-in less than ten minutes old where neither can be asked: an account
 * that signs in through its provider only, or whose second factor is a
 * passkey or a code by email, which a sign-in alone checks.
 */
export async function proveOwnAccount(
  db: Database,
  key: KeyRing,
  input: {
    userId: string;
    startedAt: Date | null;
    proof: { password?: string | undefined; factorCode?: string | undefined };
    now?: Date;
  },
): Promise<ProofFound> {
  const { userId, proof } = input;
  const stored = await db
    .selectFrom("passwordHashes")
    .select("hash")
    .where("userId", "=", userId)
    .executeTakeFirst();
  const methods = await factorMethods(db, userId);
  const code = methods.includes("totp");
  if (stored && proof.password === undefined) return "missing";
  if (code && proof.factorCode === undefined) return "missing";

  // No password to ask, or a second factor that a sign-in alone checks
  // (a passkey, a code by email, which has to be sent first): the sign-in
  // itself, when it is recent.
  if (
    !stored ||
    ((methods.includes("webauthn") || methods.includes("email")) && !code)
  ) {
    const age =
      input.startedAt === null
        ? Number.POSITIVE_INFINITY
        : (input.now ?? new Date()).getTime() - input.startedAt.getTime();
    if (age > FRESH_SIGN_IN_MS) return "stale";
  }

  if (stored && !(await verifyPassword(stored.hash, proof.password ?? ""))) {
    return "wrong";
  }
  if (code) {
    const given = proof.factorCode ?? "";
    const accepted =
      (await consumeTotpCode(db, userId, given, key)) ||
      (await consumeBackupCode(db, userId, given, key));
    if (!accepted) return "wrong";
  }
  return "ok";
}
