/**
 * Backups reported and alerts kept in step (ROADMAP #17, #25), against a
 * real database and a mail server on the loopback.
 */
import { giveInstanceRole } from "./auth/instance-roles.test-helpers.js";
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  alertOptOuts,
  alertRecipients,
  lockAlertRecipients,
  checkAlerts as checkAndQueue,
  listBackups,
  listOpenAlerts,
  recordBackup,
  setAlertChoice,
  type AlertDeps,
} from "./alerts.js";
import type { FileStore } from "./files/index.js";
import { withAudit } from "./data/audit-context.js";
import { insertBase } from "./data/schema-ops.js";
import { alertLock } from "./auth/lock-alerts.js";
import { keyRing } from "./auth/key-ring.js";
import { clearSmtpCache, resolveSmtp } from "./integrations/smtp.js";
import { queuedMail } from "./notify/person-mail.test-helpers.js";
import { savePreference } from "./notify/person-preferences.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { fakeSmtp, mailText } from "./mail.test-helpers.js";
import { writeSettings } from "./settings.js";
import { createTestDatabase } from "./test-database.js";

const suffix = randomBytes(6).toString("hex");
const HOUR_MS = 3_600_000;
const start = new Date("2026-11-13T12:00:00Z");
const later = (hours: number) => new Date(start.getTime() + hours * HOUR_MS);

