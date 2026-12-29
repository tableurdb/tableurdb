/**
 * Operator mail (ADR 0052): an administrator queues a plain-text notice
 * to every active account or to chosen ids. Recipients are resolved at
 * enqueue time; the worker writes one mail each and queues it, and never
 * logs an address or the body.
 */
import { AppError, ceilingOf } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { z } from "zod";
import { recordAuthEvent } from "./auth/auth-events.js";
import { ERASED_USER_ID } from "./data/erasure.js";
import { resolveSmtp } from "./integrations/smtp.js";
import { smtpReady, type SmtpConfig } from "./mail.js";
import { operatorMailText } from "./mail-i18n.js";
import { queuePersonMail } from "./notify/person-mail.js";
import { addJob, TASKS } from "./queue/jobs.js";
import { readAccountVoices } from "./settings.js";
import type { Env } from "./env.js";

export const MAX_OPERATOR_MAIL_RECIPIENTS = ceilingOf("notice.recipients");
const MAX_OPERATOR_MAIL_SUBJECT = ceilingOf("notice.subject_chars");
const MAX_OPERATOR_MAIL_BODY = ceilingOf("notice.body_chars");
/** At most this many operator sends per rolling hour on the instance. */
export const MAX_OPERATOR_MAIL_PER_HOUR = ceilingOf("notice.per_hour");

export const operatorMailRecipientsSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("all_active") }),
  z.object({
    mode: z.literal("ids"),
    userIds: z.array(z.uuid()).min(1).max(MAX_OPERATOR_MAIL_RECIPIENTS),
  }),
]);

export const operatorMailInputSchema = z.object({
  subject: z
    .string()
    .trim()
    .min(1)
    .max(MAX_OPERATOR_MAIL_SUBJECT)
    .refine((value) => !/[\r\n]/.test(value), { error: "no newlines" }),
  body: z.string().trim().min(1).max(MAX_OPERATOR_MAIL_BODY),
  recipients: operatorMailRecipientsSchema,
});

type OperatorMailInput = z.infer<typeof operatorMailInputSchema>;
type OperatorMailRecipients = z.infer<typeof operatorMailRecipientsSchema>;

type OperatorRecipient = { id: string; email: string };

export const operatorMailPayloadSchema = z.object({
  actorId: z.uuid(),
  subject: z.string().min(1).max(MAX_OPERATOR_MAIL_SUBJECT),
  body: z.string().min(1).max(MAX_OPERATOR_MAIL_BODY),
  userIds: z.array(z.uuid()).min(1).max(MAX_OPERATOR_MAIL_RECIPIENTS),
});

type OperatorMailPayload = z.infer<typeof operatorMailPayloadSchema>;

/**
 * People with an active account, or the chosen ids that still exist: never
 * the tombstone, nor a program, which reads no mail.
 */
export async function resolveOperatorRecipients(
  db: Database,
  recipients: OperatorMailRecipients,
): Promise<OperatorRecipient[]> {
  if (recipients.mode === "all_active") {
    const rows = await db
      .selectFrom("users")
      .select(["id", "email"])
      .where("id", "<>", ERASED_USER_ID)
      .where("program", "=", false)
      .where("disabledAt", "is", null)
      .orderBy("createdAt", "asc")
      .execute();
    if (rows.length > MAX_OPERATOR_MAIL_RECIPIENTS) {
      throw new AppError("too_many_recipients");
    }
    return rows;
  }
  const unique = [...new Set(recipients.userIds)];
  if (unique.length === 0) return [];
  const rows = await db
    .selectFrom("users")
    .select(["id", "email"])
    .where("id", "<>", ERASED_USER_ID)
    .where("program", "=", false)
    .where("id", "in", unique)
    .orderBy("createdAt", "asc")
    .execute();
  return rows;
}

/** Refuses a sixth send within the last hour. */
async function assertOperatorMailQuota(db: Database): Promise<void> {
  const since = new Date(Date.now() - 60 * 60 * 1000);
  const row = await db
    .selectFrom("authEvents")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("action", "=", "operator_mail_sent")
    .where("occurredAt", ">=", since)
    .executeTakeFirst();
  const count = Number(row?.count ?? 0);
  if (count >= MAX_OPERATOR_MAIL_PER_HOUR) {
    throw new AppError("operator_mail_limited");
  }
}

type QueueOperatorMailDeps = {
  db: Database;
  env: Env;
  actorId: string;
  ip?: string | null;
};

/**
 * Checks SMTP and quota, freezes recipients, records the trail event, and
 * queues the worker task. Returns how many accounts will be mailed.
 */
export async function queueOperatorMail(
  deps: QueueOperatorMailDeps,
  input: OperatorMailInput,
): Promise<{ recipientCount: number }> {
  const { config: smtp } = await resolveSmtp(deps.db, deps.env);
  if (!smtpReady(smtp)) throw new AppError("smtp_not_configured");
  await assertOperatorMailQuota(deps.db);

  const people = await resolveOperatorRecipients(deps.db, input.recipients);
  if (people.length === 0) throw new AppError("no_recipients");
  if (people.length > MAX_OPERATOR_MAIL_RECIPIENTS) {
    throw new AppError("too_many_recipients");
  }

  const detail =
    input.recipients.mode === "all_active" ? "all_active" : "selected";
  const payload: OperatorMailPayload = {
    actorId: deps.actorId,
    subject: input.subject,
    body: input.body,
    userIds: people.map((person) => person.id),
  };

  await deps.db.transaction().execute(async (tx) => {
    await recordAuthEvent(tx, {
      action: "operator_mail_sent",
      actorId: deps.actorId,
      method: "admin",
      detail,
      ip: deps.ip,
    });
    await addJob(tx, TASKS.operatorMail, payload);
  });

  return { recipientCount: people.length };
}

type DeliverOperatorMailDeps = {
  db: Database;
  smtp: SmtpConfig;
};

/**
 * Writes the notice to each account still present, the administrator's
 * words as written and the product's own around them in the reader's
 * language (ADR 0219), and queues one mail each: a mailbox the relay does
 * not take at once is tried again by itself (`notify/person-mail.ts`).
 * Answers how many were queued.
 */
export async function deliverOperatorMail(
  deps: DeliverOperatorMailDeps,
  payload: OperatorMailPayload,
): Promise<number> {
  if (!smtpReady(deps.smtp)) {
    throw new AppError("smtp_not_configured");
  }
  const people = await deps.db
    .selectFrom("users")
    .select("id")
    .where("id", "<>", ERASED_USER_ID)
    .where("id", "in", payload.userIds)
    .execute();
  const voiceOf = await readAccountVoices(
    deps.db,
    people.map((person) => person.id),
  );
  // The list was chosen when the notice was written: an account disabled
  // since, or chosen disabled, still gets it.
  await queuePersonMail(
    deps.db,
    people.map((person) => ({
      userId: person.id,
      subject: payload.subject,
      text: operatorMailText(voiceOf(person.id), payload.body),
      toDisabled: true,
    })),
  );
  return people.length;
}
