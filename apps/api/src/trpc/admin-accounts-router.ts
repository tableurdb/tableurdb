/**
 * Accounts: who they are, what they may do in Administration, and how
 * they sign in.
 */
import { holds } from "../access/declaration.js";
import {
  adminListSortSchema,
  AppError,
  INSTANCE_ROLES,
  instanceRoleEndInputSchema,
  PEOPLE_FILE_MAX_BYTES,
} from "@tableurdb/core";
import { z } from "zod";
import { resolveGiven } from "../data/made-roles.js";
import {
  adminEraseInputSchema,
  clearFactors,
  endOtherSessions,
  endPasswordAccess,
  endSession,
  endUserSessions,
  eraseInfo,
  eraseOtherAccount,
  helpdeskReach,
  listSessions,
  otherAccount,
  revokeAllTokens,
  revokeUserTokens,
  unlinkSignOn,
} from "../admin-control.js";
import {
  addPeople,
  bulkDisableInputSchema,
  disableAccounts,
  previewPeople,
} from "../accounts-bulk.js";
import { recordAuthEvent } from "../auth/auth-events.js";
import { setInstanceRoleEnd } from "../data/role-ends.js";
import { startActing, stopActing } from "../data/acting-as.js";
import { unlockAccount } from "../auth/lockout.js";
import { welcomeAccount } from "../auth/account-welcome.js";
import { ADMIN_RESET_TTL_MS, createResetLink } from "../auth/password-reset.js";
import {
  resetLinkUrl,
  sendResetLink,
  sendSecurityNotice,
} from "../auth/security-mail.js";
import { resolveSmtp } from "../integrations/smtp.js";
import { smtpReady } from "../mail.js";
import {
  createAccount,
  createAccountInputSchema,
  createProgram,
  createProgramInputSchema,
  createProgramToken,
  programTokenInputSchema,
  getAccountDetail,
  listUsers,
  listUsersInputSchema,
  setInstanceRole,
  setUserAdmin,
  setUserAuditor,
  setUserDisabled,
  setUserSupport,
  updateAccount,
  updateAccountInputSchema,
} from "../admin.js";
import type { Context } from "./context.js";
import { handle } from "./guard.js";
import { tellOwnersOfRole } from "../data/role-notices.js";
import {
  handOver,
  handOverInputSchema,
  handoffInfo,
  tellOfHandover,
} from "../data/handoff.js";
import {
  accountDataSummary,
  accountExportInputSchema,
} from "../data/account-export.js";
import { enqueueJob } from "../jobs.js";
import { queueDeps } from "./jobs-router.js";
import { t } from "./init.js";
import { asking, requireInstance, roleNoticeDeps } from "./admin-procedure.js";
import { logFault } from "../http.js";

/** A gesture that mails people is refused before it starts without mail. */
async function requireMail(ctx: Context): Promise<void> {
  const { config } = await resolveSmtp(ctx.db, ctx.env);
  if (!smtpReady(config)) throw new AppError("smtp_not_configured");
}

/** The owners of each base a new account starts in learn it is there. */
async function tellOwnersOfFirstRoles(
  ctx: Context,
  actorId: string,
  userId: string,
  { memberships }: z.infer<typeof createProgramInputSchema>,
): Promise<void> {
  for (const { baseId, role } of memberships) {
    await tellOwnersOfRole(await roleNoticeDeps(ctx), {
      baseId,
      actorId,
      gift: { to: "person", userId, role: await resolveGiven(ctx.db, role) },
    });
  }
}

const peopleFileInputSchema = z
  .object({ file: z.string().min(1).max(PEOPLE_FILE_MAX_BYTES) })
  .strict();