describe("alerts for administrators", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let deps: AlertDeps;
  let queued: ReturnType<typeof queuedMail>;
  let adminId = "";
  let certificate: string | null = null;
  let waiting: number | Error = 0;
  const ada = `ada-${suffix}@example.org`;
  const grace = `grace-${suffix}@example.org`;

  const kinds = async () =>
    (await listOpenAlerts(db)).map((alert) => alert.kind);
  /** The check, then the mails it queued, sent as the worker sends them. */
  const checkAlerts: typeof checkAndQueue = async (...asked) => {
    const open = await checkAndQueue(...asked);
    await queued.run();
    return open;
  };
  /** The mails received since the last look, by who got them. */
  const mailed = () => {
    const seen = smtp.received.splice(0);
    return seen.map((mail) => mail.to.join(",")).sort();
  };

  beforeAll(async () => {
    const created = await createTestDatabase("alerts");
    db = created.db;
    close = created.close;
    smtp = await fakeSmtp();
    const people = await db
      .insertInto("users")
      .values([
        { email: ada, displayName: "Ada" },
        { email: grace, displayName: "Grace" },
        {
          email: `gone-${suffix}@example.org`,
          displayName: "Gone",
          disabledAt: new Date(),
        },
        { email: `member-${suffix}@example.org`, displayName: "Member" },
      ])
      .returning("id")
      .execute();
    adminId = people[0]?.id ?? "";
    // Ada, Grace and the disabled one administer the instance.
    for (const person of people.slice(0, 3)) {
      await giveInstanceRole(db, person.id);
    }
    deps = {
      db,
      // Not a disk: there is no volume to measure.
      files: { driver: "s3" } as unknown as FileStore,
      env: {
        PUBLIC_URL: "https://grid.example.org",
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: smtp.port,
        SMTP_FROM: "grid@example.org",
      } as unknown as AlertDeps["env"],
      log: (error) => {
        throw error;
      },
      certificateExpires: () => certificate,
      indexesWaiting: () =>
        waiting instanceof Error
          ? Promise.reject(waiting)
          : Promise.resolve(waiting),
    };
    clearSmtpCache(db);
    queued = queuedMail(
      created,
      async () => (await resolveSmtp(db, deps.env)).config,
    );
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await queued.close();
    await close?.();
  });

  beforeEach(async () => {
    await db.deleteFrom("backupRuns").execute();
    await db.deleteFrom("instanceAlerts").execute();
    certificate = null;
    waiting = 0;
    smtp.received.length = 0;
  });

  const backup = (hoursBefore: number, succeeded = true) =>
    db
      .insertInto("backupRuns")
      .values({
        name: `tableurdb-${String(hoursBefore)}`,
        startedAt: later(-hoursBefore - 1),
        finishedAt: later(-hoursBefore),
        succeeded,
        bytes: "1048576",
      })
      .execute();

  it("says nothing about backups before one is reported", async () => {
    expect(await checkAlerts(deps, start)).toBe(0);
    expect(await kinds()).toEqual([]);
    expect(mailed()).toEqual([]);
  });

  it("opens a late backup, mails the administrators once a day, and closes it", async () => {
    await backup(40);
    expect(await checkAlerts(deps, start)).toBe(1);
    expect(await kinds()).toEqual(["backup_late"]);
    // Every active administrator, and nobody else.
    const first = smtp.received.slice();
    expect(mailed()).toEqual([ada, grace].sort());
    const text = mailText(first[0] ?? { from: "", to: [], data: "" });
    expect(text).toContain("the backup is late");
    expect(text).toContain("No backup has succeeded for more than 36 hours");
    expect(text).toContain("https://grid.example.org/admin/instance/health");

    // Still open an hour later: shown, not mailed again.
    await checkAlerts(deps, later(1));
    expect(await kinds()).toEqual(["backup_late"]);
    expect(mailed()).toEqual([]);
    // A day later: one reminder.
    await checkAlerts(deps, later(25));
    expect(mailed()).toEqual([ada, grace].sort());

    // A backup succeeds: the alert closes by itself, without a mail.
    await recordBackup(db, {
      name: "tableurdb-new",
      startedAt: later(25),
      succeeded: true,
      bytes: 2_097_152,
      encrypted: true,
    });
    expect(await checkAlerts(deps, later(26))).toBe(0);
    expect(await kinds()).toEqual([]);
    expect(mailed()).toEqual([]);
    expect((await listBackups(db, 1))[0]).toMatchObject({
      name: "tableurdb-new",
      succeeded: true,
      bytes: 2_097_152,
      encrypted: true,
    });
  });

  it("shows an alert and writes no mail while mail is not set up", async () => {
    await backup(40);
    const unset = {
      ...deps,
      env: { PUBLIC_URL: deps.env.PUBLIC_URL } as unknown as AlertDeps["env"],
    };
    expect(await checkAndQueue(unset, start)).toBe(1);
    expect(await kinds()).toEqual(["backup_late"]);
    expect(await queued.waiting()).toEqual([]);
  });

  it("tells a failed backup from a late one, in one mail", async () => {
    await backup(30);
    await backup(2, false);
    await checkAlerts(deps, start);
    expect(await kinds()).toEqual(["backup_failed"]);
    mailed();
    // Ten hours on, the last good one is too old as well.
    await checkAlerts(deps, later(10));
    expect((await kinds()).sort()).toEqual(["backup_failed", "backup_late"]);
    // Only the alert that just opened is mailed: the other was, today.
    const mails = smtp.received.slice();
    expect(mailed()).toEqual([ada, grace].sort());
    expect(mailText(mails[0] ?? { from: "", to: [], data: "" })).not.toContain(
      "The last backup failed",
    );
  });

  it("follows the thresholds administrators set, and a kind turned off", async () => {
    certificate = later(24 * 5).toISOString();
    await checkAlerts(deps, start);
    expect(await kinds()).toEqual(["certificate_expiring"]);
    expect((await listOpenAlerts(db))[0]?.detail).toEqual({
      expiresAt: certificate,
      days: 5,
    });
    await writeSettings(db, adminId, { alertCertificateDays: 0 });
    try {
      expect(await checkAlerts(deps, later(1))).toBe(0);
      expect(await kinds()).toEqual([]);
    } finally {
      await writeSettings(db, adminId, { alertCertificateDays: 14 });
    }
  });

  it("spares an administrator the kinds they asked not to be told about", async () => {
    const graceId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", grace)
        .executeTakeFirstOrThrow()
    ).id;
    await setAlertChoice(db, graceId, "backup_late", false);
    await setAlertChoice(db, graceId, "backup_late", false);
    expect(await alertOptOuts(db, graceId)).toEqual(["backup_late"]);
    try {
      // A late backup and a certificate close to its end, at once.
      await backup(40);
      certificate = later(24 * 3).toISOString();
      await checkAlerts(deps, start);
      expect((await kinds()).sort()).toEqual([
        "backup_late",
        "certificate_expiring",
      ]);
      const mails = smtp.received.splice(0);
      const textOf = (to: string) =>
        mailText(
          mails.find((mail) => mail.to.includes(to)) ?? {
            from: "",
            to: [],
            data: "",
          },
        );
      // Ada is told of both; Grace of the certificate alone.
      expect(textOf(ada)).toContain("No backup has succeeded");
      expect(textOf(ada)).toContain("certificate expires");
      expect(textOf(grace)).toContain("certificate expires");
      expect(textOf(grace)).not.toContain("No backup has succeeded");
      expect(
        (await alertRecipients(db, "backup_late")).map((admin) => admin.email),
      ).toEqual([ada]);
      // The lock of an account reaches every other administrator: their
      // notification preferences say whether, and how.
      expect(
        (await lockAlertRecipients(db, adminId)).map((admin) => admin.email),
      ).toEqual([grace]);
    } finally {
      await setAlertChoice(db, graceId, "backup_late", true);
    }
    expect(await alertOptOuts(db, graceId)).toEqual([]);
  });

  it("tells every other administrator of an account that locks, as their preferences say", async () => {
    const id = async (email: string) =>
      (
        await db
          .selectFrom("users")
          .select("id")
          .where("email", "=", email)
          .executeTakeFirstOrThrow()
      ).id;
    const graceId = await id(grace);
    const memberId = await id(`member-${suffix}@example.org`);
    // Grace wants none of it; Ada keeps the default, the bell and a mail.
    await savePreference(db, graceId, "account_locked", []);
    try {
      const told = await alertLock(
        {
          db,
          bus: recordingBus().bus,
          env: { ...deps.env, AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)) },
          log: { error: () => undefined },
        },
        { userId: memberId, failures: 5, until: null },
      );
      await queued.run();
      const mails = smtp.received.splice(0);
      expect(told).toBeGreaterThan(0);
      expect(mails.map((mail) => mail.to).flat()).toEqual([ada]);
      expect(mailText(mails[0] ?? { from: "", to: [], data: "" })).toContain(
        "Member",
      );
    } finally {
      await db
        .deleteFrom("notificationPreferences")
        .where("userId", "=", graceId)
        .execute();
    }
  });

  /** A source with one watched table, and what the watch's last check left. */
  const watchedSource = async (name: string) => {
    const { id: baseId } = await insertBase(db, adminId, { name });
    const made = await withAudit(
      db,
      { userId: adminId, source: "web" },
      async (tx) => {
        const source = await tx
          .insertInto("sources")
          .values({
            name,
            engine: "postgres",
            host: "ward.example.org",
            port: 5432,
            database: "ward",
            username: "reader",
            passwordCiphertext: Buffer.alloc(16),
            passwordNonce: Buffer.alloc(12),
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        const table = await tx
          .insertInto("dataTables")
          .values({
            baseId,
            name: "Patients",
            physicalName: `x_${randomBytes(6).toString("hex")}`,
            storage: "external",
            sourceId: source.id,
            externalSchema: "public",
            externalName: "patients",
            externalKey: ["id"],
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        await tx
          .insertInto("externalWatches")
          .values({
            tableId: table.id,
            method: "column",
            columnName: "updated_at",
          })
          .execute();
        return { sourceId: source.id, tableId: table.id };
      },
    );
    return {
      sourceId: made.sourceId,
      says: (code: string | null) =>
        db
          .updateTable("externalWatches")
          .set({ errorCode: code, errorAt: code ? start : null })
          .where("tableId", "=", made.tableId)
          .execute(),
    };
  };
  const open = async () =>
    (await listOpenAlerts(db)).map((alert) => [alert.kind, alert.id]);

  it("keeps a source's alert open while its watch cannot read it, refused or unanswered", async () => {
    const { says: watchSays } = await watchedSource("Ward records");

    // The server refused the connection: the source does not answer.
    await watchSays("source_unreachable");
    await checkAlerts(deps, start);
    const opened = await open();
    expect(opened.map(([kind]) => kind)).toEqual(["source_unreachable"]);
    expect(mailed()).toEqual([ada, grace].sort());
    // Then it took the connection and answered nothing, as a server that
    // hangs or a firewall that drops does: still the same alert, not closed
    // as if it were back.
    await watchSays("source_timeout");
    await checkAlerts(deps, later(1));
    expect(await open()).toEqual(opened);
    // A watch that reads it again closes it.
    await watchSays(null);
    await checkAlerts(deps, later(2));
    expect(await open()).toEqual([]);
    // One that has never answered opens it too.
    await watchSays("source_timeout");
    await checkAlerts(deps, later(3));
    expect((await open()).map(([kind]) => kind)).toEqual([
      "source_unreachable",
    ]);
    await watchSays(null);
    await checkAlerts(deps, later(4));
  });

  it("tells of a source that refuses in its own words, once, until it is read again", async () => {
    // A channel that keeps a failure up until its end hears both.
    const channel = await db
      .insertInto("instanceIntegrations")
      .values({
        provider: "alertmanager",
        name: "Ops",
        enabled: true,
        status: "active",
        events: ["datasource.unreachable"],
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const { says, sourceId } = await watchedSource("Lab results");
    const detail = async () =>
      (await listOpenAlerts(db)).map((alert) => alert.detail);
    for (const [hour, code, words] of [
      [10, "source_auth_failed", "refuses the sign-in"],
      [40, "source_unknown_database", "without the database it reads"],
      [70, "source_tls_failed", "No secure connection could be made"],
      [100, "source_host_not_allowed", "is not allowed"],
      [130, "source_table_missing", "Watched tables of the source"],
    ] as const) {
      smtp.received.length = 0;
      await says(code);
      await checkAlerts(deps, later(hour));
      expect(await detail()).toEqual([{ name: "Lab results", code }]);
      expect(
        mailText(smtp.received[0] ?? { from: "", to: [], data: "" }),
      ).toContain(words);
      // The same trouble an hour after is no news.
      smtp.received.length = 0;
      await checkAlerts(deps, later(hour + 1));
      expect(mailed()).toEqual([]);
      await says(null);
      await checkAlerts(deps, later(hour + 2));
      expect(await open()).toEqual([]);
    }
    // One trouble that becomes another is the same alert, with its new words.
    await says("source_timeout");
    await checkAlerts(deps, later(160));
    const [first] = await open();
    await says("source_auth_failed");
    await checkAlerts(deps, later(161));
    expect(await open()).toEqual([first]);
    expect(await detail()).toEqual([
      { name: "Lab results", code: "source_auth_failed" },
    ]);
    // What a check notes of rows it read all the same is no trouble.
    await says("source_watch_future");
    await checkAlerts(deps, later(162));
    expect(await open()).toEqual([]);
    const told = await db
      .selectFrom("deliveries")
      .select(["event", "subject", "payload"])
      .where("integrationId", "=", channel.id)
      .orderBy("createdAt")
      .execute();
    expect(
      told.map(({ event, subject, payload }) => {
        expect(subject).toBe(sourceId);
        return [event, (payload as { code?: string }).code];
      }),
    ).toEqual([
      ["datasource.unreachable", "source_auth_failed"],
      ["datasource.recovered", undefined],
      ["datasource.unreachable", "source_unknown_database"],
      ["datasource.recovered", undefined],
      ["datasource.unreachable", "source_tls_failed"],
      ["datasource.recovered", undefined],
      ["datasource.unreachable", "source_host_not_allowed"],
      ["datasource.recovered", undefined],
      ["datasource.unreachable", "source_table_missing"],
      ["datasource.recovered", undefined],
      ["datasource.unreachable", "source_timeout"],
      ["datasource.recovered", undefined],
    ]);
  });

  it("tells of the indexes waiting for the tables' owner until they are built", async () => {
    waiting = 2;
    expect(await checkAlerts(deps, start)).toBe(1);
    expect(await kinds()).toEqual(["indexes_waiting"]);
    const text = mailText(smtp.received[0] ?? { from: "", to: [], data: "" });
    expect(mailed()).toEqual([ada, grace].sort());
    expect(text).toContain("indexes wait for the tables' owner");
    expect(text).toContain("2 indexes of sorted views wait");
    expect(text).toContain("docker compose run --rm indexes");
    // A count that fails says so in the log, and decides the rest.
    const logged: unknown[] = [];
    waiting = new Error("catalog not read");
    await backup(40);
    expect(
      await checkAlerts(
        { ...deps, log: (error) => logged.push(error) },
        later(1),
      ),
    ).toBe(1);
    expect(logged).toEqual([waiting]);
    expect(await kinds()).toEqual(["backup_late"]);
  });

  it("opens each alert once when two processes check at the same time", async () => {
    await backup(40);
    await Promise.all([checkAlerts(deps, start), checkAlerts(deps, start)]);
    expect(await kinds()).toEqual(["backup_late"]);
    expect(mailed()).toEqual([ada, grace].sort());
  });

  it("forgets closed alerts and old reports after their time", async () => {
    await backup(40);
    await checkAlerts(deps, start);
    await backup(0);
    await checkAlerts(deps, later(1));
    // Closed alerts stay ninety days, a backup's report four hundred.
    await checkAlerts(deps, later(24 * 91));
    const alerts = await db.selectFrom("instanceAlerts").selectAll().execute();
    // The one of then is forgotten; today's, about the same backup, is open.
    expect(alerts.map((alert) => alert.closedAt)).toEqual([null]);
    await checkAlerts(deps, later(24 * 401));
    expect(await listBackups(db, 10)).toEqual([]);
  });
});
