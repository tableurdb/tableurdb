import { isLoopback } from "./env.js";
import nodemailer from "nodemailer";
import { AppError, isProgramAddress } from "@tableurdb/core";

export type SmtpConfig = {
  SMTP_HOST?: string;
  SMTP_PORT?: number;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  SMTP_FROM?: string;
  /** Pasted or env CA so a private relay verifies (ADR 0139). */
  SMTP_TLS_CA?: string;
};

export function smtpReady(config: SmtpConfig): boolean {
  return Boolean(config.SMTP_HOST && config.SMTP_FROM);
}

/**
 * Encrypted and verified (ADR 0030): TLS from the start on 465, STARTTLS
 * required elsewhere; a relay on this machine may skip it. Waits are
 * bounded, so a relay that stops answering does not hold a worker or the
 * settings page.
 */
function transportFor(config: SmtpConfig & { SMTP_HOST: string }) {
  const implicit = config.SMTP_PORT === 465;
  return nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT ?? 587,
    secure: implicit,
    requireTLS: !implicit && !isLoopback(config.SMTP_HOST),
    tls: {
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      ...(config.SMTP_TLS_CA ? { ca: config.SMTP_TLS_CA } : {}),
    },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    auth:
      config.SMTP_USER && config.SMTP_PASSWORD
        ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD }
        : undefined,
  });
}

/** Who a mail is from and how it closes: the instance's voice (ADR 0072). */
type MailIdentity = {
  /** Before the sender's address; null leaves the address alone. */
  sender: string | null;
  signature: string | null;
};

/** One address and nothing beside it; a relay's own network may have no dot. */
const ONE_ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+$/;

/**
 * A sender read as it is written, an address alone or after a name
 * ("Name <a@b>", the name in quotes or not); null when it is neither. The
 * mail library makes an address out of anything: two of them, or a line
 * end, left as one that nobody holds.
 */
export function senderOf(
  from: string,
): { name: string; address: string } | null {
  const [, name = "", inside] = /^([^<>]*)<([^<>]*)>$/.exec(from.trim()) ?? [];
  const address = (inside ?? from).trim();
  if (/\p{Cc}/u.test(from.trim()) || !ONE_ADDRESS.test(address)) return null;
  return { name: name.trim().replace(/^"(.*)"$/, "$1"), address };
}

/** The address of a sender that may already carry a name. */
function addressOf(from: string): string {
  return senderOf(from)?.address ?? from.trim();
}

/** The sender as the mailer takes it: it encodes the name for the header. */
export function mailFrom(
  from: string,
  identity: MailIdentity,
): string | { name: string; address: string } {
  if (identity.sender) {
    return { name: identity.sender, address: addressOf(from) };
  }
  // Given apart, a name keeps the comma that would end it in a list.
  const sender = senderOf(from);
  return sender?.name ? sender : (sender?.address ?? from);
}

/** The text with the instance's signature under it, after "-- " alone. */
export function signedText(text: string, identity: MailIdentity): string {
  return identity.signature
    ? `${text.trimEnd()}\n\n-- \n${identity.signature}`
    : text;
}

/** A mail to send. */
type OutgoingMail = {
  to: string;
  /** Who else is sent it, seen by all; none when absent. */
  cc?: string;
  /**
   * Whom this sending is for, when it is not for all of them: the mail is
   * the same, and names them all. The relay takes a mail as soon as it takes
   * one recipient: sent at once, one refused by whom it is written to would
   * pass for sent, a copy having left.
   */
  only?: "to" | "cc";
  /** Where an answer goes, when it is not to the sender. */
  replyTo?: string;
  subject: string;
  text: string;
  /** What goes with it, read whole: a file cut short would leave as one. */
  files?: readonly { filename: string; mime: string; bytes: Buffer }[];
  /**
   * For a mail that may be sent again, the same each time: it is its
   * Message-ID, so a reader the relay gave it to twice shows it once.
   */
  id?: string;
  /**
   * For a mail that goes where someone pointed it (an automation's, a
   * webhook's, a channel's): it does not say it is automatic. Such a
   * mailbox may be a program's, and some leave aside a mail that says so.
   */
  unmarked?: true;
};

/**
 * Every mail leaves here, under the instance's voice: its sender name and
 * its signature are added once, for all of them. It says that a program
 * wrote it (`Auto-Submitted`, RFC 3834): a mailbox's out-of-office rule
 * answers a person's mail, and answered each of these to the instance's
 * own address. A program's address leads to no mailbox (ADR 0269): it is
 * left out and counted as the relay counts one it refuses.
 */
