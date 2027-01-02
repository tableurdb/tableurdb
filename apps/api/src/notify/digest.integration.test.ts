/**
 * The digests of a period, against a real database: each person gets the
 * notices waiting for them, read for them alone, so that what the job
 * holds at once is one person's notices, not the instance's.
 */
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import type { Database } from "@tableurdb/db";
import type { KyselyPlugin } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { fakeSmtp, mailText } from "../mail.test-helpers.js";
import { DiskStore } from "../files/index.js";
import { TASKS } from "../queue/jobs.js";
import { taskGroups } from "../queue/tasks.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { sendDigests } from "./digest.js";
import { savePreference } from "./person-preferences.js";

const suffix = randomBytes(6).toString("hex");

describe("the digests of a period", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
    SMTP_FROM: "grid@example.org",
  } as unknown as Env & { SMTP_HOST?: string; SMTP_PORT?: number };

  beforeAll(async () => {
    const created = await createTestDatabase("digests");
    db = created.db;
    close = created.close;
    smtp = await fakeSmtp();
    env.SMTP_HOST = "127.0.0.1";
    env.SMTP_PORT = smtp.port;
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await close?.();
  });

  it("reads each person's notices for them alone, and mails each their own", async () => {
    // Dan has only a notice for the weekly digest: the daily one reads
    // nothing of his.
    const waiting = { ada: 2, bob: 3, cleo: 4, dan: 0 };
    const address = (name: string) => `${name}-${suffix}@example.org`;
    for (const [name, count] of Object.entries(waiting)) {
      const { id } = await db
        .insertInto("users")
        .values({ email: address(name), displayName: name })
        .returning("id")
        .executeTakeFirstOrThrow();
      await savePreference(db, id, "mention", ["email_daily", "email_weekly"]);
      if (count > 0) {
        await db
          .insertInto("notificationDigestItems")
          .values(
            // Written newest first, each a minute apart.
            Array.from({ length: count }, (_, index) => ({
              userId: id,
              event: "mention",
              period: "daily",
              payload: { table: `Ledger of ${name} ${String(index)}` },
              createdAt: new Date(Date.now() - index * 60_000),
            })),
          )
          .execute();
      }
      // A notice for the weekly digest waits for it.
      await db
        .insertInto("notificationDigestItems")
        .values({
          userId: id,
          event: "mention",
          period: "weekly",
          payload: { table: "Next week" },
        })
        .execute();
    }

    // The rows each read of notices with what they say returned.
    const watched = new Set<string>();
    const reads: number[] = [];
    const counting: KyselyPlugin = {
      transformQuery: ({ node, queryId }) => {
        if (
          node.kind === "SelectQueryNode" &&
          JSON.stringify(node).includes('"payload"')
        ) {
          watched.add(queryId.queryId);
        }
        return node;
      },
      transformResult: ({ result, queryId }) => {
        if (watched.has(queryId.queryId)) reads.push(result.rows.length);
        return Promise.resolve(result);
      },
    };

    expect(
      await sendDigests(
        { db: db.withPlugin(counting), env, log: () => undefined },
        "daily",
      ),
    ).toBe(3);
    // Before, one read held all nine.
    expect(reads.sort()).toEqual([0, 2, 3, 4]);
    for (const [name, count] of Object.entries(waiting)) {
      if (count === 0) continue;
      const text = mailText(await smtp.next(address(name)));
      expect(text).toContain(`What waited for you (${String(count)}):`);
      // Oldest first, as the mail shows its first lines only.
      expect(
        text.indexOf(`Ledger of ${name} ${String(count - 1)}`),
      ).toBeLessThan(text.indexOf(`Ledger of ${name} 0`));
      expect(text).not.toContain("Next week");
      // The page where they are chosen (apps/web/app/router.tsx).
      expect(text).toMatch(
        /Your preferences: https:\S+\/settings#notifications\r?\n/,
      );
    }
    const left = await db
      .selectFrom("notificationDigestItems")
      .select("period")
      .execute();
    expect(left.map((item) => item.period)).toEqual(
      Object.keys(waiting).map(() => "weekly"),
    );
  });

  it("sends them on the hour that is the instance's morning, one caught up too", async () => {
    const person = await db
      .insertInto("users")
      .values({ email: `eve-${suffix}@example.org`, displayName: "Eve" })
      .returning(["id", "email"])
      .executeTakeFirstOrThrow();
    await savePreference(db, person.id, "mention", ["email_daily"]);
    await db
      .insertInto("notificationDigestItems")
      .values({
        userId: person.id,
        event: "mention",
        period: "daily",
        payload: { table: "Morning" },
      })
      .execute();
    await writeSettings(db, person.id, { defaultTimeZone: "Asia/Tokyo" });
    const tasks = Object.assign(
      {},
      ...taskGroups({
        db,
        bus: recordingBus().bus,
        env,
        files: new DiskStore(tmpdir()),
        log: () => undefined,
      }).map((group) => group.tasks),
    ) as Record<string, (payload: unknown, helpers: unknown) => unknown>;
    const waits = async () =>
      (
        await db
          .selectFrom("notificationDigestItems")
          .select("id")
          .where("userId", "=", person.id)
          .execute()
      ).length;
    /** The queue's tick of an hour, as its crontab gives it. */
    const tick = (ts: string) =>
      tasks[TASKS.notificationDigestDaily]?.(
        { _cron: { ts, backfilled: true } },
        {},
      );
    await tick("2026-03-02T08:10:00.000Z");
    expect(await waits()).toBe(1);
    await tick("2026-03-01T23:10:00.000Z");
    expect(await waits()).toBe(0);
    expect(mailText(await smtp.next(person.email))).toContain("Morning");
  });
});
