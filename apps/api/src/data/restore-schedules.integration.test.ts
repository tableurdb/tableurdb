/**
 * The restore points a base makes by itself (ADR 0263), against a real
 * database: queued when due, kept only when something changed, the last few
 * of them, and a failure told once to whoever answers for the base.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_RESTORE_POINTS, type RestoreSchedule } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DiskStore } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import { claimJob, enqueueJob, runJob } from "../jobs.js";
import type { DeliverDeps } from "../notify/deliver-person.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { addComment } from "./comments.js";
import { loadEngine } from "./engine.js";
import { ERASED_USER_ID } from "./erasure.js";
import {
  listRestorePoints,
  purgeRestorePoints,
  restorePointKey,
} from "./restore-points.js";
import {
  queueDueRestorePoints,
  readRestoreSchedule,
  setRestoreSchedule,
  settleRestorePoints,
} from "./restore-schedules.js";
import { insertRows } from "./rows.js";
import { insertBase, insertTable } from "./schema-ops.js";
import { createView } from "./views.js";

const suffix = randomBytes(6).toString("hex");
const NIGHTLY: RestoreSchedule = {
  every: "day",
  at: "02:00",
  weekday: 0,
  timeZone: "Europe/Paris",
  keep: 3,
};

describe("the restore points a base makes by itself", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let files: DiskStore;
  let owner = "";
  let ada = "";
  const { bus } = recordingBus();
  const notices = (): DeliverDeps => ({
    db,
    bus,
    smtp: {},
    webOrigin: "https://grid.example.org/",
    log: (error) => {
      throw error;
    },
  });

  /** A base with one table of one row, and what adds a row to it. */
  async function baseOf(name: string) {
    const { id: baseId } = await insertBase(db, owner, { name });
    const { id: tableId } = await insertTable(db, owner, {
      baseId,
      name: "Clients",
      columns: [{ name: "name", label: "Name", fieldType: "text" }],
    });
    const { engine, rows } = await loadEngine(db, tableId, () => true);
    const physicalName =
      rows.tables.find((item) => item.id === tableId)?.physicalName ?? "";
    const add = async (value: string) => {
      const [id = ""] = await insertRows(
        db,
        engine,
        {
          userId: owner,
          tableId,
          physicalName,
          baseId,
          reason: null,
          source: "test",
        },
        [{ name: value }],
      );
      return id;
    };
    return { baseId, tableId, engine, add, first: await add("Acme") };
  }

  /** The hour comes: what is due is queued, run as the worker does, settled. */
  async function night(baseId: string, atStart?: () => Promise<unknown>) {
    const due = await db
      .updateTable("restoreSchedules")
      .set({ nextRunAt: new Date(Date.now() - 1_000) })
      .where("baseId", "=", baseId)
      .returning("baseId")
      .execute();
    expect(due).toHaveLength(1);
    expect(await queueDueRestorePoints(db)).toBe(1);
    const { jobId } = await db
      .selectFrom("restoreSchedules")
      .select("jobId")
      .where("baseId", "=", baseId)
      .executeTakeFirstOrThrow();
    await atStart?.();
    const job = await claimJob(db, jobId ?? "");
    if (!job) throw new Error("the job is not queued");
    const deps = { db, bus, files, log: () => undefined };
    const ended = await runJob(
      deps,
      job,
      jobRunners(deps)[job.kind],
      new AbortController().signal,
    );
    expect(await settleRestorePoints(notices())).toBe(1);
    return ended;
  }

  const points = (baseId: string) => listRestorePoints(db, baseId);
  const told = async (baseId: string) =>
    (
      await db
        .selectFrom("notifications")
        .select(["userId", "kind", "data"])
        .where("kind", "=", "restore_point_failed")
        .execute()
    ).filter(({ data }) => (data as Record<string, string>).baseId === baseId);

  beforeAll(async () => {
    ({ db, close } = await createTestDatabase("restore_schedules"));
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-")));
    [owner = "", ada = ""] = (
      await db
        .insertInto("users")
        .values([
          { email: `owner-${suffix}@example.com`, displayName: "Olga Owner" },
          { email: `ada-${suffix}@example.com`, displayName: "Ada" },
        ])
        .returning("id")
        .execute()
    ).map((row) => row.id);
  });

  afterAll(async () => {
    await close?.();
  });

  it("is set for a day, changed and stopped, each on the change trail under who did it", async () => {
    const { baseId } = await baseOf("Ventes");
    expect(await readRestoreSchedule(db, baseId)).toBeNull();
    // An evening of winter in Paris: the night after, an hour ahead of UTC.
    const evening = new Date("2026-12-28T18:00:00Z");
    const set = (schedule: RestoreSchedule | null) =>
      setRestoreSchedule(db, { userId: owner, baseId, schedule }, evening);
    await set(NIGHTLY);
    expect(await readRestoreSchedule(db, baseId)).toEqual({
      ...NIGHTLY,
      setBy: { id: owner, name: "Olga Owner" },
      nextAt: "2026-12-29T01:00:00.000Z",
      running: false,
      last: null,
    });
    await set({ ...NIGHTLY, every: "week", weekday: 1 });
    // The 4th of January is the Monday after.
    expect((await readRestoreSchedule(db, baseId))?.nextAt).toBe(
      "2027-01-04T01:00:00.000Z",
    );
    await set(null);
    expect(await readRestoreSchedule(db, baseId)).toBeNull();
    const trail = await db
      .selectFrom("auditEvents")
      .select(["userId", "oldValue", "newValue"])
      .where("catalogTable", "=", "restore_schedules")
      .orderBy("id")
      .execute();
    expect(
      trail.map((event) => [
        event.userId,
        (event.oldValue as { every?: string } | null)?.every ?? null,
        (event.newValue as { every?: string } | null)?.every ?? null,
      ]),
    ).toEqual([
      [owner, null, "day"],
      [owner, "day", "week"],
      [owner, "week", null],
    ]);
  });

  it("makes one when something changed since the last, and none otherwise", async () => {
    const { baseId, tableId, engine, add, first } = await baseOf("Achats");
    await setRestoreSchedule(db, { userId: owner, baseId, schedule: NIGHTLY });
    expect((await night(baseId))?.status).toBe("done");
    const [made] = await points(baseId);
    expect(made).toMatchObject({
      automatic: true,
      createdBy: null,
      note: null,
      rows: 1,
    });
    expect(await files.open(restorePointKey(made?.id ?? ""))).toBeDefined();
    expect((await readRestoreSchedule(db, baseId))?.last).toMatchObject({
      outcome: "made",
      error: null,
    });

    // The night after, nothing has changed: the same point still says it.
    await night(baseId);
    expect((await points(baseId)).map((point) => point.id)).toEqual([made?.id]);
    expect((await readRestoreSchedule(db, baseId))?.last?.outcome).toBe(
      "unchanged",
    );

    // A row, a word about it, a view: each is a change of the base.
    const changes = [
      () => add("Globex"),
      () =>
        addComment(db, {
          tableId,
          rowId: first,
          authorId: owner,
          body: "To call",
        }),
      () =>
        createView(db, engine, owner, {
          tableId,
          name: "By name",
          viewType: "grid",
          ownerId: null,
        }),
    ];
    for (const [index, change] of changes.entries()) {
      await change();
      await night(baseId);
      expect(await points(baseId), `change ${String(index)}`).toHaveLength(
        Math.min(index + 2, NIGHTLY.keep),
      );
      await night(baseId);
      expect(
        (await readRestoreSchedule(db, baseId))?.last?.outcome,
        `after change ${String(index)}`,
      ).toBe("unchanged");
    }
  });

  it("keeps the last few it made with their files, and never counts nor removes those made by hand", async () => {
    const { baseId, add } = await baseOf("Stocks");
    // As many as a base keeps by hand: the schedule goes on beside them.
    await withAudit(db, { userId: owner }, (tx) =>
      tx
        .insertInto("restorePoints")
        .values(
          Array.from({ length: MAX_RESTORE_POINTS }, (_, index) => ({
            baseId,
            createdBy: owner,
            expiresAt: new Date(Date.now() + 86_400_000 * 20),
            fileKey: `restore-points/by-hand-${suffix}-${String(index)}`,
            size: 1,
            rows: 0,
            files: 0,
          })),
        )
        .execute(),
    );
    await setRestoreSchedule(db, {
      userId: owner,
      baseId,
      schedule: { ...NIGHTLY, keep: 2 },
    });
    const made: string[] = [];
    for (const name of ["a", "b", "c"]) {
      await add(name);
      expect((await night(baseId))?.status).toBe("done");
      made.unshift((await points(baseId))[0]?.id ?? "");
    }
    const kept = await points(baseId);
    expect(kept.filter((p) => p.automatic).map((p) => p.id)).toEqual(
      made.slice(0, 2),
    );
    expect(kept.filter((p) => !p.automatic)).toHaveLength(MAX_RESTORE_POINTS);
    expect(await files.open(restorePointKey(made[2] ?? ""))).toBeUndefined();
    expect(await files.open(restorePointKey(made[1] ?? ""))).toBeDefined();
  });

  it("drops those past the instance's length under whoever set the schedule, while there is one", async () => {
    const { baseId, add } = await baseOf("Archives");
    const drop = async () => {
      const [point] = await points(baseId);
      await withAudit(db, { userId: owner }, (tx) =>
        tx
          .updateTable("restorePoints")
          .set({
            createdAt: new Date(Date.now() - 400 * 86_400_000),
            expiresAt: new Date(Date.now() - 1_000),
          })
          .where("id", "=", point?.id ?? "")
          .execute(),
      );
      await purgeRestorePoints(db, files, () => undefined);
      expect(await points(baseId)).toEqual([]);
      const dropped = await db
        .selectFrom("auditEvents")
        .select(["userId", "source"])
        .where("catalogTable", "=", "restore_points")
        .where("newValue", "is", null)
        .where(sql<boolean>`old_value ->> 'id' = ${point?.id ?? ""}`)
        .execute();
      return dropped;
    };
    await setRestoreSchedule(db, { userId: ada, baseId, schedule: NIGHTLY });
    await night(baseId);
    expect(await drop()).toEqual([{ userId: ada, source: "retention" }]);
    // Stopped since: nobody answers for it any more.
    await add("b");
    await night(baseId);
    await setRestoreSchedule(db, { userId: owner, baseId, schedule: null });
    expect(await drop()).toEqual([
      { userId: ERASED_USER_ID, source: "retention" },
    ]);
  });

  it("queues each due base once, moves its hour, and leaves a base in the trash alone", async () => {
    const { baseId } = await baseOf("Projets");
    await setRestoreSchedule(db, { userId: owner, baseId, schedule: NIGHTLY });
    const late = new Date(Date.now() + 3 * 86_400_000);
    const trashed = (deletedAt: Date | null) =>
      withAudit(db, { userId: owner }, (tx) =>
        tx
          .updateTable("bases")
          .set({ deletedAt })
          .where("id", "=", baseId)
          .execute(),
      );
    await trashed(new Date());
    // The other tests' bases are due by then too: only this one is asked of.
    const jobOf = async () =>
      await db
        .selectFrom("restoreSchedules")
        .select(["jobId", "nextRunAt"])
        .where("baseId", "=", baseId)
        .executeTakeFirstOrThrow();
    await queueDueRestorePoints(db, late);
    expect((await jobOf()).jobId).toBeNull();
    await trashed(null);
    expect(await queueDueRestorePoints(db, late)).toBe(1);
    const queued = await jobOf();
    expect(queued.jobId).not.toBeNull();
    expect(queued.nextRunAt.getTime()).toBeGreaterThan(late.getTime());
    expect((await readRestoreSchedule(db, baseId))?.running).toBe(true);
    // A thousand bases are due at the same hour: what people ask for goes first.
    const asked = await enqueueJob(
      { db, bus, log: () => undefined },
      { kind: "restore_point", userId: owner, baseId, input: { baseId } },
    );
    const turns = await sql<{ key: string; priority: number }>`
      select key, priority from graphile_worker.jobs
      where key in (${`job:${asked.id}`}, ${`job:${queued.jobId ?? ""}`})
      order by priority
    `.execute(db);
    expect(turns.rows).toEqual([
      { key: `job:${asked.id}`, priority: 0 },
      { key: `job:${queued.jobId ?? ""}`, priority: 1 },
    ]);
    // Its hour comes again while that one waits: no second copy.
    const later = new Date(late.getTime() + 2 * 86_400_000);
    await queueDueRestorePoints(db, later);
    expect((await jobOf()).jobId).toBe(queued.jobId);
    // Stopped meanwhile: its job finds nothing to do.
    await setRestoreSchedule(db, { userId: owner, baseId, schedule: null });
    const job = await claimJob(db, queued.jobId ?? "");
    if (!job) throw new Error("the job is not queued");
    const deps = { db, bus, files, log: () => undefined };
    const ended = await runJob(
      deps,
      job,
      jobRunners(deps)[job.kind],
      new AbortController().signal,
    );
    expect(ended?.status).toBe("done");
    expect(await points(baseId)).toEqual([]);
  });

  it("tells whoever set it when it begins to fail, once, and again after one that went well", async () => {
    const { baseId, add } = await baseOf("Paie");
    await setRestoreSchedule(db, { userId: owner, baseId, schedule: NIGHTLY });
    const whole = files.putFile.bind(files);
    const breaks = () => {
      files.putFile = () => Promise.reject(new Error("the store is full"));
      return Promise.resolve();
    };
    const mends = () => {
      files.putFile = whole;
    };
    try {
      expect((await night(baseId, breaks))?.status).toBe("failed");
      expect((await readRestoreSchedule(db, baseId))?.last).toMatchObject({
        outcome: "failed",
        error: "internal_error",
      });
      expect(await told(baseId)).toEqual([
        {
          userId: owner,
          kind: "restore_point_failed",
          data: { baseId, base: "Paie", error: "internal_error" },
        },
      ]);
      await night(baseId, breaks);
      expect(await told(baseId)).toHaveLength(1);
      mends();
      await night(baseId);
      expect(await points(baseId)).toHaveLength(1);
      // Its hour is Ada's to answer for once whoever set it manages it no more.
      await withAudit(db, { userId: owner }, async (tx) => {
        await tx
          .insertInto("attributions")
          .values({
            userId: ada,
            role: "owner",
            scope: "base",
            scopeId: baseId,
          })
          .execute();
        await tx
          .deleteFrom("attributions")
          .where("userId", "=", owner)
          .where("scopeId", "=", baseId)
          .execute();
      });
      await add("Changed");
      await night(baseId, breaks);
      expect((await told(baseId)).map((notice) => notice.userId)).toEqual([
        owner,
        ada,
      ]);
    } finally {
      mends();
    }
  });
});
