import { msg } from "@lingui/core/macro";
import { instanceCallers } from "@tableurdb/core";
import { refusedAs } from "../../lib/errors";
import { SaidNoFault } from "../../lib/no-fault";

export type MfaMethod = "totp" | "webauthn" | "email";

/**
 * Whether a code by email is offered: mail is set up, and the person holds
 * no role of Administration (ADR 0163).
 */
export function offersEmailCode(
  mailReady: boolean | undefined,
  person: Parameters<typeof instanceCallers>[0] | null | undefined,
): boolean {
  return (
    mailReady === true && person != null && instanceCallers(person).length === 0
  );
}

/** How the account page presents TOTP enrollment. */
export function totpAction(
  methods: readonly MfaMethod[],
): "enable" | "replace" {
  return methods.includes("totp") ? "replace" : "enable";
}

/**
 * What the server asks before a change of second factor, so the page asks
 * for it only then: the password when the account has one, or else the
 * current authenticator code. A first authenticator needs none; a passkey
 * needs one as soon as the account has something to prove with. A code by
 * email needs none as the account's first factor, and one beside another
 * factor, where it is one more way in; turning it off asks as a passkey
 * does.
 */
export function proofNeeded(
  change: "totp" | "passkey" | "email" | "email_off",
  account: { methods: readonly MfaMethod[]; hasPassword: boolean },
): "password" | "code" | null {
  const hasTotp = account.methods.includes("totp");
  if (change === "totp" && !hasTotp) return null;
  if (change === "email" && account.methods.length === 0) return null;
  if (account.hasPassword) return "password";
  return hasTotp ? "code" : null;
}

/**
 * What the server asks before one's own account is deleted or moves to
 * another address: the password and the authenticator's code when the
 * account has them, a recent sign-in where neither can be asked (a
 * passkey, a code by email, which a sign-in alone checks).
 */
export function ownAccountProof(account: {
  mfaMethods: readonly MfaMethod[];
  hasPassword: boolean;
}): { password: boolean; code: boolean; recentSignIn: boolean } {
  const { mfaMethods: methods, hasPassword: password } = account;
  const code = methods.includes("totp");
  return {
    password,
    code,
    recentSignIn:
      !password ||
      ((methods.includes("webauthn") || methods.includes("email")) && !code),
  };
}

/**
 * Sends a change with its proof. A wrong one is said as what was asked:
 * the sentence of a sign-in names an address, which nobody typed here.
 */
export async function proving<T>(
  asked: "password" | "code" | null,
  change: () => Promise<T>,
): Promise<T> {
  try {
    return await change();
  } catch (cause) {
    if (asked === null || !refusedAs(cause, "invalid_credentials")) throw cause;
    throw new SaidNoFault(
      asked === "password"
        ? msg`This is not your current password.`
        : msg`This code is wrong, has expired or was already used`,
    );
  }
}

/** The backup codes as a file to keep: one per line, named and dated. */
export function backupCodesFile(
  codes: readonly string[],
  instance: string,
  issuedOn: string,
): string {
  return [`TableurDB — ${instance}`, issuedOn, "", ...codes, ""].join("\n");
}
