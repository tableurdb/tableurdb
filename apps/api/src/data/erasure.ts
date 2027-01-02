import { isAdminOf } from "../auth/instance-roles.js";
import { sql } from "kysely";
import type { Database, Tx } from "@tableurdb/db";
import { AppError } from "@tableurdb/core";
import { closeDisabled, recordAuthEvent } from "../auth/auth-events.js";
import { assertMayBeLeft } from "../auth/listed-administrators.js";
import { assertKeepsPasswordAdmin } from "../auth/sso-only.js";
import { dropFailedTasksOf } from "../queue/jobs.js";
import { soleOwnerBases } from "./base-owners.js";
import { handBase } from "./members.js";
import { leaveWorkspaces } from "./workspaces.js";
import { withTransactionRetry } from "./retry.js";

/** One account every erased person becomes in the audit trail. */
export const ERASED_USER_ID = "00000000-0000-0000-0000-000000000000";
/** The name an erasure leaves on the account's signatures (`tableurdb_erase_account`). */
export const ERASED_SIGNER = "Erased account";

/**
 * An administrator erasing someone else's account (ADR 0051): the email
 * typed to confirm, and the account that takes the bases the erased one
 * alone owns.
 */
type AdminErasure = {
  actorId: string;
  email: string;
  successorEmail?: string;
  /** Why, when the administrator takes the bases themselves (ADR 0074). */
  reason?: string;
};

/** The bases an erased account alone owned, and who has them now. */
export type TakenBases = {
  toUserId: string;
  bases: { id: string; name: string }[];
};

/**
 * Who takes the erased account's bases: any active account, the
 * administrator's own included. The placeholder account is disabled, so
 * it is refused.
 */
async function successorOf(
  tx: Tx,
  userId: string,
  admin: AdminErasure,
): Promise<string | undefined> {
  if (admin.successorEmail === undefined) return undefined;
  const found = await tx
    .selectFrom("users")
    .select(["id", "disabledAt"])
    .where("email", "=", admin.successorEmail.trim().toLowerCase())
    .executeTakeFirst();
  if (!found) throw new AppError("unknown_account");
  if (found.id === userId || found.disabledAt !== null) {
    throw new AppError("invalid_account");
  }
  return found.id;
}

/**
 * What the notices of an account's life hold of the person they are about:
 * a lock, a role given or about to end, an owner named, an administrator
 * acting as them.
 */
const NAMING_KINDS = [
  "account_locked",
  "author_gone",
  "role_given",
  "owner_named",
  "role_ending",
  "acting_as_bases",
] as const;

/**
 * Takes a person's name out of the notices other people were sent about
 * them, in the app and waiting for a digest. The notice stays: it tells
 * what was done. A notice holds a name rather than an account, so one
 * about someone of the same name loses it too.
 */
async function unnameNotices(
  tx: Tx,
  person: { id: string; displayName: string },
): Promise<void> {
  const about = (held: "data" | "payload") => sql<boolean>`
    (${person.id} in (${sql.ref(held)} ->> 'userId', ${sql.ref(held)} ->> 'actorId')
      or ${sql.ref(held)} ->> 'name' = ${person.displayName}
      or ${sql.ref(held)} ->> 'person' = ${person.displayName})`;
  await tx
    .updateTable("notifications")
    .set({ data: sql`data - '{userId,name,person}'::text[]` })
    .where("kind", "in", NAMING_KINDS)
    .where(about("data"))
    .execute();
  // Its subject was written for the mail, with the name in it: the digest
  // has words of its own for a notice without one.
  await tx
    .updateTable("notificationDigestItems")
    .set({ payload: sql`payload - '{userId,name,person,subject}'::text[]` })
    .where("event", "in", NAMING_KINDS)
    .where(about("payload"))
    .execute();
}

/**
 * Removes the account and the addresses that name it. Row history and
 * comments stay, attributed to the tombstone account, so the record of
 * what changed outlives the person. Free-text notes on access-review
 * lines about them, or that they answered, are cleared. Cell values in
 * bases are not rewritten: a base owner must trash or edit those rows if
 * the content itself must go.
 *
 * Every refusal is decided in the transaction that erases, on the locked
 * account, so nothing is written when one applies. The instance keeps an
 * active administrator and a live base keeps an owner: a person hands
 * their bases over before erasing themselves, an administrator names who
 * takes them. An address `ADMIN_EMAILS` lists stays with its account. An
 * administrator may erase an enabled account: the same transaction
 * disables it first (sessions end), then erases, when no identity provider
 * still manages it. The sign-in trail records it. Answers the bases that
 * changed hands, for those who run them to be told.
 */