export const adminAccountProcedures = {
  /** Accounts, searched, filtered, and sorted (ROADMAP #18). */
  users: asking({ asks: ["accounts.help"] })
    .input(listUsersInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        const [page, smtp] = await Promise.all([
          listUsers(ctx.db, {
            ...input,
            search: input.search || undefined,
          }),
          resolveSmtp(ctx.db, ctx.env),
        ]);
        return { ...page, smtpReady: smtpReady(smtp.config) };
      }),
    ),
  /**
   * Corrects an account's name or address. The trail names what changed,
   * and the log neither value.
   */
  updateAccount: asking({ asks: ["accounts.manage"], also: ["access.grant"] })
    .input(updateAccountInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await helpdeskReach(ctx.db, admin, input.userId);
        const changed = await updateAccount(ctx.db, admin.id, input, {
          adminEmails: ctx.env.ADMIN_EMAILS,
          givesAdmin: holds(admin, "access.grant"),
        });
        ctx.req.log.info(
          { actor: admin.id, target: input.userId, changed },
          "account updated",
        );
        return { ok: true as const };
      }),
    ),
  setDisabled: asking({ asks: ["accounts.manage"] })
    .input(z.object({ userId: z.uuid(), disabled: z.boolean() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await helpdeskReach(ctx.db, admin, input.userId);
        await setUserDisabled(ctx.db, admin.id, input.userId, input.disabled);
        if (input.disabled) ctx.hub.closeUser(input.userId);
        ctx.req.log.info(
          { actor: admin.id, target: input.userId, disabled: input.disabled },
          "account status changed",
        );
        return { ok: true as const };
      }),
    ),
  /**
   * Several accounts disabled together (ROADMAP #36), each as one is:
   * sessions ended, tokens stopped, the sign-in trail told.
   */
  disableAccounts: asking({ asks: ["accounts.manage"] })
    .input(bulkDisableInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const result = await disableAccounts(ctx.db, admin, input.userIds);
        for (const userId of result.disabled) ctx.hub.closeUser(userId);
        ctx.req.log.info(
          {
            actor: admin.id,
            disabled: result.disabled.length,
            refused: result.refused.length,
          },
          "accounts disabled together",
        );
        return {
          disabled: result.disabled.length,
          refused: result.refused.length,
        };
      }),
    ),
  /**
   * The people of a file (ROADMAP #36). `preview` writes nothing; `add`
   * reads the file again and adds the lines in order, never as
   * administrators. Each person's first link goes by mail, so both ask
   * for email to be set up: there is nobody to hand two hundred links to.
   */
  people: t.router({
    preview: asking({ asks: ["accounts.control"] })
      .input(peopleFileInputSchema)
      .mutation(({ ctx, input }) =>
        handle(ctx, async () => {
          await requireInstance(ctx);
          await requireMail(ctx);
          return previewPeople(ctx.db, input.file, ctx.env.ADMIN_EMAILS);
        }),
      ),
    add: asking({ asks: ["accounts.control"] })
      .input(peopleFileInputSchema)
      .mutation(({ ctx, input }) =>
        handle(ctx, async () => {
          const admin = await requireInstance(ctx);
          await requireMail(ctx);
          const { given, ...result } = await addPeople(
            ctx.db,
            admin,
            input.file,
            ctx.env.ADMIN_EMAILS,
          );
          // One notice per base, however many people the file gave a role
          // on it (ROADMAP #91).
          const byBase = new Map<string, typeof given>();
          for (const gift of given) {
            byBase.set(gift.baseId, [...(byBase.get(gift.baseId) ?? []), gift]);
          }
          for (const [baseId, gifts] of byBase) {
            const [only] = gifts;
            await tellOwnersOfRole(await roleNoticeDeps(ctx), {
              baseId,
              actorId: admin.id,
              gift:
                gifts.length === 1 && only
                  ? { to: "person", userId: only.userId, role: only.role }
                  : { to: "people", count: gifts.length },
            });
          }
          ctx.req.log.info(
            {
              actor: admin.id,
              added: result.added,
              refused: result.refused.length,
            },
            "people added from a file",
          );
          return result;
        }),
      ),
  }),
  /**
   * What there is to hand over of a leaving person's (ROADMAP #21): the
   * bases they alone own, the automations and webhooks they made, and
   * how many API tokens they hold. Names only.
   */
  handoffInfo: asking({ asks: ["accounts.control"] })
    .input(z.object({ userId: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        return handoffInfo(ctx.db, admin.id, input.userId);
      }),
    ),
  /**
   * Hands them to an account that stays. The person's account is left as
   * it is; what the successor may not manage stays with the person, and
   * the answer names it.
   */
  handOver: asking({ asks: ["accounts.control"] })
    .input(handOverInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const { handed, ...result } = await handOver(ctx.db, admin.id, input);
        await tellOfHandover(await roleNoticeDeps(ctx), {
          actor: admin,
          toUserId: input.toUserId,
          bases: handed,
          reason: input.reason,
        });
        ctx.req.log.info(
          {
            actor: admin.id,
            target: input.fromUserId,
            successor: input.toUserId,
            bases: result.bases,
            automations: result.automations.moved,
            webhooks: result.webhooks.moved,
            tokensRevoked: result.tokensRevoked,
          },
          "account handed over",
        );
        return result;
      }),
    ),
  /**
   * What the account's page shows of an account's data (ROADMAP #32): its
   * recent writes and account events, as author or as subject, and how
   * many lines the file would hold.
   */
  accountData: asking({ asks: ["accounts.control"] })
    .input(z.object({ userId: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        return accountDataSummary(ctx.db, input.userId);
      }),
    ),
  /**
   * Starts the job that writes an account's data to a file (ROADMAP #32).
   * The file is kept a day, as every export is, for the administrator who
   * asked, and the sign-in trail says who exported whose data.
   */
  exportAccountData: asking({ asks: ["accounts.control"] })
    .input(accountExportInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        // Refuse an unknown account before the job runs.
        await accountDataSummary(ctx.db, input.userId);
        const job = await enqueueJob(queueDeps(ctx), {
          kind: "account_export",
          userId: admin.id,
          input: { userId: input.userId },
        });
        ctx.req.log.info(
          { actor: admin.id, target: input.userId, jobId: job.id },
          "account data export queued",
        );
        return { jobId: job.id };
      }),
    ),
  /**
   * What the erase dialog needs: whether the account may be erased, and
   * which live bases still name it as their only owner (ADR 0051).
   */
  eraseInfo: asking({ asks: ["accounts.control"] })
    .input(z.object({ userId: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        return eraseInfo(ctx.db, admin.id, input.userId);
      }),
    ),
  /**
   * Erases a disabled account after the administrator types its email.
   * Same tombstone path as self-service erasure (ADR 0051).
   */
  erase: asking({ asks: ["accounts.control"] })
    .input(adminEraseInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const taken = await eraseOtherAccount(
          ctx.db,
          admin.id,
          input,
          ctx.env.ADMIN_EMAILS,
        );
        ctx.hub.closeUser(input.userId);
        if (taken) {
          await tellOfHandover(await roleNoticeDeps(ctx), {
            actor: admin,
            ...taken,
            reason: input.reason,
          });
        }
        ctx.req.log.info(
          { actor: admin.id, target: input.userId },
          "account erased",
        );
        return { ok: true as const };
      }),
    ),
  setAdmin: asking({ asks: ["access.grant"] })
    .input(z.object({ userId: z.uuid(), admin: z.boolean() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await setUserAdmin(
          ctx.db,
          admin.id,
          input.userId,
          input.admin,
          ctx.env.ADMIN_EMAILS,
        );
        ctx.req.log.info(
          { actor: admin.id, target: input.userId, admin: input.admin },
          "admin role changed",
        );
        return { ok: true as const };
      }),
    ),
  /**
   * Adds a person (ROADMAP #67): an account with no password yet, roles on
   * the bases chosen, and a first link valid a week. With email set up it
   * goes to the person; without, the administrator gets it to pass on.
   */
  createAccount: asking({ asks: ["accounts.manage"], also: ["access.grant"] })
    .input(createAccountInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        // An account manager makes people, never an administrator nor a
        // member of a base: those stay an administrator's (ADR 0126).
        if (
          (input.admin || input.memberships.length > 0) &&
          !holds(admin, "access.grant")
        ) {
          throw new AppError("access_denied");
        }
        const created = await createAccount(ctx.db, admin.id, input, {
          adminEmails: ctx.env.ADMIN_EMAILS,
          givesAdmin: holds(admin, "access.grant"),
        });
        await tellOwnersOfFirstRoles(ctx, admin.id, created.id, input);
        ctx.req.log.info(
          {
            actor: admin.id,
            target: created.id,
            admin: input.admin,
            bases: input.memberships.length,
          },
          "account created by administrator",
        );
        const welcome = await welcomeAccount(
          { db: ctx.db, env: ctx.env, log: ctx.req.log },
          created.id,
          admin,
        );
        return { userId: created.id, ...welcome };
      }),
    ),
  /** Adds an account for a program (ADR 0269): nobody is written to. */
  createProgram: asking({ asks: ["access.grant"] })
    .input(createProgramInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const created = await createProgram(ctx.db, admin.id, input);
        await tellOwnersOfFirstRoles(ctx, admin.id, created.id, input);
        ctx.req.log.info(
          {
            actor: admin.id,
            target: created.id,
            bases: input.memberships.length,
          },
          "account created for a program",
        );
        return { userId: created.id };
      }),
    ),
  /** Makes a token for a program: the secret is in this answer alone. */
  createProgramToken: asking({ asks: ["access.grant"] })
    .input(programTokenInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const created = await createProgramToken(ctx.db, admin.id, input);
        ctx.req.log.info(
          { actor: admin.id, target: input.userId, token: created.id },
          "token created for a program",
        );
        return created;
      }),
    ),
  /**
   * One account's page (ROADMAP #19). Support reads it too: it holds no
   * secret, and Support already sees the accounts and their sign-ins.
   */
  account: asking({ asks: ["accounts.help"] })
    .input(z.object({ userId: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        const [account, smtp] = await Promise.all([
          getAccountDetail(ctx.db, input.userId),
          resolveSmtp(ctx.db, ctx.env),
        ]);
        return { ...account, smtpReady: smtpReady(smtp.config) };
      }),
    ),
  setSupport: asking({ asks: ["access.grant"] })
    .input(z.object({ userId: z.uuid(), support: z.boolean() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await setUserSupport(ctx.db, admin.id, input.userId, input.support);
        ctx.req.log.info(
          { actor: admin.id, target: input.userId, support: input.support },
          "support role changed",
        );
        return { ok: true as const };
      }),
    ),
  /**
   * Makes an account an auditor, or no longer one (ADR 0071).
   */
  setAuditor: asking({ asks: ["access.grant"] })
    .input(z.object({ userId: z.uuid(), auditor: z.boolean() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await setUserAuditor(ctx.db, admin.id, input.userId, input.auditor);
        ctx.req.log.info(
          { actor: admin.id, target: input.userId, auditor: input.auditor },
          "auditor role changed",
        );
        return { ok: true as const };
      }),
    ),
  /**
   * Gives a part of Administration, or takes it away (ROADMAP #34, ADR
   * 0126): an administrator's alone, as every role of Administration is.
   */
  setInstanceRole: asking({ asks: ["access.grant"] })
    .input(
      z.object({
        userId: z.uuid(),
        role: z.enum(INSTANCE_ROLES),
        granted: z.boolean(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await setInstanceRole(ctx.db, admin.id, input);
        ctx.req.log.info(
          {
            actor: admin.id,
            target: input.userId,
            role: input.role,
            granted: input.granted,
          },
          "instance role changed",
        );
        return { ok: true as const };
      }),
    ),
  /**
   * When someone's role of Administration ends, or no end (ADR 0147): an
   * auditor for a week. An administrator's role does not end.
   */
  setInstanceRoleEnd: asking({ asks: ["access.grant"] })
    .input(instanceRoleEndInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await setInstanceRoleEnd(ctx.db, admin.id, {
          userId: input.userId,
          role: input.role,
          endsAt: input.endsAt ? new Date(input.endsAt) : null,
        });
        ctx.req.log.info(
          {
            actor: admin.id,
            target: input.userId,
            role: input.role,
            ends: input.endsAt !== null,
          },
          "instance role end set",
        );
        return { ok: true as const };
      }),
    ),
  sessions: asking({ asks: ["accounts.help"] })
    .input(
      z.object({
        limit: z.int().min(1).max(100).default(50),
        offset: z.int().min(0).max(1_000_000).default(0),
        sort: adminListSortSchema("sessions"),
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const listed = await listSessions(ctx.db, input);
        return {
          total: listed.total,
          sessions: listed.sessions.map((session) => ({
            ...session,
            mine: session.userId === admin.id,
          })),
        };
      }),
    ),
  endSession: asking({ asks: ["accounts.help"] })
    .input(z.object({ sessionId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const owner = await ctx.db
          .selectFrom("sessions")
          .select("userId")
          .where("id", "=", input.sessionId)
          .executeTakeFirst();
        if (owner) await helpdeskReach(ctx.db, admin, owner.userId);
        const { userId } = await endSession(ctx.db, admin.id, input.sessionId);
        ctx.hub.closeUser(userId);
        return { ok: true as const };
      }),
    ),
  endUserSessions: asking({ asks: ["accounts.help"] })
    .input(z.object({ userId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        if (input.userId === admin.id) throw new AppError("invalid_account");
        await helpdeskReach(ctx.db, admin, input.userId);
        const count = await endUserSessions(ctx.db, admin.id, input.userId);
        ctx.hub.closeUser(input.userId);
        return { count };
      }),
    ),
  endOtherSessions: asking({ asks: ["sessions.end"] }).mutation(({ ctx }) =>
    handle(ctx, async () => {
      const admin = await requireInstance(ctx);
      const ended = await endOtherSessions(
        ctx.db,
        admin.id,
        admin.isAdmin ? "everyone" : "no_role",
      );
      ctx.hub.closeAllBut(admin.id);
      return { count: ended.length };
    }),
  ),
  /** Offered when single sign-on only is turned on: not done unasked. */
  endPasswordAccess: asking({ asks: ["settings.manage"] }).mutation(({ ctx }) =>
    handle(ctx, async () => {
      const admin = await requireInstance(ctx);
      const { users, ...ended } = await endPasswordAccess(ctx.db, admin.id);
      for (const userId of users) ctx.hub.closeUser(userId);
      return ended;
    }),
  ),
  clearFactors: asking({ asks: ["accounts.help"] })
    .input(z.object({ userId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await helpdeskReach(ctx.db, admin, input.userId);
        await clearFactors(ctx.db, admin.id, input.userId);
        ctx.hub.closeUser(input.userId);
        await sendSecurityNotice(
          { db: ctx.db, env: ctx.env, log: ctx.req.log },
          input.userId,
          { kind: "factors_removed" },
        );
        return { ok: true as const };
      }),
    ),
  /** Lets an account bind to another provider subject at its next sign-on. */
  unlinkSignOn: asking({ asks: ["accounts.help"] })
    .input(z.object({ userId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await helpdeskReach(ctx.db, admin, input.userId);
        return { count: await unlinkSignOn(ctx.db, admin.id, input.userId) };
      }),
    ),
  /** Lifts a lock set by failed sign-ins (ADR 0043). */
  unlock: asking({ asks: ["accounts.help"] })
    .input(z.object({ userId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await otherAccount(ctx.db, admin.id, input.userId);
        await helpdeskReach(ctx.db, admin, input.userId);
        await unlockAccount(ctx.db, admin.id, input.userId);
        return { ok: true as const };
      }),
    ),
  /**
   * A link that lets the person set a new password, valid a day. With email
   * set up it goes to their own address and the administrator never sees
   * it; without, the administrator gets it to pass on (ADR 0043).
   */
  sendPasswordReset: asking({ asks: ["accounts.help"] })
    .input(z.object({ userId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await otherAccount(ctx.db, admin.id, input.userId);
        await helpdeskReach(ctx.db, admin, input.userId);
        const link = await createResetLink(ctx.db, {
          userId: input.userId,
          createdBy: admin.id,
          ttlMs: ADMIN_RESET_TTL_MS,
        });
        await recordAuthEvent(ctx.db, {
          action: "password_reset_requested",
          userId: input.userId,
          actorId: admin.id,
          method: "admin",
          detail: "reset_link",
          ip: ctx.req.ip,
        });
        if (smtpReady((await resolveSmtp(ctx.db, ctx.env)).config)) {
          const to = await sendResetLink(
            { db: ctx.db, env: ctx.env, log: ctx.req.log },
            input.userId,
            { ...link, byAdmin: true },
          );
          if (!to) throw new AppError("smtp_not_configured");
          return { sent: true as const, to };
        }
        return {
          sent: false as const,
          link: resetLinkUrl(ctx.env.PUBLIC_URL, link.token),
          expiresAt: link.expiresAt.toISOString(),
        };
      }),
    ),
  revokeTokens: asking({ asks: ["accounts.help"] })
    .input(z.object({ userId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await helpdeskReach(ctx.db, admin, input.userId);
        return {
          count: await revokeUserTokens(ctx.db, admin.id, input.userId),
        };
      }),
    ),
  /** Act with this person's rights for thirty minutes (ADR 0091). */
  startActing: asking({ asks: ["accounts.control"] })
    .input(
      z.object({
        userId: z.uuid(),
        reason: z.string().trim().min(1).max(200),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        if (!admin.sessionId) throw new AppError("cannot_act_as");
        const { config: smtp } = await resolveSmtp(ctx.db, ctx.env);
        return startActing(
          ctx.db,
          {
            actorId: admin.id,
            actorName: admin.displayName,
            sessionId: admin.sessionId,
            targetId: input.userId,
            reason: input.reason,
            ip: ctx.req.ip,
          },
          {
            bus: ctx.bus,
            smtp,
            publicUrl: ctx.env.PUBLIC_URL,
            log: (error, message) => logFault(ctx.req, error, message),
            keys: ctx.env.AUTH_ENCRYPTION_KEY,
          },
        );
      }),
    ),
  /** Leave the other person's rights. Asks for no proof. */
  stopActing: asking({ asks: ["accounts.control"] }).mutation(({ ctx }) =>
    handle(ctx, async () => {
      const admin = await requireInstance(ctx);
      if (!admin.sessionId) return { stopped: false };
      return stopActing(ctx.db, {
        actorId: admin.id,
        sessionId: admin.sessionId,
        ip: ctx.req.ip,
      });
    }),
  ),
  /** Every API token of the instance, revoked at once (ROADMAP #24). */
  revokeAllTokens: asking({ asks: ["access.oversee"] }).mutation(({ ctx }) =>
    handle(ctx, async () => {
      const admin = await requireInstance(ctx);
      const count = await revokeAllTokens(ctx.db, admin.id);
      ctx.req.log.info({ actor: admin.id, count }, "every API token revoked");
      return { count };
    }),
  ),
};
