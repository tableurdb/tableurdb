import { giveOwnInstanceRole } from "./instance-roles.js";
import type { SignOnProvider } from "./sign-on-provider.js";
import {
  AppError,
  assertPersonAddress,
  labelSchema,
  madeNames,
  plainLowerCase,
  providedAddress,
} from "@tableurdb/core";
import type { Database, Tx } from "@tableurdb/db";
import { signupDecision } from "../admin.js";
import { isUniqueViolation } from "../data/schema-ops.js";
import { factorState } from "./access.js";
import { readGateSettings } from "../settings.js";

/**
 * Who a sign-on provider says signed in: the provider, its issuer, and the
 * stable subject it names them by. A subject is null when the provider
 * gives none that lasts (a transient or address-shaped SAML NameID): the
 * address alone then finds the account, as the provider must verify it.
 */
type SsoIdentity = {
  provider: SignOnProvider;
  issuer: string;
  subject: string | null;
};

/** A SAML NameID that names the same person at every sign-in. */
export function stableNameId(
  nameId: string | undefined,
  format: string | undefined,
): string | null {
  if (!nameId) return null;
  return format?.endsWith(":nameid-format:persistent") ? nameId : null;
}

type BindingOptions = {
  /**
   * Whether the address is proved (ADR 0164): the provider says it
   * verified it, or says nothing and an administrator said it verifies
   * them. One that is not makes no account, and reaches none.
   */
  proved: boolean;
  /** The providers set up here now; not said, a binding to any holds. */
  live?: ReadonlySet<SignOnProvider>;
  /** Told when an account that existed is bound to a subject. */
  onBound?: (userId: string) => void;
};

/**
 * Whether a binding keeps this identity off the account. There is one
 * provider of each kind: a binding to another issuer of the same kind is
 * to a provider since replaced, and one of another kind holds while that
 * provider is still set up.
 */
function bindingHolds(
  binding: { provider: string; issuer: string },
  identity: SsoIdentity,
  live: ReadonlySet<string> | undefined,
): boolean {
  return binding.provider === identity.provider
    ? binding.issuer === identity.issuer
    : (live?.has(binding.provider) ?? true);
}

/** Refuses an identity whose account a binding already holds. */
async function assertAccountFree(
  tx: Database,
  identity: SsoIdentity,
  userId: string,
  live: ReadonlySet<SignOnProvider> | undefined,
): Promise<void> {
  const bindings = await tx
    .selectFrom("ssoIdentities")
    .select(["provider", "issuer"])
    .where("userId", "=", userId)
    .execute();
  if (bindings.some((binding) => bindingHolds(binding, identity, live))) {
    throw new AppError("sso_account_linked");
  }
}

/**
 * Whether reaching this account by its address must first prove a factor
 * of its own. One the policy does not count (a code by email, for who
 * holds a role of Administration) does not prove it: refused. Their
 * mailbox is at the address the provider gave.
 */
async function proofFirst(tx: Database, userId: string): Promise<boolean> {
  const { methods, enrolled } = await factorState(tx, userId);
  if (methods.length > 0 && !enrolled) {
    throw new AppError("invalid_credentials");
  }
  return enrolled;
}

/**
 * The account these addresses find, or the address to make one with: the
 * first a sign-up would take, past which none is read. One it would refuse
 * makes no account, and still finds the account that holds it, as some do
 * from older versions.
 */
async function byAddress(
  tx: Database,
  addresses: readonly string[],
): Promise<{ userId: string | undefined; address: string }> {
  for (const sent of addresses) {
    const held = plainLowerCase(sent.trim());
    // No provider's word makes a person of a program (ADR 0269).
    assertPersonAddress(held);
    // Locked: two subjects bringing one address bind it one at a time.
    const existing = await tx
      .selectFrom("users")
      .select("id")
      .where("email", "=", held)
      .forUpdate()
      .executeTakeFirst();
    if (existing) return { userId: existing.id, address: held };
    const address = providedAddress(sent);
    if (address !== null) return { userId: undefined, address };
  }
  throw new AppError("sso_address_invalid");
}

/** The account a sign-on reaches, and what it must prove before a session. */
export type SignOnAccount = {
  userId: string;
  /** Reached by its address, with a factor to prove first. */
  proofFirst: boolean;
  /** The binding to write once that factor is proved. */
  binding: { issuer: string; subject: string } | null;
};

