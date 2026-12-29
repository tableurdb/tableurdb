/**
 * What a person changes of their own account at once: the name others see,
 * and the language they read. Their address asks more (`own-address.ts`).
 */
import { AppError, type Locale } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { recordAuthEvent } from "./auth-events.js";

/**
 * Whether an identity provider keeps the account's name (SCIM, while it
 * provisions it): it would write its own back over a change made here.
 */
export function profileManaged(account: {
  scimUserName: string | null;
  deprovisionedAt: Date | string | null;
}): boolean {
  return account.scimUserName !== null && account.deprovisionedAt === null;
}

/**
 * Renames the signed-in person. The sign-in trail says the name changed,
 * by the person, never what it was or became. Answers whether it changed.
 */
export async function renameOwnAccount(
  db: Database,
  input: { userId: string; displayName: string; ip: string | null },
): Promise<boolean> {
  return db.transaction().execute(async (tx) => {
    const account = await tx
      .selectFrom("users")
      .select(["displayName", "scimUserName", "deprovisionedAt"])
      .where("id", "=", input.userId)
      .forUpdate()
      .executeTakeFirst();
    if (!account) throw new AppError("unknown_account");
    if (profileManaged(account)) throw new AppError("invalid_account");
    if (account.displayName === input.displayName) return false;
    await tx
      .updateTable("users")
      .set({ displayName: input.displayName })
      .where("id", "=", input.userId)
      .execute();
    await recordAuthEvent(tx, {
      action: "account_updated",
      userId: input.userId,
      actorId: input.userId,
      detail: "display_name",
      ip: input.ip,
    });
    return true;
  });
}

/**
 * Keeps the language the person reads the app in (ADR 0219): what is
 * mailed to them is written in it. Not a change of the account anyone is
 * told about. Answers whether it changed.
 */
export async function setOwnLocale(
  db: Database,
  input: { userId: string; locale: Locale },
): Promise<boolean> {
  const changed = await db
    .updateTable("users")
    .set({ locale: input.locale })
    .where("id", "=", input.userId)
    .where((eb) => eb("locale", "is distinct from", input.locale))
    .executeTakeFirst();
  return changed.numUpdatedRows > 0n;
}
