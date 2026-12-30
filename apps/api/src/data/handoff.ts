/**
 * Handing a leaving person's work to someone who stays (ROADMAP #21): the
 * bases they alone own, and the automations and webhooks they made. Their
 * account is left as it is, and so are their personal API tokens, which
 * the administrator may revoke in the same gesture.
 */
import { loadBindings } from "../auth/access.js";
import { assertNoProgram } from "../auth/instance-roles.js";
import { dropAccountTokens } from "../auth/tokens.js";
import {
  AppError,
  effectiveTableRole,
  roleGrants,
  type Binding,
  type Permission,
  reasonSchema,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { z } from "zod";
import { otherAccount } from "../admin-control.js";
import { forgetFigures } from "../automation-figures.js";
import { tellOwners, type AccessNoticeDeps } from "./emergency-access.js";
import { tellOfTheirRole, tellOwnersOfRole } from "./role-notices.js";
import { recordAuthEvent } from "../auth/auth-events.js";
import { withAudit, type AuditTx } from "./audit-context.js";
import { ERASED_USER_ID } from "./erasure.js";
import { soleOwnerBases } from "./base-owners.js";
import { handBase } from "./members.js";

export const handOverInputSchema = z
  .object({
    fromUserId: z.uuid(),
    /** The active account that takes over. */
    toUserId: z.uuid(),
    /** Revoke the leaving person's API tokens too: they are never moved. */
    revokeTokens: z.boolean().default(false),
    /** Why, when the administrator takes the bases themselves (ADR 0074). */
    reason: reasonSchema.optional(),
  })
  .strict();

/** An automation or a webhook, as the dialog and the result name it. */
type HandoffItem = {
  id: string;
  name: string;
  table: string;
  base: string;
};

type Made = HandoffItem & { tableId: string; baseId: string };

/** The automations a person made, with where each is. */
function automationsOf(
  db: Database | AuditTx,
  userId: string,
): Promise<Made[]> {
  return db
    .selectFrom("automations as m")
    .innerJoin("dataTables as t", "t.id", "m.tableId")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .select([
      "m.id",
      "m.name",
      "t.name as table",
      "b.name as base",
      "t.id as tableId",
      "t.baseId",
    ])
    .where("m.createdBy", "=", userId)
    .orderBy("b.name", "asc")
    .orderBy("t.name", "asc")
    .orderBy("m.name", "asc")
    .execute();
}

/** The webhooks a person made, with where each is. */
function webhooksOf(db: Database | AuditTx, userId: string): Promise<Made[]> {
  return db
    .selectFrom("webhooks as m")
    .innerJoin("dataTables as t", "t.id", "m.tableId")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .select([
      "m.id",
      "m.name",
      "t.name as table",
      "b.name as base",
      "t.id as tableId",
      "t.baseId",
    ])
    .where("m.createdBy", "=", userId)
    .orderBy("b.name", "asc")
    .orderBy("t.name", "asc")
    .orderBy("m.name", "asc")
    .execute();
}

const named = ({ id, name, table, base }: Made): HandoffItem => ({
  id,
  name,
  table,
  base,
});

/**
 * What there is to hand over, for the dialog: the bases the person alone
 * owns, what they made, and how many API tokens they hold.
 */
export async function handoffInfo(
  db: Database,
  actorId: string,
  userId: string,
): Promise<{
  bases: { id: string; name: string }[];
  automations: HandoffItem[];
  webhooks: HandoffItem[];
  tokens: number;
}> {
  await otherAccount(db, actorId, userId);
  const [bases, automations, webhooks, tokens] = await Promise.all([
    soleOwnerBases(db, userId),
    automationsOf(db, userId),
    webhooksOf(db, userId),
    db
      .selectFrom("delegatedAccesses")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("authorId", "=", userId)
      .where("kind", "in", ["api_token", "application"])
      .where("revokedAt", "is", null)
      .executeTakeFirst(),
  ]);
  return {
    bases,
    automations: automations.map(named),
    webhooks: webhooks.map(named),
    tokens: Number(tokens?.count ?? 0),
  };
}

/**
 * Hands over, in one transaction under the administrator's name:
 *
 * - the bases the person alone owns get the successor as an owner. The
 *   person's own role stays: taking it away, or disabling the account,
 *   is another gesture;
 * - an automation or a webhook runs with its author's rights, so it
 *   moves only where the successor may manage its table, once the bases
 *   above are theirs. The others stay with the person, and are named in
 *   the answer: they stop when that account is disabled;
 * - API tokens are never moved. They are revoked when asked.
 *
 * An administrator who takes the bases themselves says why, as for any
 * role they give themselves. `handed` is for `tellOfHandover`.
 */
export async function handOver(
  db: Database,
  actorId: string,
  input: z.infer<typeof handOverInputSchema>,
): Promise<{
  bases: number;
  automations: { moved: number; kept: HandoffItem[] };
  webhooks: { moved: number; kept: HandoffItem[] };
  tokensRevoked: number;
  handed: HandedBase[];
}> {
  await otherAccount(db, actorId, input.fromUserId);
  if (input.toUserId === input.fromUserId) {
    throw new AppError("invalid_account");
  }
  const own = input.toUserId === actorId;
  const reason = own ? input.reason : undefined;
  const audit = { userId: actorId, source: "web", reason };
  return withAudit(db, audit, async (tx) => {
    const successor = await tx
      .selectFrom("users")
      .select("id")
      .where("id", "=", input.toUserId)
      .where("id", "<>", ERASED_USER_ID)
      .where("disabledAt", "is", null)
      .where("deprovisionedAt", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!successor) throw new AppError("unknown_account");
    // Someone answers for what a person made: no program does (ADR 0269).
    await assertNoProgram(tx, input.toUserId);

    const bases = await soleOwnerBases(tx, input.fromUserId);
    if (own && bases.length > 0 && !reason) {
      throw new AppError("reason_required");
    }
    for (const base of bases) {
      await handBase(tx, {
        baseId: base.id,
        fromUserId: input.fromUserId,
        toUserId: input.toUserId,
      });
    }

    // The successor's roles, the bases just handed over among them.
    const bindings: Binding[] = await loadBindings(tx, input.toUserId);
    const manages = (item: Made, permission: Permission) =>
      roleGrants(
        effectiveTableRole(bindings, item.tableId, item.baseId),
        permission,
      );
    /** What moves, and what stays with the person. */
    const split = (made: Made[], permission: Permission) => ({
      moving: made
        .filter((item) => manages(item, permission))
        .map((item) => item.id),
      kept: made.filter((item) => !manages(item, permission)).map(named),
    });
    const theirAutomations = split(
      await automationsOf(tx, input.fromUserId),
      "automations.manage",
    );
    if (theirAutomations.moving.length > 0) {
      await tx
        .updateTable("automations")
        .set({ createdBy: input.toUserId, authorGoneToldAt: null })
        .where("id", "in", theirAutomations.moving)
        .execute();
      await forgetFigures(tx, theirAutomations.moving);
      // Their inbound secrets start runs as the automation's author: they
      // follow it.
      await tx
        .updateTable("delegatedAccesses")
        .set({ authorId: input.toUserId })
        .where("kind", "=", "inbound_hook")
        .where("automationId", "in", theirAutomations.moving)
        .where("revokedAt", "is", null)
        .execute();
    }
    const theirWebhooks = split(
      await webhooksOf(tx, input.fromUserId),
      "webhooks.manage",
    );
    if (theirWebhooks.moving.length > 0) {
      await tx
        .updateTable("webhooks")
        .set({ createdBy: input.toUserId, authorGoneToldAt: null })
        .where("id", "in", theirWebhooks.moving)
        .execute();
    }
    const automations = {
      moved: theirAutomations.moving.length,
      kept: theirAutomations.kept,
    };
    const webhooks = {
      moved: theirWebhooks.moving.length,
      kept: theirWebhooks.kept,
    };

    let tokensRevoked = 0;
    if (input.revokeTokens) {
      const revoked = await dropAccountTokens(tx, input.fromUserId);
      tokensRevoked = revoked.length;
      if (tokensRevoked > 0) {
        await recordAuthEvent(tx, {
          action: "tokens_revoked",
          userId: input.fromUserId,
          actorId,
          method: "admin",
        });
      }
    }
    await recordAuthEvent(tx, {
      action: "account_updated",
      userId: input.fromUserId,
      actorId,
      method: "admin",
      detail: "handed_over",
    });
    return {
      bases: bases.length,
      automations,
      webhooks,
      tokensRevoked,
      handed: bases,
    };
  });
}

/** A base an administrator gave another owner. */
export type HandedBase = { id: string; name: string };

/**
 * Tells those who run the bases that an administrator gave them another
 * owner: themselves, with the reason, in the app and by mail as for any
 * way they let themselves in (ADR 0074), or someone else (ROADMAP #91).
 */
export async function tellOfHandover(
  deps: AccessNoticeDeps,
  input: {
    actor: { id: string; displayName: string };
    toUserId: string;
    bases: readonly HandedBase[];
    reason: string | undefined;
  },
): Promise<void> {
  const { actor, toUserId, reason } = input;
  for (const base of input.bases) {
    if (toUserId === actor.id) {
      await tellOwners(deps, {
        baseId: base.id,
        actorId: actor.id,
        notice: {
          mode: "role",
          adminName: actor.displayName,
          baseName: base.name,
          reason: reason ?? "",
          role: "owner",
        },
      });
    } else {
      await tellOfTheirRole(deps, {
        userId: toUserId,
        actorId: actor.id,
        baseId: base.id,
        role: "owner",
      });
      await tellOwnersOfRole(deps, {
        baseId: base.id,
        actorId: actor.id,
        gift: { to: "person", userId: toUserId, role: "owner" },
      });
    }
  }
}