export async function sendMail(
  config: SmtpConfig,
  identity: MailIdentity,
  message: OutgoingMail,
): Promise<{ refused: number }> {
  const { SMTP_HOST, SMTP_FROM } = config;
  if (!SMTP_HOST || !SMTP_FROM) {
    throw new AppError("smtp_not_configured");
  }
  const to = withoutPrograms(message.to);
  const cc = withoutPrograms(message.cc ?? "");
  const reached =
    message.only === "to" ? [to] : message.only === "cc" ? [cc] : [to, cc];
  const recipients = reached.map((one) => one.kept).filter(Boolean);
  if (recipients.length === 0) throw new AppError("program_account");
  const transport = transportFor({ ...config, SMTP_HOST });
  try {
    const sent = await transport.sendMail({
      from: mailFrom(SMTP_FROM, identity),
      to: to.kept,
      ...(cc.kept ? { cc: cc.kept } : {}),
      ...(message.only
        ? { envelope: { from: addressOf(SMTP_FROM), to: recipients } }
        : {}),
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      subject: message.subject,
      text: signedText(message.text, identity),
      ...(message.files?.length
        ? {
            attachments: message.files.map(({ filename, mime, bytes }) => ({
              filename,
              contentType: mime,
              content: bytes,
            })),
          }
        : {}),
      ...(message.id
        ? { messageId: `<${message.id}@${hostOf(addressOf(SMTP_FROM))}>` }
        : {}),
      ...(message.unmarked
        ? {}
        : { headers: { "Auto-Submitted": "auto-generated" } }),
    });
    // The relay took it for the others: refused for all, it throws.
    return {
      refused: reached.reduce(
        (sum, one) => sum + one.left,
        sent.rejected.length,
      ),
    };
  } finally {
    transport.close();
  }
}

/** Addresses parted by commas, those of programs left out and counted. */
function withoutPrograms(addresses: string): { kept: string; left: number } {
  const all = addresses.split(",");
  const kept = all.filter((address) => !isProgramAddress(address));
  return { kept: kept.join(",").trim(), left: all.length - kept.length };
}

/** What follows the "@" of an address; the address itself if it has none. */
function hostOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1);
}

/**
 * Whether the relay refused this very mail for good: its recipient or its
 * content, with an answer that sending it again would get again. Anything
 * else may pass later, and is the instance's or the relay's to put right:
 * no answer, a connection that cannot be encrypted, an account or a sender
 * the relay refuses, a mailbox that says "not now".
 */
export function refusedForGood(error: unknown): boolean {
  const { permanent, command } =
    error && typeof error === "object"
      ? (error as { permanent?: unknown; command?: unknown })
      : {};
  return permanent === true && (command === "RCPT TO" || command === "DATA");
}

/**
 * Whether the relay certainly did not take this mail, and may take it
 * later: it was not reached, or it answered "not now". A connection lost
 * once the mail was given says neither, and a second one might be read.
 */
export function mailNotTaken(error: unknown): boolean {
  const { permanent, code, syscall } =
    error && typeof error === "object"
      ? (error as { permanent?: unknown; code?: unknown; syscall?: unknown })
      : {};
  return permanent === false || code === "EDNS" || syscall === "connect";
}

/**
 * What a mail server's refusal is called, from the mail library's code
 * for it: nothing answers, the connection cannot be encrypted and
 * verified, or the account is refused. Told "invalid settings" for all
 * three, an administrator checks the password of a server whose
 * certificate was the matter.
 */
export function smtpRefusal(
  error: unknown,
): "smtp_unreachable" | "smtp_tls" | "smtp_account" | "invalid_smtp" {
  const { code, syscall } =
    error && typeof error === "object"
      ? (error as { code?: unknown; syscall?: unknown })
      : {};
  if (code === "EAUTH") return "smtp_account";
  if (code === "ETLS") return "smtp_tls";
  // A socket the system refused (nothing listens, no route) never reached
  // the server. One that fails with nothing of the system in it failed
  // in TLS: a certificate that is not trusted, a port that speaks none.
  if (code === "ESOCKET") {
    return typeof syscall === "string" ? "smtp_unreachable" : "smtp_tls";
  }
  if (code === "EDNS" || code === "ETIMEDOUT" || code === "ECONNECTION") {
    return "smtp_unreachable";
  }
  return "invalid_smtp";
}

/**
 * Asks the relay to prove it takes mail with these settings: it answers,
 * speaks TLS, and accepts the account. Nothing is sent.
 */
export async function verifySmtp(config: SmtpConfig): Promise<void> {
  const { SMTP_HOST } = config;
  if (!SMTP_HOST || !config.SMTP_FROM) {
    throw new AppError("smtp_not_configured");
  }
  const transport = transportFor({ ...config, SMTP_HOST });
  try {
    await transport.verify();
  } catch (error) {
    throw new AppError(smtpRefusal(error), {
      cause: error instanceof Error ? error : undefined,
    });
  } finally {
    transport.close();
  }
}
