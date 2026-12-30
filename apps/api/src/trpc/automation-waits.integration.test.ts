/**
 * An automation that waits (ADR 0278): its run stays one line of the
 * history, what comes after the wait reads the automation, its author's
 * rights and the row as they are then, and it is done once or not at all.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AutomationAction,
  type AutomationStep,
  type AutomationTrigger,
  ceilingOf,
  type FilterGroup,
  WAIT_UNITS,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { runOnce, type TaskList } from "graphile-worker";
import { sql } from "kysely";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ERASED_USER_ID } from "../data/erasure.js";
import { instanceHealth } from "../admin.js";
import {
  callWebhookAutomation,
  purgeRuns,
  queueOverWaits,
} from "../automations.js";
import { withAudit } from "../data/audit-context.js";
import { listInstanceHooks } from "../data/outbound.js";
import { DiskStore } from "../files/index.js";
import { queueBench } from "../queue/queue-bench.test-helpers.js";
import { runJobs } from "../queue/run-once.test-helpers.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { writeSettings } from "../settings.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

/** What a call is answered here: a long list, and an order's number. */
vi.mock("../outbound/index.js", async (original) => ({
  ...(await original<typeof import("../outbound/index.js")>()),
  assertOutboundTarget: (address: string) => Promise.resolve(new URL(address)),
  requestOutbound: () =>
    Promise.resolve({
      status: 200,
      headers: {},
      body: JSON.stringify({ id: "A-7", lines: "x".repeat(50_000) }),
    }),
}));

/** What happens once a condition has been read, and before it is acted on. */
const between = vi.hoisted(() => ({ run: [] as Array<() => Promise<void>> }));
vi.mock("../data/rows.js", async (original) => {
  const actual = await original<typeof import("../data/rows.js")>();
  return {
    ...actual,
    readPage: async (...asked: Parameters<typeof actual.readPage>) => {
      const page = await actual.readPage(...asked);
      // Which rows meet a condition, and nothing of them.
      if (asked[2].fields?.length === 0) await between.run.shift()?.();
      return page;
    },
  };
});

