/**
 * What is told of a client's row, and the runs about it, when its table takes
 * another primary key meanwhile: the row it was is the one it is told of, and
 * never the one that has its key since.
 */
import { randomBytes } from "node:crypto";
import type {
  AutomationAction,
  AutomationStep,
  AutomationTrigger,
  CellValue,
  RowEvent,
} from "@tableurdb/core";
import { sql } from "kysely";
import type pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import {
  askedNow,
  type AutomationDeps,
  handleAutomationEvent,
  takeUpRuns,
} from "../automations.js";
import { withAudit } from "../data/audit-context.js";
import { insertTable } from "../data/schema-ops.js";
import { addJob, TASKS } from "../queue/jobs.js";
import { queueBench } from "../queue/queue-bench.test-helpers.js";
import { releaseStoppedWorkers } from "../queue/release.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createRows, loadRowScope, updateRows } from "../services/rows.js";
import { createWebhook, handleWebhookEvent } from "../webhooks.js";
import {
  clientSource,
  type ClientSource,
} from "./client-source.test-helpers.js";
import { refreshExposedTable } from "./expose.js";

/** What was posted; who refuses it; and what is done as one is made. */
const posted = vi.hoisted((): string[] => []);
const refusing = vi.hoisted(() => new Set<string>());
const meanwhile = vi.hoisted(() => new Map<string, () => Promise<unknown>>());

vi.mock("../outbound/index.js", async (original) => ({
  ...(await original<typeof import("../outbound/index.js")>()),
  assertOutboundTarget: (address: string) => Promise.resolve(new URL(address)),
  assertPublicHttps: () => Promise.resolve(),
  requestOutbound: async ({ url }: { url: string }) => {
    const to = decodeURIComponent(new URL(url).pathname.slice(1));
    posted.push(to);
    await meanwhile.get(to)?.();
    return {
      status: refusing.has(to) ? 422 : 200,
      headers: {},
      body: JSON.stringify({ id: `N-${to}` }),
    };
  },
}));

const meta = { source: "web" };
const key = keyRing(randomBytes(32));

