/**
 * A run that failed goes on from the action that failed (ADR 0286): what was
 * done before it is not done again, and what it had been given is still there.
 */
import { randomUUID } from "node:crypto";
import {
  type AutomationAction,
  type AutomationStep,
  type AutomationTrigger,
  ceilingOf,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { runOnce, type TaskList } from "graphile-worker";
import type pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  type AutomationDeps,
  callWebhookAutomation,
  purgeRuns,
} from "../automations.js";
import { queueBench } from "../queue/queue-bench.test-helpers.js";
import { releaseStoppedWorkers } from "../queue/release.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  joinBase,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

/** The calls made, and the addresses that refuse them. */
const calls = vi.hoisted((): string[] => []);
const refusing = vi.hoisted(() => new Set<string>());
/** What the calls wait for before they are answered, when a test holds them. */
const held = vi.hoisted((): { until: Promise<void>; letGo: () => void } => ({
  until: Promise.resolve(),
  letGo: () => undefined,
}));

/** Each address answers its own number; one that refuses says it is wrong. */
vi.mock("../outbound/index.js", async (original) => ({
  ...(await original<typeof import("../outbound/index.js")>()),
  assertOutboundTarget: (address: string) => Promise.resolve(new URL(address)),
  requestOutbound: async ({ url }: { url: string }) => {
    calls.push(url);
    const id = new URL(url).pathname.slice(1);
    await held.until;
    return {
      status: refusing.has(id) ? 422 : 200,
      headers: {},
      body: JSON.stringify({ id: `N-${id}` }),
    };
  },
}));

const PASSWORD = "correct horse battery staple";

