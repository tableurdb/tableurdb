/**
 * `ADMIN_EMAILS`: whoever has an address it lists is an administrator
 * (ADR 0165). Giving an account such an address is giving it the role, so
 * only who may give the role may; the role comes with the address, and
 * stays while the address is listed.
 */
import { AppError, parseAdminEmails } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { withAudit, type AuditTx } from "../data/audit-context.js";
import { recordAuthEvent } from "./auth-events.js";
import { isAdminOf, setInstanceAttribution } from "./instance-roles.js";

export function isListedAdmin(
  email: string,
  adminEmails: string | undefined,
): boolean {
  return parseAdminEmails(adminEmails).has(email.toLowerCase());
}

/**
 * Refuses what would leave a listed address free, whichever way: whoever
 * signed up with it next would be an administrator (ADR 0270). The
 * operator takes it off the list first.
 */
export function assertMayBeLeft(
  address: string,
  adminEmails: string | undefined,
): void {
  if (isListedAdmin(address, adminEmails)) {
    throw new AppError("address_listed");
  }
}

/** Who gives an account its address. */
export type AddressGiver = {
  adminEmails: string | undefined;
  /** Whether they may make an administrator here. */
  givesAdmin: boolean;
};

/**
 * Whether an address brings administration to the account it is given
 * to: refused to who may not give that role.
 */
export function bringsAdmin(email: string, giver: AddressGiver): boolean {
  if (!isListedAdmin(email, giver.adminEmails)) return false;
  if (!giver.givesAdmin) throw new AppError("administrator_address");
  return true;
}

/**
 * Makes an account an administrator for the address it was given, in the
 * caller's audited transaction and on the sign-in trail. Answers whether
 * it was not one before.
 */
export async function giveListedRole(
  tx: AuditTx,
  input: {
    userId: string;
    /** Who gave the address; nobody when a start reads the list. */
    actorId: string | null;
    method: "admin" | "scim" | "environment";
  },
): Promise<boolean> {
  const given = await setInstanceAttribution(tx, {
    userId: input.userId,
    role: "administrator",
    held: true,
    givenBy: input.actorId,
  });
  if (given) {
    await recordAuthEvent(tx, {
      action: "account_updated",
      userId: input.userId,
      actorId: input.actorId,
      method: input.method,
      detail: "admin_granted",
    });
  }
  return given;
}

/**
 * Makes the accounts that have a listed address administrators, at
 * start-up. Answers how many addresses are listed, and how many accounts
 * became administrators now: several processes may start together, and
 * one of them alone counts each and writes its event.
 */
export async function promoteListedAdmins(
  db: Database,
  adminEmails: string | undefined,
): Promise<{ listed: number; promoted: number }> {
  const listed = [...parseAdminEmails(adminEmails)];
  if (listed.length === 0) return { listed: 0, promoted: 0 };
  const accounts = await db
    .selectFrom("users")
    .select("id")
    .where("email", "in", listed)
    .where((eb) => eb.not(isAdminOf("users.id")))
    .execute();
  let promoted = 0;
  // The operator's environment gives it: the change trail says so, in the
  // name of the account it reaches.
  for (const { id: userId } of accounts) {
    const given = await withAudit(db, { userId, source: "environment" }, (tx) =>
      giveListedRole(tx, { userId, actorId: null, method: "environment" }),
    );
    if (given) promoted += 1;
  }
  return { listed: listed.length, promoted };
}
