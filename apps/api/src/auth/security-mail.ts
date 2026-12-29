/**
 * The mails that keep a person told about their account (ADR 0043): a
 * lock, a changed password or address, removed second factors, and a reset
 * link.
 * Without email set up, nothing is sent. A notice of what already
 * happened is queued and never throws; a link or a code someone waits for
 * is sent at once, and a failed send throws: the caller decides.
 */
import { trimEndRun } from "@tableurdb/core";
import type { KeyRing } from "./key-ring.js";
import type { Database } from "@tableurdb/db";
import { resolveSmtp } from "../integrations/smtp.js";
import { sendMail, smtpReady, type SmtpConfig } from "../mail.js";
import {
  accountExistsMailBody,
  accountExistsMailSubject,
  addressCodeMailBody,
  addressTakenMailBody,
  emailOtpMailBody,
  emailOtpMailSubject,
  type MailLocale,
  type MailVoice,
  resetMailBody,
  resetMailSubject,
  signupMailBody,
  signupMailSubject,
  securityMailBody,
  securityMailSubject,
  type SecurityNotice,
  welcomeMailBody,
  welcomeMailSubject,
} from "../mail-i18n.js";
import { queuePersonMail } from "../notify/person-mail.js";
import { channelsFor } from "../notify/person-preferences.js";
import { readAccountVoice, readMailVoice } from "../settings.js";
import { signupLinkUrl } from "./signup-requests.js";

export type SecurityMailDeps = {
  db: Database;
  env: SmtpConfig & { PUBLIC_URL: string; AUTH_ENCRYPTION_KEY: KeyRing };
  log: { error: (object: object, message: string) => void };
};

async function recipient(
  deps: SecurityMailDeps,
  userId: string,
): Promise<{ to: string; voice: MailVoice; smtp: SmtpConfig } | null> {
  const { config: smtp } = await resolveSmtp(deps.db, deps.env);
  if (!smtpReady(smtp)) return null;
  const [user, voice] = await Promise.all([
    deps.db
      .selectFrom("users")
      .select("email")
      .where("id", "=", userId)
      .executeTakeFirst(),
    readAccountVoice(deps.db, userId),
  ]);
  if (!user) return null;
  return { to: user.email, voice, smtp };
}

/** A notice a person may take by mail or not. */
type ChosenNotice = Exclude<SecurityNotice, { kind: "address_changed" }>;

/** Maps a security notice to the person-event catalogue (ADR 0123). */
function securityEvent(
  notice: ChosenNotice,
):
  | "locked"
  | "password_changed"
  | "factors_removed"
  | "factor_added"
  | "sso_linked"
  | "inactive_soon"
  | "inactive_disabled" {
  return notice.kind;
}

/**
 * Tells the person what happened to their account, disabled or not: the
 * mail is queued, and tried again while the relay does not take it
 * (`notify/person-mail.ts`). Answers whether one was.
 */
export async function sendSecurityNotice(
  deps: SecurityMailDeps,
  userId: string,
  notice: ChosenNotice,
): Promise<boolean> {
  try {
    const channels = await channelsFor(deps.db, userId, securityEvent(notice));
    if (!channels.includes("email_immediate")) return false;
    const { config: smtp } = await resolveSmtp(deps.db, deps.env);
    if (!smtpReady(smtp)) return false;
    const voice = await readAccountVoice(deps.db, userId);
    await queuePersonMail(deps.db, [
      {
        userId,
        subject: securityMailSubject(voice, notice),
        text: securityMailBody(voice, notice),
        toDisabled: true,
      },
    ]);
    return true;
  } catch (error) {
    deps.log.error({ err: error, notice: notice.kind }, "security mail failed");
    return false;
  }
}

/**
 * Tells the address an account had that it is no longer its own, with
 * whatever changes it. Nobody chooses not to get it: whoever took the
 * account could, and would be the only one told.
 */
export async function queueAddressChanged(
  tx: Database,
  account: { userId: string; address: string },
): Promise<void> {
  const voice = await readAccountVoice(tx, account.userId);
  const notice = { kind: "address_changed" } as const;
  await queuePersonMail(tx, [
    {
      userId: account.userId,
      to: account.address,
      subject: securityMailSubject(voice, notice),
      text: securityMailBody(voice, notice),
      toDisabled: true,
    },
  ]);
}

/**
 * Sends a reset link to the account's own address and returns it, or null
 * without email set up. A failed send throws: the caller decides.
 */
