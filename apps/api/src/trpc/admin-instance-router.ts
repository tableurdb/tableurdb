/**
 * The instance itself: the proof, its settings and identity, its health,
 * its alerts and releases, its jobs and its mail.
 */
import {
  ALERT_CHOICES,
  adminListSortSchema,
  AppError,
  instanceLogoInputSchema,
  instanceSettingsChangeSchema,
  JOB_STATUSES,
  PERSON_EVENT_CATALOG,
  personChannelsChangeSchema,
  personEventSchema,
} from "@tableurdb/core";
import { z } from "zod";
import { instanceRuntime, listFailedDeliveries } from "../admin-control.js";
import { retryDelivery } from "../outbound/deliveries.js";
import { operatorFixedFromEnv } from "../operator-fixed.js";
import { readLogoVersion, removeLogo, saveLogo } from "../instance-logo.js";
import { compareProof } from "../auth/proofs.js";
import { SESSION_COOKIE } from "../auth/session.js";
import { confirmStepUp, stepUpIsFresh, stepUpNeeds } from "../auth/step-up.js";
import { cancelAnyJob, listAllJobs } from "../jobs.js";
import { liveProviders } from "../integrations/sign-on.js";
import { resolveSmtp } from "../integrations/smtp.js";
import { sendMail, smtpReady, smtpRefusal } from "../mail.js";
import { testMailBody, testMailSubject } from "../mail-i18n.js";
import {
  operatorMailInputSchema,
  operatorMailRecipientsSchema,
  queueOperatorMail,
  resolveOperatorRecipients,
} from "../operator-mail.js";
import { instanceHealth } from "../admin.js";
import { askBackup, backupServiceState } from "../backups/state.js";
import { processLog } from "../process-log.js";
import { readSourceLoad } from "../source-load.js";
import { readUsage } from "../usage-stats.js";
import {
  dismissReleaseNotice,
  releaseNotice,
  releaseNotify,
  runReleaseCheck,
  type ReleaseStatus,
} from "../release-status.js";
import { saveInstanceSettings } from "../instance-settings.js";
import { limitsAndUsage } from "../limits-usage.js";
import { readAccountVoice, readSettings } from "../settings.js";
import {
  alertOptOuts,
  listBackups,
  listOpenAlerts,
  setAlertChoice,
} from "../alerts.js";
import {
  readDefaultChannels,
  saveDefault,
} from "../notify/person-preferences.js";
import { handle } from "./guard.js";
import { t } from "./init.js";
import { asking, requireInstance } from "./admin-procedure.js";
import { logFault } from "../http.js";

const stepUpProofInput = z
  .object({
    password: z.string().min(1).max(128).optional(),
    factorCode: z.string().min(1).max(64).optional(),
  })
  .strict();

/** A release check as the client reads it. */
function releaseView(status: ReleaseStatus) {
  return { ...status, checkedAt: status.checkedAt.toISOString() };
}