export async function eraseAccount(
  db: Database,
  userId: string,
  adminEmails: string | undefined,
  admin?: AdminErasure,
): Promise<TakenBases | null> {
  if (userId === ERASED_USER_ID) throw new AppError("invalid_account");
  return withTransactionRetry(() =>
    db.transaction().execute(async (tx) => {
      let taken: TakenBases | null = null;
      const account = await tx
        .selectFrom("users")
        .select([
          "email",
          "displayName",
          isAdminOf("users.id").as("isAdmin"),
          "disabledAt",
          "scimUserName",
          "deprovisionedAt",
        ])
        .where("id", "=", userId)
        .forUpdate()
        .executeTakeFirst();
      if (!account) throw new AppError("unknown_account");
      if (admin) {
        const provisioned =
          account.scimUserName !== null && account.deprovisionedAt === null;
        if (
          admin.actorId === userId ||
          account.email.toLowerCase() !== admin.email.trim().toLowerCase() ||
          provisioned
        ) {
          throw new AppError("invalid_account");
        }
      }
      assertMayBeLeft(account.email, adminEmails);
      if (account.isAdmin && account.disabledAt === null) {
        await assertKeepsPasswordAdmin(tx, userId);
        // Locking the other active administrators keeps two of them from
        // erasing themselves at the same moment and leaving none.
        const others = await tx
          .selectFrom("users")
          .select("id")
          .where(isAdminOf("users.id"))
          .where("disabledAt", "is", null)
          .where("id", "<>", userId)
          .forUpdate()
          .execute();
        if (others.length === 0) throw new AppError("invalid_account");
      }
      // Administrator path: disable first in this transaction when still
      // enabled, so Delete needs no prior step and departure stays on the
      // trail before identity leaves.
      if (admin && account.disabledAt === null) {
        await tx
          .updateTable("users")
          .set({ disabledAt: new Date(), disabledReason: "admin" })
          .where("id", "=", userId)
          .execute();
        await closeDisabled(tx, userId, admin.actorId);
        account.disabledAt = new Date();
      }
      const owned = await soleOwnerBases(tx, userId);
      if (owned.length > 0) {
        const successorId = admin
          ? await successorOf(tx, userId, admin)
          : undefined;
        if (!admin || successorId === undefined) {
          throw new AppError(
            "invalid_owner",
            owned.map((base) => base.name).join(", "),
          );
        }
        const own = successorId === admin.actorId;
        if (own && !admin.reason) throw new AppError("reason_required");
        // The hand-over is the administrator's act in the bases' audit.
        await sql`
          select
            set_config('tableurdb.user_id', ${admin.actorId}, true),
            set_config('tableurdb.reason', ${(own ? admin.reason : "") ?? ""}, true),
            set_config('tableurdb.source', 'web', true)
        `.execute(tx);
        for (const base of owned) {
          await handBase(tx, {
            baseId: base.id,
            fromUserId: userId,
            toUserId: successorId,
          });
        }
        await sql`select set_config('tableurdb.source', '', true)`.execute(tx);
        taken = { toUserId: successorId, bases: owned };
      }
      await sql`select set_config('tableurdb.user_id', ${ERASED_USER_ID}, true)`.execute(
        tx,
      );
      await sql`select set_config('tableurdb.reason', 'Account erasure', true)`.execute(
        tx,
      );
      await leaveWorkspaces(tx, userId);
      // Comments are the table's conversation, as cell values are its data:
      // the bodies stay under the tombstone; a manager deletes one if the
      // text itself must leave.
      await tx
        .updateTable("comments")
        .set({ authorId: ERASED_USER_ID })
        .where("authorId", "=", userId)
        .execute();
      // So is a change they proposed to a row (ADR 0237): what was proposed
      // stays for whoever answers it; who answered one goes with the account.
      await tx
        .updateTable("rowProposals")
        .set({ proposedBy: ERASED_USER_ID })
        .where("proposedBy", "=", userId)
        .execute();
      // A reviewer's free-text note can name the person: clear it when the
      // line was about them or answered by them. The line itself stays as
      // evidence (user_id / answered_by become null with the account).
      await tx
        .updateTable("accessReviewLines")
        .set({ note: null })
        .where((eb) =>
          eb.or([eb("userId", "=", userId), eb("answeredBy", "=", userId)]),
        )
        .execute();
      await tx
        .deleteFrom("invitations")
        .where("email", "=", account.email)
        .execute();
      await unnameNotices(tx, { id: userId, ...account });
      // A file in a cell is the table's content, as the cell's value is: it
      // stays, without the name of who added it.
      await tx
        .updateTable("attachments")
        .set({ createdBy: null })
        .where("createdBy", "=", userId)
        .execute();
      await tx
        .updateTable("tableFolders")
        .set({ deletedBy: null })
        .where("deletedBy", "=", userId)
        .execute();
      // Background work that failed for good keeps its payload.
      await dropFailedTasksOf(tx, { id: userId, email: account.email });
      if (admin) {
        // Written with the erasure or not at all. The account's id leaves
        // the event when the row below goes.
        await recordAuthEvent(tx, {
          action: "account_erased",
          userId,
          actorId: admin.actorId,
          method: "admin",
          detail: "admin_erase",
        });
      }
      // The trails move to the erased account with the account's deletion,
      // in one step of their owner (ADR 0119).
      await sql`select tableurdb_erase_account(${userId}::uuid)`.execute(tx);
      return taken;
    }),
  );
}
