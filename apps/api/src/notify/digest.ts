/**
 * Sends queued daily and weekly digests through the instance mail relay
 * (ADR 0123). One mail per person per period, listing what waited.
 */
import {
  ceilingOf,
  effectiveTableRole,
  nextScheduleRun,
  type PersonChannel,
  roleGrants,
  tableRules,
  trimEndRun,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { loadBindings } from "../auth/access.js";
import type { KeyRing } from "../auth/key-ring.js";
import { readerEngine } from "../data/acl.js";
import { liveBase, liveTable } from "../data/live.js";
import { resolveSmtp } from "../integrations/smtp.js";
import {
  automationMessage,
  hasSubject,
  moment,
  notificationSubject,
  phrase,
  subjectSeparator,
  type MailVoice,
  type NoticeData,
} from "../mail-i18n.js";
import { sendMail, smtpReady, type SmtpConfig } from "../mail.js";
import { rowsRead } from "../notifications.js";
import { readAccountVoices } from "../settings.js";
import { displayNames } from "./deliver-person.js";
import { channelsByEvent, readDefaultChannels } from "./person-preferences.js";
import { unsubscribeUrl } from "./unsubscribe.js";

/** The lines one digest lists; it counts the rest. */
export const DIGEST_LINES = 50;

/** What waits longer, mail off or an address gone, is no longer sent. */
const DIGEST_KEEP_DAYS = ceilingOf("retention.digest_days");

export type DigestDeps = {
  db: Database;
  env: SmtpConfig & { PUBLIC_URL: string; AUTH_ENCRYPTION_KEY: KeyRing };
  log: (error: unknown, message: string) => void;
};

type DigestItem = {
  event: string;
  payload: unknown;
  createdAt: Date;
  /** What who did it is called now; nothing for one erased, or nobody. */
  actor?: string | undefined;
};

/** What a notice waited with: written from its data, text by text. */
function heldBy(item: { payload: unknown }): NoticeData {
  return (item.payload ?? {}) as NoticeData;
}

/** The channel each digest is chosen by. */
const CHANNEL = { daily: "email_daily", weekly: "email_weekly" } as const;

/**
 * The mail a waiting notice leaves by, as its reader chooses now: the digest
 * it waits for; where they left it, another they chose in its place. None
 * where they stopped it, or keep a mail that tells them of it already.
 */
function leavesBy(
  item: { period: string; payload: unknown },
  chosen: readonly PersonChannel[],
): PersonChannel | undefined {
  const own = CHANNEL[item.period as keyof typeof CHANNEL];
  if (chosen.includes(own)) return own;
  const told = heldBy(item).mails?.split(" ") ?? [];
  if (chosen.some((by) => told.includes(by))) return undefined;
  return (["email_daily", "email_weekly", "email_immediate"] as const).find(
    (by) => chosen.includes(by),
  );
}

/**
 * One notice of a digest: when, then what its mail would say, in the
 * reader's language and on one line; under it, where it leads.
 */
export function digestLine(voice: MailVoice, item: DigestItem): string {
  const held: NoticeData = { ...heldBy(item), actor: item.actor };
  const what =
    held.subject ??
    automationMessage(voice, item.event, held)?.replace(/\s+/g, " ") ??
    (hasSubject(item.event)
      ? notificationSubject(voice, item.event, held)
      : item.event);
  const line = `- ${moment(voice, item.createdAt)} — ${what}`;
  return held.link ? `${line}\n  ${held.link}` : line;
}

/** The whole text of one person's digest. */
export function digestText(
  voice: MailVoice,
  period: "daily" | "weekly",
  items: readonly DigestItem[],
  settingsUrl: string,
  stopUrl: string,
): string {
  const shown = items.slice(0, DIGEST_LINES);
  const more = items.length - shown.length;
  const count = String(items.length);
  const extra = String(more);
  const daily = period === "daily";
  const intro = phrase(voice.locale, {
    en: `What waited for you (${count}):`,
    fr: `Ce qui vous attendait (${count})\u00a0:`,
    de: `Was auf Sie gewartet hat (${count}):`,
    es: `Lo que le esperaba (${count}):`,
    pt: `O que o esperava (${count}):`,
  });
  const rest =
    more > 0
      ? [
          phrase(voice.locale, {
            en: `… and ${extra} more.`,
            fr: `… et ${extra} de plus.`,
            de: `… und ${extra} weitere.`,
            es: `… y ${extra} más.`,
            pt: `… e mais ${extra}.`,
          }),
        ]
      : [];
  const settings = phrase(voice.locale, {
    en: `Your preferences: ${settingsUrl}`,
    fr: `Vos préférences\u00a0: ${settingsUrl}`,
    de: `Ihre Einstellungen: ${settingsUrl}`,
    es: `Sus preferencias: ${settingsUrl}`,
    pt: `As suas preferências: ${settingsUrl}`,
  });
  const stop = phrase(voice.locale, {
    en: `Stop this ${period} digest: ${stopUrl}`,
    fr: `Ne plus recevoir ce résumé ${daily ? "quotidien" : "hebdomadaire"}\u00a0: ${stopUrl}`,
    de: `Diese ${daily ? "tägliche" : "wöchentliche"} Zusammenfassung nicht mehr erhalten: ${stopUrl}`,
    es: `Dejar de recibir este resumen ${daily ? "diario" : "semanal"}: ${stopUrl}`,
    pt: `Deixar de receber este resumo ${daily ? "diário" : "semanal"}: ${stopUrl}`,
  });
  return [
    intro,
    "",
    ...shown.map((item) => digestLine(voice, item)),
    ...rest,
    "",
    settings,
    stop,
  ].join("\n");
}

/**
 * The items of one person's digest they may still read when it is sent:
 * a notice of a table they no longer read, of a row their rules now keep
 * from them, or of a table or a base gone, waited up to a week and is
 * dropped, not mailed (ADR 0123). Those of a client's table whose rows
 * cannot be asked now wait for the next digest: `unasked`.
 */
async function stillReadable<
  Item extends {
    tableId: string | null;
    rowId: string | null;
    payload: unknown;
  },
>(
  db: Database,
  userId: string,
  queued: readonly Item[],
  log: DigestDeps["log"],
): Promise<{ kept: Item[]; unasked: Item[] }> {
  // Deleted for good, a table leaves its notices without it: what they
  // waited with still names it.
  const items = queued.filter(
    (item) => item.tableId !== null || heldBy(item).tableId === undefined,
  );
  const named = [
    ...new Set(items.flatMap((item) => (item.tableId ? [item.tableId] : []))),
  ];
  if (named.length === 0) return { kept: items, unasked: [] };
  const [tables, bindings] = await Promise.all([
    db
      .selectFrom("dataTables")
      .innerJoin("bases", "bases.id", "dataTables.baseId")
      .select(["dataTables.id", "dataTables.baseId"])
      .where("dataTables.id", "in", named)
      .where(liveTable())
      .where(liveBase())
      .execute(),
    loadBindings(db, userId),
  ]);
  const readable = new Set<string>();
  const unread = new Set<Item>();
  const unasked: Item[] = [];
  for (const table of tables) {
    const role = effectiveTableRole(bindings, table.id, table.baseId);
    if (!roleGrants(role, "rows.read")) continue;
    readable.add(table.id);
    if (!tableRules(bindings, table.id, table.baseId)) continue;
    const ofRows = items.filter(
      (item) => item.tableId === table.id && item.rowId !== null,
    );
    if (ofRows.length === 0) continue;
    try {
      const { engine } = await readerEngine(db, table.id, { userId, bindings });
      const read = await rowsRead(
        db,
        engine,
        ofRows.flatMap((item) => item.rowId ?? []),
      );
      for (const item of ofRows) {
        if (item.rowId !== null && !read.has(item.rowId)) unread.add(item);
      }
    } catch (error) {
      log(error, "notification digest: rows not asked");
      for (const item of ofRows) unread.add(item);
      unasked.push(...ofRows);
    }
  }
  return {
    kept: items.filter(
      (item) =>
        item.tableId === null ||
        (readable.has(item.tableId) && !unread.has(item)),
    ),
    unasked,
  };
}

/**
 * Whether a tick of each hour is the one a period's digest leaves on: the
 * first from eight in the morning where the instance is, on Monday for a week.
 */
export function digestLeaves(
  period: "daily" | "weekly",
  tick: Date,
  timeZone: string,
): boolean {
  const next = nextScheduleRun(
    {
      type: "schedule",
      every: period === "daily" ? "day" : "week",
      weekday: 1,
      at: "08:00",
      timeZone,
    },
    new Date(tick.getTime() - 3_600_000),
  );
  return next <= tick;
}

export async function sendDigests(
  deps: DigestDeps,
  period: "daily" | "weekly",
): Promise<number> {
  await deps.db
    .deleteFrom("notificationDigestItems")
    .where(
      "createdAt",
      "<",
      new Date(Date.now() - DIGEST_KEEP_DAYS * 86_400_000),
    )
    .execute();
  const { config: smtp } = await resolveSmtp(deps.db, deps.env);
  if (!smtpReady(smtp)) return 0;
  // Who has notices waiting, then each one's in turn: read at once, every
  // person's were held together until the last mail.
  const users = await deps.db
    .selectFrom("notificationDigestItems as i")
    .innerJoin("users as u", "u.id", "i.userId")
    .select(["u.id", "u.email"])
    .where("u.disabledAt", "is", null)
    .distinct()
    .execute();
  if (users.length === 0) return 0;
  const voiceOf = await readAccountVoices(
    deps.db,
    users.map((user) => user.id),
  );
  const origin = trimEndRun(deps.env.PUBLIC_URL, "/");
  const settingsUrl = `${origin}/settings#notifications`;
  const daily = period === "daily";
  const channel = CHANNEL[period];
  const other = CHANNEL[daily ? "weekly" : "daily"];
  const defaults = await readDefaultChannels(deps.db);
  let sent = 0;
  for (const user of users) {
    const chosen = await channelsByEvent(deps.db, user.id, defaults);
    // What waits for the other digest is read where this one took its place.
    const both = [...chosen.values()].some(
      (by) => by.includes(channel) && !by.includes(other),
    );
    const voice = voiceOf(user.id);
    const subject = `${voice.name}${subjectSeparator(voice.locale)}${phrase(
      voice.locale,
      {
        en: `${period} digest`,
        fr: `résumé ${daily ? "quotidien" : "hebdomadaire"}`,
        de: `${daily ? "tägliche" : "wöchentliche"} Zusammenfassung`,
        es: `resumen ${daily ? "diario" : "semanal"}`,
        pt: `resumo ${daily ? "diário" : "semanal"}`,
      },
    )}`;
    const queued = await deps.db
      .selectFrom("notificationDigestItems")
      .select([
        "id",
        "event",
        "period",
        "payload",
        "createdAt",
        "tableId",
        "rowId",
      ])
      .where("userId", "=", user.id)
      .where("period", "in", both ? ["daily", "weekly"] : [period])
      .orderBy("createdAt", "asc")
      .execute();
    // What waited for a digest stopped since, by its link or its page, goes
    // with it: none leaves once someone was told that none will. What they
    // are told of at once from now on leaves in the last of its digest.
    const due: typeof queued = [];
    const stopped: typeof queued = [];
    for (const item of queued) {
      const own = item.period === period;
      const by = leavesBy(item, chosen.get(item.event) ?? []);
      if (by === channel || (own && by === "email_immediate")) due.push(item);
      else if (own && !by) stopped.push(item);
    }
    const { kept, unasked } = await stillReadable(
      deps.db,
      user.id,
      due,
      deps.log,
    );
    const waiting = new Set([...kept, ...unasked]);
    const dropped = [...stopped, ...due.filter((item) => !waiting.has(item))];
    if (dropped.length > 0) {
      await deps.db
        .deleteFrom("notificationDigestItems")
        .where(
          "id",
          "in",
          dropped.map((item) => item.id),
        )
        .execute();
    }
    if (kept.length === 0) continue;
    const names = await displayNames(
      deps.db,
      kept.map((item) => heldBy(item).actorId),
    );
    const list = kept.map((item) => ({
      ...item,
      actor: names.get(heldBy(item).actorId ?? ""),
    }));
    // The digest's own link stops the digest, every kind of notice in it.
    const stopUrl = unsubscribeUrl(origin, deps.env.AUTH_ENCRYPTION_KEY, {
      userId: user.id,
      event: null,
      channel,
    });
    try {
      await sendMail(smtp, voice, {
        to: user.email,
        subject,
        text: digestText(voice, period, list, settingsUrl, stopUrl),
      });
      sent += 1;
    } catch (error) {
      deps.log(error, "notification digest mail failed");
      continue;
    }
    await deps.db
      .deleteFrom("notificationDigestItems")
      .where(
        "id",
        "in",
        list.map((item) => item.id),
      )
      .execute();
  }
  return sent;
}