export async function sendResetLink(
  deps: SecurityMailDeps,
  userId: string,
  input: { token: string; expiresAt: Date; byAdmin: boolean },
): Promise<string | null> {
  const to = await recipient(deps, userId);
  if (!to) return null;
  await sendMail(to.smtp, to.voice, {
    to: to.to,
    subject: resetMailSubject(to.voice),
    text: resetMailBody(to.voice, {
      link: resetLinkUrl(deps.env.PUBLIC_URL, input.token),
      expiresAt: input.expiresAt,
      byAdmin: input.byAdmin,
    }),
  });
  return to.to;
}

/**
 * Mails the first link of an account an administrator created, in the
 * instance's language, and returns the address, or null without email set
 * up. A failed send throws: the caller decides.
 */
export async function sendWelcome(
  deps: SecurityMailDeps,
  userId: string,
  input: { token: string; expiresAt: Date; creatorName: string },
): Promise<string | null> {
  const to = await recipient(deps, userId);
  if (!to) return null;
  await sendMail(to.smtp, to.voice, {
    to: to.to,
    subject: welcomeMailSubject(to.voice),
    text: welcomeMailBody(to.voice, {
      creatorName: input.creatorName,
      link: resetLinkUrl(deps.env.PUBLIC_URL, input.token),
      expiresAt: input.expiresAt,
    }),
  });
  return to.to;
}

export function resetLinkUrl(publicUrl: string, token: string): string {
  return `${trimEndRun(publicUrl, "/")}/reset/${token}`;
}

/**
 * Mails the account a code for its second factor (ADR 0085). False where
 * mail is not set up or the account is gone; a send the mail server
 * refuses throws.
 */
export async function sendEmailOtpMail(
  deps: SecurityMailDeps,
  userId: string,
  input: { code: string; expiresAt: Date; purpose: "enroll" | "login" },
): Promise<boolean> {
  const to = await recipient(deps, userId);
  if (!to) return false;
  await sendMail(to.smtp, to.voice, {
    to: to.to,
    subject: emailOtpMailSubject(to.voice, input.purpose),
    text: emailOtpMailBody(to.voice, input),
  });
  return true;
}

/**
 * Mails the address an account asks to move to: its code, or, where the
 * address has an account already, word of the attempt and no code. False
 * without email set up; a send the mail server refuses throws.
 */
export async function sendAddressMail(
  deps: SecurityMailDeps,
  userId: string,
  input: { to: string; code: { code: string; expiresAt: Date } | null },
): Promise<boolean> {
  const account = await recipient(deps, userId);
  if (!account) return false;
  const { smtp, voice } = account;
  await sendMail(smtp, voice, {
    to: input.to,
    ...(input.code
      ? {
          subject: emailOtpMailSubject(voice, "enroll"),
          text: addressCodeMailBody(voice, input.code),
        }
      : {
          subject: accountExistsMailSubject(voice),
          text: addressTakenMailBody(voice, {
            loginUrl: `${trimEndRun(deps.env.PUBLIC_URL, "/")}/login`,
          }),
        }),
  });
  return true;
}

/**
 * Mails what a sign-up calls for to the address it names, in the language
 * the page was in (ADR 0058): its link, or, for an address that has an
 * account, word of the attempt. Returns false without email set up; a
 * failed send throws.
 */
export async function sendSignupMail(
  deps: SecurityMailDeps,
  input: { to: string; locale: MailLocale } & (
    { kind: "link"; token: string; expiresAt: Date } | { kind: "exists" }
  ),
): Promise<boolean> {
  const { config: smtp } = await resolveSmtp(deps.db, deps.env);
  if (!smtpReady(smtp)) return false;
  const publicUrl = trimEndRun(deps.env.PUBLIC_URL, "/");
  const voice = await readMailVoice(deps.db, input.locale);
  await sendMail(
    smtp,
    voice,
    input.kind === "link"
      ? {
          to: input.to,
          subject: signupMailSubject(voice),
          text: signupMailBody(voice, {
            link: signupLinkUrl(publicUrl, input.token),
            expiresAt: input.expiresAt,
          }),
        }
      : {
          to: input.to,
          subject: accountExistsMailSubject(voice),
          text: accountExistsMailBody(voice, {
            loginUrl: `${publicUrl}/login`,
          }),
        },
  );
  return true;
}
