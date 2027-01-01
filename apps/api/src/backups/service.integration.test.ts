/**
 * The backup service against a real database: when it makes a backup, what
 * it writes down of it, and what Administration then reads (ADR 0197).
 * The dump is a command of the shell; scripts/smoke-image.sh makes and
 * restores a real one.
 */
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupName } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listBackups } from "../alerts.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import type { Command } from "./make.js";
import { BackupService, type ServiceOptions } from "./service.js";
import { askBackup, backupServiceState } from "./state.js";

const HOUR_MS = 3_600_000;
const shell = (script: string): Command => ({
  command: "sh",
  args: ["-c", script],
});

describe("the backup service", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let userId = "";
  let folder = "";
  let sources = "";
  let now = new Date();
  const roots: string[] = [];

  beforeAll(async () => {
    const created = await createTestDatabase("backup_service");
    db = created.db;
    close = created.close;
    const user = await db
      .insertInto("users")
      .values({
        email: `ada-${randomBytes(6).toString("hex")}@example.org`,
        displayName: "Ada",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    userId = user.id;
  }, 120_000);

  afterAll(async () => {
    for (const root of roots) await rm(root, { recursive: true, force: true });
    await close?.();
  });

  beforeEach(async () => {
    const root = await mkdtemp(join(tmpdir(), "tableurdb-service-"));
    roots.push(root);
    folder = join(root, "backups");
    sources = join(root, "source");
    await mkdir(folder);
    await mkdir(join(sources, "files_data"), { recursive: true });
    await writeFile(join(sources, "files_data", "one"), "one");
    await db.deleteFrom("backupRuns").execute();
    await db.deleteFrom("instanceSettings").execute();
    await db
      .updateTable("backupService")
      .set({ seenAt: null, askedAt: null, askedBy: null, runningSince: null })
      .execute();
    await sql`delete from graphile_worker._private_jobs`.execute(db);
    now = new Date();
  });

  const service = (options: Partial<ServiceOptions> = {}) =>
    new BackupService({
      db,
      folder,
      sources,
      stack: "grid",
      dump: shell("printf 'the dump'"),
      filesInStore: false,
      fixedRecipient: null,
      fixedKeepDays: null,
      log: { info: () => undefined, error: () => undefined },
      now: () => now,
      ...options,
    });
  const schedule = (at: string) =>
    writeSettings(db, userId, {
      backupSchedule: { every: "day", at, weekday: 0, timeZone: "UTC" },
    });
  /** The hour of the clock `hours` after now, as a schedule writes it. */
  const hourIn = (hours: number) =>
    new Date(Date.now() + hours * HOUR_MS).toISOString().slice(11, 16);
  const told = async () => {
    const { rows } = await sql<{ payload: { runId: string } }>`
      select payload from graphile_worker._private_jobs as j
        join graphile_worker._private_tasks as t on t.id = j.task_id
       where t.identifier = 'backup_ended'`.execute(db);
    return rows.map((row) => row.payload.runId);
  };

  it("makes none unless one is scheduled or asked for", async () => {
    await service().tick();
    expect(await listBackups(db, 10)).toEqual([]);
    expect(await readdir(folder)).toEqual([]);
    expect(await backupServiceState(db, now)).toMatchObject({
      up: true,
      known: true,
      asked: false,
      trouble: null,
      nextAt: null,
      filesElsewhere: false,
    });
  });

  it("makes the one an administrator asked for, once, and has it told", async () => {
    await expect(askBackup(db, userId, now)).rejects.toMatchObject({
      code: "backup_service_away",
    });
    const running = service();
    await running.tick();
    await askBackup(db, userId, now);
    await askBackup(db, userId, now);
    expect((await backupServiceState(db, now)).asked).toBe(true);
    await running.tick();
    await running.tick();
    const runs = await listBackups(db, 10);
    expect(runs).toEqual([
      expect.objectContaining({
        name: backupName("grid", now),
        succeeded: true,
        encrypted: false,
        origin: "person",
        failure: null,
      }),
    ]);
    expect(runs[0]?.bytes).toBeGreaterThan(0);
    expect(await readdir(folder)).toEqual([backupName("grid", now)]);
    expect(await told()).toEqual([runs[0]?.id]);
    expect(await backupServiceState(db, now)).toMatchObject({
      asked: false,
      runningSince: null,
    });
    const asker = await db
      .selectFrom("backupRuns")
      .select("askedBy")
      .executeTakeFirstOrThrow();
    expect(asker.askedBy).toBe(userId);
  });

  it("makes a day's backup at its hour, not before, and one a day", async () => {
    // Read once: the minute may turn before the hour is compared.
    const hour = hourIn(2);
    await schedule(hour);
    const running = service();
    await running.tick();
    expect(await listBackups(db, 10)).toEqual([]);
    const next = (await backupServiceState(db, now)).nextAt;
    expect(next?.slice(11, 16)).toBe(hour);
    now = new Date(Date.now() + 3 * HOUR_MS);
    await running.tick();
    now = new Date(Date.now() + 4 * HOUR_MS);
    await running.tick();
    expect(await listBackups(db, 10)).toEqual([
      expect.objectContaining({ origin: "schedule", succeeded: true }),
    ]);
    now = new Date(Date.now() + 27 * HOUR_MS);
    await running.tick();
    expect(await listBackups(db, 10)).toHaveLength(2);
  });

  it("says why one failed, and waits for its next hour", async () => {
    await schedule(hourIn(1));
    const failing = service({ dump: shell("echo 'secret table' >&2; exit 1") });
    now = new Date(Date.now() + 2 * HOUR_MS);
    await failing.tick();
    now = new Date(Date.now() + 3 * HOUR_MS);
    await failing.tick();
    const runs = await listBackups(db, 10);
    expect(runs).toEqual([
      expect.objectContaining({ succeeded: false, failure: "database" }),
    ]);
    expect(JSON.stringify(runs)).not.toContain("secret table");
    expect(await told()).toEqual([runs[0]?.id]);
  });

  it("keeps to the key and the days its environment gives, over the settings", async () => {
    await writeSettings(db, userId, { backupKeepDays: 365 });
    const old = backupName("grid", new Date(now.getTime() - 48 * HOUR_MS));
    const others = ["other-20200101T000000Z", "notes"];
    for (const each of [old, ...others]) await mkdir(join(folder, each));
    const recipient =
      "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";
    const running = service({ fixedKeepDays: 1, fixedRecipient: recipient });
    await running.tick();
    await askBackup(db, userId, now);
    await running.tick();
    const made = backupName("grid", now);
    expect((await readdir(folder)).sort()).toEqual([made, ...others].sort());
    expect(await readdir(join(folder, made))).toContain("database.dump.age");
    expect((await listBackups(db, 1))[0]?.encrypted).toBe(true);
    expect(await backupServiceState(db, now)).toMatchObject({
      fixedKeepDays: 1,
      fixedRecipient: recipient,
    });
  });

  it("keeps the older ones when the new one failed", async () => {
    const old = backupName("grid", new Date(now.getTime() - 48 * HOUR_MS));
    await mkdir(join(folder, old));
    const failing = service({ fixedKeepDays: 1, dump: shell("exit 1") });
    await failing.tick();
    await askBackup(db, userId, now);
    await failing.tick();
    expect(await readdir(folder)).toEqual([old]);
  });

  it("says what keeps it from working before anyone needs a backup", async () => {
    await service({ dump: null }).tick();
    expect((await backupServiceState(db, now)).trouble).toBe("sign_in");
    await service({ folder: join(folder, "nowhere") }).tick();
    expect(await backupServiceState(db, now)).toMatchObject({
      trouble: "folder",
      freeBytes: null,
    });
    await service({ filesInStore: true }).tick();
    expect((await backupServiceState(db, now)).filesElsewhere).toBe(true);
  });

  it("is away once it has been silent, whatever it last said", async () => {
    await service().tick();
    const later = new Date(now.getTime() + HOUR_MS);
    expect(await backupServiceState(db, later)).toMatchObject({
      up: false,
      known: true,
    });
    await expect(askBackup(db, userId, later)).rejects.toMatchObject({
      code: "backup_service_away",
    });
  });

  it("gives a sign of life only once the instance heard from it", async () => {
    let heard = 0;
    const counted = { heard: () => (heard += 1) };
    await service(counted).tick();
    expect(heard).toBe(1);
    const away = await createTestDatabase("backup_service_away");
    await away.close();
    await expect(
      service({ ...counted, db: away.db }).tick(),
    ).rejects.toBeInstanceOf(Error);
    expect(heard).toBe(1);
  });

  it("tells of the backup it was making when it was killed", async () => {
    const startedAt = new Date("2026-12-12T02:00:00Z");
    await mkdir(join(folder, `.${backupName("grid", startedAt)}.partial`));
    await service().start();
    expect(await listBackups(db, 10)).toEqual([
      expect.objectContaining({
        name: backupName("grid", startedAt),
        startedAt: startedAt.toISOString(),
        failure: "interrupted",
      }),
    ]);
    expect(await readdir(folder)).toEqual([]);
  });

  it("says who asked for the backup it was making when it was killed", async () => {
    const startedAt = new Date("2026-12-12T02:00:00.250Z");
    const before = new Date("2026-12-11T02:00:00Z");
    for (const at of [before, startedAt]) {
      await mkdir(join(folder, `.${backupName("grid", at)}.partial`));
    }
    await db
      .updateTable("backupService")
      .set({ runningSince: startedAt, askedBy: userId })
      .execute();
    await service().start();
    const runs = await db
      .selectFrom("backupRuns")
      .select(["name", "origin", "askedBy", "failure"])
      .orderBy("startedAt", "desc")
      .execute();
    expect(runs).toEqual([
      {
        name: backupName("grid", startedAt),
        origin: "person",
        askedBy: userId,
        failure: "interrupted",
      },
      {
        name: backupName("grid", before),
        origin: "schedule",
        askedBy: null,
        failure: "interrupted",
      },
    ]);
  });

  it("stops at once when told to, and writes down what it cut short", async () => {
    const running = service({ dump: shell("sleep 60") });
    await running.tick();
    await askBackup(db, userId, now);
    const loop = running.run();
    await expect
      .poll(async () => (await backupServiceState(db, now)).runningSince)
      .not.toBeNull();
    running.stop();
    await loop;
    expect((await listBackups(db, 1))[0]?.failure).toBe("interrupted");
    expect(await readdir(folder)).toEqual([]);
  });
});