const PASSWORD = "correct horse battery staple";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("an automation that waits", () => {
  const { env, browser, account, start } = adminBench(
    "automation_waits",
    PASSWORD,
  );
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let pool: pg.Pool;
  /** As the tables' owner, for what the application itself may not do. */
  let ownerDb: Database;
  let tasks: TaskList;
  let work: () => Promise<void>;
  let owner: TestBrowser;
  let ownerId = "";
  let baseId = "";
  let serial = 0;

  beforeAll(async () => {
    const bench = await start();
    ({ db, ownerDb, close, admin: owner, adminId: ownerId } = bench);
    ({ pool, tasks, work } = await queueBench({
      db,
      url: bench.url,
      key: env.AUTH_ENCRYPTION_KEY,
    }));
    baseId = (await owner.call().catalog.createBase({ name: "Desk" })).id;
  }, 180_000);

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  /** The scheduler's minute, and the jobs it queues. */
  const tick = async () => {
    await pool.query(
      `select graphile_worker.add_job('automation_schedules', '{}'),
              graphile_worker.add_job('automation_waits', '{}')`,
    );
    await work();
  };
  /** The time a run waits for goes by, then the scheduler's minute. */
  const letWait = async (automationId: string) => {
    await pool.query(
      "update automation_waits set resume_at = now() - interval '1 second' where automation_id = $1",
      [automationId],
    );
    await tick();
  };
  const newTable = async () => {
    serial += 1;
    return (
      await owner.call().catalog.createTable({
        baseId,
        name: `Requests ${String(serial)}`,
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "state", label: "State", fieldType: "text" },
          { name: "note", label: "Note", fieldType: "text" },
        ],
      })
    ).id;
  };
  const writes = (values: Record<string, string>): AutomationAction => ({
    type: "update_record",
    values,
  });
  const wait = (
    amount = 3,
    unit: keyof typeof WAIT_UNITS = "hours",
  ): Extract<AutomationAction, { type: "wait" }> => ({
    type: "wait",
    id: randomUUID(),
    amount,
    unit,
  });
  const CREATED = { type: "row_created" } as const;
  const save = async (
    tableId: string,
    actions: AutomationAction[],
    trigger: AutomationTrigger = CREATED,
  ) =>
    owner.call().automations.create({
      tableId,
      name: "Reminder",
      enabled: true,
      trigger,
      actions,
    });
  const add = async (tableId: string, title: string) =>
    (await owner.call().rows.insert({ tableId, values: { title } })).id;
  const rowOf = async (tableId: string, id: string) =>
    (await owner.call().rows.read({ tableId, limit: 100 })).rows.find(
      (row) => row.id === id,
    );
  const edit = (tableId: string, rowId: string, values: object) =>
    owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values: values as never }],
    });
  const history = (automationId: string, waiting = false) =>
    owner.call().automations.runs({
      automationId,
      only: waiting ? "waiting" : undefined,
    });
  const lastRun = async (automationId: string) =>
    (await history(automationId)).runs[0];

  it("does what is before the wait at once, and the rest later, on the row as it is then", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [
      writes({ state: "asked {{title}}" }),
      wait(),
      {
        type: "branch",
        when: {
          conjunction: "and",
          conditions: [{ column: "note", op: "is_empty" }],
        },
        then: [{ type: "update_record", values: { state: "again {{title}}" } }],
        otherwise: [],
      },
    ]);
    const before = Date.now();
    const silent = await add(tableId, "Silent");
    const answered = await add(tableId, "Answered");
    await work();
    expect((await rowOf(tableId, silent))?.state).toBe("asked Silent");
    const told = await history(id);
    expect(told.waiting).toBe(2);
    expect(told.runs.map((run) => run.status)).toEqual(["waiting", "waiting"]);
    const [run] = told.runs;
    expect(run).toMatchObject({
      finishedAt: null,
      steps: [
        { type: "1.update_record", ok: true },
        { type: "2.wait", ok: true, until: run?.resumesAt },
      ],
    });
    const until = new Date(run?.resumesAt ?? "").getTime();
    expect(until).toBeGreaterThanOrEqual(before + 3 * HOUR);
    expect(until).toBeLessThan(Date.now() + 3 * HOUR + 1);

    // Before its time, the scheduler leaves it.
    await tick();
    expect((await history(id)).waiting).toBe(2);
    expect((await rowOf(tableId, silent))?.state).toBe("asked Silent");

    await edit(tableId, silent, { title: "Renamed" });
    await edit(tableId, answered, { note: "Here it is" });
    await letWait(id);
    expect((await rowOf(tableId, silent))?.state).toBe("again Renamed");
    expect((await rowOf(tableId, answered))?.state).toBe("asked Answered");
    const done = await history(id);
    expect(done.waiting).toBe(0);
    // Each stays one line, which now says all it did.
    expect(done.runs).toHaveLength(2);
    const line = done.runs.find((item) => item.row?.id === silent);
    expect(line).toMatchObject({
      status: "success",
      resumesAt: null,
      steps: [
        { type: "1.update_record" },
        { type: "2.wait" },
        { type: "3.branch:then" },
        { type: "3.1.update_record" },
      ],
    });
    expect(line?.finishedAt).not.toBeNull();

    // Once: another minute finds nothing left of it.
    await edit(tableId, silent, { state: "closed" });
    await letWait(id);
    expect((await rowOf(tableId, silent))?.state).toBe("closed");
  });

  it("keeps for later what its actions write of a call's answer, and no more", async () => {
    const tableId = await newTable();
    const read = {
      type: "call_webhook",
      method: "GET",
      url: "https://api.example.org/orders",
    } as const;
    const { id } = await save(tableId, [
      read,
      wait(),
      writes({ state: "{{response_id}}", note: "{{http_status}}" }),
    ]);
    const rowId = await add(tableId, "Order");
    await work();
    const { rows } = await pool.query<{ size: number }>(
      "select octet_length(context_ciphertext) as size from automation_waits where automation_id = $1",
      [id],
    );
    expect(rows).toHaveLength(1);
    // The list it was answered with is thousands of characters long.
    expect(rows[0]?.size).toBeLessThan(1_000);
    await letWait(id);
    expect(await rowOf(tableId, rowId)).toMatchObject({
      state: "A-7",
      note: "200",
    });
  });

  it("is queued a minute ahead, for the moment it is over", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    const rowId = await add(tableId, "On time");
    await work();
    const overIn = async (seconds: number) => {
      const { rows } = await pool.query<{ over: string }>(
        `update automation_waits
            set resume_at = date_trunc('milliseconds', now()) + make_interval(secs => $2)
          where automation_id = $1 returning resume_at::text as over`,
        [id, seconds],
      );
      await tick();
      return rows[0]?.over;
    };
    const queuedFor = async () =>
      (
        await pool.query<{ at: string }>(
          "select run_at::text as at from graphile_worker.jobs where task_identifier = 'automation_run'",
        )
      ).rows.map((job) => job.at);
    await overIn(90);
    expect(await queuedFor()).toEqual([]);
    const over = await overIn(45);
    expect(await queuedFor()).toEqual([over]);
    // Not before, and queued once.
    await tick();
    expect(await queuedFor()).toEqual([over]);
    expect((await rowOf(tableId, rowId))?.state).toBeNull();
    expect((await history(id)).waiting).toBe(1);
    await pool.query("update graphile_worker._private_jobs set run_at = now()");
    await work();
    expect((await rowOf(tableId, rowId))?.state).toBe("late");
  });

  it("waits again at a second wait, and lists the first to go on first", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [
      wait(2, "days"),
      writes({ state: "once" }),
      wait(1, "minutes"),
      writes({ state: "twice" }),
    ]);
    const first = await add(tableId, "First");
    await work();
    await letWait(id);
    expect((await rowOf(tableId, first))?.state).toBe("once");
    const second = await add(tableId, "Second");
    await work();
    const { runs, waiting } = await history(id, true);
    expect(waiting).toBe(2);
    expect(runs.map((run) => run.row?.id)).toEqual([first, second]);
    await letWait(id);
    expect((await rowOf(tableId, first))?.state).toBe("twice");
    expect((await rowOf(tableId, second))?.state).toBe("once");
    expect(
      (await history(id)).runs.find((run) => run.row?.id === first)?.steps,
    ).toHaveLength(4);
    // Those that wait alone: the one that ended is not among them.
    expect((await history(id, true)).runs.map((run) => run.row?.id)).toEqual([
      second,
    ]);
  });

  it("keeps what a call and a script gave for the texts after it", async () => {
    const tableId = await newTable();
    await writeSettings(db, ownerId, { automationScripts: true });
    const { id, webhookUrl } = await save(
      tableId,
      [
        { type: "run_script", code: 'return { code: "C 7" };' },
        wait(),
        {
          type: "create_record",
          tableId,
          values: { title: "{{body_name}}", state: "{{script_code}}" },
        },
      ],
      { type: "webhook" },
    );
    const called = await callWebhookAutomation(
      db,
      webhookUrl?.split("/").at(-1) ?? "",
      { name: "Ada" },
      () => Promise.reject(new Error("it answers nothing")),
    );
    expect(called.kind).toBe("queued");
    await work();
    expect(await lastRun(id)).toMatchObject({ status: "waiting" });
    // Kept sealed: neither the call's words nor the script's are read there.
    const kept = await pool.query<{ context: Buffer }>(
      "select context_ciphertext as context from automation_waits where automation_id = $1",
      [id],
    );
    expect(kept.rows).toHaveLength(1);
    for (const said of ["Ada", "C 7", "body_name"]) {
      expect(kept.rows[0]?.context.includes(said)).toBe(false);
    }
    await letWait(id);
    expect(await lastRun(id)).toMatchObject({ status: "success" });
    const { rows } = await owner.call().rows.read({ tableId, limit: 10 });
    expect(rows).toMatchObject([{ title: "Ada", state: "C 7" }]);
    expect(
      (
        await pool.query(
          "select 1 from automation_waits where automation_id = $1",
          [id],
        )
      ).rowCount,
    ).toBe(0);
  });

  it("says a deleted row's values from the trail, however long after", async () => {
    const tableId = await newTable();
    const { id } = await save(
      tableId,
      [
        wait(1, "days"),
        { type: "create_record", tableId, values: { title: "was {{title}}" } },
      ],
      { type: "row_deleted" },
    );
    const rowId = await add(tableId, "Gone");
    await owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    await work();
    await letWait(id);
    expect(await lastRun(id)).toMatchObject({ status: "success" });
    const { rows } = await owner.call().rows.read({ tableId, limit: 10 });
    expect(rows.map((row) => row.title)).toEqual(["was Gone"]);
  });

  it("does nothing on a row deleted while it waited", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    const rowId = await add(tableId, "Short-lived");
    await work();
    await owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    await letWait(id);
    const [run] = await db
      .selectFrom("automationRuns")
      .select(["status", "error"])
      .where("automationId", "=", id)
      .execute();
    expect(run).toEqual({ status: "skipped", error: "No row" });
  });

  it.each([
    {
      name: "stopped",
      sql: `with gone as (delete from automation_waits where automation_id = $1 returning run_id)
            update automation_runs set status = 'skipped', error = 'Stopped by hand', finished_at = now()
             where id in (select run_id from gone)`,
      end: { status: "skipped", error: "Stopped by hand" },
    },
    {
      name: "taken by another worker",
      sql: "update automation_waits set taken_at = now() where automation_id = $1",
      end: { status: "waiting", resumesAt: null },
    },
  ])(
    "does nothing more once $name, even as it was going on",
    async ({ sql: first, end }) => {
      const tableId = await newTable();
      const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
      const rowId = await add(tableId, "Caught");
      await work();
      // Whoever was first has not committed: the rest of the run has read its
      // wait, and is held by them.
      const other = await pool.connect();
      try {
        await other.query("begin");
        await other.query(first, [id]);
        await pool.query(
          "select graphile_worker.add_job('automation_run', json_build_object('automationId', $1::text, 'resumed', id::text)) from automation_runs where automation_id = $1::uuid",
          [id],
        );
        const going = work();
        await vi.waitFor(async () => {
          const { rowCount } = await pool.query(
            "select 1 from pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0",
          );
          expect(rowCount).toBe(1);
        });
        await other.query("commit");
        await going;
      } finally {
        other.release();
      }
      expect((await rowOf(tableId, rowId))?.state).toBeNull();
      expect(await lastRun(id)).toMatchObject(end);
    },
  );

  it("is queued again when it failed before anything of it was done", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    const rowId = await add(tableId, "Unlucky");
    await work();
    const flip = () =>
      pool.query(
        "update automation_waits set context_nonce = set_byte(context_nonce, 0, 255 - get_byte(context_nonce, 0)) where automation_id = $1",
        [id],
      );
    // Anything that fails there does: a statement cut short, a key left out.
    await flip();
    await letWait(id);
    expect((await history(id)).waiting).toBe(1);
    expect((await rowOf(tableId, rowId))?.state).toBeNull();
    await flip();
    await tick();
    expect((await rowOf(tableId, rowId))?.state).toBe("late");
    expect(await lastRun(id)).toMatchObject({ status: "success" });
  });

  it("says that it failed where its row can no longer be read, and waits no more", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    const waited = await add(tableId, "Out of reach");
    await work();
    // One that had not begun says it too: nothing did.
    const begins = await add(tableId, "Not begun");
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const away = (from: string, to: string) =>
      sql`alter table ${sql.table(from)} rename to ${sql.ref(to)}`.execute(
        ownerDb,
      );
    await away(physicalName, `${physicalName}_away`);
    try {
      // Whoever starts it now is told on the spot, and no line is kept of it.
      expect(
        await errorCode(
          owner.call().automations.runNow({ automationId: id, rowId: waited }),
        ),
      ).toBe("INTERNAL_SERVER_ERROR");
      await letWait(id);
    } finally {
      await away(`${physicalName}_away`, physicalName);
    }
    const { runs, waiting } = await history(id);
    expect(waiting).toBe(0);
    const failed = { status: "failed", error: "Internal error" };
    expect(runs).toMatchObject([
      { ...failed, row: { id: begins }, steps: [] },
      { ...failed, row: { id: waited }, steps: [{ type: "1.wait", ok: true }] },
    ]);
    const told = await db
      .selectFrom("notifications")
      .select("data")
      .where("userId", "=", ownerId)
      .where("kind", "=", "automation_failed")
      .execute();
    expect(told.map((notice) => notice.data)).toContainEqual(
      expect.objectContaining({ error: "Internal error" }),
    );
  });

  it("is ended by the purge when nothing ever said how its rest ended", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    await add(tableId, "Lost");
    await work();
    const takenFor = async (hours: number) => {
      await pool.query(
        "update automation_waits set taken_at = now() - make_interval(hours => $2) where automation_id = $1",
        [id, hours],
      );
      await purgeRuns(db);
      return lastRun(id);
    };
    expect(await takenFor(23)).toMatchObject({
      status: "waiting",
      resumesAt: null,
    });
    // Begun, it is neither counted among those that wait nor stopped.
    expect((await history(id, true)).runs).toEqual([]);
    expect((await history(id)).waiting).toBe(0);
    expect(
      await owner.call().automations.stopWaiting({ automationId: id }),
    ).toEqual({ stopped: 0 });
    await pool.query(
      "update automation_runs set noted_at = '2026-01-02' where automation_id = $1",
      [id],
    );
    const asked = Date.now();
    expect(await takenFor(25)).toMatchObject({
      status: "failed",
      error: "Process stopped",
    });
    // When its rest began, and when this was said: a run taken up on the same
    // row looks at both.
    const { wentOnAt, notedAt } = await db
      .selectFrom("automationRuns")
      .select(["wentOnAt", "notedAt"])
      .where("automationId", "=", id)
      .executeTakeFirstOrThrow();
    expect(notedAt?.getTime()).toBeGreaterThan(asked - 60_000);
    expect(Math.round((asked - (wentOnAt?.getTime() ?? 0)) / 3_600_000)).toBe(
      25,
    );
  });

  it("waits for its table to come back from the trash, and its base", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    const rowId = await add(tableId, "Thrown away");
    await work();
    const inTrash = (deletedAt: Date | null, of: "table" | "base") =>
      withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
        of === "table"
          ? tx
              .updateTable("dataTables")
              .set({ deletedAt })
              .where("id", "=", tableId)
              .execute()
          : tx
              .updateTable("bases")
              .set({ deletedAt })
              .where("id", "=", baseId)
              .execute(),
      );
    const stillWaits = async () =>
      (
        await pool.query(
          "select 1 from automation_waits where automation_id = $1 and queued_at is null and taken_at is null",
          [id],
        )
      ).rowCount;
    for (const of of ["table", "base"] as const) {
      await inTrash(new Date(), of);
      await pool.query(
        "update automation_waits set resume_at = now() - interval '1 second' where automation_id = $1",
        [id],
      );
      // Left out of the queue, where each minute would put it again.
      await queueOverWaits({ db } as Parameters<typeof queueOverWaits>[0]);
      expect(await stillWaits()).toBe(1);
      // In the queue already as it was thrown away.
      await pool.query(
        "update automation_waits set queued_at = now() where automation_id = $1",
        [id],
      );
      await pool.query(
        `select graphile_worker.add_job('automation_run',
           json_build_object('automationId', automation_id, 'resumed', run_id))
         from automation_waits where automation_id = $1`,
        [id],
      );
      await work();
      expect(await stillWaits()).toBe(1);
      await inTrash(null, of);
    }
    await tick();
    expect((await rowOf(tableId, rowId))?.state).toBe("late");
    expect(await lastRun(id)).toMatchObject({ status: "success" });
  });

  it("hands what a script read, or a call was answered, to no one but whom it ran as", async () => {
    const tableId = await newTable();
    await writeSettings(db, ownerId, { automationScripts: true });
    const pause = wait();
    const later = writes({ state: "{{script_code}}" });
    const scripted: AutomationAction[] = [
      { type: "run_script", code: 'return { code: "read as its author" };' },
      pause,
      later,
    ];
    const plain: AutomationAction[] = [pause, writes({ state: "late" })];
    const read: AutomationAction = {
      type: "call_webhook",
      method: "GET",
      url: "https://api.example.org/orders",
    };
    const answered = [read, pause, writes({ state: "{{response_id}}" })];
    const make: AutomationAction = {
      type: "create_record",
      tableId: await newTable(),
      values: { title: "Made" },
    };
    const made = [make, pause, writes({ state: "{{created_record_id}}" })];
    const colleague = browser();
    const colleagueId = await signUpProved(colleague, db, account("colleague"));
    await enrollTotp(colleague);
    await joinBase(db, { baseId, userId: colleagueId, role: "owner" });
    const savedBy = async (
      who: TestBrowser,
      automationId: string,
      actions: AutomationAction[],
    ) =>
      who.call().automations.update({
        automationId,
        name: "Reminder",
        enabled: true,
        trigger: CREATED,
        actions,
      });
    for (const [who, actions, end] of [
      [colleague, scripted, { status: "failed", error: "Author changed" }],
      [owner, scripted, { status: "success" }],
      [colleague, plain, { status: "success" }],
      [colleague, answered, { status: "failed", error: "Author changed" }],
      [owner, answered, { status: "success" }],
      [colleague, made, { status: "failed", error: "Author changed" }],
      [owner, made, { status: "success" }],
      // What nothing after it writes is not held.
      [colleague, [read, make, ...plain], { status: "success" }],
    ] as const) {
      const { id } = await save(tableId, [...actions]);
      const rowId = await add(tableId, "Whose");
      await work();
      await savedBy(who, id, [...actions]);
      await letWait(id);
      expect(await lastRun(id)).toMatchObject(end);
      const row = await rowOf(tableId, rowId);
      if (end.status === "failed") expect(row?.state).toBeNull();
      else
        expect(row?.state).toMatch(
          /^(?:read as its author|late|A-7|[\da-f-]{36})$/,
        );
      await owner.call().automations.delete({ automationId: id });
    }
  });

  it("does in its starter's name only what its starter saw", async () => {
    const tableId = await newTable();
    const pause = wait();
    const late = writes({ state: "late" });
    const colleague = browser();
    const colleagueId = await signUpProved(colleague, db, account("changer"));
    await enrollTotp(colleague);
    await joinBase(db, { baseId, userId: colleagueId, role: "owner" });
    const changed: AutomationAction[] = [pause, writes({ note: "slipped in" })];
    const refused = { status: "failed", error: "Automation changed" };
    // Nobody changes a row here: its starter alone starts it.
    const UPDATED = { type: "row_updated" } as const;
    for (const [who, actions, end] of [
      [colleague, changed, refused],
      // Saved as it was, or changed by its starter: it goes on.
      [colleague, [pause, late], { status: "success" }],
      [owner, changed, { status: "success" }],
    ] as const) {
      const { id } = await save(tableId, [pause, late], UPDATED);
      const rowId = await add(tableId, "Whose");
      await owner.call().automations.runNow({ automationId: id, rowId });
      await who.call().automations.update({
        automationId: id,
        name: "Reminder",
        enabled: true,
        trigger: UPDATED,
        actions: [...actions],
      });
      await letWait(id);
      expect(await lastRun(id)).toMatchObject(end);
      const row = await rowOf(tableId, rowId);
      const did = end.status === "success";
      expect(row?.state ?? null).toBe(
        did && actions !== changed ? "late" : null,
      );
      expect(row?.note ?? null).toBe(
        did && actions === changed ? "slipped in" : null,
      );
      await owner.call().automations.delete({ automationId: id });
    }
  });

  it("counts among a day's failures by its end, however long ago it began", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    const files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-f-")));
    const counted = async () => {
      const { queue } = await instanceHealth({
        db,
        bus: recordingBus().bus,
        files,
      });
      const { automations } = await listInstanceHooks(db, {
        webhooks: { limit: 1 },
        automations: { limit: 100 },
      });
      return {
        everywhere: queue.failedRuns24h,
        here: automations.find((hook) => hook.id === id)?.failures,
      };
    };
    const before = await counted();
    expect(before.here).toBe(0);
    await pool.query(
      `insert into automation_runs (automation_id, trigger, status, started_at, finished_at)
       values ($1, 'row_created', 'failed', now() - interval '30 days', now()),
              ($1, 'row_created', 'failed', now() - interval '30 days', now() - interval '2 days')`,
      [id],
    );
    expect(await counted()).toEqual({
      everywhere: before.everywhere + 1,
      here: 1,
    });
  });

  it("is what the list tells of when it ends, whatever began since", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    const told = async () =>
      (await owner.call().automations.list({ tableId })).automations[0]
        ?.lastRunStatus;
    const first = await add(tableId, "First");
    await work();
    await pool.query(
      "update automation_waits set resume_at = now() - interval '1 second' where automation_id = $1",
      [id],
    );
    await add(tableId, "Second");
    await work();
    expect(await told()).toBe("waiting");
    await owner.call().rows.deleteMany({ tableId, rowIds: [first] });
    await tick();
    expect((await history(id)).waiting).toBe(1);
    expect(await told()).toBe("skipped");
  });

  it("goes on with what is after the wait now, and stops where the wait is gone", async () => {
    const tableId = await newTable();
    const pause = wait();
    const saved = await save(tableId, [pause, writes({ state: "first text" })]);
    const change = (actions: AutomationAction[]) =>
      owner.call().automations.update({
        automationId: saved.id,
        name: "Reminder",
        enabled: true,
        trigger: CREATED,
        actions,
      });
    const rowId = await add(tableId, "Corrected");
    await work();
    // A step put before the wait is not done, the text after it is the new one.
    await change([
      writes({ note: "never" }),
      { ...pause, amount: 9 },
      writes({ state: "second text" }),
    ]);
    await letWait(saved.id);
    expect(await rowOf(tableId, rowId)).toMatchObject({
      state: "second text",
      note: null,
    });

    const other = await add(tableId, "Left");
    await work();
    await change([wait(), writes({ state: "unexpected" })]);
    await letWait(saved.id);
    expect(await lastRun(saved.id)).toMatchObject({
      status: "skipped",
      error: "Wait removed",
      row: { id: other },
    });
    expect((await rowOf(tableId, other))?.state).toBeNull();
  });

  it("ends a run whose automation is off when its wait is over, and no other", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    const turn = (enabled: boolean) =>
      owner.call().automations.setEnabled({ automationId: id, enabled });
    const first = await add(tableId, "First");
    await work();
    // Off for a moment, back before the time: nothing is lost.
    await turn(false);
    await turn(true);
    await letWait(id);
    expect((await rowOf(tableId, first))?.state).toBe("late");

    const second = await add(tableId, "Second");
    await work();
    await turn(false);
    await letWait(id);
    expect(await lastRun(id)).toMatchObject({
      status: "skipped",
      error: "Switched off",
      resumesAt: null,
    });
    expect((await rowOf(tableId, second))?.state).toBeNull();
  });

  it("is stopped by hand, one run or all of them, by who manages it", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    const { id: another } = await save(tableId, [
      wait(),
      writes({ note: "other" }),
    ]);
    const rows = [
      await add(tableId, "One"),
      await add(tableId, "Two"),
      await add(tableId, "Three"),
    ];
    await work();
    const runOf = async (automationId: string, rowId: string | undefined) =>
      (await history(automationId)).runs.find((run) => run.row?.id === rowId);
    const one = (await runOf(id, rows[0]))?.id ?? "";
    const stop = (who: TestBrowser, runId?: string, automationId = id) =>
      who.call().automations.stopWaiting({
        automationId,
        ...(runId ? { runId } : {}),
      });
    const stranger = browser();
    await signUpProved(stranger, db, account("stranger"));
    expect(await errorCode(stop(stranger, one))).toBe("no_row");
    // A run is stopped in the name of its own automation alone.
    expect(await stop(owner, one, another)).toEqual({ stopped: 0 });
    expect((await history(id)).waiting).toBe(3);

    expect(await stop(owner, one)).toEqual({ stopped: 1 });
    expect(await runOf(id, rows[0])).toMatchObject({
      status: "skipped",
      error: "Stopped by hand",
      resumesAt: null,
    });
    // Its time come, one already queued is still stopped.
    await pool.query(
      "update automation_waits set resume_at = now(), queued_at = now() where automation_id = $1",
      [id],
    );
    await pool.query(
      `select graphile_worker.add_job('automation_run',
         json_build_object('automationId', automation_id, 'resumed', run_id))
       from automation_waits where automation_id = $1`,
      [id],
    );
    expect(await stop(owner)).toEqual({ stopped: 2 });
    await letWait(another);
    for (const rowId of rows) {
      expect(await rowOf(tableId, rowId)).toMatchObject({
        state: null,
        note: "other",
      });
    }
  });

  it("goes on as whoever started it by hand, never as its author instead", async () => {
    const tableId = await newTable();
    const { id } = await save(
      tableId,
      [writes({ note: "seen" }), wait(), writes({ state: "late" })],
      { type: "row_updated", columns: ["title"] },
    );
    const helper = browser();
    const helperId = await signUpProved(helper, db, account("helper"));
    await enrollTotp(helper);
    await joinBase(db, { baseId, userId: helperId, role: "owner" });
    const rowId = await add(tableId, "By hand");
    const startedNow = async (who: TestBrowser) => {
      expect(
        await who.call().automations.runNow({ automationId: id, rowId }),
      ).toEqual({ status: "waiting" });
    };
    const denied = { status: "failed", error: "Access denied" };

    // Their right to write ended meanwhile: they are told, nobody being on the spot.
    await startedNow(helper);
    await joinBase(db, { baseId, userId: helperId, role: "viewer" });
    await letWait(id);
    expect(await lastRun(id)).toMatchObject(denied);
    expect(
      await db
        .selectFrom("notifications")
        .select(["userId", "data"])
        .where("kind", "=", "automation_failed")
        .where("userId", "=", helperId)
        .execute(),
    ).toMatchObject([
      { userId: helperId, data: { code: "failed", error: "Access denied" } },
    ]);

    // Their account erased, or gone from the run: nobody is left to act as.
    for (const gone of [ERASED_USER_ID, null]) {
      await startedNow(owner);
      await pool.query(
        "update automation_runs set triggered_by = $2 where automation_id = $1 and status = 'waiting'",
        [id, gone],
      );
      await letWait(id);
      expect(await lastRun(id)).toMatchObject(denied);
    }
    expect((await rowOf(tableId, rowId))?.state).toBeNull();

    await startedNow(owner);
    await letWait(id);
    expect((await rowOf(tableId, rowId))?.state).toBe("late");
  });

  it("takes its turn in the limit of runs, and is dropped past the longest wait", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [wait(), writes({ state: "late" })]);
    await add(tableId, "Late");
    await work();
    await pool.query(
      `select graphile_worker.add_job('automation_run',
         json_build_object('automationId', automation_id, 'resumed', run_id,
           'queuedAt', '2020-01-01T00:00:00.000Z'))
       from automation_waits where automation_id = $1`,
      [id],
    );
    await work();
    expect(await lastRun(id)).toMatchObject({
      status: "skipped",
      error: "Delayed too long",
    });
    expect((await history(id)).waiting).toBe(0);
  });

  it("fails at the wait once as many runs wait as may", async () => {
    const tableId = await newTable();
    const pause = wait();
    const { id } = await save(tableId, [pause, writes({ state: "late" })]);
    await pool.query(
      `with run as (
         insert into automation_runs (automation_id, trigger, status)
         select $1, 'row_created', 'waiting' from generate_series(1, $2::int)
         returning id
       )
       insert into automation_waits (run_id, automation_id, step_id, resume_at, context_ciphertext, context_nonce)
       select id, $1, $3, now() + interval '1 day', '\\x00', '\\x00' from run`,
      [id, ceilingOf("automation.waiting_runs") - 1, pause.id],
    );
    await add(tableId, "The last that may");
    await work();
    expect(await lastRun(id)).toMatchObject({ status: "waiting" });
    await add(tableId, "One too many");
    await work();
    expect(await lastRun(id)).toMatchObject({
      status: "failed",
      steps: [{ type: "1.wait", ok: false }],
      error: "Too many runs of this automation are waiting",
    });
    await owner.call().automations.delete({ automationId: id });
    expect(
      (
        await pool.query(
          "select 1 from automation_waits where automation_id = $1",
          [id],
        )
      ).rowCount,
    ).toBe(0);
  });

  it("is kept by the purge of old runs while it waits, and as long as any after", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [
      wait(60, "days"),
      writes({ state: "late" }),
    ]);
    await add(tableId, "Patient");
    await work();
    const older = (sql: string) =>
      pool.query(`update automation_runs set ${sql} where automation_id = $1`, [
        id,
      ]);
    await older("started_at = now() - interval '60 days'");
    await purgeRuns(db);
    expect((await history(id)).waiting).toBe(1);
    await letWait(id);
    await purgeRuns(db);
    expect(await lastRun(id)).toMatchObject({ status: "success" });
    await older("finished_at = now() - interval '31 days'");
    await purgeRuns(db);
    expect((await history(id)).runs).toEqual([]);
  });

  it("is told by a trial, which tries what comes after it at once", async () => {
    const tableId = await newTable();
    await add(tableId, "Tried");
    const trial = await owner.call().automations.try({
      tableId,
      name: "On screen",
      trigger: CREATED,
      actions: [wait(2, "days"), writes({ state: "late" })],
    });
    expect(trial).toMatchObject({
      status: "success",
      steps: [{ type: "1.wait", ok: true }, { type: "2.update_record" }],
    });
    const until = new Date(trial.steps[0]?.would?.until ?? "").getTime();
    // Two days of the zone's clock, an hour more or less when it changes.
    expect(Math.abs(until - Date.now() - 2 * DAY)).toBeLessThan(2 * HOUR);
    expect(
      (
        await pool.query(
          "select 1 from automation_waits w join automations a on a.id = w.automation_id where a.table_id = $1",
          [tableId],
        )
      ).rowCount,
    ).toBe(0);
  });

  describe("for its row to meet a condition", () => {
    const is = (column: string, value: string): FilterGroup => ({
      conjunction: "and",
      conditions: [{ column, op: "is", value }],
    });
    const until = (
      condition: FilterGroup,
    ): Extract<AutomationAction, { type: "wait" }> => ({
      ...wait(3, "days"),
      until: condition,
    });
    const answered = until(is("state", "answered"));
    /** What the history says of the run about a row: its steps, and how it goes. */
    const told = async (automationId: string, rowId: string) => {
      const run = (await history(automationId)).runs.find(
        (item) => item.row?.id === rowId,
      );
      return [run?.status, ...(run?.steps ?? []).map(({ type }) => type)];
    };
    /** A change nobody is told of: another program's, or a day that goes by. */
    const changeUnseen = async (tableId: string, state: string) => {
      const { physicalName } = await db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow();
      await withAudit(db, { userId: ownerId, tableId, source: "web" }, (tx) =>
        sql`update ${sql.table(physicalName)} set state = ${state}`.execute(tx),
      );
    };
    /** The conditions were last read so long ago. */
    const lookedAt = (automationId: string, minutes: number) =>
      pool.query(
        `update automation_waits set looked_at = now() - make_interval(mins => $2)
          where automation_id = $1`,
        [automationId, minutes],
      );

    it("goes on as soon as it does, and only then", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [
        answered,
        writes({ note: "thanks {{title}}" }),
      ]);
      const rowId = await add(tableId, "Ada");
      const silent = await add(tableId, "Bo");
      await work();
      expect(await told(id, rowId)).toEqual(["waiting", "1.wait:most"]);
      await edit(tableId, rowId, { state: "read", title: "Eva" });
      await work();
      expect(await told(id, rowId)).toEqual(["waiting", "1.wait:most"]);
      await edit(tableId, rowId, { state: "answered" });
      await work();
      expect(await told(id, rowId)).toEqual([
        "success",
        "1.wait:most",
        "1.wait:met",
        "2.update_record",
      ]);
      expect((await rowOf(tableId, rowId))?.note).toBe("thanks Eva");
      // Each row's run waits for its own.
      expect(await told(id, silent)).toEqual(["waiting", "1.wait:most"]);
      // Met once, it is done once.
      await edit(tableId, rowId, { state: "open", note: "" });
      await edit(tableId, rowId, { state: "answered" });
      await letWait(id);
      expect((await rowOf(tableId, rowId))?.note).toBe("");
      // The other's time was up.
      expect(await told(id, silent)).toEqual([
        "success",
        "1.wait:most",
        "1.wait:late",
        "2.update_record",
      ]);
    });

    it("ends as it begins where its row meets it already, as a trial says", async () => {
      const tableId = await newTable();
      const actions = [answered, writes({ note: "thanks" })];
      const { id } = await save(tableId, actions);
      const { id: rowId } = await owner.call().rows.insert({
        tableId,
        values: { title: "Ada", state: "answered" },
      });
      await work();
      expect(await told(id, rowId)).toEqual([
        "success",
        "1.wait:most",
        "1.wait:met",
        "2.update_record",
      ]);
      const trying = async () =>
        (
          await owner.call().automations.try({
            tableId,
            name: "On screen",
            trigger: CREATED,
            actions,
          })
        ).steps;
      expect((await trying())[0]).toEqual({ type: "1.wait:met", ok: true });
      await edit(tableId, rowId, { state: "open" });
      expect(await trying()).toMatchObject([
        { type: "1.wait:most", ok: true, would: { until: expect.anything() } },
        { type: "2.update_record" },
      ]);
    });

    it("reads the row again even so, for what follows to write it as it is", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [
        writes({ state: "answered", title: "{{title}} L." }),
        answered,
        writes({ note: "thanks {{title}}" }),
      ]);
      const rowId = await add(tableId, "Ada");
      await work();
      expect((await told(id, rowId))[0]).toBe("success");
      expect((await rowOf(tableId, rowId))?.note).toBe("thanks Ada L.");
    });

    it("tells of the run before what is left of it may end", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [answered, writes({ note: "x" })]);
      const seen: unknown[] = [];
      between.run = [
        async () => {
          const { rows } = await pool.query(
            "select last_run_status as status from automations where id = $1",
            [id],
          );
          seen.push(rows[0]);
        },
      ];
      await add(tableId, "Ada");
      await work();
      expect(seen).toEqual([{ status: "waiting" }]);
    });

    it("ends the wait whose condition was read, never the next one", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [
        answered,
        writes({ note: "thanks" }),
        until(is("state", "closed")),
        writes({ note: "goodbye" }),
      ]);
      const rowId = await add(tableId, "Ada");
      await work();
      await changeUnseen(tableId, "answered");
      await lookedAt(id, 16);
      // Another change wakes the run meanwhile, which goes on to its second wait.
      between.run = [
        async () => {
          await edit(tableId, rowId, { title: "Eva" });
          // The job that looks is held meanwhile: the others alone end.
          await runOnce({ pgPool: pool, taskList: tasks });
          expect((await told(id, rowId)).at(-1)).toBe("3.wait:most");
        },
      ];
      await pool.query(
        "select graphile_worker.add_job('automation_waits', '{}')",
      );
      await work();
      expect((await rowOf(tableId, rowId))?.note).toBe("thanks");
      expect((await told(id, rowId)).at(-1)).toBe("3.wait:most");
    });

    it("is looked at within the minute after an import, which names no row", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [answered, writes({ note: "x" })]);
      const rowId = await add(tableId, "Ada");
      await work();
      await changeUnseen(tableId, "answered");
      const event = {
        tableId,
        event: "import",
        count: 1,
        actorId: ownerId,
        source: "import",
        at: new Date().toISOString(),
      };
      await pool.query(
        "select graphile_worker.add_job('automations_event', $1::json)",
        [JSON.stringify({ event })],
      );
      await work();
      await tick();
      expect((await told(id, rowId))[0]).toBe("success");
    });

    it("knows the row whichever way whoever started the run wrote it", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [answered, writes({ note: "x" })], {
        type: "row_updated",
        columns: ["title"],
      });
      const rowId = await add(tableId, "Ada");
      await owner.call().automations.runNow({
        automationId: id,
        rowId: rowId.toUpperCase(),
      });
      await edit(tableId, rowId, { state: "answered" });
      await work();
      expect((await rowOf(tableId, rowId))?.note).toBe("x");
    });

    it("sees a change made between its reading of the row and its wait", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [
        answered,
        writes({ note: "thanks" }),
      ]);
      const { physicalName } = await db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow();
      // Made in the very transaction that keeps the wait, told to no one.
      await sql`create function public.answered_meanwhile() returns trigger
          language plpgsql set search_path = public, pg_temp as $$
          begin
            perform set_config('tableurdb.user_id', ${sql.lit(ownerId)}, true),
                    set_config('tableurdb.table_id', ${sql.lit(tableId)}, true),
                    set_config('tableurdb.source', 'web', true);
            update ${sql.table(physicalName)} set state = 'answered';
            return new;
          end $$`.execute(ownerDb);
      await sql`create trigger answered_meanwhile after insert on automation_waits
          for each row execute function public.answered_meanwhile()`.execute(
        ownerDb,
      );
      const rowId = await add(tableId, "Ada");
      try {
        await work();
      } finally {
        await sql`drop trigger answered_meanwhile on automation_waits`.execute(
          ownerDb,
        );
        await sql`drop function public.answered_meanwhile()`.execute(ownerDb);
      }
      expect(await told(id, rowId)).toEqual([
        "success",
        "1.wait:most",
        "1.wait:met",
        "2.update_record",
      ]);
    });

    it("is looked at again every quarter of an hour, whoever changed what", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [
        answered,
        writes({ note: "thanks" }),
      ]);
      const rowId = await add(tableId, "Ada");
      await work();
      await changeUnseen(tableId, "answered");
      await lookedAt(id, 14);
      await tick();
      expect(await told(id, rowId)).toEqual(["waiting", "1.wait:most"]);
      await lookedAt(id, 16);
      await tick();
      expect((await told(id, rowId))[0]).toBe("success");

      // One that is not met waits for its next turn, and one that is off for its own.
      const other = await add(tableId, "Bo");
      await work();
      await changeUnseen(tableId, "open");
      await lookedAt(id, 16);
      await tick();
      await changeUnseen(tableId, "answered");
      await tick();
      expect((await told(id, other))[0]).toBe("waiting");
      await owner.call().automations.setEnabled({
        automationId: id,
        enabled: false,
      });
      await lookedAt(id, 16);
      await tick();
      expect((await told(id, other))[0]).toBe("waiting");
      await owner.call().automations.setEnabled({
        automationId: id,
        enabled: true,
      });
      await tick();
      expect((await told(id, other))[0]).toBe("success");
    });

    it("looks at more runs than one reading takes", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [
        answered,
        writes({ note: "thanks" }),
      ]);
      const rowId = await add(tableId, "Ada");
      await work();
      await changeUnseen(tableId, "answered");
      // Older, and about rows that are gone.
      await pool.query(
        `with more as (
           insert into automation_runs (automation_id, row_id, trigger, status)
           select $1, gen_random_uuid()::text, 'row_created', 'waiting'
             from generate_series(1, 700)
           returning id, row_id)
         insert into automation_waits
           (run_id, automation_id, step_id, resume_at, context_ciphertext, context_nonce, row_id, looked_at)
         select m.id, $1, w.step_id, w.resume_at, w.context_ciphertext, w.context_nonce, m.row_id,
                now() - interval '1 hour'
           from more m, automation_waits w where w.automation_id = $1`,
        [id],
      );
      await pool.query(
        "update automation_waits set looked_at = now() - interval '16 minutes' where row_id = $1",
        [rowId],
      );
      await tick();
      expect((await rowOf(tableId, rowId))?.note).toBe("thanks");
    });

    it("is left in the queue where its last moment had put it", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [
        answered,
        writes({ note: "thanks" }),
      ]);
      const rowId = await add(tableId, "Ada");
      await work();
      await pool.query(
        "update automation_waits set resume_at = now() + interval '45 seconds' where automation_id = $1",
        [id],
      );
      await tick();
      await edit(tableId, rowId, { state: "answered" });
      await work();
      const queued = await pool.query(
        "select 1 from graphile_worker._private_jobs where payload->>'automationId' = $1",
        [id],
      );
      expect(queued.rowCount).toBe(1);
      await pool.query(
        "update graphile_worker._private_jobs set run_at = now()",
      );
      await work();
      expect(await told(id, rowId)).toEqual([
        "success",
        "1.wait:most",
        "1.wait:met",
        "2.update_record",
      ]);
    });

    it("goes on, met, once its table is back from the trash", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [
        answered,
        writes({ note: "thanks" }),
      ]);
      const rowId = await add(tableId, "Ada");
      await work();
      const inTrash = (deletedAt: Date | null) =>
        withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
          tx
            .updateTable("dataTables")
            .set({ deletedAt })
            .where("id", "=", tableId)
            .execute(),
        );
      await edit(tableId, rowId, { state: "answered" });
      // The change is told, and the rest of the run queued, before the trash.
      await runJobs(pool, { ...tasks, automation_run: () => undefined });
      await pool.query(
        `select graphile_worker.add_job('automation_run',
           json_build_object('automationId', automation_id, 'resumed', run_id))
         from automation_waits where automation_id = $1`,
        [id],
      );
      await inTrash(new Date());
      await work();
      expect(
        (
          await pool.query(
            "select 1 from automation_waits where automation_id = $1 and met and queued_at is null",
            [id],
          )
        ).rowCount,
      ).toBe(1);
      await inTrash(null);
      await tick();
      expect((await told(id, rowId))[0]).toBe("success");
    });

    it("reads it as whoever the run acts as, and after a run of its own", async () => {
      const tableId = await newTable();
      const { id } = await save(
        tableId,
        [answered, writes({ note: "thanks" })],
        { type: "row_updated", columns: ["title"] },
      );
      const reader = browser();
      const readerId = await signUpProved(reader, db, account("reader"));
      await enrollTotp(reader);
      await joinBase(db, { baseId, userId: readerId, role: "owner" });
      const rowId = await add(tableId, "Ada");
      await work();
      await reader.call().automations.runNow({ automationId: id, rowId });
      // Their role ended: the row meets it for its author, not for them.
      await joinBase(db, { baseId, userId: readerId, role: "viewer" });
      await edit(tableId, rowId, { state: "answered" });
      await work();
      expect((await told(id, rowId))[0]).toBe("waiting");
      await joinBase(db, { baseId, userId: readerId, role: "owner" });
      await edit(tableId, rowId, { state: "answered", note: "x" });
      await work();
      expect((await told(id, rowId))[0]).toBe("success");

      // What another run of the same automation writes meets it as well.
      const chained = await save(tableId, [
        {
          type: "branch",
          when: is("title", "Second"),
          then: [writes({ state: "answered" }) as AutomationStep],
          otherwise: [],
        },
        answered,
        writes({ note: "thanks" }),
      ]);
      const first = await add(tableId, "First");
      await work();
      expect((await told(chained.id, first))[0]).toBe("waiting");
    });

    it("is refused without a row, or a value, or on a field that is not there", async () => {
      const tableId = await newTable();
      const saving = (
        condition: FilterGroup,
        trigger: AutomationTrigger = CREATED,
      ) =>
        errorCode(
          save(
            tableId,
            [
              until(condition),
              {
                type: "create_record",
                tableId,
                values: { title: "x" },
              },
            ],
            trigger,
          ),
        );
      expect(await saving(is("state", "answered"))).toBe("ok");
      expect(await saving(is("state", "answered"), { type: "webhook" })).toBe(
        "BAD_REQUEST",
      );
      expect(await saving(is("state", ""))).toBe("invalid_filter");
      expect(await saving(is("nowhere", "x"))).toBe("invalid_automation");
    });

    it("stops, saying so, once the field of its condition is gone", async () => {
      const tableId = await newTable();
      const { id } = await save(tableId, [
        answered,
        writes({ note: "thanks" }),
      ]);
      const rowId = await add(tableId, "Ada");
      await work();
      await owner.call().catalog.deleteColumn({ tableId, name: "state" });
      await lookedAt(id, 16);
      await tick();
      expect((await told(id, rowId))[0]).toBe("waiting");
      await letWait(id);
      expect((await told(id, rowId))[0]).toBe("failed");
    });
  });
});