describe("a run that failed", () => {
  const { env, browser, account, start } = adminBench(
    "automation_take_up",
    PASSWORD,
  );
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let pool: pg.Pool;
  let tasks: TaskList;
  let work: () => Promise<void>;
  let owner: TestBrowser;
  let baseId = "";
  let serial = 0;

  beforeAll(async () => {
    const bench = await start();
    ({ db, close, admin: owner } = bench);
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
      "select graphile_worker.add_job('automation_schedules', '{}')",
    );
    await work();
  };
  const newTable = async () => {
    serial += 1;
    return (
      await owner.call().catalog.createTable({
        baseId,
        name: `Orders ${String(serial)}`,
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
  const CREATED = { type: "row_created" } as const;
  const save = async (
    tableId: string,
    actions: AutomationAction[],
    trigger: AutomationTrigger = CREATED,
  ) =>
    owner.call().automations.create({
      tableId,
      name: "Order it",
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
  const history = (automationId: string) =>
    owner.call().automations.runs({ automationId });
  const lastRun = async (automationId: string) =>
    (await history(automationId)).runs[0];

  beforeEach(() => {
    calls.length = 0;
    refusing.clear();
  });
  // A test that fails while it holds the calls leaves none waiting.
  afterEach(() => {
    held.until = Promise.resolve();
    held.letGo();
  });
  const call = (
    path: string,
  ): Extract<AutomationStep, { type: "call_webhook" }> => ({
    type: "call_webhook",
    url: `https://api.example.org/${path}`,
    method: "POST",
  });
  const made = () => calls.map((url) => new URL(url).pathname.slice(1));
  const takeUp = async (automationId: string, runId?: string) =>
    (
      await owner
        .call()
        .automations.takeUp({ automationId, ...(runId ? { runId } : {}) })
    ).takenUp;
  const stepsOf = async (automationId: string) =>
    (await lastRun(automationId))?.steps?.map(({ type, ok }) =>
      ok ? type : `${type} failed`,
    );

  it("goes on from the action that failed, and does nothing before it again", async () => {
    const tableId = await newTable();
    refusing.add("second");
    const { id } = await save(tableId, [
      call("first"),
      call("second"),
      writes({ note: "{{response_id}}" }),
    ]);
    const rowId = await add(tableId, "Order");
    await work();
    expect(made()).toEqual(["first", "second"]);
    const failed = await history(id);
    expect(failed.left).toBe(1);
    expect(failed.runs[0]).toMatchObject({ status: "failed", goesOnAt: "2" });

    refusing.clear();
    expect(await takeUp(id, failed.runs[0]?.id)).toBe(1);
    // It waits for its turn, and is not taken twice.
    expect(await lastRun(id)).toMatchObject({ status: "waiting", error: null });
    expect(await takeUp(id)).toBe(0);
    await work();
    expect(made()).toEqual(["first", "second", "second"]);
    expect((await rowOf(tableId, rowId))?.note).toBe("N-second");
    const after = await history(id);
    expect(after.runs).toHaveLength(1);
    expect(after).toMatchObject({ left: 0, waiting: 0 });
    expect(after.runs[0]).toMatchObject({ status: "success", goesOnAt: null });
    expect(await stepsOf(id)).toEqual([
      "1.call_webhook",
      "2.call_webhook failed",
      "2.taken_up",
      "2.call_webhook",
      "3.update_record",
    ]);
  });

  it("still has what a call before it was answered, not the refusal, and keeps it sealed", async () => {
    const tableId = await newTable();
    refusing.add("ship-N-order");
    const { id } = await save(tableId, [
      call("order"),
      call("ship-{{response_id}}"),
      writes({ note: "{{response_id}}" }),
    ]);
    const rowId = await add(tableId, "Order");
    await work();
    const { rows } = await pool.query<{ kept: string }>(
      "select encode(context_ciphertext, 'escape') as kept from automation_rests where automation_id = $1",
      [id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kept).not.toContain("N-");
    refusing.clear();
    await takeUp(id);
    await work();
    // The refusal was read as an answer too: it is not what the call is made with.
    expect(made()).toEqual(["order", "ship-N-order", "ship-N-order"]);
    expect((await rowOf(tableId, rowId))?.note).toBe("N-ship-N-order");
  });

  it("goes on past the action that failed, once that one is set aside", async () => {
    const tableId = await newTable();
    refusing.add("closed");
    const actions = [call("first"), call("closed"), writes({ note: "told" })];
    const { id } = await save(tableId, actions);
    const rowId = await add(tableId, "Order");
    await work();
    const keep = (kept: AutomationAction[]) =>
      owner.call().automations.update({
        automationId: id,
        name: "Order it",
        enabled: true,
        trigger: CREATED,
        actions: kept,
      });
    const [first, closed, told] = actions;
    if (!first || !closed || !told) throw new Error("no action");
    // What it had done is not to be set aside after the fact.
    await keep([{ ...first, aside: true }, closed, told]);
    expect(await takeUp(id)).toBe(0);
    await keep([first, { ...closed, aside: true }, told]);
    expect(await takeUp(id)).toBe(1);
    await work();
    expect(made()).toEqual(["first", "closed"]);
    expect((await rowOf(tableId, rowId))?.note).toBe("told");
    expect(await stepsOf(id)).toEqual([
      "1.call_webhook",
      "2.call_webhook failed",
      "2.taken_up",
      "3.update_record",
    ]);
  });

  it("may fail again, and go on again", async () => {
    const tableId = await newTable();
    refusing.add("down");
    const { id } = await save(tableId, [call("up"), call("down")]);
    await add(tableId, "Order");
    await work();
    expect(await takeUp(id)).toBe(1);
    await work();
    expect(await lastRun(id)).toMatchObject({
      status: "failed",
      goesOnAt: "2",
    });
    refusing.clear();
    expect(await takeUp(id)).toBe(1);
    await work();
    expect(made()).toEqual(["up", "down", "down", "down"]);
    expect((await lastRun(id))?.status).toBe("success");
  });

  it("takes up a branch on the side it had taken, whatever the row says since", async () => {
    const tableId = await newTable();
    refusing.add("b");
    const { id } = await save(tableId, [
      {
        type: "branch",
        when: {
          conjunction: "and",
          conditions: [{ column: "state", op: "is_empty" }],
        },
        then: [
          { type: "update_record", values: { state: "begun" } },
          call("b"),
          call("c"),
        ],
        otherwise: [call("otherwise")],
      },
      call("last"),
    ]);
    await add(tableId, "Order");
    await work();
    expect((await lastRun(id))?.goesOnAt).toBe("1.2");
    refusing.clear();
    await takeUp(id);
    await work();
    expect(made()).toEqual(["b", "b", "c", "last"]);
    expect(await stepsOf(id)).toEqual([
      "1.branch:then",
      "1.1.update_record",
      "1.2.call_webhook failed",
      "1.2.taken_up",
      "1.2.call_webhook",
      "1.3.call_webhook",
      "2.call_webhook",
    ]);
  });

  const each = (
    tableId: string,
    actions: AutomationStep[],
    goOn?: true,
  ): AutomationAction => ({
    type: "for_each",
    tableId,
    limit: 100,
    actions,
    ...(goOn ? { goOn } : {}),
    filter: {
      conjunction: "and",
      conditions: [{ column: "state", op: "is_empty" }],
    },
  });

  it("takes up a loop at the row that failed, then those after it that its filter still keeps", async () => {
    const tableId = await newTable();
    const others = await newTable();
    const rows: string[] = [];
    for (const title of ["one", "two", "three", "four"]) {
      rows.push(await add(others, title));
    }
    refusing.add("two");
    const { id } = await save(tableId, [
      each(others, [
        call("say-{{title}}"),
        { type: "update_record", values: { state: "{{response_id}}" } },
        call("{{title}}"),
      ]),
    ]);
    await add(tableId, "Order");
    await work();
    expect(made()).toEqual(["say-one", "one", "say-two", "two"]);
    expect((await lastRun(id))?.goesOnAt).toBe("1.3");
    // Somebody has seen to the third since.
    await edit(others, rows[2] ?? "", { state: "done" });
    calls.length = 0;
    await takeUp(id);
    await work();
    expect(made()).toEqual(["two"]);
    refusing.clear();
    calls.length = 0;
    await takeUp(id);
    await work();
    expect(made()).toEqual(["two", "say-four", "four"]);
    const [run] = (await history(id)).runs;
    expect(run?.status).toBe("success");
    expect((await stepsOf(id))?.slice(7)).toEqual([
      "1.3.taken_up",
      "1.left_out:1",
      "1[2].3.call_webhook failed",
      "1.3.taken_up",
      "1[2].3.call_webhook",
      "1[4].1.call_webhook",
      "1[4].2.update_record",
      "1[4].3.call_webhook",
    ]);
  });

  it("takes up each row of a loop where it failed, when none could be done", async () => {
    const tableId = await newTable();
    const others = await newTable();
    await add(others, "one");
    await add(others, "two");
    refusing.add("one").add("say-two");
    const { id } = await save(tableId, [
      each(others, [call("say-{{title}}"), call("{{title}}")], true),
      call("last"),
    ]);
    await add(tableId, "Order");
    await work();
    expect(made()).toEqual(["say-one", "one", "say-two"]);
    refusing.clear();
    calls.length = 0;
    await takeUp(id);
    await work();
    expect(made()).toEqual(["one", "say-two", "two", "last"]);
    const run = await lastRun(id);
    expect(run?.status).toBe("success");
    // Two steps had failed, and both are done again.
    expect(run?.steps?.find(({ type }) => type.endsWith("taken_up"))).toEqual(
      expect.objectContaining({ again: 2 }),
    );
  });

  it("says of a loop's row begun and gone since that the rest of it is not done", async () => {
    const tableId = await newTable();
    const others = await newTable();
    const [one] = [await add(others, "one"), await add(others, "two")];
    refusing.add("one");
    const { id } = await save(tableId, [
      each(others, [call("say-{{title}}"), call("{{title}}")]),
    ]);
    await add(tableId, "Order");
    await work();
    await owner.call().rows.deleteMany({ tableId: others, rowIds: [one] });
    refusing.clear();
    calls.length = 0;
    await takeUp(id);
    await work();
    expect(made()).toEqual(["say-two", "two"]);
    const run = await lastRun(id);
    expect(run?.status).toBe("success");
    expect(run?.steps?.slice(4, 6)).toEqual([
      { type: "1[1].2.call_webhook", ok: false, error: "No row" },
      expect.objectContaining({ type: "1[2].1.call_webhook", ok: true }),
    ]);
  });

  it("passes over the rows left that fail, where the loop goes on and the others were done", async () => {
    const tableId = await newTable();
    const others = await newTable();
    for (const title of ["one", "two"]) await add(others, title);
    refusing.add("two");
    const { id } = await save(tableId, [each(others, [call("{{title}}")])]);
    await add(tableId, "Order");
    await work();
    // Told since to go on: it is not the whole loop that fails.
    await owner.call().automations.update({
      automationId: id,
      name: "Order it",
      enabled: true,
      trigger: CREATED,
      actions: [each(others, [call("{{title}}")], true), call("last")],
    });
    await takeUp(id);
    await work();
    expect(made()).toEqual(["one", "two", "two", "last"]);
    expect((await lastRun(id))?.status).toBe("success");
  });

  it("still fails whole when none of the rows left can be done, those gone aside", async () => {
    const tableId = await newTable();
    const others = await newTable();
    const [one] = [await add(others, "one"), await add(others, "two")];
    refusing.add("one").add("two");
    const { id } = await save(tableId, [
      each(others, [call("{{title}}")], true),
      call("last"),
    ]);
    await add(tableId, "Order");
    await work();
    await owner.call().rows.deleteMany({ tableId: others, rowIds: [one] });
    for (let again = 0; again < 2; again += 1) {
      expect(await takeUp(id)).toBe(1);
      await work();
      expect(await lastRun(id)).toMatchObject({
        status: "failed",
        goesOnAt: "1.1",
      });
    }
    refusing.clear();
    await takeUp(id);
    await work();
    expect(made()).toEqual(["one", "two", "two", "two", "two", "last"]);
  });

  it("goes on with the row whose turn had come, and says how many others its filter lets go", async () => {
    const tableId = await newTable();
    const others = await newTable();
    const rows: string[] = [];
    for (const title of ["one", "two", "three"]) {
      rows.push(await add(others, title));
    }
    refusing.add("one");
    const { id } = await save(tableId, [each(others, [call("{{title}}")])]);
    await add(tableId, "Order");
    await work();
    // As the day after, for a loop over the rows due the day before.
    for (const row of rows) await edit(others, row, { state: "past" });
    refusing.clear();
    calls.length = 0;
    await takeUp(id);
    await work();
    expect(made()).toEqual(["one"]);
    expect((await stepsOf(id))?.slice(2)).toEqual([
      "1.1.taken_up",
      "1.left_out:2",
      "1[1].1.call_webhook",
    ]);
  });

  it("goes on with every row a loop had failed, when it was stopped before any was done", async () => {
    const tableId = await newTable();
    const others = await newTable();
    for (const title of ["one", "two", "three"]) await add(others, title);
    for (const title of ["one", "two", "three"]) refusing.add(title);
    const { id } = await save(tableId, [
      each(others, [call("{{title}}")], true),
      call("last"),
    ]);
    await add(tableId, "Order");
    // Each refusal takes long: the second is one too many.
    const now = performance.now.bind(performance);
    const slow = vi
      .spyOn(performance, "now")
      .mockImplementation(
        () => now() + calls.length * (ceilingOf("automation.passed_ms") * 0.6),
      );
    try {
      await work();
    } finally {
      slow.mockRestore();
    }
    expect(made()).toEqual(["one", "two"]);
    expect((await lastRun(id))?.goesOnAt).toBe("1.1");
    // Refused at once this time, none is done, and it is said so.
    await takeUp(id);
    await work();
    expect(made()).toEqual(["one", "two", "one", "two", "three"]);
    expect(await lastRun(id)).toMatchObject({
      status: "failed",
      goesOnAt: "1.1",
    });
    refusing.clear();
    calls.length = 0;
    await takeUp(id);
    await work();
    expect(made()).toEqual(["one", "two", "three", "last"]);
    expect((await lastRun(id))?.status).toBe("success");
  });

  it("leaves passed over what a loop had, once a row was done, when it is stopped before its end", async () => {
    const tableId = await newTable();
    const others = await newTable();
    for (const title of ["one", "two", "three", "four"]) {
      await add(others, title);
    }
    refusing.add("one").add("three");
    const { id } = await save(tableId, [
      each(others, [call("{{title}}")], true),
      call("last"),
    ]);
    await add(tableId, "Order");
    // Both refusals take long, together too long.
    const now = performance.now.bind(performance);
    const refused = () => made().filter((path) => refusing.has(path)).length;
    const slow = vi
      .spyOn(performance, "now")
      .mockImplementation(
        () => now() + refused() * (ceilingOf("automation.passed_ms") * 0.6),
      );
    try {
      await work();
    } finally {
      slow.mockRestore();
    }
    expect(made()).toEqual(["one", "two", "three"]);
    refusing.clear();
    calls.length = 0;
    await takeUp(id);
    await work();
    expect(made()).toEqual(["three", "four", "last"]);
  });

  it("gives back to a loop's row what its own steps had been answered", async () => {
    const tableId = await newTable();
    const others = await newTable();
    const row = await add(others, "one");
    refusing.add("told-N-price");
    const { id } = await save(tableId, [
      each(others, [
        call("price"),
        { type: "update_record", values: { note: "{{response_id}}" } },
        {
          ...call("price"),
          url: "https://api.example.org/told-{{response_id}}",
        },
      ]),
    ]);
    await add(tableId, "Order");
    await work();
    expect(made()).toEqual(["price", "told-N-price"]);
    expect((await rowOf(others, row))?.note).toBe("N-price");
    refusing.clear();
    await takeUp(id);
    await work();
    // The address is written with the answer of a call that is not made again.
    expect(made()).toEqual(["price", "told-N-price", "told-N-price"]);
  });

  it("keeps the body of the call that started it", async () => {
    const tableId = await newTable();
    refusing.add("in");
    const { id, webhookUrl } = await save(
      tableId,
      [
        call("in"),
        {
          type: "create_record",
          tableId,
          values: { title: "{{body_name}}" },
        },
      ],
      { type: "webhook" },
    );
    const token = webhookUrl?.split("/").at(-1) ?? "";
    // Two calls, each about something of its own.
    for (const name of ["Ada", "Bo"]) {
      await callWebhookAutomation(db, token, { name }, () =>
        Promise.reject(new Error("runs in the queue")),
      );
      await work();
    }
    expect(await history(id)).toMatchObject({
      left: 2,
      runs: [{ goesOnAt: "1" }, { goesOnAt: "1" }],
    });
    refusing.clear();
    await takeUp(id);
    await work();
    const { rows } = await owner.call().rows.read({ tableId, limit: 10 });
    expect(rows.map((row) => row.title).sort()).toEqual(["Ada", "Bo"]);
  });

  it("goes on no more once what it had done has changed, nor switched off", async () => {
    const tableId = await newTable();
    refusing.add("b");
    const actions = [call("a"), call("b")];
    const { id } = await save(tableId, actions);
    await add(tableId, "Order");
    await work();
    const change = (changed: AutomationAction[], enabled = true) =>
      owner.call().automations.update({
        automationId: id,
        name: "Order it",
        enabled,
        trigger: CREATED,
        actions: changed,
      });
    await change([call("z"), call("b")]);
    expect(await history(id)).toMatchObject({ left: 0 });
    expect((await lastRun(id))?.goesOnAt).toBeNull();
    expect(await takeUp(id)).toBe(0);
    await change(actions, false);
    expect(await takeUp(id)).toBe(0);
    // Put back as it was, it may go on: with what follows corrected.
    await change([call("a"), call("fixed")]);
    expect((await lastRun(id))?.goesOnAt).toBe("2");
    expect(await takeUp(id)).toBe(1);
    // Changed again before its turn: it stops, and is still there to go on.
    await change([call("z"), call("fixed")]);
    await work();
    expect(await lastRun(id)).toMatchObject({
      status: "failed",
      error: "Actions changed",
      goesOnAt: null,
    });
    await change([call("a"), call("fixed")]);
    expect(await takeUp(id)).toBe(1);
    await work();
    expect(made()).toEqual(["a", "b", "fixed"]);
  });

  it("is not offered for what succeeded, was tried, or whose row has gone", async () => {
    const tableId = await newTable();
    refusing.add("b");
    const { id } = await save(tableId, [call("b")]);
    const rowId = await add(tableId, "Order");
    await work();
    expect((await history(id)).left).toBe(1);
    await owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    expect((await history(id)).left).toBe(0);
    expect(await takeUp(id)).toBe(0);
  });

  it("is for whoever may read its row, and one started by hand for whoever started it", async () => {
    const tableId = await newTable();
    refusing.add("b");
    const { id } = await save(tableId, [call("b")]);
    const rowId = await add(tableId, "Order");
    await work();
    const helper = browser();
    const helperId = await signUpProved(helper, db, account("helper"));
    await enrollTotp(helper);
    await joinBase(db, { baseId, userId: helperId, role: "owner" });
    const theirs = async () =>
      (await helper.call().automations.runs({ automationId: id })).left;
    expect(await theirs()).toBe(1);
    await owner.call().automations.runNow({ automationId: id, rowId });
    // The last on a row does what is left there, and the owner's own is not
    // theirs to have go on as the owner.
    const { left, leftOut, runs } = await history(id);
    expect([left, leftOut]).toEqual([1, 1]);
    expect(await theirs()).toBe(0);
    // One is asked for: the other stays as it is.
    expect(await takeUp(id, runs[0]?.id)).toBe(1);
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 1 });
    await work();
  });

  it("does in its starter's name what they saw as they asked it to go on", async () => {
    const tableId = await newTable();
    const UPDATED = { type: "row_updated" } as const;
    const { id } = await save(
      tableId,
      [call("b"), writes({ note: "x" })],
      UPDATED,
    );
    const rowId = await add(tableId, "Order");
    refusing.add("b");
    await owner.call().automations.runNow({ automationId: id, rowId });
    const colleague = browser();
    const colleagueId = await signUpProved(colleague, db, account("fellow"));
    await enrollTotp(colleague);
    await joinBase(db, { baseId, userId: colleagueId, role: "owner" });
    const changes = (note: string) =>
      colleague.call().automations.update({
        automationId: id,
        name: "Order it",
        enabled: true,
        trigger: UPDATED,
        actions: [call("b"), writes({ note })],
      });
    // Changed before it is asked for, it is done as they find it.
    await changes("seen");
    expect(await takeUp(id)).toBe(1);
    await work();
    expect((await lastRun(id))?.error).toBe("HTTP 422");
    refusing.clear();
    // Changed after, before its turn: not theirs to do.
    expect(await takeUp(id)).toBe(1);
    await changes("slipped in");
    await work();
    expect(await lastRun(id)).toMatchObject({
      status: "failed",
      error: "Automation changed",
      goesOnAt: "1",
    });
    expect((await rowOf(tableId, rowId))?.note ?? null).toBeNull();
    // Asked again, it is done as they find it now.
    expect(await takeUp(id)).toBe(1);
    await work();
    expect((await lastRun(id))?.status).toBe("success");
    expect((await rowOf(tableId, rowId))?.note).toBe("slipped in");
  });

  it("goes on after a wait that ended on somebody else's change, once its starter asks", async () => {
    const tableId = await newTable();
    const UPDATED = { type: "row_updated" } as const;
    const pause: AutomationAction = {
      type: "wait",
      id: randomUUID(),
      amount: 1,
      unit: "days",
    };
    const { id } = await save(tableId, [call("a"), pause, call("c")], UPDATED);
    const rowId = await add(tableId, "Order");
    await owner.call().automations.runNow({ automationId: id, rowId });
    const colleague = browser();
    const colleagueId = await signUpProved(colleague, db, account("mate"));
    await enrollTotp(colleague);
    await joinBase(db, { baseId, userId: colleagueId, role: "owner" });
    await colleague.call().automations.update({
      automationId: id,
      name: "Order it",
      enabled: true,
      trigger: UPDATED,
      actions: [call("a"), pause, call("d")],
    });
    await pool.query(
      "update automation_waits set resume_at = now() - interval '1 minute' where automation_id = $1",
      [id],
    );
    await tick();
    expect(await lastRun(id)).toMatchObject({
      status: "failed",
      error: "Automation changed",
      goesOnAt: "3",
    });
    expect(await takeUp(id)).toBe(1);
    await work();
    expect(made()).toEqual(["a", "d"]);
  });

  it("hands nobody else what its steps gave its author, in a loop or not", async () => {
    const colleague = browser();
    const colleagueId = await signUpProved(colleague, db, account("taker"));
    await enrollTotp(colleague);
    await joinBase(db, { baseId, userId: colleagueId, role: "owner" });
    const others = await newTable();
    await add(others, "one");
    refusing.add("told-N-price");
    const kept: AutomationAction = {
      type: "update_record",
      values: { note: "{{response_id}}" },
    };
    for (const inLoop of [false, true]) {
      const tableId = await newTable();
      const held = (last: AutomationAction): AutomationAction[] => {
        const steps = [call("price"), last as AutomationStep];
        return inLoop ? [each(others, steps)] : steps;
      };
      const change = (who: TestBrowser, last: AutomationAction) =>
        who.call().automations.update({
          automationId: id,
          name: "Order it",
          enabled: true,
          trigger: CREATED,
          actions: held(last),
        });
      const { id } = await save(tableId, held(call("told-{{response_id}}")));
      const rowId = await add(tableId, "Order");
      await work();
      expect((await history(id)).left).toBe(1);
      // Saved by somebody else before its turn.
      await takeUp(id);
      await change(colleague, kept);
      await work();
      expect(await lastRun(id)).toMatchObject({
        status: "failed",
        error: "Author changed",
        goesOnAt: null,
      });
      const theirs = colleague.call().automations;
      expect((await theirs.runs({ automationId: id })).left).toBe(0);
      expect((await theirs.takeUp({ automationId: id })).takenUp).toBe(0);
      const [first] = (
        await owner.call().rows.read({ tableId: others, limit: 1 })
      ).rows;
      expect([
        (await rowOf(tableId, rowId))?.note ?? null,
        first?.note ?? null,
      ]).toEqual([null, null]);
      // Its author's again, it may go on.
      await change(owner, kept);
      expect(await takeUp(id)).toBe(1);
      await work();
      expect((await lastRun(id))?.status).toBe("success");
    }
  });

  it("may be asked for again when it was stopped, switched off or dropped before its turn", async () => {
    const tableId = await newTable();
    refusing.add("ship-N-order");
    const { id } = await save(tableId, [
      call("order"),
      call("ship-{{response_id}}"),
    ]);
    await add(tableId, "Order");
    await work();
    refusing.clear();
    const enable = (enabled: boolean) =>
      owner.call().automations.setEnabled({ automationId: id, enabled });
    const ends: Array<[string, () => Promise<unknown>]> = [
      [
        "Stopped by hand",
        () => owner.call().automations.stopWaiting({ automationId: id }),
      ],
      [
        "Switched off",
        async () => {
          await enable(false);
          await work();
          await enable(true);
        },
      ],
      [
        "Delayed too long",
        async () => {
          await pool.query(
            `update graphile_worker._private_jobs
                set payload = jsonb_set(payload::jsonb, '{queuedAt}', '"2020-01-01T00:00:00.000Z"')
              where payload::jsonb ->> 'automationId' = $1`,
            [id],
          );
          await work();
        },
      ],
    ];
    for (const [error, end] of ends) {
      expect(await takeUp(id)).toBe(1);
      await end();
      expect(await lastRun(id)).toMatchObject({
        status: "failed",
        error,
        goesOnAt: "2",
      });
    }
    expect(await takeUp(id)).toBe(1);
    await work();
    expect(made()).toEqual(["order", "ship-N-order", "ship-N-order"]);
  });

  it("still holds what it had been given when it was refused at its turn", async () => {
    const tableId = await newTable();
    refusing.add("ship-N-order");
    const actions = [call("order"), call("ship-{{response_id}}")];
    const { id } = await save(tableId, actions);
    await add(tableId, "Order");
    await work();
    refusing.clear();
    const change = (now: AutomationAction[]) =>
      owner.call().automations.update({
        automationId: id,
        name: "Order it",
        enabled: true,
        trigger: CREATED,
        actions: now,
      });
    expect(await takeUp(id)).toBe(1);
    await change([call("other"), call("ship")]);
    await work();
    expect((await lastRun(id))?.error).toBe("Actions changed");
    // Put back as it was, it may again, with what it was answered.
    await change(actions);
    expect(await takeUp(id)).toBe(1);
    await work();
    expect(made()).toEqual(["order", "ship-N-order", "ship-N-order"]);
  });

  it("is left out of them all where the automation has run on its row since", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [call("a"), call("b")], {
      type: "row_updated",
    });
    const [rowId, other] = [await add(tableId, "A"), await add(tableId, "B")];
    refusing.add("b");
    for (const row of [rowId, other, rowId]) {
      await edit(tableId, row, { note: `changed ${String(calls.length)}` });
      await work();
    }
    // Three failed, on two rows: the last on a row does the rest.
    expect(await history(id)).toMatchObject({ left: 2, leftOut: 1 });
    // Started by hand and failed, it is the last there in its turn.
    const byHand = () =>
      owner.call().automations.runNow({ automationId: id, rowId });
    await byHand();
    expect(await history(id)).toMatchObject({ left: 2, leftOut: 2 });
    refusing.clear();
    // Done whole since: nothing says that anything is left of the others there.
    await byHand();
    const { left, leftOut, runs } = await history(id);
    expect({ left, leftOut }).toEqual({ left: 1, leftOut: 3 });
    expect(
      runs.filter((run) => run.goesOnAt).map((run) => run.ranSince),
    ).toEqual([true, true, false, true]);
    calls.length = 0;
    expect(await takeUp(id)).toBe(1);
    await work();
    expect(made()).toEqual(["b"]);
    // Nothing is forgotten: whoever looked may still ask for one.
    const first = (await history(id)).runs.find((run) => run.goesOnAt);
    expect(await takeUp(id, first?.id)).toBe(1);
    await work();
    expect(made()).toEqual(["b", "b"]);
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 2 });
  });

  it("is left out where one before it went on since, or one after it waits", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [call("a"), call("b")], {
      type: "row_updated",
    });
    const rowId = await add(tableId, "A");
    refusing.add("b");
    for (const note of ["one", "two"]) {
      await edit(tableId, rowId, { note });
      await work();
    }
    const [second, first] = (await history(id)).runs;
    await takeUp(id, second?.id);
    // The other may do now what this one is about to: it is not offered with all.
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 1 });
    await owner.call().automations.stopWaiting({ automationId: id });
    refusing.clear();
    await takeUp(id, first?.id);
    await work();
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 1 });
    expect(await takeUp(id)).toBe(0);
  });

  it("is held back when its row's work was done before its turn came", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [call("a"), call("b")], {
      type: "row_updated",
    });
    const rowId = await add(tableId, "A");
    refusing.add("b");
    await edit(tableId, rowId, { note: "one" });
    await work();
    const failed = (await lastRun(id))?.id ?? "";
    refusing.clear();
    calls.length = 0;
    expect(await takeUp(id)).toBe(1);
    // Before its turn, whoever is in a hurry starts it by hand.
    await owner.call().automations.runNow({ automationId: id, rowId });
    await work();
    expect(made()).toEqual(["a", "b"]);
    const held = (await history(id)).runs.find((run) => run.id === failed);
    expect(held).toMatchObject({
      status: "failed",
      error: "Done meanwhile",
      goesOnAt: "2",
      ranSince: true,
    });
    // Asked for by itself, by someone who looked: it goes on.
    expect(await takeUp(id, failed)).toBe(1);
    await work();
    expect(made()).toEqual(["a", "b", "b"]);
  });

  it("is held back, and left out of them all, when another did its action and failed further on", async () => {
    const tableId = await newTable();
    const updated = { type: "row_updated" } as const;
    const { id } = await save(
      tableId,
      [call("a"), call("b"), call("c")],
      updated,
    );
    const rowId = await add(tableId, "A");
    refusing.add("b");
    await edit(tableId, rowId, { note: "one" });
    await work();
    const failed = (await lastRun(id))?.id ?? "";
    refusing.clear();
    refusing.add("c");
    calls.length = 0;
    expect(await takeUp(id)).toBe(1);
    await owner.call().automations.runNow({ automationId: id, rowId });
    await work();
    expect(made()).toEqual(["a", "b", "c"]);
    const of = async () =>
      (await history(id)).runs.find((run) => run.id === failed);
    expect(await of()).toMatchObject({ error: "Done meanwhile" });
    expect(await history(id)).toMatchObject({ left: 1, leftOut: 1 });
    // The other may go on no more: what it did stays done.
    await owner.call().automations.update({
      automationId: id,
      name: "Order it",
      enabled: true,
      trigger: updated,
      actions: [call("a"), call("B"), call("c")],
    });
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 1 });
    expect(await takeUp(id)).toBe(0);
    // One that did not get as far covers nothing.
    await pool.query(
      "update automation_runs set reached = '{1,0}' where automation_id = $1 and id <> $2",
      [id, failed],
    );
    expect(await history(id)).toMatchObject({ left: 1, leftOut: 0 });
  });

  it("stays left out once whoever had another go on is gone", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [call("a"), call("b")], {
      type: "row_updated",
    });
    const rowId = await add(tableId, "A");
    refusing.add("b");
    for (const note of ["one", "two"]) {
      await edit(tableId, rowId, { note });
      await work();
    }
    const [, first] = (await history(id)).runs;
    refusing.clear();
    await takeUp(id, first?.id);
    await work();
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 1 });
    await pool.query(
      "update automation_runs set taken_up_by = null where automation_id = $1",
      [id],
    );
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 1 });
  });

  it("is held back by a run that had begun before it was asked for", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [call("a")], { type: "row_updated" });
    const rowId = await add(tableId, "A");
    refusing.add("a");
    await edit(tableId, rowId, { note: "one" });
    await work();
    const failed = (await lastRun(id))?.id ?? "";
    refusing.clear();
    calls.length = 0;
    // Another is writing its line as somebody asks: it is waited for.
    const other = await pool.connect();
    try {
      await other.query("begin");
      await other.query(
        "update automations set last_run_at = now() where id = $1",
        [id],
      );
      const asked = takeUp(id);
      await vi.waitFor(
        async () => {
          const { rows } = await pool.query(
            `select 1 from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
          );
          expect(rows).toHaveLength(1);
        },
        { timeout: 10_000, interval: 25 },
      );
      await other.query(
        `insert into automation_runs
           (automation_id, row_id, trigger, status, steps, started_at, noted_at, reached)
         values ($1, $2, 'row_updated', 'waiting', '[]', now(), clock_timestamp(), '{1,0}')`,
        [id, rowId],
      );
      await other.query("commit");
      expect(await asked).toBe(0);
    } finally {
      other.release();
    }
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 1 });
    await pool.query(
      "delete from automation_runs where automation_id = $1 and status = 'waiting'",
      [id],
    );
    // Written once it was asked for, whenever it had begun: found at its turn.
    expect(await takeUp(id)).toBe(1);
    await pool.query(
      `insert into automation_runs
         (automation_id, row_id, trigger, status, steps, started_at, noted_at, reached)
       values ($1, $2, 'row_updated', 'waiting', '[]', now() - interval '1 hour', clock_timestamp(), '{1,0}')`,
      [id, rowId],
    );
    await work();
    expect(made()).toEqual([]);
    const { runs } = await history(id);
    expect(runs.find((run) => run.id === failed)?.error).toBe("Done meanwhile");
  });

  it("keeps what it had left while its row is not there, or its trigger another", async () => {
    const tableId = await newTable();
    const commented = { type: "commented", on: "added" } as const;
    refusing.add("b");
    const actions = [call("a"), call("b")];
    const { id } = await save(tableId, actions, commented);
    const rowId = await add(tableId, "Order");
    await owner.call().rows.addComment({ tableId, rowId, body: "Look" });
    await work();
    refusing.clear();
    const change = (trigger: AutomationTrigger) =>
      owner.call().automations.update({
        automationId: id,
        name: "Order it",
        enabled: true,
        trigger,
        actions,
      });
    // What was said is not read again by one that no comment starts.
    await change(CREATED);
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 0 });
    await change(commented);
    await pool.query(
      `update automation_rests set kept_at = now() - interval '5 days'
        where automation_id = $1`,
      [id],
    );
    expect(await takeUp(id)).toBe(1);
    // In the trash as its turn comes, and back after.
    await owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    await work();
    expect(await lastRun(id)).toMatchObject({
      status: "failed",
      error: "No row",
    });
    const { rows } = await pool.query<{ days: number }>(
      `select extract(day from now() - kept_at)::int as days
         from automation_rests where automation_id = $1`,
      [id],
    );
    // Nothing was done: it is kept no longer than it was to be.
    expect(rows).toEqual([{ days: 5 }]);
    expect(await history(id)).toMatchObject({ left: 0 });
    await owner.call().rows.restore({ tableId, rowIds: [rowId] });
    expect(await takeUp(id)).toBe(1);
    await work();
    expect(made()).toEqual(["a", "b", "b"]);
    expect((await lastRun(id))?.status).toBe("success");
  });

  it("is held back too when a run begun since on its row waits", async () => {
    const tableId = await newTable();
    const { id } = await save(
      tableId,
      [
        call("a"),
        { type: "wait", id: randomUUID(), amount: 1, unit: "hours" },
        call("b"),
      ],
      { type: "row_updated" },
    );
    const rowId = await add(tableId, "A");
    refusing.add("a");
    await edit(tableId, rowId, { note: "one" });
    await work();
    const failed = (await lastRun(id))?.id ?? "";
    refusing.clear();
    calls.length = 0;
    expect(await takeUp(id)).toBe(1);
    await owner.call().automations.runNow({ automationId: id, rowId });
    await work();
    expect(made()).toEqual(["a"]);
    const { runs } = await history(id);
    expect(runs.find((run) => run.id === failed)?.error).toBe("Done meanwhile");
  });

  it("goes on at its turn whatever a run about something else did on its row", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [call("b")], {
      type: "commented",
      on: "added",
    });
    const rowId = await add(tableId, "A");
    const comment = async () => {
      await owner.call().rows.addComment({ tableId, rowId, body: "Look" });
      await work();
    };
    const byHand = () =>
      owner.call().automations.runNow({ automationId: id, rowId });
    /** Has what was taken up wait for its turn a while more, or come to it. */
    const turnIn = (hours: number) =>
      pool.query(
        `update graphile_worker._private_jobs
            set run_at = now() + make_interval(hours => $1)
          where payload::jsonb ->> 'resumed' is not null`,
        [hours],
      );
    const orders = [
      [comment, byHand],
      [byHand, comment],
    ] as const;
    for (const [first, then] of orders) {
      refusing.add("b");
      await first();
      const failed = (await lastRun(id))?.id ?? "";
      refusing.clear();
      calls.length = 0;
      expect(await takeUp(id, failed)).toBe(1);
      await turnIn(1);
      await then();
      expect(made()).toEqual(["b"]);
      await turnIn(0);
      await work();
      expect(made()).toEqual(["b", "b"]);
      const { runs } = await history(id);
      expect(runs.find((run) => run.id === failed)?.status).toBe("success");
    }
  });

  it("is held back by one that waits, which will do what is left itself", async () => {
    const tableId = await newTable();
    const pause: AutomationAction = {
      type: "wait",
      id: randomUUID(),
      amount: 1,
      unit: "days",
    };
    const { id } = await save(tableId, [call("a"), pause, call("b")], {
      type: "row_updated",
    });
    const rowId = await add(tableId, "A");
    await edit(tableId, rowId, { note: "one" });
    await work();
    refusing.add("b");
    await pool.query(
      "update automation_waits set resume_at = now() - interval '1 minute' where automation_id = $1",
      [id],
    );
    await tick();
    const failed = await lastRun(id);
    expect(failed?.goesOnAt).toBe("3");
    refusing.clear();
    calls.length = 0;
    expect(await takeUp(id)).toBe(1);
    await owner.call().automations.runNow({ automationId: id, rowId });
    await work();
    expect(made()).toEqual(["a"]);
    const { runs } = await history(id);
    expect(runs.find((run) => run.id === failed?.id)?.error).toBe(
      "Done meanwhile",
    );
  });

  it("is found among those that may go on alone, left out of them all or not", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [call("b")], { type: "row_updated" });
    const [rowId, other] = [await add(tableId, "A"), await add(tableId, "B")];
    refusing.add("b");
    for (const row of [rowId, rowId, other]) {
      await edit(tableId, row, { note: `changed ${String(calls.length)}` });
      await work();
    }
    const failed = (await history(id)).runs.map((run) => run.id);
    refusing.clear();
    await edit(tableId, other, { note: "done" });
    await work();
    const only = (which?: "waiting" | "left", limit = 50) =>
      owner.call().automations.runs({ automationId: id, only: which, limit });
    const { runs, left, leftOut } = await only("left");
    expect(runs.map((run) => run.id)).toEqual(failed);
    expect(runs.map((run) => run.ranSince)).toEqual([true, false, true]);
    expect([left, leftOut]).toEqual([1, 2]);
    expect((await only("left", 1)).runs).toHaveLength(1);
    expect((await only()).runs).toHaveLength(4);
    expect((await only("waiting")).runs).toEqual([]);
    // None left: none is shown, rather than all.
    await owner.call().automations.setEnabled({
      automationId: id,
      enabled: false,
    });
    expect((await only("left")).runs).toEqual([]);
  });

  it("is never left out for a run about something else: no row, a call, a comment", async () => {
    const tableId = await newTable();
    const { id, webhookUrl } = await save(tableId, [call("b")], {
      type: "webhook",
    });
    const token = webhookUrl?.split("/").at(-1) ?? "";
    refusing.add("b");
    const rowId = await add(tableId, "A");
    const calledOn = async () => {
      await callWebhookAutomation(db, token, {}, () =>
        Promise.reject(new Error("nothing answers here")),
      );
      await work();
    };
    await calledOn();
    await owner.call().automations.runNow({ automationId: id });
    await calledOn();
    expect(await history(id)).toMatchObject({ left: 3, leftOut: 0 });
    // As one of a row would be, were it not started by a call.
    await pool.query(
      "update automation_runs set row_id = $2 where automation_id = $1",
      [id, rowId],
    );
    expect(await history(id)).toMatchObject({ left: 3, leftOut: 0 });
    refusing.clear();
    await calledOn();
    await pool.query(
      "update automation_runs set row_id = $2 where automation_id = $1",
      [id, rowId],
    );
    expect(await history(id)).toMatchObject({ left: 3, leftOut: 0 });
  });

  it("is not kept where its caller waits for the answer, and calls again", async () => {
    const tableId = await newTable();
    refusing.add("b");
    const { id, webhookUrl } = await save(
      tableId,
      [call("b"), { type: "answer", status: 200, body: "done" }],
      { type: "webhook" },
    );
    const token = webhookUrl?.split("/").at(-1) ?? "";
    expect(
      await callWebhookAutomation(db, token, { name: "Ada" }, () =>
        Promise.resolve({
          db,
          key: env.AUTH_ENCRYPTION_KEY,
          files: null,
          log: () => undefined,
          webOrigin: "https://grid.example.org",
        } as unknown as AutomationDeps),
      ),
    ).toEqual({ kind: "failed" });
    expect(await lastRun(id)).toMatchObject({
      status: "failed",
      goesOnAt: null,
    });
  });

  it("says who had it go on", async () => {
    const tableId = await newTable();
    refusing.add("b");
    const { id } = await save(tableId, [call("b")]);
    await add(tableId, "Order");
    await work();
    expect((await lastRun(id))?.takenUpBy).toBeNull();
    const colleague = browser();
    const colleagueId = await signUpProved(colleague, db, account("presser"));
    await enrollTotp(colleague);
    await joinBase(db, { baseId, userId: colleagueId, role: "owner" });
    refusing.clear();
    await colleague.call().automations.takeUp({ automationId: id });
    await work();
    expect(await lastRun(id)).toMatchObject({
      status: "success",
      triggeredBy: account("admin").displayName,
      takenUpBy: account("presser").displayName,
    });
  });

  /** Holds every call until what it answers is called. */
  const holdCalls = () => {
    held.until = new Promise<void>((resolve) => {
      held.letGo = resolve;
    });
    return () => {
      held.until = Promise.resolve();
      held.letGo();
    };
  };
  /** The process that ran an automation's jobs stops, and says nothing. */
  const processStops = async (automationId: string) => {
    const { rowCount } = await pool.query(
      `update graphile_worker._private_jobs
          set locked_by = 'gone', locked_at = now() - interval '5 minutes', attempts = max_attempts
        where payload::jsonb ->> 'automationId' = $1`,
      [automationId],
    );
    expect(rowCount).toBe(1);
    expect(await releaseStoppedWorkers(db)).toMatchObject({
      retried: 0,
      failed: 1,
    });
  };
  const begun = async (automationId: string) =>
    (
      await pool.query(
        "select 1 from automation_runs_begun where automation_id = $1",
        [automationId],
      )
    ).rowCount;
  /** An automation of two calls whose second failed on a row, once for each note. */
  const failedTwice = async (notes: string[]) => {
    const tableId = await newTable();
    const { id } = await save(tableId, [call("a"), call("b")], {
      type: "row_updated",
    });
    const rowId = await add(tableId, "A");
    refusing.add("b");
    for (const note of notes) {
      await edit(tableId, rowId, { note });
      await work();
    }
    refusing.clear();
    calls.length = 0;
    const { runs } = await history(id);
    return { tableId, id, rowId, runs: runs.map((run) => run.id) };
  };
  const errorOf = async (automationId: string, runId: string | undefined) =>
    (await history(automationId)).runs.find((run) => run.id === runId)?.error;

  it("goes on alone on its row: two whose turns come together do its action once", async () => {
    const { id, runs } = await failedTwice(["one", "two"]);
    // The older first: the newer is not offered with all, which it would do too.
    expect(await takeUp(id, runs[1])).toBe(1);
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 1 });
    expect(await takeUp(id)).toBe(0);
    // Asked for by itself all the same, before the other had its turn.
    expect(await takeUp(id, runs[0])).toBe(1);
    const letGo = holdCalls();
    const working = runOnce({ pgPool: pool, taskList: tasks, concurrency: 3 });
    try {
      await vi.waitFor(
        async () => {
          const { rows } = await pool.query(
            `select taken_at is null as waits, queued_at is null as back
               from automation_waits where automation_id = $1 order by 1`,
            [id],
          );
          expect(rows).toEqual([
            { waits: false, back: false },
            { waits: true, back: true },
          ]);
        },
        { timeout: 10_000, interval: 25 },
      );
      // Its turn is taken a moment before it calls.
      await vi.waitFor(() => {
        expect(made()).toEqual(["b"]);
      });
      expect(await begun(id)).toBe(1);
    } finally {
      letGo();
      await working;
    }
    // Its turn comes again within a minute: the other has done it.
    await tick();
    expect(made()).toEqual(["b"]);
    expect(await history(id)).toMatchObject({ left: 0 });
    const said = [await errorOf(id, runs[0]), await errorOf(id, runs[1])];
    expect(said.sort()).toEqual([null, "Done meanwhile"].sort());
    expect(await begun(id)).toBe(0);
  });

  it("waits for a run that is under way on its row, for an hour at most", async () => {
    const { id, rowId, runs } = await failedTwice(["one"]);
    const letGo = holdCalls();
    const byHand = owner.call().automations.runNow({ automationId: id, rowId });
    try {
      await vi.waitFor(() => {
        expect(made()).toEqual(["a"]);
      });
      expect(await takeUp(id)).toBe(1);
      // Its turn comes, and is given back: nothing of it is called.
      const turn = tick();
      await vi.waitFor(async () => {
        const { rows } = await pool.query(
          "select 1 from graphile_worker.jobs where task_identifier = 'automation_run'",
        );
        expect(rows).toEqual([]);
      });
      expect((await history(id)).runs[0]).toMatchObject({ status: "waiting" });
      expect(made()).toEqual(["a"]);
      await turn;
    } finally {
      letGo();
      await byHand;
    }
    await tick();
    expect(made()).toEqual(["a", "b"]);
    expect(await errorOf(id, runs[0])).toBe("Done meanwhile");

    // One that never said how it ended holds the others back no longer.
    await pool.query(
      "insert into automation_runs_begun (automation_id, row_id) values ($1, $2)",
      [id, rowId],
    );
    expect(await takeUp(id, runs[0])).toBe(1);
    await work();
    expect(made()).toEqual(["a", "b"]);
    await pool.query(
      "update automation_runs_begun set begun_at = now() - interval '61 minutes' where automation_id = $1",
      [id],
    );
    await tick();
    expect(made()).toEqual(["a", "b", "b"]);
    expect(await begun(id)).toBe(1);
    await purgeRuns(db);
    expect(await begun(id)).toBe(1);
    await pool.query(
      "update automation_runs_begun set begun_at = now() - interval '25 hours' where automation_id = $1",
      [id],
    );
    await purgeRuns(db);
    expect(await begun(id)).toBe(0);
  });

  it("does not wait for a run under way on another row, nor about something else", async () => {
    const { tableId, id, rowId } = await failedTwice(["one"]);
    const other = await add(tableId, "B");
    const letGo = holdCalls();
    const elsewhere = owner
      .call()
      .automations.runNow({ automationId: id, rowId: other });
    try {
      await vi.waitFor(() => {
        expect(made()).toEqual(["a"]);
      });
      expect(await takeUp(id)).toBe(1);
      const working = work();
      await vi.waitFor(() => {
        expect(made()).toEqual(["a", "b"]);
      });
      letGo();
      await working;
    } finally {
      letGo();
      await elsewhere;
    }
    // A run that a comment started says nothing of the row's own.
    refusing.add("b");
    await edit(tableId, rowId, { note: "again" });
    await work();
    refusing.clear();
    calls.length = 0;
    await pool.query(
      "update automation_runs set trigger = 'commented' where id = $1",
      [(await lastRun(id))?.id],
    );
    await pool.query(
      "insert into automation_runs_begun (automation_id, row_id) values ($1, $2)",
      [id, rowId],
    );
    await owner.call().automations.update({
      automationId: id,
      name: "Order it",
      enabled: true,
      trigger: { type: "commented", on: "added" },
      actions: [call("a"), call("b")],
    });
    expect(await takeUp(id)).toBe(1);
    await work();
    expect((await lastRun(id))?.status).not.toBe("waiting");
  });

  it("counts a run whose process stopped as one that may have done it all", async () => {
    const { tableId, id, rowId, runs } = await failedTwice(["one"]);
    expect(await history(id)).toMatchObject({ left: 1, leftOut: 0 });
    // Another run on the row, which had begun: all but its own job is done.
    await edit(tableId, rowId, { note: "two" });
    const { automation_run: _its, ...others } = tasks;
    await runOnce({ pgPool: pool, taskList: others });
    await pool.query(
      "insert into automation_runs_begun (automation_id, row_id) values ($1, $2)",
      [id, rowId],
    );
    await processStops(id);
    expect(await lastRun(id)).toMatchObject({ error: "Process stopped" });
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 1 });
    expect(await takeUp(id)).toBe(0);
    // Nothing is under way there any more: whoever looked has it go on at once.
    expect(await begun(id)).toBe(0);
    expect(await takeUp(id, runs[0])).toBe(1);
    await work();
    expect(made()).toEqual(["b"]);
  });

  it("counts as whole one that had gone on, and held another back at its turn", async () => {
    const { id, runs } = await failedTwice(["one", "two"]);
    await takeUp(id, runs[1]);
    await takeUp(id, runs[0]);
    // The older had its turn, and its process stopped as it went on.
    await pool.query(
      "update automation_waits set taken_at = now() where run_id = $1",
      [runs[1]],
    );
    await pool.query(
      `insert into automation_runs_begun (automation_id, row_id)
       select automation_id, row_id from automation_runs where id = $1`,
      [runs[1]],
    );
    await pool.query(
      `update graphile_worker._private_jobs
          set locked_by = 'gone', locked_at = now() - interval '5 minutes', attempts = max_attempts
        where payload::jsonb ->> 'resumed' = $1`,
      [runs[1]],
    );
    await releaseStoppedWorkers(db);
    expect(await begun(id)).toBe(0);
    await work();
    expect(made()).toEqual([]);
    expect(await errorOf(id, runs[1])).toBe("Process stopped");
    expect(await errorOf(id, runs[0])).toBe("Done meanwhile");
    expect(await history(id)).toMatchObject({ left: 0, leftOut: 1 });
  });

  it("has its turn again when the process stopped before it was taken", async () => {
    const { id, runs } = await failedTwice(["one"]);
    expect(await takeUp(id)).toBe(1);
    await processStops(id);
    // Nothing of it was done: it waits still, and loses nothing.
    expect(await lastRun(id)).toMatchObject({ id: runs[0], status: "waiting" });
    await tick();
    expect(made()).toEqual(["b"]);
    expect(await lastRun(id)).toMatchObject({ id: runs[0], status: "success" });
  });

  it("is not held back by one that went on, and could do nothing more", async () => {
    const tableId = await newTable();
    const { id } = await save(tableId, [call("a"), call("b"), call("c")], {
      type: "row_updated",
    });
    const rowId = await add(tableId, "A");
    // The first got to the last action, the second no further than the first.
    for (const [note, address] of [
      ["one", "c"],
      ["two", "a"],
    ] as const) {
      refusing.clear();
      refusing.add(address);
      await edit(tableId, rowId, { note });
      await work();
    }
    const [second, first] = (await history(id)).runs.map((run) => run.id);
    refusing.clear();
    refusing.add("c");
    calls.length = 0;
    await takeUp(id, second);
    // Its turn is put off, for the other to have its own before.
    const turnIn = async (minutes: number) => {
      const { rowCount } = await pool.query(
        `update graphile_worker._private_jobs set run_at = now() + make_interval(mins => $2)
          where payload::jsonb ->> 'resumed' = $1`,
        [second, minutes],
      );
      expect(rowCount).toBe(1);
    };
    await turnIn(60);
    await takeUp(id, first);
    await work();
    expect(made()).toEqual(["c"]);
    expect(await errorOf(id, first)).not.toBeNull();
    await turnIn(0);
    await work();
    expect(made()).toEqual(["c", "a", "b", "c"]);
  });

  it("is kept a while, and the oldest go first", async () => {
    const tableId = await newTable();
    refusing.add("b");
    const { id } = await save(tableId, [call("b")]);
    await add(tableId, "First");
    await work();
    const oldest = (await lastRun(id))?.id ?? "";
    // As many others as are kept, but one.
    await pool.query(
      `with runs as (
         insert into automation_runs (automation_id, trigger, status, steps, finished_at)
         select $1, 'row_created', 'failed', '[]', now()
           from generate_series(1, $2::int) returning id)
       insert into automation_rests (run_id, automation_id, place, context_ciphertext, context_nonce)
       select id, $1, '{"at":0,"done":"","failed":0}', '', '' from runs`,
      [id, ceilingOf("automation.rests") - 1],
    );
    const keptOf = async () => {
      const { rows } = await pool.query<{ kept: number; oldest: boolean }>(
        `select count(*)::int as kept, coalesce(bool_or(run_id = $2), false) as oldest
           from automation_rests where automation_id = $1`,
        [id, oldest],
      );
      return rows[0];
    };
    expect(await keptOf()).toEqual({
      kept: ceilingOf("automation.rests"),
      oldest: true,
    });
    await add(tableId, "Second");
    await work();
    expect(await keptOf()).toEqual({
      kept: ceilingOf("automation.rests"),
      oldest: false,
    });
    // One stopped before its turn is kept again as long as it was to be.
    const second = (await lastRun(id))?.id ?? "";
    const age = async () => {
      const { rows } = await pool.query<{ days: number }>(
        `select extract(day from now() - kept_at)::int as days
           from automation_rests where run_id = $1`,
        [second],
      );
      return rows[0]?.days;
    };
    const stopped = async () => {
      expect(await takeUp(id, second)).toBe(1);
      return owner.call().automations.stopWaiting({ automationId: id });
    };
    await pool.query(
      "update automation_rests set kept_at = now() - interval '5 days' where run_id = $1",
      [second],
    );
    await stopped();
    expect(await age()).toBe(5);
    // It is the oldest: with one more that failed meanwhile, it goes.
    await pool.query(
      `with run as (
         insert into automation_runs (automation_id, trigger, status, steps, finished_at)
         values ($1, 'row_created', 'failed', '[]', now()) returning id)
       insert into automation_rests (run_id, automation_id, place, context_ciphertext, context_nonce)
       select id, $1, '{"at":0,"done":"","failed":0}', '', '' from run`,
      [id],
    );
    await stopped();
    expect(await age()).toBeUndefined();
    expect((await keptOf())?.kept).toBe(ceilingOf("automation.rests"));
    await pool.query(
      "update automation_rests set kept_at = now() - make_interval(days => $2) where automation_id = $1",
      [id, ceilingOf("automation.rest_days") + 1],
    );
    await purgeRuns(db);
    expect((await keptOf())?.kept).toBe(0);
    // The history stays: it may be started again from its first action.
    expect((await lastRun(id))?.status).toBe("failed");
  });
});
