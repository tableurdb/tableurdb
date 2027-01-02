/**
 * Delivers person notifications once preferences and authorization are
 * known (ADR 0123): the bell, a mail at once, or the digest. The mail is
 * queued here and sent by a worker (ADR 0220): whatever told the person
 * does not wait for the relay.
 */
import {
  channelIsOptional,
  personEvent,
  type PersonChannel,
  type PersonEvent,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { KeyRing } from "../auth/key-ring.js";
import { ERASED_USER_ID } from "../data/erasure.js";
import {
  type MailVoice,
  notificationMailBody,
  notificationMailSubject,
  unsubscribeLine,
} from "../mail-i18n.js";
import { smtpReady, type SmtpConfig } from "../mail.js";
import type { Publisher } from "../realtime/bus.js";
import { publishNotices } from "../realtime/channels.js";
import { readAccountVoices } from "../settings.js";
import { queuePersonMail, type PersonMail } from "./person-mail.js";
import { channelsForMany, mutedKeys } from "./person-preferences.js";
import { unsubscribeUrl } from "./unsubscribe.js";

/** Bell kinds that also live in the person-event catalogue. */
export type BellKind =
  | "mention"
  | "reply"
  | "assigned"
  | "automation"
  | "automation_failed"
  | "webhook_disabled"
  | "webhook_failing"
  | "author_gone"
  | "restore_point_failed"
  | "row_changed"
  | "proposal"
  | "role_given"
  | "owner_named"
  | "role_ending"
  | "access_review"
  | "account_locked"
  | "admin_access"
  | "acting_as"
  | "acting_as_bases";

export type PersonNotice = {
  userId: string;
  event: PersonEvent;
  /** When set, a bell row is written for in-app channel. */
  bellKind?: BellKind;
  actorId?: string | null;
  tableId?: string | null;
  baseId?: string | null;
  rowId?: string | null;
  commentId?: string | null;
  data?: Record<string, string>;
  /** What the notice leads to: said in its mail and under its digest line. */
  link?: string;
  /**
   * Subject and body of a mail that is not a table notification, written
   * in the voice of the person it goes to (ADR 0219).
   */
  mail?: (voice: MailVoice) => { subject: string; text: string };
};

export type DeliverDeps = {
  db: Database;
  bus: Publisher;
  smtp: SmtpConfig;
  webOrigin: string;
  log: (error: unknown, message: string) => void;
  keys?: KeyRing;
};

/**
 * Applies preferences, mutes, then delivers. Callers that deal with a
 * table must already have dropped people who cannot read it. A disabled
 * account is told nothing, as its digest sends it nothing.
 */
export async function deliverPersonNotices(
  deps: DeliverDeps,
  told: readonly PersonNotice[],
): Promise<number> {
  const notices = await enabledOnly(deps.db, told);
  if (notices.length === 0) return 0;
  const byEvent = new Map<PersonEvent, PersonNotice[]>();
  for (const notice of notices) {
    const list = byEvent.get(notice.event) ?? [];
    list.push(notice);
    byEvent.set(notice.event, list);
  }
  const accepted: Array<PersonNotice & { channels: PersonChannel[] }> = [];
  const userIds = [...new Set(notices.map((notice) => notice.userId))];
  const muted = await mutedKeys(deps.db, userIds, notices);

  for (const [event, group] of byEvent) {
    const definition = personEvent(event);
    const channels = await channelsForMany(
      deps.db,
      group.map((notice) => notice.userId),
      event,
    );
    for (const notice of group) {
      const quiet =
        definition.scoped &&
        (muted.has(`${notice.userId}:t:${notice.tableId}`) ||
          muted.has(`${notice.userId}:b:${notice.baseId}`));
      // A mute keeps quiet what may be: what a person is always told of
      // their base still reaches them, by mail.
      const chosen = quiet
        ? definition.required
        : (channels.get(notice.userId) ?? []);
      if (chosen.length === 0) continue;
      accepted.push({ ...notice, channels: [...chosen] });
    }
  }
  if (accepted.length === 0) return 0;
  // Each reader's language, for what is written to them (ADR 0219): read
  // only when something is.
  const written = accepted.filter(
    (notice) =>
      notice.mail !== undefined || notice.channels.includes("email_immediate"),
  );
  const voiceOf =
    written.length === 0
      ? null
      : await readAccountVoices(
          deps.db,
          written.map((notice) => notice.userId),
        );

  const bell = accepted.filter(
    (notice) =>
      notice.channels.includes("in_app") && notice.bellKind !== undefined,
  );
  if (bell.length > 0) {
    await deps.db
      .insertInto("notifications")
      .values(
        bell.map((notice) => ({
          userId: notice.userId,
          kind: notice.bellKind as BellKind,
          actorId: notice.actorId ?? null,
          tableId: notice.tableId ?? null,
          rowId: notice.rowId ?? null,
          commentId: notice.commentId ?? null,
          data: notice.data ?? null,
        })),
      )
      .execute();
    for (const userId of new Set(bell.map((notice) => notice.userId))) {
      await publishNotices(deps.bus, userId, (error) => {
        deps.log(error, "notification publish failed");
      });
    }
  }

  const digest = accepted.flatMap((notice) => {
    // A notice with a mail of its own (a security one) keeps its subject:
    // the digest has no other words for it. Who did it, by their account:
    // named when the digest is written, unless they are erased by then, and
    // for the subjects that name them (`unnameNotices`). And its table,
    // whose own column is emptied when it is deleted for good. And the mails
    // it goes by, as its reader may choose others before it leaves.
    const payload = {
      ...notice.data,
      ...(notice.link ? { link: notice.link } : {}),
      ...(notice.tableId ? { tableId: notice.tableId } : {}),
      ...(notice.actorId ? { actorId: notice.actorId } : {}),
      mails: notice.channels.filter((by) => by !== "in_app").join(" "),
      ...(notice.mail && voiceOf
        ? { subject: notice.mail(voiceOf(notice.userId)).subject }
        : {}),
    };
    const rows: Array<{
      userId: string;
      event: PersonEvent;
      period: "daily" | "weekly";
      tableId: string | null;
      rowId: string | null;
      payload: Record<string, string>;
    }> = [];
    if (notice.channels.includes("email_daily")) {
      rows.push({
        userId: notice.userId,
        event: notice.event,
        period: "daily",
        tableId: notice.tableId ?? null,
        rowId: notice.rowId ?? null,
        payload,
      });
    }
    if (notice.channels.includes("email_weekly")) {
      rows.push({
        userId: notice.userId,
        event: notice.event,
        period: "weekly",
        tableId: notice.tableId ?? null,
        rowId: notice.rowId ?? null,
        payload,
      });
    }
    return rows;
  });
  if (digest.length > 0) {
    await deps.db
      .insertInto("notificationDigestItems")
      .values(digest)
      .execute();
  }

  const immediate = accepted.filter((notice) =>
    notice.channels.includes("email_immediate"),
  );
  if (immediate.length === 0 || !smtpReady(deps.smtp)) return accepted.length;

  // Written now, in each reader's language; sent by the queue, which tries
  // again a relay that does not take them (`person-mail.ts`).
  const names = await displayNames(
    deps.db,
    immediate.map((notice) => notice.actorId),
  );
  const mails: PersonMail[] = [];
  for (const notice of immediate) {
    if (!voiceOf) continue;
    const voice = voiceOf(notice.userId);
    // No way out offered for a notice the person cannot turn off.
    const unsub =
      deps.keys && channelIsOptional(notice.event, "email_immediate")
        ? unsubscribeUrl(deps.webOrigin, deps.keys, {
            userId: notice.userId,
            event: notice.event,
            channel: "email_immediate",
          })
        : undefined;
    if (notice.mail) {
      const mail = notice.mail(voice);
      mails.push({
        userId: notice.userId,
        subject: mail.subject,
        text: unsub
          ? `${mail.text}\n\n${unsubscribeLine(voice.locale, unsub)}`
          : mail.text,
      });
      continue;
    }
    if (!notice.link) continue;
    const data = {
      ...notice.data,
      actor: names.get(notice.actorId ?? ""),
    };
    const kind = (notice.bellKind ?? notice.event) as Parameters<
      typeof notificationMailSubject
    >[1];
    mails.push({
      userId: notice.userId,
      subject: notificationMailSubject(voice, kind, data),
      text: notificationMailBody(voice, kind, data, notice.link, unsub),
    });
  }
  await queuePersonMail(deps.db, mails);
  return accepted.length;
}

/** What these accounts are called: nothing for one erased, or none. */
export async function displayNames(
  db: Database,
  userIds: ReadonlyArray<string | null | undefined>,
): Promise<Map<string, string>> {
  const asked = [
    ...new Set(
      userIds.flatMap((id) => (id && id !== ERASED_USER_ID ? [id] : [])),
    ),
  ];
  if (asked.length === 0) return new Map();
  const accounts = await db
    .selectFrom("users")
    .select(["id", "displayName"])
    .where("id", "in", asked)
    .execute();
  return new Map(accounts.map((account) => [account.id, account.displayName]));
}

/** Of these notices, those someone reads: no disabled account, no program. */
async function enabledOnly(
  db: Database,
  notices: readonly PersonNotice[],
): Promise<readonly PersonNotice[]> {
  if (notices.length === 0) return notices;
  const enabled = await db
    .selectFrom("users")
    .select("id")
    .where("id", "in", [...new Set(notices.map((notice) => notice.userId))])
    .where("disabledAt", "is", null)
    .where("program", "=", false)
    .execute();
  const ids = new Set(enabled.map((row) => row.id));
  return notices.filter((notice) => ids.has(notice.userId));
}
