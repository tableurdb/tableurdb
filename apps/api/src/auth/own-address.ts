/**
 * The address of one's own account (ADR 0270): moved by the person, once a
 * code mailed to the new one proves its mailbox. What the instance decides of
 * addresses holds here as it does when an account is made: the domains it
 * takes, the ones that bring administration, the one kept for programs.
 */
import {
  AppError,
  assertPersonAddress,
  emailDomainAllowed,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { isUniqueViolation } from "../data/schema-ops.js";
import type { Env } from "../env.js";
import { resolveSaml } from "../integrations/saml.js";
import { resolveSmtp } from "../integrations/smtp.js";
import { smtpReady } from "../mail.js";
import { readSettings } from "../settings.js";
import { hasAdministratorToken } from "./administrator-tokens.js";
import { recordAuthEvent } from "./auth-events.js";
import { endEmailCodes, takeNewAddress } from "./email-otp.js";
import { isAdminOf } from "./instance-roles.js";
import { isListedAdmin } from "./listed-administrators.js";
import { endResetLinks, hasPassword } from "./password-reset.js";
import { profileManaged } from "./profile.js";
import { queueAddressChanged } from "./security-mail.js";

/**
 * Who changes the address of an account: the directory that provisions it;
 * an administrator, where something else than the person's password finds
 * the account; the operator, while `ADMIN_EMAILS` names it; the person.
 */
export type AddressKeeper =
  "directory" | "administrator" | "operator" | "person";

/**
 * Whether something looks for this account by its address, and would no
 * longer find it: a directory connected here, which provisions the accounts
 * it does not know yet and closes those it does; a SAML provider that names
 * people by an address alone, at each sign-in.
 */
async function foundByAddress(
  db: Database,
  env: Env,
  userId: string,
): Promise<boolean> {
  if (await hasAdministratorToken(db, "scim_token")) return true;
  const { config } = await resolveSaml(db, env);
  if (!config?.SAML_TRUST_ADDRESSES) return false;
  const bound = await db
    .selectFrom("ssoIdentities")
    .select("userId")
    .where("userId", "=", userId)
    .where("provider", "=", "saml")
    .executeTakeFirst();
  return bound === undefined;
}

async function keeperOf(
  db: Database,
  env: Env,
  userId: string,
): Promise<AddressKeeper> {
  const account = await db
    .selectFrom("users")
    .select(["email", "scimUserName", "deprovisionedAt"])
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!account) throw new AppError("unknown_account");
  if (profileManaged(account)) return "directory";
  if (
    !(await hasPassword(db, userId)) ||
    (await readSettings(db)).ssoOnly ||
    (await foundByAddress(db, env, userId))
  ) {
    return "administrator";
  }
  return isListedAdmin(account.email, env.ADMIN_EMAILS) ? "operator" : "person";
}

/** Who changes it, for the person's page: no code reaches one without mail. */
export async function ownAddressKeeper(
  db: Database,
  env: Env,
  userId: string,
): Promise<AddressKeeper> {
  const keeper = await keeperOf(db, env, userId);
  if (keeper !== "person") return keeper;
  return smtpReady((await resolveSmtp(db, env)).config)
    ? "person"
    : "administrator";
}

/**
 * Refuses what the instance would not take: an account whose address is not
 * the person's to change, or an address outside the domains a sign-up may
 * use, or in the programs' own. None of it says whether the address has an
 * account.
 */
export async function assertOwnAddressMoves(
  db: Database,
  env: Env,
  input: { userId: string; newAddress: string },
): Promise<void> {
  const keeper = await keeperOf(db, env, input.userId);
  if (keeper === "operator") throw new AppError("address_listed");
  if (keeper !== "person") throw new AppError("address_kept");
  assertPersonAddress(input.newAddress);
  const { signupDomains } = await readSettings(db);
  if (!emailDomainAllowed(input.newAddress, signupDomains)) {
    throw new AppError("signup_domain_not_allowed");
  }
}

/** Ends what was mailed to an address its account no longer has. */
export async function endMailedAccess(
  tx: Database,
  userId: string,
): Promise<void> {
  await endResetLinks(tx, userId);
  await endEmailCodes(tx, userId);
}

/**
 * What an account leaves with an address, moved by its person or by an
 * administrator: a link or a code mailed there opens nothing any more, and
 * that mailbox is told. One `ADMIN_EMAILS` names is not left: free again,
 * it would make an administrator of whoever signs up with it.
 */
export async function leaveAddress(
  tx: Database,
  account: { userId: string; address: string },
  adminEmails: string | undefined,
): Promise<void> {
  if (isListedAdmin(account.address, adminEmails)) {
    throw new AppError("address_listed");
  }
  await endMailedAccess(tx, account.userId);
  await queueAddressChanged(tx, account);
}

/**
 * Moves the account to the address its code was mailed to. What may have
 * changed since the code was sent is asked again, the account held: a
 * directory that takes it meanwhile keeps its address. One `ADMIN_EMAILS`
 * names is refused to who is no administrator, here rather than when the
 * code is asked for: only its mailbox learns that it is listed. Answers
 * whether the address changed.
 */
export async function changeOwnAddress(
  db: Database,
  env: Env,
  input: { userId: string; code: string; ip: string | null },
): Promise<boolean> {
  const { userId } = input;
  const newAddress = await takeNewAddress(
    db,
    userId,
    input.code,
    env.AUTH_ENCRYPTION_KEY,
  );
  if (newAddress === null) throw new AppError("email_otp_invalid");
  try {
    return await db.transaction().execute(async (tx) => {
      const account = await tx
        .selectFrom("users")
        .select(["email", isAdminOf("users.id").as("isAdmin")])
        .where("id", "=", userId)
        .forUpdate()
        .executeTakeFirst();
      if (!account) throw new AppError("unknown_account");
      await assertOwnAddressMoves(tx, env, { userId, newAddress });
      if (account.email === newAddress) return false;
      if (isListedAdmin(newAddress, env.ADMIN_EMAILS) && !account.isAdmin) {
        throw new AppError("administrator_address");
      }
      await tx
        .updateTable("users")
        .set({ email: newAddress })
        .where("id", "=", userId)
        .execute();
      await leaveAddress(
        tx,
        { userId, address: account.email },
        env.ADMIN_EMAILS,
      );
      await recordAuthEvent(tx, {
        action: "account_updated",
        userId,
        actorId: userId,
        detail: "email",
        ip: input.ip,
      });
      return true;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("account_already_exists");
    }
    throw error;
  }
}
