/**
 * An automation that calls another about a row, and one that answers
 * whoever calls its address (ADR 0249), as the queue and the route run
 * them.
 */
import { emptyStore } from "../files/store.test-helpers.js";
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AutomationAction,
  type AutomationTrigger,
  ceilingOf,
  type Permission,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { TaskList } from "graphile-worker";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { type AutomationDeps, callWebhookAutomation } from "../automations.js";
import { withAudit } from "../data/audit-context.js";
import { type Env, readEnv } from "../env.js";
import { createFileStore, DiskStore } from "../files/index.js";
import { runJobs } from "../queue/run-once.test-helpers.js";
import { taskGroups } from "../queue/tasks.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createApp } from "../server.js";
import { applicationPool, createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

/** What an action posts, and what it waits for before it is answered. */
const posts = vi.hoisted(() => ({
  hold: Promise.resolve(),
  status: 200,
}));

vi.mock("../outbound/index.js", async (original) => {
  const real = await original<typeof import("../outbound/index.js")>();
  const resolve = () =>
    Promise.resolve([{ address: "203.0.113.10", family: 4 }]);
  return {
    ...real,
    requestOutbound: () =>
      posts.hold.then(() => ({ status: posts.status, headers: {}, body: "" })),
    assertOutboundTarget: (
      target: string,
      options: Parameters<typeof real.assertOutboundTarget>[1],
    ) => real.assertOutboundTarget(target, { ...options, resolve }),
  };
});

const suffix = randomBytes(6).toString("hex");
const secret = randomBytes(32);
const PASSWORD = "correct horse battery staple";
const NOWHERE = "99999999-9999-4999-8999-999999999999";
const WRITER: Permission[] = ["rows.read", "rows.write", "data.export"];

describe("automations that call and answer", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let pool: pg.Pool;
  let tasks: TaskList;
  let owner: TestBrowser;
  let helper: TestBrowser;
  let ownerId = "";
  let helperId = "";
  let helperRole: { id: string; name: string; permissions: Permission[] };
  let baseId = "";
  let ordersId = "";
  let linesId = "";
  let deps: AutomationDeps;
  let env: ReturnType<typeof readEnv>;

  beforeAll(async () => {
    const created = await createTestDatabase("automation_calls");
    db = created.db;
    close = created.close;
    pool = applicationPool(created.url, 4);
    const { bus } = recordingBus();
    env = readEnv({
      DATABASE_URL: created.url,
      AUTH_ENCRYPTION_KEY: secret.toString("base64"),
      PUBLIC_URL: "https://grid.example.org",
    });
    const groups = taskGroups({
      db,
      bus,
      env,
      files: new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-"))),
      log: () => undefined,
    });
    tasks = Object.assign(
      {},
      ...groups.map((group) => group.tasks),
    ) as TaskList;
    deps = {
      db,
      bus,
      smtp: {
        host: "",
        port: 25,
        from: "",
      } as unknown as AutomationDeps["smtp"],
      files: emptyStore,
      webOrigin: "https://grid.example.org",
      log: () => undefined,
      key: keyRing(secret),
    };
    const hub = {
      closeUser: () => 0,
      closeAllBut: () => 0,
      closeSession: () => 0,
    };
    const browser = browserFactory({
      db: () => db,
      env: {
        AUTH_ENCRYPTION_KEY: keyRing(secret),
        PUBLIC_URL: "https://grid.example.org",
      } as unknown as Env,
      hub,
    });
    const account = (who: string) => ({
      email: `${who}-${suffix}@example.org`,
      displayName: who,
      password: PASSWORD,
    });
    owner = browser();
    await owner.signUpFirst(account("owner"));
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Shop" })).id;
    const table = async (name: string) =>
      (
        await owner.call().catalog.createTable({
          baseId,
          name,
          columns: [
            { name: "title", label: "Title", fieldType: "text" },
            { name: "state", label: "State", fieldType: "text" },
            { name: "margin", label: "Margin", fieldType: "text" },
          ],
        })
      ).id;
    ordersId = await table("Orders");
    linesId = await table("Lines");
    // One who manages the orders' automations, and those of no other table.
    helper = browser();
    helperId = await signUpProved(helper, db, account("helper"));
    await owner.call().admin.stepUp({ password: PASSWORD });
    const role = {
      name: "Planner",
      permissions: [...WRITER, "automations.manage" as const],
    };
    const { id } = await owner.call().admin.roles.create(role);
    helperRole = { ...role, id };
    ownerId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", account("owner").email)
        .executeTakeFirstOrThrow()
    ).id;
    await withAudit(
      db,
      { userId: ownerId, tableId: ordersId, source: "web" },
      (tx) =>
        tx
          .insertInto("attributions")
          .values({
            userId: helperId,
            madeRoleId: id,
            scope: "table",
            scopeId: ordersId,
            givenBy: ownerId,
          })
          .execute(),
    );
  }, 180_000);

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  const work = () => runJobs(pool, tasks);
  const waiting = async () =>
    Number(
      (
        await pool.query<{ count: string }>(
          "select count(*) from graphile_worker.jobs where task_identifier = 'automation_run'",
        )
      ).rows[0]?.count,
    );
  const save = (
    name: string,
    trigger: AutomationTrigger,
    actions: AutomationAction[],
    more: { tableId?: string; who?: TestBrowser; enabled?: boolean } = {},
  ) =>
    (more.who ?? owner).call().automations.create({
      tableId: more.tableId ?? ordersId,
      name,
      enabled: more.enabled ?? true,
      trigger,
      actions,
    });
  const call = (automationId: string): AutomationAction => ({
    type: "call_automation",
    automationId,
  });
  const writes = (values: Record<string, string>): AutomationAction => ({
    type: "update_record",
    values,
  });
  const runsOf = async (automationId: string) =>
    (await owner.call().automations.runs({ automationId })).runs;
  const rowsOf = async (tableId: string) =>
    (await owner.call().rows.read({ tableId, limit: 100 })).rows;
  const add = async (tableId: string, title: string) =>
    (await owner.call().rows.insert({ tableId, values: { title } })).id;
  const off = (automationId: string) =>
    owner.call().automations.setEnabled({ automationId, enabled: false });
  const listed = async (automationId: string, tableId = ordersId) =>
    (await owner.call().automations.list({ tableId })).automations.find(
      (item) => item.id === automationId,
    );
  /** What the helper may do of the orders' margin. */
  const narrow = (access: "hide" | "read") =>
    owner.call().catalog.setTableAcl({
      tableId: ordersId,
      userId: helperId,
      rowFilter: null,
      columns: [
        { column: "title", access: "write" },
        { column: "state", access: "write" },
        { column: "margin", access },
      ],
    });
  const tokenOf = (saved: { webhookUrl?: string }) =>
    saved.webhookUrl?.split("/").at(-1) ?? "";

  describe("a call", () => {
    it("has the other run about the row, in its own turn, and says so in its runs", async () => {
      const mark = await save("Mark", { type: "called" }, [
        writes({ state: "seen {{title}}" }),
      ]);
      const starts = await save("On a new order", { type: "row_created" }, [
        call(mark.id),
      ]);
      const rowId = await add(ordersId, "First");
      await work();
      expect((await rowsOf(ordersId))[0]?.state).toBe("seen First");
      expect(await runsOf(starts.id)).toMatchObject([
        {
          status: "success",
          steps: [{ type: "1.call_automation", ok: true }],
        },
      ]);
      expect(await runsOf(mark.id)).toMatchObject([
        {
          status: "success",
          trigger: "called",
          row: { id: rowId },
          triggeredBy: "owner",
        },
      ]);
      expect(await listed(mark.id)).toMatchObject({ calledBy: 1 });
      expect(await listed(starts.id)).toMatchObject({
        calledBy: 0,
        callsStopped: false,
      });
      await off(starts.id);
    });

    it("is made about each row of a loop, on that loop's table", async () => {
      const pack = await save(
        "Pack",
        { type: "called" },
        [writes({ state: "packed" })],
        { tableId: linesId },
      );
      await add(linesId, "One");
      await add(linesId, "Two");
      const loop = (automationId: string): AutomationAction => ({
        type: "for_each",
        tableId: linesId,
        limit: 10,
        actions: [call(automationId) as never],
      });
      const hook = await save("Pack all", { type: "webhook" }, [loop(pack.id)]);
      expect(
        (
          await callWebhookAutomation(db, tokenOf(hook), {}, () =>
            Promise.resolve(deps),
          )
        ).kind,
      ).toBe("queued");
      await work();
      expect((await rowsOf(linesId)).map((row) => row.state)).toEqual([
        "packed",
        "packed",
      ]);
      expect(await listed(pack.id, linesId)).toMatchObject({ calledBy: 1 });
      // The other table's own rows are not what it is called about.
      expect(
        await errorCode(
          save("Wrong rows", { type: "row_created" }, [call(pack.id)]),
        ),
      ).toBe("automation_not_callable");
    });

    it("is refused to one that is gone, or not started so", async () => {
      const created = { type: "row_created" as const };
      const other = await save("Not called", created, [writes({ state: "x" })]);
      for (const id of [NOWHERE, other.id]) {
        expect(await errorCode(save("Calls", created, [call(id)]))).toBe(
          "automation_not_callable",
        );
      }
      await off(other.id);
    });

    it("is refused to who does not manage it, or is kept from a field it names", async () => {
      const lines = await save(
        "Lines only",
        { type: "called" },
        [writes({ state: "x" })],
        { tableId: linesId },
      );
      const about = (automationId: string): AutomationAction => ({
        type: "for_each",
        tableId: linesId,
        limit: 10,
        actions: [call(automationId) as never],
      });
      const theirs = { who: helper };
      expect(
        await errorCode(
          save("Reach", { type: "webhook" }, [about(lines.id)], theirs),
        ),
      ).toBe("access_denied");
      const margins = await save("Margins", { type: "called" }, [
        writes({ margin: "low" }),
      ]);
      const created = { type: "row_created" as const };
      await narrow("hide");
      expect(
        await errorCode(save("Blind", created, [call(margins.id)], theirs)),
      ).toBe("automation_not_callable");
      await narrow("read");
      const starts = await save("Theirs", created, [call(margins.id)], theirs);

      // It runs as its own author, who writes what the caller only reads.
      const rowId = await add(ordersId, "Second");
      await work();
      const marginOf = async (id: string) =>
        (await rowsOf(ordersId)).find((row) => row.id === id)?.margin;
      expect(await marginOf(rowId)).toBe("low");

      // Who manages its automations no more calls none.
      await owner
        .call()
        .admin.roles.update({ ...helperRole, permissions: WRITER });
      const later = await add(ordersId, "Third");
      await work();
      expect(await marginOf(later)).toBeNull();
      expect((await runsOf(starts.id))[0]).toMatchObject({
        status: "failed",
        error: "Access denied",
      });
      await owner.call().admin.roles.update(helperRole);
      await off(starts.id);
    });

    it("fails, and says why, once the other is switched off or deleted", async () => {
      const last = await save("Last", { type: "called" }, [
        writes({ state: "last" }),
      ]);
      const actions = [call(last.id)];
      const starts = await save("Then last", { type: "row_created" }, actions);
      const draft = {
        tableId: ordersId,
        name: "Then last",
        trigger: { type: "row_created" as const },
        actions,
      };
      // A trial names it, and calls nothing.
      const trial = await owner.call().automations.try(draft);
      expect(trial.status).toBe("success");
      expect(trial.steps).toMatchObject([
        { type: "1.call_automation", would: { automation: "Last" } },
      ]);
      expect(await waiting()).toBe(0);

      await off(last.id);
      expect(await listed(starts.id)).toMatchObject({ callsStopped: true });
      expect((await owner.call().automations.try(draft)).status).toBe("failed");
      await add(ordersId, "Fourth");
      await work();
      expect((await runsOf(starts.id))[0]).toMatchObject({
        status: "failed",
        error: "The automation it calls is switched off",
      });
      await owner.call().automations.delete({ automationId: last.id });
      await add(ordersId, "Fifth");
      await work();
      expect((await runsOf(starts.id))[0]).toMatchObject({
        status: "failed",
        error: "The automation it calls cannot be called",
      });
      await off(starts.id);
    });

    it("stops two that call each other", async () => {
      const ping = await save("Ping", { type: "called" }, [
        writes({ state: "ping" }),
      ]);
      const pong = await save("Pong", { type: "called" }, [call(ping.id)]);
      await owner.call().automations.update({
        automationId: ping.id,
        name: "Ping",
        trigger: { type: "called" },
        actions: [call(pong.id)],
      });
      const starts = await save("Serve", { type: "row_created" }, [
        call(ping.id),
      ]);
      await add(ordersId, "Sixth");
      await work();
      const [pings, pongs] = [await runsOf(ping.id), await runsOf(pong.id)];
      expect(pings.map((run) => [run.status, run.error])).toEqual([
        ["skipped", "Loop limit"],
        ["success", null],
      ]);
      expect(pongs.map((run) => run.status)).toEqual(["success"]);
      await off(starts.id);
    });
  });

  describe("an answer", () => {
    const answer = (body: string, status = 200): AutomationAction => ({
      type: "answer",
      status,
      body,
    });
    const post: AutomationAction = {
      type: "call_webhook",
      url: "https://hooks.example.org/in",
    };
    const ask = (
      token: string,
      body: unknown = {},
      more: Partial<AutomationDeps> = {},
    ) =>
      callWebhookAutomation(db, token, body, () =>
        Promise.resolve({ ...deps, ...more }),
      );

    it("is given to the caller, its body filled as JSON, by a run made at once", async () => {
      const saved = await save("Price", { type: "webhook" }, [
        {
          type: "create_record",
          tableId: linesId,
          values: { title: "{{body_name}}" },
        },
        answer('{"for":"{{body_name}}","count":{{body_count}}}', 201),
      ]);
      const said = await ask(tokenOf(saved), { name: 'Ana "A"', count: 3 });
      expect(said).toEqual({
        kind: "answered",
        status: 201,
        body: '{"for":"Ana \\"A\\"","count":3}',
        json: true,
      });
      expect(await waiting()).toBe(0);
      expect((await rowsOf(linesId)).map((row) => row.title)).toContain(
        'Ana "A"',
      );
      expect(await runsOf(saved.id)).toMatchObject([
        {
          status: "success",
          trigger: "webhook",
          steps: [
            { type: "1.create_record", ok: true },
            { type: "2.answer:201", ok: true },
          ],
        },
      ]);
      // By hand nobody waits for it, and a trial says what it would be.
      expect(
        await owner.call().automations.runNow({ automationId: saved.id }),
      ).toMatchObject({ status: "success" });
      const trial = await owner.call().automations.try({
        tableId: ordersId,
        name: "Price",
        trigger: { type: "webhook" },
        actions: [answer("Hello")],
      });
      expect(trial.steps).toMatchObject([
        { type: "1.answer:200", would: { text: "Hello" } },
      ]);
      await off(saved.id);
      expect((await ask(tokenOf(saved))).kind).toBe("unknown");
    });

    it("tells a caller that a run failed, and not why", async () => {
      const saved = await save("Broken", { type: "webhook" }, [
        post,
        answer("Done"),
      ]);
      posts.status = 500;
      expect(await ask(tokenOf(saved))).toEqual({ kind: "failed" });
      posts.status = 200;
      const [run] = await runsOf(saved.id);
      expect(run).toMatchObject({ status: "failed" });
      expect(run?.steps).toHaveLength(1);
      expect(await ask(tokenOf(saved))).toMatchObject({ body: "Done" });
    });

    it("lets a caller go when it takes too long, and ends the run all the same", async () => {
      const saved = await save("Slow", { type: "webhook" }, [
        post,
        answer("Done"),
      ]);
      let release: () => void = () => undefined;
      posts.hold = new Promise((resolve) => {
        release = resolve;
      });
      expect(await ask(tokenOf(saved), {}, { answerMs: 50 })).toEqual({
        kind: "late",
      });
      expect(await runsOf(saved.id)).toEqual([]);
      release();
      await expect
        .poll(async () => (await runsOf(saved.id))[0]?.error)
        .toBe("The caller no longer waited for the answer");
    });

    it("refuses calls past the limit of a minute, and says when to ask again", async () => {
      const saved = await save("Often", { type: "webhook" }, [answer("Done")]);
      const at = new Date("2030-01-01T10:00:18Z");
      const clock = () => at;
      const minute = new Date("2030-01-01T10:00:00Z").toISOString();
      // The last place of the minute.
      await pool.query(
        `insert into automation_run_pace
           (automation_id, started_minute, started, reserved_minute, reserved)
         values ($1, $2, $3, $2, 0)`,
        [saved.id, minute, ceilingOf("automation.runs_per_minute") - 1],
      );
      expect((await ask(tokenOf(saved), {}, { clock })).kind).toBe("answered");
      expect(await ask(tokenOf(saved), {}, { clock })).toEqual({
        kind: "busy",
        retryAfter: 42,
      });
      expect(await runsOf(saved.id)).toHaveLength(1);
    });

    it("runs so many at once, and keeps a place for the others", async () => {
      const actions = [post, answer("Done")];
      const slow = await save("Hurried", { type: "webhook" }, actions);
      const other = await save("Other", { type: "webhook" }, [answer("Here")]);
      let release: () => void = () => undefined;
      posts.hold = new Promise((resolve) => {
        release = resolve;
      });
      const asked = Array.from(
        { length: ceilingOf("automation.answers_at_once") + 1 },
        () => ask(tokenOf(slow)),
      );
      expect(await Promise.race(asked)).toEqual({
        kind: "busy",
        retryAfter: 5,
      });
      expect(await ask(tokenOf(other))).toMatchObject({ body: "Here" });
      release();
      const kinds = (await Promise.all(asked)).map(({ kind }) => kind);
      expect(kinds.filter((kind) => kind === "answered")).toHaveLength(5);
      expect(await ask(tokenOf(slow))).toMatchObject({ body: "Done" });
    });

    it("is what the address says over HTTP, and nothing else is", async () => {
      const saved = await save("Over HTTP", { type: "webhook" }, [
        answer('{"hello":"{{body_name}}"}'),
      ]);
      const app = await createApp({
        env,
        db,
        bus: deps.bus,
        files: createFileStore(env),
        webRoot: "/nowhere",
      });
      try {
        const url = new URL(saved.webhookUrl ?? "").pathname;
        const said = await app.inject({
          method: "POST",
          url,
          payload: { name: "Ana" },
        });
        expect(said.statusCode).toBe(200);
        expect(said.json()).toEqual({ hello: "Ana" });
        expect(said.headers["x-content-type-options"]).toBe("nosniff");
        await off(saved.id);
        const after = await app.inject({ method: "POST", url, payload: {} });
        expect([after.statusCode, after.body]).toEqual([404, ""]);
      } finally {
        await app.close();
      }
    });
  });
});
