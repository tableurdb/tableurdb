/**
 * The instance settings administrators change (Administration > Settings
 * and Security), stored one key per row. A missing key takes its default.
 */
import {
  acceptedLocale,
  type InstanceSettings,
  isLocale,
  type InstanceSettingsPatch,
  madeNames,
  type MadeNames,
  parseInstanceSettings,
  sameDocument,
  settingsParted,
} from "@tableurdb/core";
import type { Database, Tx } from "@tableurdb/db";
import { sql } from "kysely";
import { recordAuthEvent } from "./auth/auth-events.js";
import { ReadMoved } from "./data/over-others.js";
import { mailVoice, type MailLocale, type MailVoice } from "./mail-i18n.js";

export async function readSettings(
  db: Database | Tx,
): Promise<InstanceSettings> {
  const rows = await db.selectFrom("instanceSettings").selectAll().execute();
  return parseInstanceSettings(
    Object.fromEntries(rows.map((row) => [row.key, row.value])),
  );
}

/**
 * The instance's voice in a mail, from its settings as they are now: for a
 * reader whose language is known, or in the instance's default.
 */
export async function readMailVoice(
  db: Database,
  preference?: MailLocale | null,
): Promise<MailVoice> {
  return mailVoice(await readSettings(db), preference);
}

/**
 * The voice mail to each of these accounts is written in: the language
 * its person reads the app in (ADR 0219), or the instance's default for
 * one whose app has not said it yet. One read of the settings and one of
 * the accounts, however many there are.
 */
export async function readAccountVoices(
  db: Database,
  userIds: readonly string[],
): Promise<(userId: string) => MailVoice> {
  const ids = [...new Set(userIds)];
  const [settings, accounts] = await Promise.all([
    readSettings(db),
    ids.length === 0
      ? []
      : db
          .selectFrom("users")
          .select(["id", "locale"])
          .where("id", "in", ids)
          .execute(),
  ]);
  const locales = new Map(
    accounts.map((row) => [
      row.id,
      row.locale !== null && isLocale(row.locale) ? row.locale : null,
    ]),
  );
  return (userId) => mailVoice(settings, locales.get(userId));
}

/** The voice of mail to one account: `readAccountVoices` for one. */
export async function readAccountVoice(
  db: Database,
  userId: string,
): Promise<MailVoice> {
  return (await readAccountVoices(db, [userId]))(userId);
}

/**
 * The settings every request's gates read (maintenance, second factor,
 * sessions, tokens), cached a few seconds. A write here clears the cache
 * at once; another process sees it within the TTL.
 */
export const GATE_TTL_MS = 5_000;
const gateCache = new WeakMap<
  Database,
  { at: number; value: Promise<InstanceSettings> }
>();

export function readGateSettings(db: Database): Promise<InstanceSettings> {
  const now = Date.now();
  const cached = gateCache.get(db);
  if (cached && now - cached.at <= GATE_TTL_MS) return cached.value;
  const value = readSettings(db);
  gateCache.set(db, { at: now, value });
  // A failed read is not kept.
  value.catch(() => {
    if (gateCache.get(db)?.value === value) gateCache.delete(db);
  });
  return value;
}

/**
 * The names TableurDB makes up for a request (a new table's grid, a copy):
 * in the language the app sends, else the instance's default. Background
 * work, which has no request, passes no header.
 */
export async function madeNamesFor(
  db: Database,
  acceptLanguage?: string | string[],
): Promise<MadeNames> {
  const asked = acceptedLocale(
    Array.isArray(acceptLanguage) ? acceptLanguage.join(",") : acceptLanguage,
  );
  return madeNames(asked ?? (await readGateSettings(db)).defaultLocale);
}

/**
 * Writes the keys a patch sets. Each key whose value changes is kept in
 * the sign-in trail (ADR 0043): who changed which setting, not the value.
 * Returns the keys that changed.
 */
export async function writeSettings(
  db: Database,
  userId: string,
  patch: InstanceSettingsPatch,
  ip?: string,
  /** From Administration's page, or with a token of its API (ADR 0086). */
  method: "admin" | "admin_token" = "admin",
  /**
   * The settings the patch was worked out from: one that holds several
   * things is not written once it is no longer as it was there (ADR 0311).
   */
  from?: InstanceSettings,
): Promise<Array<keyof InstanceSettings>> {
  const changed = await db.transaction().execute(async (tx) => {
    // One change after another: a setting never saved has no row to hold.
    await sql`select pg_advisory_xact_lock(hashtext('instance_settings'))`.execute(
      tx,
    );
    const current = await readSettings(tx);
    const keys: Array<keyof InstanceSettings> = [];
    // A JSON patch may still carry undefined keys at runtime.
    for (const [key, value] of Object.entries(patch) as Array<
      [keyof InstanceSettings, unknown]
    >) {
      if (value === undefined) continue;
      if (
        from &&
        settingsParted(key) &&
        !sameDocument(current[key], from[key])
      ) {
        throw new ReadMoved();
      }
      if (JSON.stringify(current[key]) !== JSON.stringify(value)) {
        keys.push(key);
      }
      if (value === null) {
        // A cleared setting (the banner) falls back to its default.
        await tx
          .deleteFrom("instanceSettings")
          .where("key", "=", key)
          .execute();
        continue;
      }
      // JSON text, cast by PostgreSQL: a bare string ("invite") is not JSON.
      const json = JSON.stringify(value);
      await tx
        .insertInto("instanceSettings")
        .values({ key, value: json, updatedBy: userId })
        .onConflict((conflict) =>
          conflict.column("key").doUpdateSet({
            value: json,
            updatedBy: userId,
            updatedAt: new Date(),
          }),
        )
        .execute();
    }
    for (const key of keys) {
      await recordAuthEvent(tx, {
        action: "settings_changed",
        actorId: userId,
        method,
        detail: key,
        ip,
      });
    }
    return keys;
  });
  gateCache.delete(db);
  return changed;
}