/**
 * The account for a sign-on identity. The subject comes first: it finds the
 * account bound to it, whatever its address is now, or whether the provider
 * sends one. Only a first binding reads the addresses, in the provider's
 * order (`byAddress`): they have to be proved, and never reach an account
 * that another subject holds. An account with a factor of its own is bound
 * only once that factor is proved (`bindAfterProof`): until then nothing is
 * written. A new account is made when the instance's sign-up policy allows
 * it.
 */
export async function userForIdentity(
  db: Database,
  identity: SsoIdentity,
  addresses: readonly string[],
  name: string,
  adminEmails: string | undefined,
  options: BindingOptions,
): Promise<SignOnAccount> {
  const { provider, issuer, subject } = identity;
  const find = async (tx: Tx) => {
    if (subject) {
      const bound = await tx
        .updateTable("ssoIdentities")
        .set({ lastSeenAt: new Date() })
        .where("provider", "=", provider)
        .where("issuer", "=", issuer)
        .where("subject", "=", subject)
        .returning("userId")
        .executeTakeFirst();
      if (bound) {
        return {
          userId: bound.userId,
          proofFirst: false,
          binding: null,
          boundExisting: false,
        };
      }
    }
    if (addresses.length === 0 || !options.proved) {
      throw new AppError("sso_address_unproved");
    }
    const reached = await byAddress(tx, addresses);
    let { userId } = reached;
    if (userId) {
      await assertAccountFree(tx, identity, userId, options.live);
      if (await proofFirst(tx, userId)) {
        return {
          userId,
          proofFirst: true,
          binding: subject ? { issuer, subject } : null,
          boundExisting: false,
        };
      }
    }
    const boundExisting = userId !== undefined && subject !== null;
    if (!userId) {
      const decision = await signupDecision(tx, reached.address, adminEmails);
      if (!decision.allowed) {
        throw new AppError(decision.refusal ?? "signup_closed");
      }
      // The first account takes the operator's token (ADR 0080), which a
      // sign-on through a provider has no place to give: it is made from
      // the password form.
      if (decision.firstAccount) {
        throw new AppError("install_token_required");
      }
      // A provider that sends no name the instance can keep: the word
      // for it, in the instance's language, which the person may change.
      const displayName = labelSchema.safeParse(name).success
        ? name.trim()
        : madeNames((await readGateSettings(db)).defaultLocale).account;
      const inserted = await tx
        .insertInto("users")
        .values({ email: reached.address, displayName })
        .returning("id")
        .executeTakeFirst();
      userId = inserted?.id;
      if (!userId) throw new AppError("no_row");
      if (decision.isAdmin) {
        await giveOwnInstanceRole(tx, {
          userId,
          role: "administrator",
          source: "sso",
        });
      }
    }
    if (subject) {
      await tx
        .insertInto("ssoIdentities")
        .values({ provider, issuer, subject, userId })
        .execute();
    }
    return { userId, proofFirst: false, binding: null, boundExisting };
  };
  const attempt = () => db.transaction().execute(find);
  // The first sign-in of one person may come back in two tabs at once: the
  // second finds the account the first has just made.
  const found = await attempt().catch((error: unknown) => {
    if (isUniqueViolation(error)) return attempt();
    throw error;
  });
  const { boundExisting, ...account } = found;
  if (boundExisting) options.onBound?.(account.userId);
  return account;
}

/**
 * Writes a first binding, in the transaction that opens the session, once
 * the account's factor is proved. What may have changed during the second
 * step is asked again: another subject holding the account, or this subject
 * bound to another account, refuses it.
 */
export async function bindAfterProof(
  tx: Database,
  provider: SsoIdentity["provider"],
  binding: { issuer: string; subject: string },
  userId: string,
  live: ReadonlySet<SignOnProvider>,
): Promise<void> {
  await tx
    .selectFrom("users")
    .select("id")
    .where("id", "=", userId)
    .forUpdate()
    .executeTakeFirst();
  await assertAccountFree(tx, { provider, ...binding }, userId, live);
  const written = await tx
    .insertInto("ssoIdentities")
    .values({ provider, ...binding, userId })
    .onConflict((conflict) => conflict.doNothing())
    .returning("userId")
    .executeTakeFirst();
  if (!written) throw new AppError("sso_account_linked");
}