describe("what is told of a row whose table takes another key", () => {
  let source: ClientSource;
  let pool: pg.Pool | undefined;
  let work: () => Promise<void>;

  beforeEach(() => {
    posted.length = 0;
    refusing.clear();
    meanwhile.clear();
  });

  afterEach(async () => {
    await pool?.end();
    await source.close();
  });

  /** Ana is 1 by `id` and 2 by `num`, Bob the other way, and Cleo 3 and 9. */
  const people = async (name: string, idType = "int") => {
    source = await clientSource({
      name,
      table: "people",
      tables: (role) => [
        `create table people (id ${idType}, num int not null unique, name text,
           constraint people_key primary key (id))`,
        "insert into people values ('1', 2, 'Ana'), ('2', 1, 'Bob'), ('3', 9, 'Cleo')",
        `grant select, insert, update, delete on people to ${role}`,
      ],
      writes: { update: true, insert: true, delete: true },
    });
    ({ pool, work } = await queueBench({
      db: source.db,
      url: source.url,
      key,
    }));
  };
  const field = (physical: string) => source.field(physical);
  const client = (statement: string) => source.client.query(statement);
  const dropKey = () => client("alter table people drop constraint people_key");
  const addKey = (columns: string) =>
    client(
      `alter table people add constraint people_key primary key (${columns})`,
    );
  const refresh = async () =>
    (await refreshExposedTable(source.deps, source.actor, source.tableId)).key;
  /** The table goes by `num`, and its rows have followed it there. */
  const rekey = async () => {
    await dropKey();
    await addKey("num");
    expect((await refresh())?.held).toBeNull();
  };
  const scope = async () =>
    loadRowScope(
      source.db,
      { userId: source.actor, bindings: source.scope.bindings },
      await source.db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", source.tableId)
        .executeTakeFirstOrThrow(),
    );
  const write = async (rowId: string, values: Record<string, CellValue>) =>
    updateRows(source.services(), await scope(), [{ rowId, values }], meta);
  const call = (path: string): AutomationStep => ({
    type: "call_webhook",
    url: `https://hooks.example.org/${path}`,
    method: "POST",
  });
  const name = () => `{{${field("name")}}}`;
  const UPDATED: AutomationTrigger = { type: "row_updated" };
  const automate = (
    actions: AutomationAction[],
    trigger: AutomationTrigger = UPDATED,
    tableId = source.tableId,
  ) =>
    withAudit(source.db, { userId: source.actor, tableId }, (tx) =>
      tx
        .insertInto("automations")
        .values({
          tableId,
          createdBy: source.actor,
          name: "Tell",
          enabled: true,
          trigger: JSON.stringify(trigger),
          actions: JSON.stringify(actions),
        })
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
  type Automation = Awaited<ReturnType<typeof automate>>;
  const runs = ({ id }: Automation) =>
    source.db
      .selectFrom("automationRuns")
      .select(["rowId", "status", "error"])
      .where("automationId", "=", id)
      .orderBy("startedAt")
      .execute();
  const failedOnes = async ({ id }: Automation) =>
    (
      await source.db
        .selectFrom("automationRests")
        .select("runId")
        .where("automationId", "=", id)
        .execute()
    ).map(({ runId }) => runId);
  /** Another automation calls this one about a row read by `id`. */
  const ask = ({ id: automationId }: Automation, rowId: string) =>
    addJob(source.db, TASKS.automationRun, {
      automationId,
      called: { rowId, key: ["id"], depth: 1 },
    });
  /** What was put back is asked for again, as each minute does. */
  const later = async () => {
    await source.db
      .updateTable("automationWaits")
      .set({ queuedAt: null })
      .execute();
    await pool?.query(
      "select graphile_worker.add_job('automation_schedules', '{}')",
    );
    await work();
  };
  const takeUp = async (automation: Automation) => {
    const at = await askedNow(source.db, automation.id);
    const taken = await takeUpRuns(
      source.db,
      automation,
      await failedOnes(automation),
      { by: source.actor, at },
    );
    await work();
    return taken;
  };
  /** Every job that waits for its time or for another try is due now. */
  const due = () =>
    pool?.query(
      "update graphile_worker._private_jobs set run_at = now() where locked_at is null",
    );
  const jobs = async () =>
    (
      await sql<{ task: string; attempts: number }>`
        select task_identifier as task, attempts from graphile_worker.jobs
         where task_identifier like 'automation%' or task_identifier like 'webhook%'
      `.execute(source.db)
    ).rows;

  it("tells of the row that was changed, by its new key", async () => {
    await people("runs_told");
    const told = await automate([call(`told-${name()}`)]);
    const hook = await createWebhook(source.db, key, {
      tableId: source.tableId,
      createdBy: source.actor,
      kind: "http",
      target: "https://hooks.example.org/hook",
      events: ["update"],
      includeValues: true,
    });
    await write("1", { [field("name")]: "Anna" });
    await rekey();
    await work();
    expect(posted.filter((to) => to.startsWith("told"))).toEqual(["told-Anna"]);
    expect(await runs(told)).toEqual([
      { rowId: "2", status: "success", error: null },
    ]);
    const deliveries = await source.db
      .selectFrom("deliveries")
      .select(["rowId", "payload"])
      .where("webhookId", "=", hook.id)
      .execute();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      rowId: "2",
      payload: { rowId: "2", row: { id: "2" } },
    });
    expect(deliveries[0]?.payload).not.toHaveProperty("key");
  });

  it("tells nothing of a row that is gone, whose key another has", async () => {
    await people("runs_gone");
    const told = await automate([call(`told-${name()}`)]);
    await write("1", { [field("name")]: "Anna" });
    await client("delete from people where id = 1");
    await rekey();
    await work();
    expect(posted).toEqual([]);
    expect(await runs(told)).toEqual([]);
  });

  it("is neither sent nor run once its table took another key as it was told", async () => {
    await people("runs_as_told");
    await automate([call(`told-${name()}`)]);
    const hook = await createWebhook(source.db, key, {
      tableId: source.tableId,
      createdBy: source.actor,
      kind: "http",
      target: "https://hooks.example.org/hook",
      events: ["update"],
      includeValues: true,
    });
    await rekey();
    const deps = {
      db: source.db,
      bus: recordingBus().bus,
      key,
      smtp: {},
      files: {} as AutomationDeps["files"],
      webOrigin: "https://grid.example.org",
      log: () => undefined,
    };
    const event: RowEvent = {
      tableId: source.tableId,
      event: "update",
      rowId: "1",
      key: ["id"],
      source: "web",
    };
    const refused = { code: "source_rows_rekeyed" };
    await expect(handleWebhookEvent(deps, event)).rejects.toMatchObject(
      refused,
    );
    await expect(handleAutomationEvent(deps, event)).rejects.toMatchObject(
      refused,
    );
    const deliveries = await source.db
      .selectFrom("deliveries")
      .select("id")
      .where("webhookId", "=", hook.id)
      .execute();
    expect(deliveries).toEqual([]);
    expect(await jobs()).toEqual([]);
  });

  it("waits for the rows to follow before it tells", async () => {
    await people("runs_waiting");
    const told = await automate([call(`told-${name()}`)]);
    await write("1", { [field("name")]: "Anna" });
    await dropKey();
    expect((await refresh())?.held).toBe("none");
    await work();
    expect(posted).toEqual([]);
    expect(await jobs()).toEqual([{ task: "automations_event", attempts: 1 }]);
    await addKey("num");
    expect((await refresh())?.held).toBeNull();
    await due();
    await work();
    expect(posted).toEqual(["told-Anna"]);
    expect(await runs(told)).toMatchObject([{ rowId: "2" }]);
  });

  it("runs on the row it was called about, and waits for it while it has no key", async () => {
    await people("runs_called");
    const called = await automate([call(`called-${name()}`)], {
      type: "called",
    });
    const caller = await automate([
      { type: "call_automation", automationId: called.id },
      call("between"),
    ]);
    // The run it asks for is queued: the key goes before its turn.
    meanwhile.set("between", async () => {
      await dropKey();
      expect((await refresh())?.held).toBe("none");
    });
    await write("1", { [field("name")]: "Anna" });
    await work();
    expect(posted).toEqual(["between"]);
    expect(await runs(called)).toEqual([]);
    expect(await runs(caller)).toEqual([
      { rowId: "1", status: "success", error: null },
    ]);
    expect(await jobs()).toEqual([{ task: "automation_run", attempts: 0 }]);
    await addKey("num");
    expect((await refresh())?.held).toBeNull();
    await due();
    await work();
    expect(posted).toEqual(["between", "called-Anna"]);
    expect(await runs(called)).toMatchObject([{ rowId: "2" }]);
    expect(await runs(caller)).toMatchObject([{ rowId: "2" }]);
  });

  it("writes in its history the row it was about, and goes on with it", async () => {
    await people("runs_under_way");
    const tells = await automate([call(name()), call(`after-${name()}`)]);
    meanwhile.set("Anna", rekey);
    refusing.add("Anna");
    await write("1", { [field("name")]: "Anna" });
    await work();
    expect(await runs(tells)).toMatchObject([{ rowId: "2", status: "failed" }]);
    refusing.clear();
    meanwhile.clear();
    expect(await takeUp(tells)).toBe(1);
    expect(posted).toEqual(["Anna", "Anna", "after-Anna"]);
  });

  it("waits on the row it was about", async () => {
    await people("runs_wait");
    const tells = await automate([
      call(name()),
      {
        type: "wait",
        id: "0e3b0c44-98fc-4c14-9af2-4b1d3a6f0a11",
        amount: 1,
        unit: "hours",
      },
      call(`after-${name()}`),
    ] as AutomationAction[]);
    meanwhile.set("Anna", rekey);
    await write("1", { [field("name")]: "Anna" });
    await work();
    const waits = await source.db
      .selectFrom("automationWaits")
      .select("rowId")
      .where("automationId", "=", tells.id)
      .execute();
    expect(waits).toEqual([{ rowId: "2" }]);
  });

  it("does nothing more for a row that went while it ran", async () => {
    await people("runs_went");
    const tells = await automate([call(name()), call(`after-${name()}`)]);
    meanwhile.set("Anna", async () => {
      await client("delete from people where id = 1");
      await rekey();
    });
    refusing.add("Anna");
    await write("1", { [field("name")]: "Anna" });
    await work();
    expect(await runs(tells)).toMatchObject([{ rowId: null }]);
    expect(await failedOnes(tells)).toEqual([]);
  });

  it("says of the row it was about that its process stopped", async () => {
    await people("runs_stopped");
    const called = await automate([call(name())], { type: "called" });
    await write("1", { [field("name")]: "Anna" });
    await pool?.query("delete from graphile_worker._private_jobs");
    await ask(called, "1");
    await rekey();
    await pool?.query(
      `update graphile_worker._private_jobs
          set locked_by = 'gone', locked_at = now() - interval '5 minutes', attempts = max_attempts`,
    );
    await releaseStoppedWorkers(source.db);
    expect(await runs(called)).toEqual([
      { rowId: "2", status: "failed", error: "Process stopped" },
    ]);
  });

  it("goes on with it later, taken up while its table has no key", async () => {
    await people("runs_up_no_key");
    refusing.add("N-Ana-Ana");
    const told = await automate(
      [call(name()), call(`{{response_id}}-${name()}`)],
      {
        type: "called",
      },
    );
    await ask(told, "1");
    await work();
    refusing.clear();
    await dropKey();
    expect((await refresh())?.held).toBe("none");
    await takeUp(told);
    expect(posted).toEqual(["Ana", "N-Ana-Ana"]);
    // Left to the next minute, as one whose table is in the trash.
    expect(await jobs()).toEqual([]);
    await addKey("num");
    expect((await refresh())?.held).toBeNull();
    await later();
    expect(posted).toEqual(["Ana", "N-Ana-Ana", "N-Ana-Ana"]);
    expect(await runs(told)).toEqual([
      { rowId: "2", status: "success", error: null },
    ]);
  });

  describe("in a loop over them", () => {
    const overThem = () =>
      ({
        type: "for_each",
        tableId: source.tableId,
        limit: 10,
        actions: [call(name()), call(`{{response_id}}-${name()}`)],
      }) as AutomationAction;
    /** Ana is done, Bob's second call is refused, and Cleo is still to come. */
    const stopsAtBob = async (test: string) => {
      await people(test);
      refusing.add("N-Bob-Bob");
      const loop = await automate([overThem()], { type: "called" });
      await ask(loop, "1");
      return loop;
    };
    const stopped = ["Ana", "N-Ana-Ana", "Bob", "N-Bob-Bob"];

    it("goes on with the rows it had left, whatever their keys since", async () => {
      const loop = await stopsAtBob("loop_swapped");
      await work();
      expect(posted).toEqual(stopped);
      await rekey();
      refusing.clear();
      expect(await takeUp(loop)).toBe(1);
      expect(posted.slice(stopped.length)).toEqual([
        "N-Bob-Bob",
        "Cleo",
        "N-Cleo-Cleo",
      ]);
    });

    it("leaves out a row whose key another has taken", async () => {
      const loop = await stopsAtBob("loop_taken");
      await work();
      await client("delete from people where id in (2, 3)");
      await createRows(
        source.services(),
        await scope(),
        [
          {
            values: {
              [field("id")]: 2,
              [field("num")]: 1,
              [field("name")]: "Eve",
            },
          },
          {
            values: {
              [field("id")]: 3,
              [field("num")]: 9,
              [field("name")]: "Dan",
            },
          },
        ],
        meta,
      );
      refusing.clear();
      await takeUp(loop);
      expect(posted).toEqual(stopped);
      // Nor once those have followed the table to another key.
      await rekey();
      await takeUp(loop);
      expect(posted).toEqual(stopped);
    });

    it("keeps nothing to go on with once its rows took another key under it", async () => {
      const loop = await stopsAtBob("loop_meanwhile");
      meanwhile.set("N-Bob-Bob", rekey);
      await work();
      expect(await runs(loop)).toMatchObject([{ status: "failed" }]);
      expect(await failedOnes(loop)).toEqual([]);
    });

    it("keeps its rows for later while their table, another's, has no key", async () => {
      await people("loop_elsewhere");
      refusing.add("N-Bob-Bob");
      const { id: tableId } = await insertTable(source.db, source.actor, {
        baseId: source.baseId,
        name: "Desk",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      const loop = await automate([overThem()], { type: "webhook" }, tableId);
      await addJob(source.db, TASKS.automationRun, {
        automationId: loop.id,
        values: {},
      });
      await work();
      refusing.clear();
      await dropKey();
      expect((await refresh())?.held).toBe("none");
      await takeUp(loop);
      expect(posted).toEqual(stopped);
      expect(await failedOnes(loop)).toHaveLength(1);
      await addKey("num");
      expect((await refresh())?.held).toBeNull();
      await takeUp(loop);
      expect(posted.slice(stopped.length)).toEqual([
        "N-Bob-Bob",
        "Cleo",
        "N-Cleo-Cleo",
      ]);
    });

    it("keeps its rows for later while their table has no key", async () => {
      const loop = await stopsAtBob("loop_no_key");
      await work();
      refusing.clear();
      await dropKey();
      expect((await refresh())?.held).toBe("none");
      await takeUp(loop);
      await due();
      await work();
      expect(posted).toEqual(stopped);
      await addKey("num");
      expect((await refresh())?.held).toBeNull();
      await later();
      expect(posted.slice(stopped.length)).toEqual([
        "N-Bob-Bob",
        "Cleo",
        "N-Cleo-Cleo",
      ]);
    });
  });

  it("is told of a row whose key is an empty text", async () => {
    await people("runs_empty", "text");
    await client("update people set id = '' where id = '1'");
    const told = await automate([call(`told-${name()}`)]);
    await write("", { [field("name")]: "Anna" });
    await work();
    expect(posted).toEqual(["told-Anna"]);
    expect(await runs(told)).toEqual([
      { rowId: "", status: "success", error: null },
    ]);
  });
});
