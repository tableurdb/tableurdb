/**
 * A mail nobody waits for at a screen (a notice, a word about the account's
 * safety, an alert, an administrator's message) leaves through the queue
 * (ADR 0220): written beside what causes it, sent by a worker, tried again
 * for some hours while the relay does not take it, and counted when it is
 * given up. What a person waits for at a screen (a code, a link to sign up
 * or to choose a password, an invitation) is sent by its request instead,
 * which says how it went.
 */
import { randomUUID } from "node:crypto";
import type { Database } from "@tableurdb/db";
import type { Task } from "graphile-worker";
import { z } from "zod";
import { ERASED_USER_ID } from "../data/erasure.js";
import {
  refusedForGood,
  sendMail,
  smtpReady,
  type SmtpConfig,
} from "../mail.js";
import { mailFailedCounted } from "../observability.js";
import { addJobs, TASKS, type SqlExecutor } from "../queue/jobs.js";
import { readAccountVoice } from "../settings.js";

const personMailPayloadSchema = z.object({
  /** The mail's own name, the same at each try (`sendMail`). */
  id: z.uuid(),
  /** Whose mail it is: the address is read when it is sent. */
  userId: z.uuid(),
  /** The address the account had, for the mail that says it changed. */
  to: z.email().optional(),
  subject: z.string().min(1),
  text: z.string().min(1),
  /** About the account itself: sent to it disabled, too. */
  toDisabled: z.boolean().default(false),
});
type PersonMailPayload = z.infer<typeof personMailPayloadSchema>;

/** A mail to queue, written in its reader's language. */
export type PersonMail = {
  userId: string;
  to?: string;
  subject: string;
  text: string;
  toDisabled?: boolean;
};

/**
 * Queues each mail, all of them or none, with whatever `executor` writes
 * beside them. No secret goes in one: a link that opens an account is
 * made when it is sent (`deliverWelcome`), never left to wait here.
 */
export async function queuePersonMail(
  executor: SqlExecutor,
  mails: readonly PersonMail[],
): Promise<void> {
  await addJobs(
    executor,
    mails.map((mail) => ({
      task: TASKS.personMail,
      payload: { id: randomUUID(), ...mail },
    })),
  );
}

export type PersonMailDeps = {
  db: Database;
  smtp: SmtpConfig;
  log: (error: unknown, message: string) => void;
};

/**
 * One try of one mail. Nothing goes to a program, which has no mailbox (ADR
 * 0269), to an account deleted since, to one disabled since unless the mail is about that, or once mail is no longer
 * set up. A try the relay did not take throws, and the queue tries again
 * later, unless the relay refused the mail for good or this was the last
 * try: such a mail is counted, logged and dropped, its text not kept.
 */
async function deliverPersonMail(
  deps: PersonMailDeps,
  payload: PersonMailPayload,
  tries: { last: boolean },
): Promise<"sent" | "dropped" | "refused" | "gave_up"> {
  if (!smtpReady(deps.smtp)) return "dropped";
  const account = await deps.db
    .selectFrom("users")
    .select(["email", "disabledAt"])
    .where("id", "=", payload.userId)
    .where("id", "<>", ERASED_USER_ID)
    .where("program", "=", false)
    .executeTakeFirst();
  if (!account) return "dropped";
  if (account.disabledAt !== null && !payload.toDisabled) return "dropped";
  const voice = await readAccountVoice(deps.db, payload.userId);
  try {
    await sendMail(deps.smtp, voice, {
      to: payload.to ?? account.email,
      subject: payload.subject,
      text: payload.text,
      id: payload.id,
    });
    return "sent";
  } catch (error) {
    if (refusedForGood(error)) {
      mailFailedCounted("refused");
      deps.log(error, "mail refused by the relay");
      return "refused";
    }
    if (tries.last) {
      mailFailedCounted("gave_up");
      deps.log(error, "mail given up after its last try");
      return "gave_up";
    }
    mailFailedCounted("retried");
    throw error;
  }
}

/** The queue's task: one try, told whether it is the last. */
export function personMailTask(deps: () => Promise<PersonMailDeps>): Task {
  return async (payload, helpers) => {
    await deliverPersonMail(
      await deps(),
      personMailPayloadSchema.parse(payload),
      { last: helpers.job.attempts >= helpers.job.max_attempts },
    );
  };
}