export const adminInstanceProcedures = {
  /**
   * Whether the session's step-up is still fresh, and what proof the page
   * should ask for (ROADMAP #28).
   */
  stepUpStatus: asking({ exception: "proof" }).query(({ ctx }) =>
    handle(ctx, async () => {
      const admin = await requireInstance(ctx);
      const fresh = await stepUpIsFresh(
        ctx.db,
        ctx.req.cookies[SESSION_COOKIE],
      );
      return {
        fresh,
        needs: await stepUpNeeds(ctx.db, admin.id),
        windowMs: 5 * 60_000,
      };
    }),
  ),
  /**
   * Password or second factor for a sensitive Administration action. A
   * wrong proof counts toward the lock; a missing one does not.
   */
  stepUp: asking({ exception: "proof" })
    .input(stepUpProofInput)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const proved = await compareProof(
          ctx,
          admin.id,
          "administration",
          input,
          () => confirmStepUp(ctx, admin.id, input),
        );
        if (proved === "stale") throw new AppError("fresh_sign_in_required");
        if (proved !== "ok") throw new AppError("invalid_credentials");
        return { ok: true as const, windowMs: 5 * 60_000 };
      }),
    ),
  settings: asking({ asks: ["settings.manage"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      const [smtp, live] = await Promise.all([
        resolveSmtp(ctx.db, ctx.env),
        liveProviders(ctx.db, ctx.env),
      ]);
      return {
        ...(await readSettings(ctx.db)),
        // The logo's version, or null: the image itself has its address.
        logo: await readLogoVersion(ctx.db),
        // What some choices depend on: email for resets, SSO for its factor.
        smtpReady: smtpReady(smtp.config),
        ssoReady: live.size > 0,
      };
    }),
  ),
  /**
   * The instance's logo (ADR 0072), shown wherever the product's mark is.
   * It comes through Administration as any setting does, so that every
   * guard here holds for it; the image is read at its own address.
   */
  setLogo: asking({ asks: ["settings.manage"] })
    .input(instanceLogoInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const version = await saveLogo(
          ctx.db,
          admin.id,
          input.data,
          ctx.req.ip,
        );
        ctx.req.log.info({ actor: admin.id }, "instance logo set");
        return { logo: version };
      }),
    ),
  removeLogo: asking({ asks: ["settings.manage"] }).mutation(({ ctx }) =>
    handle(ctx, async () => {
      const admin = await requireInstance(ctx);
      if (await removeLogo(ctx.db, admin.id, ctx.req.ip)) {
        ctx.req.log.info({ actor: admin.id }, "instance logo removed");
      }
      return { logo: null };
    }),
  ),
  /**
   * What the operator fixed in the environment (public URL, storage,
   * trusted proxies). Read-only; secrets are never included.
   */
  /** Every limit as the instance keeps it, and what is used of it (ADR 0132). */
  limits: asking({ asks: ["settings.manage"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      return limitsAndUsage(ctx.db, ctx.env, await readSettings(ctx.db));
    }),
  ),
  operatorSettings: asking({ asks: ["settings.manage"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      return operatorFixedFromEnv(ctx.env);
    }),
  ),
  updateSettings: asking({ asks: ["settings.manage"] })
    .input(instanceSettingsChangeSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const saved = await saveInstanceSettings(
          {
            db: ctx.db,
            env: ctx.env,
            closeUser: (userId) => ctx.hub.closeUser(userId),
            log: ctx.req.log,
          },
          { id: admin.id, ip: ctx.req.ip, method: "admin" },
          input,
        );
        ctx.req.log.info(
          { actor: admin.id, keys: Object.keys(input) },
          "instance settings changed",
        );
        return saved;
      }),
    ),
  /** The certificate served, and the authority to install (ADR 0029). */
  tls: asking({ asks: ["instance.operate"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      return ctx.tls();
    }),
  ),
  health: asking({ asks: ["instance.operate"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      const health = await instanceHealth({
        db: ctx.db,
        bus: ctx.bus,
        files: ctx.files,
      });
      // The operator's extensions as read at the start (ADR 0240), and the
      // folders left out with their reason: why one is not offered.
      const held = ctx.extensions;
      return {
        ...health,
        extensions: {
          folder: Boolean(held?.dir),
          unread: held?.unread ?? false,
          installed: (held?.installed ?? []).map(({ id, name, version }) => ({
            id,
            name,
            version,
          })),
          refused: [...(held?.refused ?? [])],
        },
      };
    }),
  ),
  /**
   * Accounts and bases active over 30 days, with a daily trend
   * (ROADMAP #40). Reading also refreshes today's snapshot.
   */
  usage: asking({ asks: ["instance.operate"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      return readUsage(ctx.db);
    }),
  ),
  /**
   * Load by source from persisted minute buckets (ROADMAP #41), never
   * from in-memory Prometheus counters.
   */
  sourceLoad: asking({ asks: ["instance.operate"] })
    .input(
      z
        .object({
          sinceDays: z
            .union([z.literal(1), z.literal(7), z.literal(30)])
            .default(7),
        })
        .default({ sinceDays: 7 }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        return readSourceLoad(ctx.db, input.sinceDays);
      }),
    ),
  /**
   * Recent lines of this process (ADR 0087). A read: administrators and
   * auditors, the same as health. The ring already dropped what a line
   * must not show.
   */
  logs: asking({ asks: ["instance.operate"] })
    .input(
      z
        .object({
          level: z.enum(["info", "warn", "error"]).default("info"),
          limit: z.int().min(1).max(100).default(50),
          offset: z.int().min(0).max(1_000_000).default(0),
          query: z.string().max(200).optional(),
          from: z.iso.datetime().optional(),
          to: z.iso.datetime().optional(),
          sort: z
            .enum(["time", "level", "message", "request", "address"])
            .default("time"),
          direction: z.enum(["asc", "desc"]).default("desc"),
        })
        .refine((value) => !value.from || !value.to || value.from <= value.to, {
          path: ["from"],
        }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        return processLog.list(input);
      }),
    ),
  /**
   * The alerts open now (ROADMAP #25). Reading changes nothing: a scheduled
   * task keeps them in step.
   */
  alerts: asking({ asks: ["instance.operate"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      return { alerts: await listOpenAlerts(ctx.db) };
    }),
  ),
  /**
   * The last backups (ROADMAP #17), and the service that makes the
   * instance's own (ADR 0197): whether it answers, what it is doing, and
   * when the next one is due.
   */
  backups: asking({ asks: ["instance.operate"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      const [runs, service] = await Promise.all([
        listBackups(ctx.db, 10),
        backupServiceState(ctx.db, new Date()),
      ]);
      return { runs, service };
    }),
  ),
  /** Asks that service for a backup now. */
  backUpNow: asking({ asks: ["instance.operate"] }).mutation(({ ctx }) =>
    handle(ctx, async () => {
      const admin = await requireInstance(ctx);
      await askBackup(ctx.db, admin.id, new Date());
      ctx.req.log.info({ actor: admin.id }, "backup asked for");
      return { ok: true as const };
    }),
  ),
  /**
   * What the administrator asking is told about (ROADMAP #48): theirs to
   * choose, kind by kind. The alerts stay shown to every administrator.
   */
  alertChoices: t.router({
    get: asking({ asks: ["instance.operate"] }).query(({ ctx }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        return { spared: await alertOptOuts(ctx.db, admin.id) };
      }),
    ),
    set: asking({ asks: ["instance.operate"] })
      .input(z.object({ kind: z.enum(ALERT_CHOICES), receive: z.boolean() }))
      .mutation(({ ctx, input }) =>
        handle(ctx, async () => {
          const admin = await requireInstance(ctx);
          await setAlertChoice(ctx.db, admin.id, input.kind, input.receive);
          return { ok: true as const };
        }),
      ),
  }),
  /**
   * Instance defaults for person notification preferences (ADR 0123).
   * Each person inherits these until they save their own.
   */
  notificationDefaults: t.router({
    get: asking({ asks: ["settings.manage"] }).query(({ ctx }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        const defaults = await readDefaultChannels(ctx.db);
        return {
          events: PERSON_EVENT_CATALOG.map((event) => ({
            id: event.id,
            required: [...event.required],
            scoped: event.scoped,
            channels: defaults.get(event.id) ?? [...event.defaults],
          })),
        };
      }),
    ),
    set: asking({ asks: ["settings.manage"] })
      .input(
        z.object({
          event: personEventSchema,
          channels: personChannelsChangeSchema,
        }),
      )
      .mutation(({ ctx, input }) =>
        handle(ctx, async () => {
          const admin = await requireInstance(ctx);
          const channels = await saveDefault(
            ctx.db,
            input.event,
            input.channels,
            { id: admin.id, ip: ctx.req.ip },
          );
          return { ok: true as const, channels };
        }),
      ),
  }),
  /**
   * Opt-in check for a newer GitHub Release (ADR 0048). Refused while
   * `releaseCheck` is off so the instance never calls home by default.
   * Persists the result for the Administration banner.
   */
  checkRelease: asking({ asks: ["instance.operate"] }).mutation(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      const status = await runReleaseCheck(ctx.db);
      return { ...releaseView(status), notify: releaseNotify(true, status) };
    }),
  ),
  /** Last stored release check and whether the update banner should show. */
  releaseStatus: asking({ asks: ["instance.operate"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      const notice = await releaseNotice(ctx.db);
      return {
        status: notice.status ? releaseView(notice.status) : null,
        notify: notice.notify,
      };
    }),
  ),
  /** Hides the update banner for the currently known latest release. */
  dismissRelease: asking({ asks: ["instance.operate"] }).mutation(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      const status = await dismissReleaseNotice(ctx.db);
      return { ...releaseView(status), notify: false };
    }),
  ),
  jobs: asking({ asks: ["instance.operate"] })
    .input(
      z.object({
        status: z.enum(JOB_STATUSES).optional(),
        limit: z.int().min(1).max(100).default(50),
        offset: z.int().min(0).max(1_000_000).default(0),
        sort: adminListSortSchema("jobs"),
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        return listAllJobs(ctx.db, input);
      }),
    ),
  cancelJob: asking({ asks: ["instance.operate"] })
    .input(z.object({ jobId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await cancelAnyJob(
          {
            db: ctx.db,
            bus: ctx.bus,
            log: (error, message) => logFault(ctx.req, error, message),
          },
          input.jobId,
        );
        ctx.req.log.info(
          { actor: admin.id, job: input.jobId },
          "job cancelled",
        );
        return { ok: true as const };
      }),
    ),
  failedDeliveries: asking({ asks: ["instance.operate"] })
    .input(
      z.object({
        limit: z.int().min(1).max(100).default(50),
        offset: z.int().min(0).max(1_000_000).default(0),
        origin: z.enum(["webhook", "integration"]).optional(),
        sort: adminListSortSchema("deliveries"),
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        return listFailedDeliveries(ctx.db, input);
      }),
    ),
  /** A delivery that gave up, sent again from its first attempt. */
  retryDelivery: asking({ asks: ["instance.operate"] })
    .input(z.object({ deliveryId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await retryDelivery(ctx.db, input.deliveryId);
        ctx.req.log.info(
          { actor: admin.id, delivery: input.deliveryId },
          "delivery retried",
        );
        return { ok: true as const };
      }),
    ),
  /** Sends a test email to the administrator's own address. */
  sendTestMail: asking({ asks: ["instance.operate"] }).mutation(({ ctx }) =>
    handle(ctx, async () => {
      const admin = await requireInstance(ctx);
      const { config: smtp } = await resolveSmtp(ctx.db, ctx.env);
      if (!smtpReady(smtp)) throw new AppError("smtp_not_configured");
      // Sent as every mail is: the test shows the sender name and the
      // signature as people will receive them, in the administrator's
      // own language.
      const voice = await readAccountVoice(ctx.db, admin.id);
      try {
        await sendMail(smtp, voice, {
          to: admin.email,
          subject: testMailSubject(voice),
          text: testMailBody(voice),
        });
      } catch (error) {
        // What the relay answered, as saving it says: a relay that offers
        // no encryption is told apart from one that cannot be reached.
        throw new AppError(smtpRefusal(error), {
          cause: error instanceof Error ? error : undefined,
        });
      }
      return { to: admin.email };
    }),
  ),
  /** How many accounts a notice would reach (ADR 0052). */
  operatorMailPreview: asking({ asks: ["instance.operate"] })
    .input(z.object({ recipients: operatorMailRecipientsSchema }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        const people = await resolveOperatorRecipients(
          ctx.db,
          input.recipients,
        );
        return { recipientCount: people.length };
      }),
    ),
  /**
   * Queues a plain-text notice to every active account or to chosen ones
   * (ADR 0052). Delivery runs in the worker; the trail records the send.
   */
  sendOperatorMail: asking({ asks: ["instance.operate"] })
    .input(operatorMailInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const result = await queueOperatorMail(
          {
            db: ctx.db,
            env: ctx.env,
            actorId: admin.id,
            ip: ctx.req.ip,
          },
          input,
        );
        ctx.req.log.info(
          {
            actor: admin.id,
            recipients: result.recipientCount,
            mode: input.recipients.mode,
          },
          "operator mail queued",
        );
        return result;
      }),
    ),
  /** Health and configuration facts to send to whoever helps the operator. */
  supportBundle: asking({ asks: ["instance.operate"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      const [health, runtime] = await Promise.all([
        instanceHealth({ db: ctx.db, bus: ctx.bus, files: ctx.files }),
        instanceRuntime({
          db: ctx.db,
          env: ctx.env,
          files: ctx.files,
          sources: ctx.sources,
        }),
      ]);
      const tls = ctx.tls();
      return {
        generatedAt: new Date().toISOString(),
        health: {
          ...health,
          // A channel by its service: its name is what someone typed.
          integrationErrors: health.integrationErrors.map(
            ({ id, provider, lastError, lastDeliveryAt }) => ({
              id,
              provider,
              lastError,
              lastDeliveryAt,
            }),
          ),
        },
        runtime,
        tls: tls ? { mode: tls.mode, expires: tls.server.expires } : null,
      };
    }),
  ),
};
