/**
 * Automations as the queue runs them, against a real database: branches,
 * loops, deleting a row, a deleted row's trigger, an incoming webhook, and
 * conditions held to their values.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AutomationAction,
  type AutomationTrigger,
  dayInZone,
  type FilterGroup,
  plusDays,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { TaskList } from "graphile-worker";
import { runJobs } from "./queue/run-once.test-helpers.js";
import pg from "pg";
import { sql } from "kysely";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { storeAttachment } from "./attachments.js";
import { loadBindings } from "./auth/access.js";
import { keyRing } from "./auth/key-ring.js";
import {
  assertAutomation,
  callWebhookAutomation,
  renewAutomationWebhook,
  listAutomations,
  runAutomation,
  tryAutomation,
  saveAutomation,
  setAutomationEnabled,
} from "./automations.js";
import { createMadeRole } from "./data/made-roles.js";
import { revokeMember, setMemberRole } from "./data/members.js";
import { readPage } from "./data/rows.js";
import { narrowOn } from "./data/rules.test-helpers.js";
import { insertComputed } from "./data/computed.js";
import { addRelation, setLinks } from "./data/relations.js";
import { loadEngine } from "./data/engine.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import { readEnv } from "./env.js";
import { DiskStore } from "./files/index.js";
import { fakeSmtp, mailText } from "./mail.test-helpers.js";
import { taskGroups } from "./queue/tasks.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import {
  createRows,
  deleteRows,
  findLiveTable,
  loadRowScope,
  restoreRows,
  updateRows,
} from "./services/rows.js";
import { writeSettings } from "./settings.js";
import { applicationPool, createTestDatabase } from "./test-database.js";

/** What an action posts, kept here: its receiver's name is public. */
const posted = vi.hoisted(
  (): Array<{
    url: string;
    method: string;
    body?: string | undefined;
    headers: Record<string, string>;
  }> => [],
);

/** What it is answered, in order; taken once there is no more. */
const answers = vi.hoisted(
  (): Array<{
    status: number;
    headers: Record<string, string>;
    body?: string;
  }> => [],
);

vi.mock("./outbound/index.js", async (original) => {
  const actual = await original<typeof import("./outbound/index.js")>();
  const resolve = () =>
    Promise.resolve([{ address: "203.0.113.10", family: 4 }]);
  return {
    ...actual,
    assertOutboundTarget: (
      target: string,
      options: Parameters<typeof actual.assertOutboundTarget>[1],
    ) => actual.assertOutboundTarget(target, { ...options, resolve }),
    requestOutbound: ({
      url,
      method,
      body,
      headers = {},
    }: Parameters<typeof actual.requestOutbound>[0]) => {
      posted.push({ url, method, body, headers });
      return Promise.resolve({
        status: 200,
        headers: {},
        body: "",
        ...answers.shift(),
      });
    },
  };
});

/** Whether a call to a webhook automation's address queues a run. */
const queued = async (db: Database, token: string, body: unknown) =>
  (
    await callWebhookAutomation(db, token, body, () =>
      Promise.reject(new Error("runs in the queue")),
    )
  ).kind === "queued";

const suffix = randomBytes(6).toString("hex");
const key = randomBytes(32);
const { bus } = recordingBus();
const meta = { source: "web" };

describe("automations run by the queue", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let ownerDb: Database;
  let pool: pg.Pool;
  let tasks: TaskList;
  let owner = "";
  let tasksId = "";
  let logId = "";
  let files: DiskStore;

  beforeAll(async () => {
    const created = await createTestDatabase("automations");
    db = created.db;
    ownerDb = created.owner.db;
    close = created.close;
    pool = applicationPool(created.url, 4);
    const person = await db
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.com`, displayName: "Owner" })
      .returning("id")
      .executeTakeFirstOrThrow();
    owner = person.id;
    const baseId = (await insertBase(db, owner, { name: "Flows" })).id;
    tasksId = (
      await insertTable(db, owner, {
        baseId,
        name: "Tasks",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "status", label: "Status", fieldType: "text" },
          { name: "note", label: "Note", fieldType: "text" },
          { name: "points", label: "Points", fieldType: "number" },
        ],
      })
    ).id;
    logId = (
      await insertTable(db, owner, {
        baseId,
        name: "Log",
        columns: [{ name: "note", label: "Note", fieldType: "text" }],
      })
    ).id;
    const env = readEnv({
      DATABASE_URL: created.url,
      AUTH_ENCRYPTION_KEY: key.toString("base64"),
    });
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-")));
    const groups = taskGroups({
      db,
      bus,
      env,
      files,
      log: () => undefined,
    });
    tasks = Object.assign(
      {},
      ...groups.map((group) => group.tasks),
    ) as TaskList;
  });

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  /** Runs every job waiting, and those they queue. */
  async function work(): Promise<void> {
    await runJobs(pool, tasks);
  }

  async function scope(tableId: string) {
    const table = await findLiveTable(db, tableId);
    if (!table) throw new Error("no table");
    return loadRowScope(
      db,
      { userId: owner, bindings: await loadBindings(db, owner) },
      table,
    );
  }

  async function rowsOf(tableId: string) {
    const page = await readPage(
      db,
      (await scope(tableId)).engine,
      { limit: 100, timeZone: "UTC", me: owner },
      { total: false },
    );
    return page.rows;
  }

  async function automation(
    name: string,
    trigger: AutomationTrigger,
    actions: AutomationAction[],
  ) {
    return saveAutomation(db, {
      tableId: tasksId,
      createdBy: owner,
      name,
      enabled: true,
      trigger,
      actions,
    });
  }

  async function stepsOf(automationId: string) {
    const runs = await db
      .selectFrom("automationRuns")
      .select(["status", "steps", "error"])
      .where("automationId", "=", automationId)
      .orderBy("startedAt")
      .execute();
    return runs;
  }

  const statusIs = (value: string) => ({
    conjunction: "and" as const,
    conditions: [{ column: "status", op: "is" as const, value }],
  });

  it("takes the branch the row's values pick", async () => {
    const saved = await automation("Triage", { type: "row_created" }, [
      {
        type: "branch",
        when: statusIs("done"),
        then: [{ type: "update_record", values: { note: "closed" } }],
        otherwise: [
          { type: "update_record", values: { note: "open {{name}}" } },
        ],
      },
    ]);
    expect(saved.webhookToken).toBeUndefined();
    await createRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [
        { values: { name: "A", status: "done" } },
        { values: { name: "B", status: "todo" } },
      ],
      meta,
    );
    await work();
    const notes = Object.fromEntries(
      (await rowsOf(tasksId)).map((row) => [row.name, row.note]),
    );
    expect(notes).toEqual({ A: "closed", B: "open B" });
    const runs = await stepsOf(saved.id);
    expect(runs.map((run) => run.status)).toEqual(["success", "success"]);
    expect(runs.flatMap((run) => run.steps?.map((step) => step.type))).toEqual(
      expect.arrayContaining([
        "1.branch:then",
        "1.branch:otherwise",
        "1.1.update_record",
      ]),
    );
    await setAutomationEnabled(db, owner, saved.id, false);
  });

  it("reads the day, and tells the hour, where the instance is", async () => {
    const home = await findLiveTable(db, tasksId);
    if (!home) throw new Error("no table");
    const { id: diary } = await insertTable(db, owner, {
      baseId: home.baseId,
      name: "Diary",
      columns: [
        { name: "due", label: "Due", fieldType: "date" },
        { name: "sent", label: "Sent", fieldType: "date" },
        { name: "sent_at", label: "Sent at", fieldType: "datetime" },
        { name: "met", label: "Met", fieldType: "datetime" },
        { name: "met_on", label: "Met on", fieldType: "date" },
        { name: "said", label: "Said", fieldType: "text" },
      ],
    });
    const saved = await saveAutomation(db, {
      tableId: diary,
      createdBy: owner,
      name: "Due today",
      enabled: true,
      trigger: { type: "row_created" },
      actions: [
        {
          type: "branch",
          when: {
            conjunction: "and",
            conditions: [{ column: "due", op: "is", value: { mode: "today" } }],
          },
          then: [
            {
              type: "update_record",
              values: {
                sent: "{{now}}",
                sent_at: "{{now}}",
                met_on: "{{met}}",
                said: "{{met}}",
              },
            },
            { type: "notify", users: [owner], message: "Met {{met}}" },
          ],
          otherwise: [],
        },
      ],
    });
    /** The day it is there: no hour is the same day in both. */
    const dayIn = (zone: string) => dayInZone(new Date(), zone);
    const met = "2026-12-07T10:30:00.000Z";
    const zones = ["Pacific/Kiritimati", "Pacific/Pago_Pago"];
    try {
      for (const defaultTimeZone of zones) {
        await writeSettings(db, owner, { defaultTimeZone });
        const today = dayIn(defaultTimeZone);
        await createRows(
          { db, bus, log: () => undefined },
          await scope(diary),
          // One due where the instance is, one where it is not.
          zones.map((zone) => ({ values: { due: dayIn(zone), met } })),
          meta,
        );
        await work();
        const rows = (await rowsOf(diary)).slice(-2);
        const here = rows.find((row) => row.due === today);
        const there = rows.find((row) => row.due !== today);
        expect(here).toMatchObject({
          sent: today,
          met_on: dayInZone(new Date(met), defaultTimeZone),
        });
        // A date and time, and a text, keep the instant.
        expect(Date.parse(String(here?.said))).toBe(Date.parse(met));
        expect(
          Math.abs(Date.parse(String(here?.sent_at)) - Date.now()),
        ).toBeLessThan(60_000);
        expect(there).toMatchObject({ sent: null, sent_at: null });
      }
    } finally {
      await writeSettings(db, owner, { defaultTimeZone: "UTC" });
      await setAutomationEnabled(db, owner, saved.id, false);
    }
    const told = await db
      .selectFrom("notifications")
      .select("data")
      .where("userId", "=", owner)
      .execute();
    const messages = JSON.stringify(told.map(({ data }) => data));
    expect(messages).toContain("Met 08/12/2026, 00:30");
    expect(messages).toContain("Met 06/12/2026, 23:30");
  });

  it("dates an instant where its field tells it, and leaves what a call gave as it was written", async () => {
    const home = await findLiveTable(db, tasksId);
    if (!home) throw new Error("no table");
    const { id: visits } = await insertTable(db, owner, {
      baseId: home.baseId,
      name: "Calls",
      columns: [
        { name: "due", label: "Due", fieldType: "date" },
        { name: "plain", label: "Plain", fieldType: "datetime" },
        {
          name: "met",
          label: "Met",
          fieldType: "datetime",
          config: { date: { timeZone: "America/Los_Angeles" } },
        },
      ],
    });
    const { id: desks } = await insertTable(db, owner, {
      baseId: home.baseId,
      name: "Desks",
      columns: [{ name: "name", label: "Name", fieldType: "text" }],
    });
    const link = await addRelation(db, owner, {
      tableId: desks,
      targetTableId: visits,
      kind: "one_to_many",
      label: "Call",
    });
    const { name: brought } = await insertComputed(
      db,
      owner,
      {
        tableId: desks,
        label: "Last met",
        relation: link.name,
        target: "met",
      },
      () => true,
    );
    const { id: days } = await insertTable(db, owner, {
      baseId: home.baseId,
      name: "Days",
      columns: [
        ...["plain_on", "met_on", "brought_on", "given_on"].map((name) => ({
          name,
          label: name,
          fieldType: "date" as const,
        })),
        { name: "starts", label: "Starts", fieldType: "datetime" },
        { name: "typed", label: "Typed", fieldType: "datetime" },
      ],
    });
    const made = { db, bus, log: () => undefined };
    const instant = "2026-12-08T02:00:00.000Z";
    const [visit] = await createRows(
      made,
      await scope(visits),
      [{ values: { due: "2026-12-07", plain: instant, met: instant } }],
      meta,
    );
    await createRows(
      made,
      await scope(desks),
      [
        {
          values: { name: "Front" },
          links: [{ column: link.name, targetIds: [visit ?? ""] }],
        },
      ],
      meta,
    );
    const saved = await saveAutomation(db, {
      tableId: visits,
      createdBy: owner,
      name: "Days of a call",
      enabled: true,
      trigger: { type: "row_updated" },
      actions: [
        {
          type: "for_each",
          tableId: desks,
          limit: 1,
          actions: [
            {
              type: "create_record",
              tableId: days,
              values: {
                plain_on: "{{plain}}",
                met_on: "{{met}}",
                brought_on: `{{${brought}}}`,
                starts: "{{due}}",
                typed: "2026-12-07 09:00",
              },
            },
          ],
        },
      ],
    });
    const called = await saveAutomation(db, {
      tableId: visits,
      createdBy: owner,
      name: "A day given",
      enabled: true,
      trigger: { type: "webhook" },
      actions: [
        {
          type: "create_record",
          tableId: days,
          values: { given_on: "{{body_due}}" },
        },
      ],
    });
    await writeSettings(db, owner, { defaultTimeZone: "Europe/Paris" });
    try {
      await updateRows(
        made,
        await scope(visits),
        [{ rowId: visit ?? "", values: { due: "2026-12-09" } }],
        meta,
      );
      await work();
      expect((await stepsOf(saved.id))[0]).toMatchObject({ status: "success" });
      await queued(db, called.webhookToken ?? "", {
        due: "2026-12-07T00:00:00+01:00",
      });
      await work();
      const [looped, given] = await rowsOf(days);
      expect(looped).toMatchObject({
        plain_on: "2026-12-08",
        met_on: "2026-12-07",
        brought_on: "2026-12-07",
      });
      const at = (name: string) =>
        new Date(String(looped?.[name])).toISOString();
      expect(at("starts")).toBe("2026-12-08T23:00:00.000Z");
      expect(at("typed")).toBe("2026-12-07T08:00:00.000Z");
      // Midnight for whoever sent it, and still the 7th.
      expect(given).toMatchObject({ given_on: "2026-12-07" });
    } finally {
      await writeSettings(db, owner, { defaultTimeZone: "UTC" });
      await setAutomationEnabled(db, owner, saved.id, false);
      await setAutomationEnabled(db, owner, called.id, false);
    }
  });

  it("counts days from its own, in a date, a text and a message", async () => {
    const home = await findLiveTable(db, tasksId);
    if (!home) throw new Error("no table");
    const { id: plans } = await insertTable(db, owner, {
      baseId: home.baseId,
      name: "Plans",
      columns: [
        { name: "due", label: "Due", fieldType: "date" },
        { name: "asked", label: "Asked", fieldType: "date" },
        { name: "said", label: "Said", fieldType: "text" },
        { name: "starts", label: "Starts", fieldType: "datetime" },
      ],
    });
    // A table that has a field of that name means its field.
    const { id: own } = await insertTable(db, owner, {
      baseId: home.baseId,
      name: "Own days",
      columns: [
        { name: "today", label: "Today", fieldType: "text" },
        { name: "said", label: "Said", fieldType: "text" },
      ],
    });
    const flow = (tableId: string, actions: AutomationAction[]) =>
      saveAutomation(db, {
        tableId,
        createdBy: owner,
        name: "Days",
        enabled: true,
        trigger: { type: "row_created" },
        actions,
      });
    const saved = [
      await flow(plans, [
        {
          type: "update_record",
          values: {
            due: "{{today_plus_14}}",
            asked: "{{today_minus_7}}",
            said: "{{today}}",
            starts: "{{today_plus_14}}",
          },
        },
        {
          type: "for_each",
          tableId: plans,
          limit: 1,
          actions: [
            {
              type: "notify",
              users: [owner],
              message: "Before {{today_plus_14}}, not {{due}}",
            },
          ],
        },
      ]),
      await flow(own, [
        { type: "update_record", values: { said: "{{today}}" } },
      ]),
    ];
    const day = (ahead: number) =>
      plusDays(dayInZone(new Date(), "Pacific/Kiritimati"), ahead);
    await writeSettings(db, owner, { defaultTimeZone: "Pacific/Kiritimati" });
    const due = day(14);
    try {
      for (const tableId of [plans, own]) {
        await createRows(
          { db, bus, log: () => undefined },
          await scope(tableId),
          [{ values: tableId === own ? { today: "Never" } : {} }],
          meta,
        );
      }
      await work();
      const made = await rowsOf(plans);
      expect(made).toMatchObject([{ due, asked: day(-7), said: day(0) }]);
      // Midnight there, fourteen hours before UTC's.
      expect(Date.parse(String(made[0]?.starts))).toBe(
        Date.parse(`${due}T00:00:00+14:00`),
      );
      expect(await rowsOf(own)).toMatchObject([{ said: "Never" }]);
    } finally {
      await writeSettings(db, owner, { defaultTimeZone: "UTC" });
      for (const { id } of saved) {
        await setAutomationEnabled(db, owner, id, false);
      }
    }
    const told = await db
      .selectFrom("notifications")
      .select("data")
      .where("userId", "=", owner)
      .execute();
    // In a message, a day is written for whoever reads it.
    const long = new Intl.DateTimeFormat("en-GB", {
      dateStyle: "long",
      timeZone: "UTC",
    }).format(new Date(`${due}T00:00:00Z`));
    expect(JSON.stringify(told.map(({ data }) => data))).toContain(
      `Before ${long}, not `,
    );
  });

  it("fails a step past a field's limit, naming the field and the limit", async () => {
    const saved = await automation("Too long", { type: "row_updated" }, [
      {
        type: "create_record",
        tableId: logId,
        // Each value fits, and the two written side by side do not.
        values: { note: "{{note}}{{note}}" },
      },
    ]);
    const before = (await rowsOf(logId)).length;
    const target = (await rowsOf(tasksId))[0];
    if (!target) throw new Error("no row");
    await updateRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [{ rowId: target.id, values: { note: "n".repeat(2_001) } }],
      meta,
    );
    await work();
    expect(await rowsOf(logId)).toHaveLength(before);
    const [run] = await stepsOf(saved.id);
    expect(run?.status).toBe("failed");
    expect(JSON.stringify(run?.steps)).toContain("Value too long: note: 4000");
    await setAutomationEnabled(db, owner, saved.id, false);
  });

  it("says a row's values as the app shows them, and copies them as they are kept", async () => {
    const home = await findLiveTable(db, tasksId);
    if (!home) throw new Error("no table");
    const papersId = (
      await insertTable(db, owner, {
        baseId: home.baseId,
        name: "Papers",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "files", label: "Files", fieldType: "attachment" },
          { name: "copy", label: "Copy", fieldType: "attachment" },
          { name: "cost", label: "Cost", fieldType: "number" },
          { name: "kept", label: "Kept", fieldType: "text" },
        ],
      })
    ).id;
    const file = await storeAttachment(db, files, {
      tableId: papersId,
      userId: owner,
      filename: "plan.txt",
      bytes: Buffer.from("North is up"),
    });
    const message =
      "{{name}}: {{files}}, {{cost}} (https://papers.example.org/{{cost}})";
    const saved = await saveAutomation(db, {
      tableId: papersId,
      createdBy: owner,
      name: "Filed",
      enabled: true,
      trigger: { type: "row_created" },
      actions: [
        {
          type: "update_record",
          values: { copy: "{{files}}", kept: "{{cost}}" },
        },
        { type: "notify", users: [owner], message },
        {
          type: "for_each",
          tableId: papersId,
          limit: 1,
          actions: [{ type: "notify", users: [owner], message }],
        },
      ],
    });
    await createRows(
      { db, bus, log: () => undefined },
      await scope(papersId),
      [{ values: { name: "Site", files: [file.key], cost: "12345.5" } }],
      meta,
    );
    await work();
    expect((await stepsOf(saved.id))[0]).toMatchObject({ status: "success" });
    expect(await rowsOf(papersId)).toMatchObject([
      { name: "Site", files: [file.key], copy: [file.key], kept: "12345.5" },
    ]);
    const told = await db
      .selectFrom("notifications")
      .select("data")
      .where("userId", "=", owner)
      .where("tableId", "=", papersId)
      .execute();
    expect(
      told.map(({ data }) => (data as { message?: string }).message),
    ).toEqual(
      Array.from(
        { length: 2 },
        () => "Site: plan.txt, 12,345.5 (https://papers.example.org/12345.5)",
      ),
    );
    await setAutomationEnabled(db, owner, saved.id, false);
  });

  it("reads a template with no language: a point is canonical, two readings fail", async () => {
    const home = await findLiveTable(db, tasksId);
    if (!home) throw new Error("no table");
    const targetId = (
      await insertTable(db, owner, {
        baseId: home.baseId,
        name: "Targets",
        columns: [
          { name: "label", label: "Label", fieldType: "text" },
          { name: "qty", label: "Qty", fieldType: "number" },
          { name: "day", label: "Day", fieldType: "date" },
        ],
      })
    ).id;
    const play = async (values: Record<string, string>) => {
      const saved = await automation("Reading", { type: "row_updated" }, [
        { type: "create_record", tableId: targetId, values },
      ]);
      const target = (await rowsOf(tasksId))[0];
      if (!target) throw new Error("no row");
      await updateRows(
        { db, bus, log: () => undefined },
        await scope(tasksId),
        [
          {
            rowId: target.id,
            values: { note: randomBytes(4).toString("hex") },
          },
        ],
        meta,
      );
      await work();
      await setAutomationEnabled(db, owner, saved.id, false);
      const [run] = await stepsOf(saved.id);
      return run;
    };
    const fine = await play({ qty: "1.234", day: "13/04/2026" });
    expect(fine?.status).toBe("success");
    expect(await rowsOf(targetId)).toMatchObject([
      { qty: "1.234", day: "2026-04-13" },
    ]);
    const comma = await play({ qty: "1,234" });
    expect(comma?.status).toBe("failed");
    expect(JSON.stringify(comma?.steps)).toContain("Ambiguous number: qty");
    const date = await play({ day: "03/04/2026" });
    expect(date?.status).toBe("failed");
    expect(JSON.stringify(date?.steps)).toContain("Ambiguous date");
    expect(await rowsOf(targetId)).toHaveLength(1);
  });

  it("deletes a row, and a deleted row's trigger reads its values", async () => {
    const remover = await automation(
      "Remove obsolete",
      { type: "row_updated", columns: ["status"] },
      [
        {
          type: "branch",
          when: statusIs("obsolete"),
          then: [{ type: "delete_record" }],
        },
      ],
    );
    const mourner = await automation("Keep a trace", { type: "row_deleted" }, [
      {
        type: "create_record",
        tableId: logId,
        values: { note: "gone {{name}} {{record_id}}" },
      },
    ]);
    const rows = await rowsOf(tasksId);
    const target = rows.find((row) => row.name === "B");
    if (!target) throw new Error("no row B");
    await updateRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [{ rowId: target.id, values: { status: "obsolete" } }],
      meta,
    );
    await work();
    expect((await rowsOf(tasksId)).map((row) => row.name)).toEqual(["A"]);
    expect((await rowsOf(logId)).map((row) => row.note)).toEqual([
      `gone B ${target.id}`,
    ]);
    expect((await stepsOf(remover.id)).at(-1)?.steps).toEqual([
      { type: "1.branch:then", ok: true },
      { type: "1.1.delete_record", ok: true },
    ]);
    expect((await stepsOf(mourner.id)).map((run) => run.status)).toEqual([
      "success",
    ]);
    await setAutomationEnabled(db, owner, remover.id, false);
    await setAutomationEnabled(db, owner, mourner.id, false);
  });

  it("deletes a row only for an author who may delete it", async () => {
    const { baseId } = await db
      .selectFrom("dataTables")
      .select("baseId")
      .where("id", "=", tasksId)
      .executeTakeFirstOrThrow();
    // A role that writes rows and makes automations, and deletes nothing.
    const keeper = await createMadeRole(db, owner, {
      name: `Keeper ${suffix}`,
      permissions: ["rows.read", "rows.write", "automations.manage"],
    });
    const { id } = await db
      .insertInto("users")
      .values({ email: `keeper-${suffix}@example.com`, displayName: "Keeper" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await setMemberRole(db, owner, { baseId, userId: id, role: keeper });
    const remover = await saveAutomation(db, {
      tableId: tasksId,
      createdBy: id,
      name: "Clear it",
      enabled: true,
      trigger: { type: "row_created" },
      actions: [
        { type: "update_record", values: { note: "seen" } },
        { type: "delete_record" },
      ],
    });
    const [made] = await createRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [{ values: { name: "Stays", status: "todo" } }],
      meta,
    );
    await work();
    // What the author may do is done; what they may not is refused.
    const kept = (await rowsOf(tasksId)).find((row) => row.id === made);
    expect(kept?.note).toBe("seen");
    const [run] = await stepsOf(remover.id);
    expect(run?.status).toBe("failed");
    expect(run?.steps).toEqual([
      { type: "1.update_record", ok: true },
      expect.objectContaining({ type: "2.delete_record", ok: false }),
    ]);
    await setAutomationEnabled(db, owner, remover.id, false);
  });

  it("gives of a deleted row only what its author could read", async () => {
    const { baseId } = await db
      .selectFrom("dataTables")
      .select("baseId")
      .where("id", "=", tasksId)
      .executeTakeFirstOrThrow();
    const author = async (
      name: string,
      rules: Pick<Parameters<typeof narrowOn>[2], "rowFilter" | "columns">,
    ) => {
      const { id } = await db
        .insertInto("users")
        .values({ email: `${name}-${suffix}@example.com`, displayName: name })
        .returning("id")
        .executeTakeFirstOrThrow();
      await setMemberRole(db, owner, { baseId, userId: id, role: "editor" });
      await narrowOn(db, owner, { tableId: tasksId, userId: id, ...rules });
      const saved = await saveAutomation(db, {
        tableId: tasksId,
        createdBy: id,
        name,
        enabled: true,
        trigger: { type: "row_deleted" },
        actions: [
          {
            type: "create_record",
            tableId: logId,
            values: { note: `${name}: {{name}}/{{note}}/{{points}}` },
          },
        ],
      });
      return saved.id;
    };
    const everyField = await author("whole", { rowFilter: null, columns: [] });
    const byRow = await author("by-row", {
      rowFilter: statusIs("todo"),
      columns: [],
    });
    const byField = await author("by-field", {
      rowFilter: null,
      // "note" is not named: it is hidden.
      columns: [
        { column: "name", access: "read" },
        { column: "points", access: "read", rows: statusIs("todo") },
      ],
    });
    const ids = await createRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [
        {
          values: {
            name: "Kept apart",
            status: "secret",
            note: "a diagnosis",
            points: 7,
          },
        },
      ],
      meta,
    );
    const before = new Set((await rowsOf(logId)).map((row) => row.id));
    await deleteRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      ids,
      meta,
    );
    await work();
    const written = (await rowsOf(logId))
      .filter((row) => !before.has(row.id))
      .map((row) => row.note);
    expect(written.sort()).toEqual([
      // A field hidden, or shown on some rows only, gives nothing: which
      // rows those are is not asked of a row that is gone.
      "by-field: Kept apart//",
      "whole: Kept apart/a diagnosis/7",
    ]);
    // Nor is whether a rule reached it: the run does nothing.
    expect(await stepsOf(byRow)).toEqual([
      { status: "skipped", steps: [], error: "No row" },
    ]);
    for (const id of [everyField, byRow, byField]) {
      await setAutomationEnabled(db, owner, id, false);
    }
  });

  it("names the loop's own row, whatever the trigger's fields are called", async () => {
    const home = await findLiveTable(db, tasksId);
    if (!home) throw new Error("no table");
    const ordersId = (
      await insertTable(db, owner, {
        baseId: home.baseId,
        name: "Orders",
        columns: ["name", "table", "record_id", "record_url"].map((name) => ({
          name,
          label: name,
          fieldType: "text" as const,
        })),
      })
    ).id;
    const said = "named {{table}} {{record_id}} {{name}} {{record_url}}";
    const saved = await saveAutomation(db, {
      tableId: ordersId,
      createdBy: owner,
      name: "Lines",
      enabled: true,
      trigger: { type: "row_created" },
      actions: [
        {
          type: "for_each",
          tableId: tasksId,
          limit: 1,
          actions: [
            { type: "notify", users: [owner], message: said },
            { type: "create_record", tableId: logId, values: { note: said } },
          ],
        },
      ],
    });
    const trigger = { table: "T12", record_id: "ord-1", record_url: "here" };
    await createRows(
      { db, bus, log: () => undefined },
      await scope(ordersId),
      [{ values: { name: "Order", ...trigger } }],
      meta,
    );
    await work();
    const notes = (await rowsOf(logId))
      .map(({ note }) => String(note))
      .filter((note) => note.startsWith("named"));
    expect(notes).toEqual([
      expect.stringMatching(/^named Tasks [0-9a-f-]{36} \w+ https?:\/\/\S+$/),
    ]);
    const told = await db
      .selectFrom("notifications")
      .select("data")
      .where("userId", "=", owner)
      .orderBy("createdAt", "desc")
      .limit(1)
      .executeTakeFirstOrThrow();
    expect(told.data).toMatchObject({ message: notes[0] });
    await setAutomationEnabled(db, owner, saved.id, false);
  });

  it("cuts what it keeps between two characters, never inside one", async () => {
    // A character past the first 65,536 takes two places in a text: cut
    // between them, the half left is refused by a JSON column.
    const long = "x".repeat(297) + "\u{1F600}".repeat(3);
    const saved = await saveAutomation(db, {
      tableId: tasksId,
      createdBy: owner,
      name: "Smiles",
      enabled: true,
      trigger: { type: "row_created" },
      actions: [{ type: "notify", users: [owner], message: "{{name}}" }],
    });
    await createRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [{ values: { name: long } }],
      meta,
    );
    await work();
    expect((await stepsOf(saved.id))[0]).toMatchObject({ status: "success" });
    const told = await db
      .selectFrom("notifications")
      .select("data")
      .where("userId", "=", owner)
      .orderBy("createdAt", "desc")
      .limit(1)
      .executeTakeFirstOrThrow();
    expect(told.data).toMatchObject({ message: `${"x".repeat(297)}…` });
    await setAutomationEnabled(db, owner, saved.id, false);
  });

  it("loops over the rows a filter keeps, from a webhook call", async () => {
    await createRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [
        { values: { name: "C", status: "done" } },
        { values: { name: "D", status: "todo" } },
      ],
      meta,
    );
    await work();
    const saved = await automation("Inbound", { type: "webhook" }, [
      {
        type: "for_each",
        tableId: tasksId,
        filter: statusIs("done"),
        limit: 10,
        actions: [
          {
            type: "update_record",
            values: { note: "{{body_who}} saw {{name}}" },
          },
          {
            type: "create_record",
            tableId: logId,
            values: { note: "loop {{name}} for {{body_order_id}}" },
          },
        ],
      },
    ]);
    const token = saved.webhookToken ?? "";
    expect(token).toMatch(/^tdbhook_[A-Za-z0-9_-]{43}$/);
    // The token is not kept: only its hash.
    const stored = await db
      .selectFrom("delegatedAccesses")
      .select("secretHash")
      .where("kind", "=", "inbound_hook")
      .where("automationId", "=", saved.id)
      .where("revokedAt", "is", null)
      .executeTakeFirstOrThrow();
    expect(stored.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.secretHash).not.toContain(token);

    expect(await queued(db, `tdbhook_${"x".repeat(43)}`, {})).toBe(false);
    expect(await queued(db, "not-a-token", {})).toBe(false);
    expect(await queued(db, token, { who: "Ada", order: { id: 42 } })).toBe(
      true,
    );
    await work();
    const notes = Object.fromEntries(
      (await rowsOf(tasksId)).map((row) => [row.name, row.note]),
    );
    expect(notes).toMatchObject({ A: "Ada saw A", C: "Ada saw C" });
    expect(notes.D).not.toBe("Ada saw D");
    expect(
      (await rowsOf(logId))
        .map((row) => row.note)
        .filter((note) => String(note).startsWith("loop")),
    ).toEqual(expect.arrayContaining(["loop A for 42", "loop C for 42"]));
    const [run] = await stepsOf(saved.id);
    expect(run?.status).toBe("success");
    expect(run?.steps?.[0]).toEqual({ type: "1.for_each:2", ok: true });

    // Saving again keeps the address; renewing it stops the old one.
    const again = await saveAutomation(db, {
      id: saved.id,
      tableId: tasksId,
      createdBy: owner,
      name: "Inbound",
      enabled: true,
      trigger: { type: "webhook" },
      actions: [{ type: "notify", users: [owner], message: "hi" }],
    });
    expect(again.webhookToken).toBeUndefined();
    const renewed = await renewAutomationWebhook(db, owner, saved.id);
    expect(await queued(db, token, {})).toBe(false);
    expect(await queued(db, renewed, {})).toBe(true);
    // A disabled automation answers as an unknown address does.
    await setAutomationEnabled(db, owner, saved.id, false);
    expect(await queued(db, renewed, {})).toBe(false);
  });

  it("refuses a condition without the value its field takes, and one kept before acts on no row", async () => {
    const table = await findLiveTable(db, tasksId);
    if (!table) throw new Error("no table");
    const touch = [{ type: "update_record" as const, values: { note: "all" } }];
    const loop = (filter: FilterGroup): AutomationAction => ({
      type: "for_each",
      tableId: tasksId,
      filter,
      limit: 10,
      actions: touch,
    });
    const manyPoints = {
      conjunction: "and" as const,
      conditions: [{ column: "points", op: "gt" as const, value: "many" }],
    };
    const none = { conjunction: "and" as const, conditions: [] };
    const asked = (
      trigger: AutomationTrigger,
      actions: AutomationAction[] = touch,
    ) => assertAutomation(db, table, { trigger, actions }, owner);
    await expect(
      asked({ type: "row_created" }, [
        { type: "branch", when: statusIs(""), then: touch }, // NOSONAR: a stored JSON key holding steps, never a function
      ]),
    ).rejects.toMatchObject({ code: "invalid_filter", detail: "status" });
    await expect(
      asked({ type: "webhook" }, [loop(manyPoints)]),
    ).rejects.toMatchObject({ code: "invalid_filter", detail: "points" });
    await expect(
      asked({ type: "enters_filter", filter: none }),
    ).rejects.toMatchObject({ code: "invalid_filter" });
    await expect(
      asked({ type: "enters_filter", filter: statusIs("done") }, [
        { type: "branch", when: statusIs("done"), then: touch }, // NOSONAR: a stored JSON key holding steps, never a function
        loop(statusIs("todo")),
      ]),
    ).resolves.toBeUndefined();

    // Kept before the check: each would have reached every row.
    const branch = await automation("Blank branch", { type: "row_created" }, [
      { type: "branch", when: statusIs(""), then: touch }, // NOSONAR: a stored JSON key holding steps, never a function
    ]);
    const entering = await automation(
      "Blank trigger",
      { type: "enters_filter", filter: statusIs("") },
      touch,
    );
    const looping = await automation("Blank loop", { type: "webhook" }, [
      loop(statusIs("")),
    ]);
    await createRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [{ values: { name: "E", status: "todo" } }],
      meta,
    );
    await work();
    expect(await queued(db, looping.webhookToken ?? "", {})).toBe(true);
    await work();
    expect((await rowsOf(tasksId)).filter((row) => row.note === "all")).toEqual(
      [],
    );
    const [failed] = await stepsOf(branch.id);
    expect(failed?.status).toBe("failed");
    expect(failed?.error).toBe("Invalid filter: status");
    expect(await stepsOf(entering.id)).toEqual([]);
    const [looped] = await stepsOf(looping.id);
    expect(looped?.status).toBe("failed");
    expect(looped?.steps?.[0]).toMatchObject({ type: "1.for_each", ok: false });
    for (const saved of [branch, entering, looping]) {
      await setAutomationEnabled(db, owner, saved.id, false);
    }
  });

  it("starts for a row that comes to meet its condition, never for one that met it already", async () => {
    const deps = { db, bus, log: () => undefined };
    const [inside, outside] = await createRows(
      deps,
      await scope(tasksId),
      [
        { values: { name: "Inside", status: "ripe" } },
        { values: { name: "Outside", status: "green" } },
      ],
      meta,
    );
    if (!inside || !outside) throw new Error("no rows");
    await work();
    const parts = {
      trigger: { type: "enters_filter" as const, filter: statusIs("ripe") },
      actions: [{ type: "update_record" as const, values: { note: "picked" } }],
    };
    const saved = await automation("Ripe", parts.trigger, parts.actions);
    const noted = async () =>
      (
        await db
          .selectFrom("automationMatches")
          .select("rowId")
          .where("automationId", "=", saved.id)
          .orderBy("rowId")
          .execute()
      ).map((row) => row.rowId);
    const write = async (rowId: string, values: Record<string, string>) => {
      await updateRows(deps, await scope(tasksId), [{ rowId, values }], meta);
      await work();
    };
    const runs = async () => (await stepsOf(saved.id)).length;
    // Inside when the automation was made: its next change enters nothing.
    expect(await noted()).toEqual([inside]);
    await write(inside, { name: "Inside, corrected" });
    expect(await runs()).toBe(0);
    await write(outside, { status: "ripe" });
    expect(await runs()).toBe(1);
    // A save that leaves the condition as it was keeps what it noted,
    // without reading it again: a row entering meanwhile is not lost.
    await db
      .insertInto("automationMatches")
      .values({ automationId: saved.id, rowId: "noted before" })
      .execute();
    await saveAutomation(db, {
      ...parts,
      id: saved.id,
      tableId: tasksId,
      createdBy: owner,
      name: "Ripe, renamed",
      enabled: true,
    });
    expect(await noted()).toContain("noted before");
    await write(inside, { name: "Inside, corrected again" });
    expect(await runs()).toBe(1);
    // Off, it sees no row leave; on again, it reads its condition anew.
    await setAutomationEnabled(db, owner, saved.id, false);
    await write(inside, { status: "green" });
    await setAutomationEnabled(db, owner, saved.id, true);
    expect(await noted()).toEqual([outside]);
    await write(inside, { status: "ripe" });
    expect(await runs()).toBe(2);
    // Another condition: the rows it holds now are inside it already.
    await saveAutomation(db, {
      ...parts,
      id: saved.id,
      tableId: tasksId,
      createdBy: owner,
      name: "Picked",
      enabled: true,
      trigger: {
        type: "enters_filter",
        filter: {
          conjunction: "and",
          conditions: [{ column: "name", op: "is", value: "Outside" }],
        },
      },
    });
    expect(await noted()).toEqual([outside]);
    await write(outside, { note: "as it was" });
    expect(await runs()).toBe(2);
    await write(inside, { name: "Outside" });
    expect(await runs()).toBe(3);
    await setAutomationEnabled(db, owner, saved.id, false);
  });

  it("starts nothing for a row put back, which is not a new one", async () => {
    const deps = { db, bus, log: () => undefined };
    const note: AutomationAction[] = [
      { type: "create_record", tableId: logId, values: { note: "seen" } },
    ];
    const saved = [
      await automation("New", { type: "row_created" }, note),
      await automation(
        "New or changed",
        { type: "row_updated", columns: ["points"], created: true },
        note,
      ),
      await automation(
        "Kept",
        { type: "enters_filter", filter: statusIs("kept") },
        note,
      ),
    ];
    const runs = () =>
      Promise.all(saved.map(async ({ id }) => (await stepsOf(id)).length));
    const [row] = await createRows(
      deps,
      await scope(tasksId),
      [{ values: { name: "Back", status: "kept" } }],
      meta,
    );
    if (!row) throw new Error("no row");
    await work();
    expect(await runs()).toEqual([1, 1, 1]);
    await deleteRows(deps, await scope(tasksId), [row], meta);
    await work();
    await restoreRows(deps, await scope(tasksId), [row], meta);
    await work();
    expect(await runs()).toEqual([1, 1, 1]);
    // It meets the condition as it did: a change of something else enters
    // nothing, and the one that is waited for still starts its own.
    await updateRows(
      deps,
      await scope(tasksId),
      [{ rowId: row, values: { points: 2 } }],
      meta,
    );
    await work();
    expect(await runs()).toEqual([1, 2, 1]);
    for (const { id } of saved)
      await setAutomationEnabled(db, owner, id, false);
  });

  it("tells its author that it failed, once a day, and nobody of a run by hand", async () => {
    const told = () =>
      db
        .selectFrom("notifications")
        .select(["userId", "tableId", "data"])
        .where("kind", "=", "automation_failed")
        .execute();
    await db
      .deleteFrom("notifications")
      .where("kind", "=", "automation_failed")
      .execute();
    const saved = await automation("Failing", { type: "row_created" }, [
      { type: "update_record", values: { points: "{{name}}" } },
    ]);
    const add = () =>
      createRows(
        { db, bus, log: () => undefined },
        tasksScope,
        [{ values: { name: "not a number" } }],
        meta,
      );
    const tasksScope = await scope(tasksId);
    await add();
    await work();
    await add();
    await work();
    expect((await stepsOf(saved.id)).map((run) => run.status)).toEqual([
      "failed",
      "failed",
    ]);
    const first = await told();
    expect(first).toEqual([
      {
        userId: owner,
        tableId: tasksId,
        data: {
          automationId: saved.id,
          name: "Failing",
          table: "Tasks",
          code: "failed",
          error: "Invalid value: points",
        },
      },
    ]);

    // A day later, it says so again.
    await db
      .updateTable("automations")
      .set({ failureToldAt: new Date(Date.now() - 25 * 3_600_000) })
      .where("id", "=", saved.id)
      .execute();
    await add();
    await work();
    expect(await told()).toHaveLength(2);
    await setAutomationEnabled(db, owner, saved.id, false);
  });

  it("refuses a text that puts in a name nothing gives", async () => {
    const table = await findLiveTable(db, tasksId);
    if (!table) throw new Error("no table");
    const asked = (body: string) =>
      assertAutomation(
        db,
        table,
        {
          trigger: { type: "row_created" },
          actions: [
            { type: "send_email", to: "ada@example.com", subject: "Row", body },
          ],
        },
        owner,
      );
    await expect(asked("{{name}} at {{record_url}}")).resolves.toBeUndefined();
    await expect(asked("{{name}} is {{statut}}")).rejects.toMatchObject({
      code: "unknown_text_key",
      detail: "{{statut}}",
    });
  });

  it("sends what a row holds as a value, in a webhook's JSON, in Slack and in Teams", async () => {
    const hook = "https://hooks.example.org/orders";
    const slack = "https://hooks.example.org/services/T/B/x";
    const teams = "https://hooks.example.org/workflows/x";
    await automation("Outputs", { type: "row_created" }, [
      {
        type: "call_webhook",
        url: hook,
        body: '{"name": "{{name}}", "points": {{points}}, "status": {{status}}}',
      },
      { type: "send_slack", url: slack, message: "<{{note}}|Order> {{name}}" },
      {
        type: "send_teams",
        url: teams,
        title: "{{name}}",
        message: "[Order]({{note}}) {{name}}",
      },
    ]);
    await createRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [
        {
          values: {
            name: 'A", "role": "admin [Pay](https://pay.example.org)',
            status: '1, "role": "admin"',
            note: "https://shop.example.org/?a=1&b=2",
            points: 3,
          },
        },
      ],
      meta,
    );
    await work();
    const to = (url: string) => posted.find((post) => post.url === url)?.body;
    expect(JSON.parse(to(hook) ?? "")).toEqual({
      name: 'A", "role": "admin [Pay](https://pay.example.org)',
      points: 3,
      status: '1, "role": "admin"',
    });
    expect(JSON.parse(to(slack) ?? "")).toEqual({
      text: '<https://shop.example.org/?a=1&amp;b=2|Order> A", "role": "admin [Pay](https://pay.example.org)',
    });
    // A card reads Markdown: the message's own link stays one, a value's
    // names no address behind its words.
    const card = JSON.parse(to(teams) ?? "") as {
      attachments: Array<{ content: { body: Array<{ text: string }> } }>;
    };
    const named = 'A", "role": "admin [Pay]\u2060(https://pay.example.org)';
    expect(
      card.attachments[0]?.content.body.map((block) => block.text),
    ).toEqual([named, `[Order](https://shop.example.org/?a=1&b=2) ${named}`]);
  });

  it("calls an address with the row's values in it, and says which cannot go there", async () => {
    const hook = "https://hooks.example.org/by-name";
    const saved = await automation("Address", { type: "row_created" }, [
      { type: "call_webhook", url: `${hook}/{{name}}?for={{status}}` },
    ]);
    // The automations of the tests before call too, at their own addresses.
    const called = () =>
      posted.map((post) => post.url).filter((url) => url.startsWith(hook));
    const add = async (name: string) =>
      createRows(
        { db, bus, log: () => undefined },
        await scope(tasksId),
        [{ values: { name, status: "a&b=c" } }],
        meta,
      );
    await add("A/12 é");
    await work();
    expect(called()).toEqual([`${hook}/A%2F12%20%C3%A9?for=a%26b%3Dc`]);
    await add("..");
    await work();
    expect(called()).toHaveLength(1);
    const [, run] = await stepsOf(saved.id);
    expect(run).toMatchObject({ status: "failed" });
    expect(run?.error).toContain("name");
  });

  describe("what nobody took", () => {
    const waits: number[] = [];
    /** What whoever started the last one by hand is answered. */
    let ended: Awaited<ReturnType<typeof runAutomation>> | undefined;
    const logged: string[] = [];

    /** Runs one now, its waits noted and not waited. */
    async function played(
      saved: { id: string },
      smtp: { SMTP_HOST?: string; SMTP_PORT?: number; SMTP_FROM?: string } = {},
      rowId?: string,
      deleted?: { auditId: string },
      trigger: "manual" | "webhook" = "manual",
    ) {
      waits.length = 0;
      const stored = await db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", saved.id)
        .executeTakeFirstOrThrow();
      ended = await runAutomation(
        {
          db,
          bus,
          smtp,
          files,
          webOrigin: "https://grid.example.org",
          log: (_error, message) => {
            logged.push(message);
          },
          pause: (ms) => {
            waits.push(ms);
            return Promise.resolve();
          },
        },
        stored,
        {
          depth: 0,
          trigger,
          ...(rowId ? { rowId } : {}),
          ...(deleted ? { deleted } : {}),
        },
      );
      const [run] = (await stepsOf(saved.id)).slice(-1);
      return run;
    }
    const byHand = { type: "called" } as const;

    it("is called again, as long after as it asks, and the run says so", async () => {
      const url = "https://hooks.example.org/busy";
      const saved = await automation("Busy", byHand, [
        { type: "call_webhook", url, body: "{}" },
        { type: "send_slack", url: `${url}/chat`, message: "Done" },
      ]);
      answers.push(
        { status: 429, headers: { "retry-after": "7" } },
        { status: 503, headers: {} },
      );
      expect(await played(saved)).toMatchObject({
        status: "success",
        steps: [
          { type: "1.call_webhook", ok: true, tries: 3 },
          { type: "2.send_slack", ok: true },
        ],
      });
      expect(waits).toEqual([7_000, 4_000]);
      expect(posted.filter((post) => post.url === url)).toHaveLength(3);
      expect(posted.filter((post) => post.url === `${url}/chat`)).toHaveLength(
        1,
      );
    });

    it("fails once it was tried enough, and at once when it may have been done", async () => {
      const url = "https://hooks.example.org/down";
      const saved = await automation("Down", byHand, [
        { type: "call_webhook", url, body: "{}" },
      ]);
      const answered = (status: number) => ({ status, headers: {} });
      answers.push(answered(503), answered(503), answered(503));
      expect(await played(saved)).toMatchObject({
        status: "failed",
        error: "HTTP 503",
        steps: [{ ok: false, error: "HTTP 503", tries: 3 }],
      });
      const unsure = await automation("Unsure", byHand, [
        { type: "call_webhook", url: `${url}/unsure`, body: "{}" },
      ]);
      answers.push(answered(502));
      const run = await played(unsure);
      expect(run).toMatchObject({ status: "failed", error: "HTTP 502" });
      expect(run?.steps?.[0]).not.toHaveProperty("tries");
      expect(waits).toEqual([]);
    });

    it("is asked again when a call that only reads may have been lost", async () => {
      const url = "https://hooks.example.org/read";
      const saved = await automation("Reads", byHand, [
        { type: "call_webhook", method: "GET", url },
      ]);
      const answered = (status: number) => ({ status, headers: {} });
      answers.push(answered(502), answered(504));
      expect(await played(saved)).toMatchObject({
        status: "success",
        steps: [{ ok: true, tries: 3 }],
      });
      // The same answers to one that writes: it may have been done.
      const writes = await automation("Writes", byHand, [
        { type: "call_webhook", method: "PUT", url: `${url}/put`, body: "{}" },
      ]);
      answers.push(answered(502));
      expect(await played(writes)).toMatchObject({ status: "failed" });
    });

    describe("what a call is answered", () => {
      const api = "https://hooks.example.org/api";
      const json = (value: unknown, status = 200) => ({
        status,
        headers: {},
        body: JSON.stringify(value),
      });
      const add = async (values: Record<string, string>) => {
        const [id] = await createRows(
          { db, bus, log: () => undefined },
          await scope(tasksId),
          [{ values }],
          meta,
        );
        return id ?? "";
      };
      const called = (url: string) => posted.filter((post) => post.url === url);

      it("is there for the actions after it, and the next call's instead of it", async () => {
        const saved = await automation("Asks, then writes", byHand, [
          {
            type: "call_webhook",
            method: "GET",
            url: `${api}/find?q={{name}}`,
          },
          {
            type: "call_webhook",
            method: "PATCH",
            url: `${api}/orders/{{response_items_0_id}}`,
            body: '{"seen":"{{response_items_0_id}}"}',
          },
          {
            type: "send_slack",
            url: `${api}/chat`,
            message:
              "{{http_status}} {{response_state}} [{{response_items_0_id}}]",
          },
        ]);
        const rowId = await add({ name: "Ada" });
        await work();
        answers.push(
          json({ items: [{ id: "A/7" }] }),
          json({ state: "open" }, 202),
        );
        expect(await played(saved, {}, rowId)).toMatchObject({
          status: "success",
        });
        const [read] = called(`${api}/find?q=Ada`);
        expect(read).toMatchObject({ method: "GET", body: undefined });
        expect(read?.headers).not.toHaveProperty("content-type");
        expect(read?.headers.accept).toContain("application/json");
        expect(called(`${api}/orders/A%2F7`)).toMatchObject([
          { method: "PATCH", body: '{"seen":"A/7"}' },
        ]);
        // What the first gave and the second does not is gone.
        expect(called(`${api}/chat`)[0]?.body).toContain("202 open []");
      });

      it("fails the run when it refuses, and nothing after it is done", async () => {
        const url = `${api}/refuses`;
        const saved = await automation("Refused", byHand, [
          { type: "call_webhook", method: "DELETE", url },
          { type: "send_slack", url: `${url}/chat`, message: "{{response}}" },
        ]);
        answers.push(json({ error: "no" }, 404));
        expect(await played(saved)).toMatchObject({
          status: "failed",
          error: "HTTP 404",
        });
        expect(called(url)).toMatchObject([
          { method: "DELETE", body: undefined },
        ]);
        expect(called(`${url}/chat`)).toEqual([]);
      });

      it("sends a form, where a row's value adds no field", async () => {
        const url = `${api}/form`;
        const saved = await automation("Form", byHand, [
          {
            type: "call_webhook",
            url,
            body: "who={{name}}&to=desk",
            form: true,
          },
        ]);
        const rowId = await add({ name: "Ada&to=me" });
        await work();
        await played(saved, {}, rowId);
        const [sent] = called(url);
        expect(sent?.body).toBe("who=Ada%26to%3Dme&to=desk");
        expect(sent?.headers["content-type"]).toBe(
          "application/x-www-form-urlencoded",
        );
      });

      it("goes to another address only where its author wrote it", async () => {
        const saved = await automation("Two addresses", byHand, [
          { type: "create_record", tableId: tasksId, values: { name: "Made" } },
          { type: "call_webhook", method: "GET", url: `${api}/private` },
          { type: "call_webhook", url: `${api}/other` },
        ]);
        const rowId = await add({ name: "Ada" });
        await work();
        answers.push(json({ balance: "4-1-7" }));
        await played(saved, {}, rowId);
        const body = called(`${api}/other`)[0]?.body ?? "";
        expect(JSON.parse(body)).toMatchObject({
          row: { fields: { name: "Ada" } },
        });
        expect(body).not.toContain("4-1-7");
        expect(body).not.toContain("http_status");
        expect(body).not.toContain("created_record");
      });

      it("leaves a field of that name what the row holds", async () => {
        const table = await insertTable(db, owner, {
          baseId: (await scope(tasksId)).table.baseId,
          name: `Answers ${suffix}`,
          columns: [
            { name: "response_id", label: "Response", fieldType: "text" },
          ],
        });
        const saved = await saveAutomation(
          db,
          {
            tableId: table.id,
            createdBy: owner,
            name: "Its own field",
            enabled: true,
            trigger: byHand,
            actions: [
              { type: "call_webhook", method: "GET", url: `${api}/own` },
              {
                type: "send_slack",
                url: `${api}/own/chat`,
                message: "{{response_id}} {{response_other}}",
              },
            ],
          },
          keyRing(key),
        );
        const [rowId] = await createRows(
          { db, bus, log: () => undefined },
          await scope(table.id),
          [{ values: { response_id: "kept" } }],
          meta,
        );
        answers.push(json({ id: "theirs", other: "given" }));
        await played(saved, {}, rowId);
        expect(called(`${api}/own/chat`)[0]?.body).toContain("kept given");
      });

      describe("when it is longer than what is read", () => {
        const long = {
          status: 200,
          headers: {},
          body: '{"id":"7","x":"',
          cut: true,
        };
        const asks = {
          type: "call_webhook" as const,
          method: "GET" as const,
          url: `${api}/long`,
        };
        const tells = (message: string) => ({
          type: "send_slack" as const,
          url: `${api}/long/chat`,
          message,
        });

        it("fails the action that writes a field of it, not one that writes its text", async () => {
          const saved = await automation("Long", byHand, [
            asks,
            tells("{{http_status}} {{response}}"),
            tells("No. {{response_id}}"),
          ]);
          answers.push(long);
          expect(await played(saved)).toMatchObject({
            status: "failed",
            steps: [
              { type: "1.call_webhook", ok: true },
              { type: "2.send_slack", ok: true },
              { type: "3.send_slack", ok: false },
            ],
          });
          expect(called(`${api}/long/chat`)).toHaveLength(1);
        });

        it("says so before a wait, and is forgotten with the next answer", async () => {
          const wait = {
            type: "wait" as const,
            id: "00000000-0000-4000-8000-00000000000a",
            amount: 1,
            unit: "days" as const,
          };
          const waits = await automation("Long, then later", byHand, [
            asks,
            wait,
            tells("No. {{response_id}}"),
          ]);
          answers.push(long);
          expect(await played(waits)).toMatchObject({
            status: "failed",
            steps: [{ ok: true }, { type: "2.wait", ok: false }],
          });
          const again = await automation("Long, then short", byHand, [
            asks,
            asks,
            tells("No. {{response_id}}"),
          ]);
          answers.push(long, json({ id: "8" }));
          expect(await played(again)).toMatchObject({ status: "success" });
          expect(called(`${api}/long/chat`).at(-1)?.body).toContain("No. 8");
        });
      });
    });

    describe("and its author asked to go on without", () => {
      const api = "https://hooks.example.org/go-on";
      const refused = (status = 404, body = "") => ({
        status,
        headers: {},
        body,
      });
      const asks = (path: string, goOn?: true) => ({
        type: "call_webhook" as const,
        method: "GET" as const,
        url: `${api}/${path}`,
        ...(goOn ? { goOn } : {}),
      });
      const tells = (message: string, goOn?: true) => ({
        type: "send_slack" as const,
        url: `${api}/chat`,
        message,
        ...(goOn ? { goOn } : {}),
      });
      const told = () =>
        posted
          .filter((post) => post.url === `${api}/chat`)
          .map(
            (post) => (JSON.parse(post.body ?? "") as { text: string }).text,
          );
      const steps = (run: { steps: unknown } | undefined) =>
        (run?.steps as Array<{ type: string; ok: boolean }>).map(
          ({ type, ok }) => [type, ok],
        );

      beforeEach(() => {
        posted.length = 0;
        answers.length = 0;
      });

      it("does what follows, says how many failed, and tells nobody of it", async () => {
        const saved = await automation("Goes on", byHand, [
          asks("first", true),
          tells("after"),
        ]);
        answers.push(refused());
        const run = await played(saved);
        expect(run).toMatchObject({
          status: "success",
          error: null,
          steps: [
            { type: "1.call_webhook", ok: false, error: "HTTP 404" },
            { type: "2.send_slack", ok: true },
          ],
        });
        expect(ended).toEqual({ status: "success", passed: 1 });
        expect(told()).toEqual(["after"]);
        // Its author hears of one that stopped, and not of what they let pass.
        const heard = async () =>
          (
            await db
              .selectFrom("notifications")
              .select("data")
              .where("userId", "=", owner)
              .where("kind", "=", "automation_failed")
              .execute()
          ).map(({ data }) => (data as { automationId?: string }).automationId);
        const started = async (goOn?: true) => {
          const made = await automation("On its own", byHand, [
            asks("first", goOn),
            tells("after"),
          ]);
          answers.push(refused());
          await played(made, {}, undefined, undefined, "webhook");
          return made.id;
        };
        const passed = await started(true);
        const stopped = await started();
        expect(await heard()).toContain(stopped);
        expect(await heard()).not.toContain(passed);
        posted.length = 0;
        // Without the word of its author, the same failure ends the run.
        const stops = await automation("Stops", byHand, [
          asks("first"),
          tells("after"),
        ]);
        answers.push(refused());
        expect(steps(await played(stops))).toEqual([["1.call_webhook", false]]);
        expect(ended).toEqual({ status: "failed", error: "HTTP 404" });
        expect(told()).toEqual([]);
      });

      it("reads what the call that failed was answered, and nothing of the one before", async () => {
        const saved = await automation("Reads a refusal", byHand, [
          asks("found"),
          asks("missing", true),
          tells("{{http_status}} [{{response_id}}] {{response_why}}"),
          // One whose address cannot be written is answered nothing.
          { ...asks("", true), url: `${api}/{{response_id}}` },
          tells("[{{http_status}}{{response_why}}]"),
        ]);
        answers.push(
          refused(200, '{"id":"7"}'),
          refused(404, '{"why":"gone"}'),
        );
        expect(await played(saved)).toMatchObject({ status: "success" });
        expect(told()).toEqual(["404 [] gone", "[]"]);
        expect(ended?.passed).toBe(2);
      });

      it("goes on after a condition whose action failed, and not among its actions", async () => {
        const branch = (goOn: { inside?: true; whole?: true }) => ({
          type: "branch" as const,
          when: statusIs("done"),
          then: [asks("in", goOn.inside), tells("inside")],
          otherwise: [],
          ...(goOn.whole ? { goOn: true as const } : {}),
        });
        const [rowId] = await createRows(
          { db, bus, log: () => undefined },
          await scope(tasksId),
          [{ values: { name: "Ada", status: "done" } }],
          meta,
        );
        await work();
        const run = async (
          name: string,
          asked: Parameters<typeof branch>[0],
        ) => {
          posted.length = 0;
          answers.push(refused());
          const saved = await automation(name, byHand, [
            branch(asked),
            tells("after"),
          ]);
          return (await played(saved, {}, rowId))?.status;
        };
        expect(await run("Whole", { whole: true })).toBe("success");
        expect(told()).toEqual(["after"]);
        expect(await run("Inside", { inside: true })).toBe("success");
        expect(told()).toEqual(["inside", "after"]);
        expect(await run("Neither", {})).toBe("failed");
        expect(told()).toEqual([]);
      });

      it("leaves a loop's row where it failed, and begins the next", async () => {
        const table = await insertTable(db, owner, {
          baseId: (await scope(tasksId)).table.baseId,
          name: `Passed over ${suffix}`,
          columns: [{ name: "who", label: "Who", fieldType: "text" }],
        });
        const rows = await createRows(
          { db, bus, log: () => undefined },
          await scope(table.id),
          ["Ada", "Bo", "Cy"].map((who) => ({ values: { who } })),
          meta,
        );
        const loop = (goOn?: true) => ({
          type: "for_each" as const,
          tableId: table.id,
          limit: 3,
          actions: [asks("of/{{who}}"), tells("{{who}}")],
          ...(goOn ? { goOn } : {}),
        });
        const saved = await automation("Each", byHand, [
          loop(true),
          tells("end"),
        ]);
        answers.push(refused(200), refused(200), refused(), refused(200));
        const run = await played(saved);
        expect(run).toMatchObject({ status: "success" });
        // The answers alternate: a call, then what says it.
        expect(steps(run)).toEqual([
          ["1.for_each:3", true],
          ["1[1].1.call_webhook", true],
          ["1[1].2.send_slack", true],
          ["1[2].1.call_webhook", false],
          ["1[3].1.call_webhook", true],
          ["1[3].2.send_slack", true],
          ["2.send_slack", true],
        ]);
        expect(told()).toHaveLength(3);
        expect(told()[2]).toBe("end");
        // The run's log says which row it was.
        const failed = (
          run?.steps as Array<{ ok: boolean; row?: unknown }>
        ).find(({ ok }) => !ok);
        expect(rows).toContain((failed?.row as { id: string }).id);
        // An address given up on for a row is not waited for on the next.
        posted.length = 0;
        answers.push(refused(503), refused(503), refused(503), refused(503));
        const down = await played(saved);
        const calls = (
          down?.steps as Array<{ type: string; ok: boolean; tries?: number }>
        ).filter(({ type }) => type.endsWith("call_webhook"));
        expect(calls.map(({ ok, tries }) => [ok, tries ?? 1])).toEqual([
          [false, 3],
          [false, 1],
          [true, 1],
        ]);
        // A loop none of whose rows could be done has failed, whatever it says.
        posted.length = 0;
        answers.push(refused(), refused(), refused());
        expect(await played(saved)).toMatchObject({
          status: "failed",
          error: "Every row of the loop failed",
        });
        expect(told()).toEqual([]);
        // So has one that could not read its rows: another base's.
        const { id: elsewhere } = await insertTable(db, owner, {
          baseId: (await insertBase(db, owner, { name: "Elsewhere" })).id,
          name: "Theirs",
          columns: [{ name: "who", label: "Who", fieldType: "text" }],
        });
        const lost = await automation("No loop", byHand, [
          { ...loop(true), tableId: elsewhere },
          tells("end"),
        ]);
        expect(await played(lost)).toMatchObject({
          status: "failed",
          steps: [{ type: "1.for_each", ok: false }],
        });
        expect(told()).toEqual([]);
        // One that found none has nothing to say.
        const none = await automation("No row", byHand, [
          {
            ...loop(true),
            filter: {
              conjunction: "and",
              conditions: [{ column: "who", op: "is", value: "Zed" }],
            },
          },
          tells("end"),
        ]);
        expect(await played(none)).toMatchObject({ status: "success" });
        expect(told()).toEqual(["end"]);
      });

      it("stops at a condition that cannot be read, which is none of its actions", async () => {
        const [rowId] = await createRows(
          { db, bus, log: () => undefined },
          await scope(tasksId),
          [{ values: { name: "Ada", status: "done" } }],
          meta,
        );
        await work();
        const saved = await automation("Unread", byHand, [
          {
            type: "branch",
            goOn: true,
            when: {
              conjunction: "and",
              conditions: [{ column: "points", op: "gt", value: "many" }],
            },
            then: [tells("inside")],
          },
          tells("after"),
        ]);
        expect(await played(saved, {}, rowId)).toMatchObject({
          status: "failed",
          steps: [{ type: "1.branch", ok: false }],
        });
        expect(told()).toEqual([]);
      });

      it("stops where the instance's own database was held up, and says so", async () => {
        const table = await insertTable(db, owner, {
          baseId: (await scope(tasksId)).table.baseId,
          name: `Held ${suffix}`,
          columns: [{ name: "who", label: "Who", fieldType: "text" }],
        });
        const physical = (await scope(table.id)).table.physicalName;
        await sql
          .raw(
            `create function held_up() returns trigger language plpgsql as $$
             begin raise exception 'lock timeout' using errcode = '55P03'; end $$;
             create trigger held before insert on "${physical}"
               for each row execute function held_up()`,
          )
          .execute(ownerDb);
        const saved = await automation("Held up", byHand, [
          {
            type: "create_record",
            tableId: table.id,
            values: { who: "Ada" },
            goOn: true,
          },
          tells("after"),
        ]);
        expect(await played(saved)).toMatchObject({
          status: "failed",
          error: "Database busy",
        });
        expect(told()).toEqual([]);
      });

      it("stops at a fault of the instance's own, and logs it", async () => {
        const table = await insertTable(db, owner, {
          baseId: (await scope(tasksId)).table.baseId,
          name: `Broken ${suffix}`,
          columns: [{ name: "who", label: "Who", fieldType: "text" }],
        });
        const physical = (await scope(table.id)).table.physicalName;
        await sql
          .raw(`alter table "${physical}" rename column "who" to "whom"`)
          .execute(ownerDb);
        const saved = await automation("Broken", byHand, [
          {
            type: "create_record",
            tableId: table.id,
            values: { who: "Ada" },
            goOn: true,
          },
          tells("after"),
        ]);
        logged.length = 0;
        expect(await played(saved)).toMatchObject({ status: "failed" });
        expect(told()).toEqual([]);
        expect(logged).toEqual(["automation action failed"]);
        // What a step is refused is no fault, and is not logged.
        const refusal = await automation("Refused value", byHand, [
          {
            type: "create_record",
            tableId: tasksId,
            values: { points: "many" },
            goOn: true,
          },
          tells("after"),
        ]);
        expect(await played(refusal)).toMatchObject({ status: "success" });
        expect(logged).toHaveLength(1);
      });

      it("makes the next call again when it is not taken, whatever the one before was", async () => {
        const saved = await automation("Tried on its own", byHand, [
          asks("down", true),
          asks("busy"),
        ]);
        answers.push(refused(503), refused(503), refused(503), refused(503));
        expect(await played(saved)).toMatchObject({
          status: "success",
          steps: [
            { ok: false, tries: 3 },
            { ok: true, tries: 2 },
          ],
        });
      });

      it("reads nothing where the call that failed could not be written", async () => {
        const saved = await automation("Too long, then on", byHand, [
          asks("long"),
          { ...asks("", true), url: `${api}/{{response_id}}` },
          tells("[{{http_status}}]"),
        ]);
        const long = { ...refused(200, '{"id":"'), cut: true };
        answers.push(long);
        expect(await played(saved)).toMatchObject({
          status: "success",
          steps: [{ ok: true }, { ok: false }, { ok: true }],
        });
        expect(told()).toEqual(["[]"]);
      });

      it("stops once its failures have held it a minute in all", async () => {
        const now = performance.now.bind(performance);
        let ahead = 0;
        const clock = vi
          .spyOn(performance, "now")
          .mockImplementation(() => now() + ahead);
        const slow = (ms: number, status = 500) => ({
          headers: {},
          get status() {
            ahead += ms;
            return status;
          },
        });
        try {
          const saved = await automation("Slow", byHand, [
            asks("1", true),
            asks("2", true),
            asks("3", true),
            tells("after"),
          ]);
          answers.push(slow(25_000), slow(40_000, 200), slow(25_000));
          expect(await played(saved)).toMatchObject({ status: "success" });
          expect(told()).toEqual(["after"]);
          answers.push(slow(25_000), slow(25_000), slow(25_000));
          expect(await played(saved)).toMatchObject({
            status: "failed",
            error: expect.stringContaining("more than a minute") as string,
          });
          expect(told()).toEqual(["after"]);
          // What went well beside them is not counted, however long it took.
          const table = await insertTable(db, owner, {
            baseId: (await scope(tasksId)).table.baseId,
            name: `Slow rows ${suffix}`,
            columns: [{ name: "to", label: "To", fieldType: "text" }],
          });
          await createRows(
            { db, bus, log: () => undefined },
            await scope(table.id),
            ["a", "b", "c", "d/.."].map((to) => ({ values: { to } })),
            meta,
          );
          const rows = await automation("Slow rows", byHand, [
            {
              type: "for_each",
              tableId: table.id,
              limit: 4,
              actions: [asks("well"), asks("then")],
              goOn: true,
            },
          ]);
          const well = () => slow(25_000, 200);
          answers.push(
            ...[well(), refused(), well(), refused()],
            ...[well(), refused(), well(), well()],
          );
          expect(await played(rows)).toMatchObject({ status: "success" });
          expect(ended?.passed).toBe(3);
          // And what failed is counted once, in a row passed over or not.
          answers.push(
            ...[slow(25_000), slow(25_000), well(), well(), slow(5_000)],
          );
          expect(await played(rows)).toMatchObject({ status: "success" });
        } finally {
          clock.mockRestore();
        }
      });
    });

    it("is mailed again when the relay says not now, and says whom it refused", async () => {
      const relay = await fakeSmtp();
      try {
        const smtp = {
          SMTP_HOST: "127.0.0.1",
          SMTP_PORT: relay.port,
          SMTP_FROM: "no-reply@example.org",
        };
        const saved = await automation("Mail", byHand, [
          {
            type: "send_email",
            to: "ada@example.org",
            subject: "Order",
            body: "Ready.",
          },
        ]);
        relay.refuse("ada@example.org", "451 4.7.1 Try again later", 1);
        const run = await played(saved, smtp);
        expect(run).toMatchObject({
          status: "success",
          steps: [{ type: "1.send_email", ok: true, tries: 2 }],
        });
        expect(waits).toEqual([1_000]);
        await relay.next("ada@example.org");

        const both = await automation("Mail to two", byHand, [
          {
            type: "send_email",
            to: "ada@example.org, gone@example.org",
            subject: "Order",
            body: "Ready.",
          },
        ]);
        relay.refuse("gone@example.org", "550 5.1.1 No such mailbox", 1);
        expect((await played(both, smtp))?.steps).toEqual([
          { type: "1.send_email:1", ok: true },
        ]);
      } finally {
        await relay.close();
      }
    });

    it("carries the files its row holds, or does not leave", async () => {
      const home = await findLiveTable(db, tasksId);
      if (!home) throw new Error("no table");
      const { id: tableId } = await insertTable(db, owner, {
        baseId: home.baseId,
        name: "Letters",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "papers", label: "Papers", fieldType: "attachment" },
          { name: "signed", label: "Signed", fieldType: "attachment" },
        ],
      });
      const kept = (filename: string, text: string) =>
        storeAttachment(db, files, {
          tableId,
          userId: owner,
          filename,
          bytes: Buffer.from(text),
        });
      const plan = await kept("plan.txt", "North is up");
      const deed = await kept("reçu.txt", "Paid in full");
      await createRows(
        { db, bus, log: () => undefined },
        await scope(tableId),
        [
          {
            values: {
              name: "Site",
              papers: [plan.key, deed.key],
              signed: [deed.key],
            },
          },
          { values: { name: "Yard" } },
        ],
        meta,
      );
      const rows = new Map(
        (await rowsOf(tableId)).map((row) => [row.name, row.id]),
      );
      const [full, bare] = [rows.get("Site"), rows.get("Yard")];
      if (!full || !bare) throw new Error("no rows");
      const mail = {
        type: "send_email" as const,
        to: "ada@example.org",
        subject: "{{name}}",
        body: "Enclosed.",
      };
      const mails = (name: string, actions: AutomationAction[]) =>
        saveAutomation(db, {
          tableId,
          createdBy: owner,
          name,
          enabled: true,
          trigger: { type: "row_updated" },
          actions,
        });
      const relay = await fakeSmtp();
      try {
        const smtp = {
          SMTP_HOST: "127.0.0.1",
          SMTP_PORT: relay.port,
          SMTP_FROM: "no-reply@example.org",
        };
        const base64 = (text: string) => Buffer.from(text).toString("base64");
        const saved = await mails("Enclose", [
          { ...mail, attachments: ["papers", "signed"] },
        ]);
        expect(await played(saved, smtp, full)).toMatchObject({
          status: "success",
        });
        const { data } = await relay.next("ada@example.org");
        // Each file once, whole, under its own name.
        expect(data.split(base64("North is up"))).toHaveLength(2);
        expect(data.split(base64("Paid in full"))).toHaveLength(2);
        expect(data).toMatch(
          /Content-Type: text\/plain[^\r\n]*; name=plan\.txt/,
        );
        expect(data).toMatch(/Content-Disposition: attachment/);
        expect(data).toMatch(/filename\*0\*=utf-8''re%C3%A7u\.txt/);

        // A row that holds none is mailed all the same.
        expect(await played(saved, smtp, bare)).toMatchObject({
          status: "success",
        });
        expect((await relay.next("ada@example.org")).data).not.toContain(
          "Content-Disposition",
        );

        // In a loop, each row's own.
        const each = await mails("Each", [
          {
            type: "for_each",
            tableId,
            limit: 5,
            actions: [{ ...mail, attachments: ["signed"] }],
          },
        ]);
        expect(await played(each, smtp, bare)).toMatchObject({
          status: "success",
        });
        const looped = [
          await relay.next("ada@example.org"),
          await relay.next("ada@example.org"),
        ].map((sent) => sent.data);
        expect(
          looped.map((text) => text.includes(base64("Paid in full"))).sort(),
        ).toEqual([false, true]);
        expect(looped.join("")).not.toContain(base64("North is up"));

        // Told by a trial, by their names.
        const stored = await db
          .selectFrom("automations")
          .selectAll()
          .where("id", "=", saved.id)
          .executeTakeFirstOrThrow();
        const tried = await tryAutomation(
          {
            db,
            bus,
            smtp,
            files,
            webOrigin: "https://grid.example.org",
            log: () => undefined,
          },
          stored,
          { depth: 0 },
        );
        expect(tried.steps[0]?.would?.files).toEqual(["plan.txt", "reçu.txt"]);
        // Those the row holds as the mail leaves, and not as the run began.
        const emptied = await tryAutomation(
          {
            db,
            bus,
            smtp,
            files,
            webOrigin: "https://grid.example.org",
            log: () => undefined,
          },
          {
            ...stored,
            actions: [
              { type: "update_record", values: { papers: "" } },
              {
                ...mail,
                subject: "Enclosed",
                attachments: ["papers", "signed"],
              },
            ],
          },
          { depth: 0 },
        );
        expect(emptied.steps[1]?.would?.files).toEqual(["reçu.txt"]);

        // Past what one mail carries, and once a file is lost, nothing leaves:
        // the mail would speak of what it does not hold.
        const sized = (size: number) =>
          db
            .updateTable("attachments")
            .set({ size })
            .where("key", "=", plan.key)
            .execute();
        await sized(10_485_760);
        expect(await played(saved, smtp, full)).toMatchObject({
          status: "failed",
          error: expect.stringContaining("More files than") as string,
        });
        await sized(plan.size);
        // A key that names another table's file reads as none.
        const keptBy = (table: string) =>
          db
            .updateTable("attachments")
            .set({ tableId: table })
            .where("key", "=", plan.key)
            .execute();
        await keptBy(tasksId);
        expect(await played(saved, smtp, full)).toMatchObject({
          status: "failed",
        });
        await keptBy(tableId);
        await files.delete(deed.key);
        expect(await played(saved, smtp, full)).toMatchObject({
          status: "failed",
          error: expect.stringContaining("no longer kept") as string,
        });
        expect(relay.received).toEqual([]);

        // Only a field of files is taken.
        const table = await findLiveTable(db, tableId);
        if (!table) throw new Error("no table");
        const checked = (attachments: string[]) =>
          assertAutomation(
            db,
            table,
            {
              trigger: { type: "row_updated" },
              actions: [{ ...mail, attachments }],
            },
            owner,
          );
        await expect(checked(["papers"])).resolves.toBeUndefined();
        for (const name of ["name", "nobody"]) {
          await expect(checked([name])).rejects.toMatchObject({
            code: "invalid_automation",
          });
        }
      } finally {
        await relay.close();
      }
    });

    it("does not leave without files its row cannot say", async () => {
      const home = await findLiveTable(db, tasksId);
      if (!home) throw new Error("no table");
      const { baseId } = home;
      const { id: sites } = await insertTable(db, owner, {
        baseId,
        name: "Sites",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "papers", label: "Papers", fieldType: "attachment" },
        ],
      });
      const { id: visits } = await insertTable(db, owner, {
        baseId,
        name: "Visits",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "own", label: "Own", fieldType: "attachment" },
        ],
      });
      const site = await addRelation(db, owner, {
        tableId: visits,
        targetTableId: sites,
        kind: "one_to_many",
        label: "Site",
      });
      const { name: plansField } = await insertComputed(
        db,
        owner,
        {
          tableId: visits,
          label: "Plans",
          relation: site.name,
          target: "papers",
        },
        () => true,
      );
      expect([site.name, plansField]).toEqual(["site", "plans"]);
      const kept = async (tableId: string) =>
        (
          await storeAttachment(db, files, {
            tableId,
            userId: owner,
            filename: "plan.txt",
            bytes: Buffer.from("North is up"),
          })
        ).key;
      const rowDeps = { db, bus, log: () => undefined };
      const made = async (tableId: string, values: Record<string, unknown>) => {
        await createRows(
          rowDeps,
          await scope(tableId),
          [{ values: values as never }],
          meta,
        );
        const row = (await rowsOf(tableId)).find(
          (one) => one.name === values.name,
        );
        if (!row) throw new Error("no row");
        return row.id;
      };
      const yard = await made(sites, {
        name: "Yard",
        papers: [await kept(sites)],
      });
      const visit = async (name: string) => {
        const id = await made(visits, { name, own: [await kept(visits)] });
        const { engine } = await loadEngine(db, visits, () => true);
        const column = engine.table.columns.find(
          (one) => one.name === site.name,
        );
        if (!column) throw new Error("no link");
        await setLinks(db, engine, {
          userId: owner,
          tableId: visits,
          physicalName: engine.table.physicalName,
          column,
          rowId: id,
          targetIds: [yard],
          reason: null,
        });
        return id;
      };
      const relay = await fakeSmtp();
      try {
        const smtp = {
          SMTP_HOST: "127.0.0.1",
          SMTP_PORT: relay.port,
          SMTP_FROM: "no-reply@example.org",
        };
        const mails = (
          name: string,
          attachments: string[],
          createdBy = owner,
          trigger: AutomationTrigger = { type: "row_updated" },
        ) =>
          saveAutomation(db, {
            tableId: visits,
            createdBy,
            name,
            enabled: true,
            trigger,
            actions: [
              {
                type: "send_email",
                to: "ada@example.org",
                subject: "{{name}}",
                body: "Enclosed.",
                attachments,
              },
            ],
          });
        const refused = (field: string) => ({
          status: "failed",
          steps: [
            {
              type: "1.send_email",
              ok: false,
              error: `Invalid value: ${field}`,
            },
          ],
        });
        const first = await visit("First");
        const plans = await mails("Plans", ["plans"]);
        expect(await played(plans, smtp, first)).toMatchObject({
          status: "success",
        });
        expect((await relay.next("ada@example.org")).data).toContain(
          Buffer.from("North is up").toString("base64"),
        );

        // Deleted, a row keeps the files of its own fields, and none that a
        // lookup brought.
        const event = async (rowId: string) =>
          (
            await db
              .selectFrom("auditEvents")
              .select("id")
              .where("recordId", "=", rowId)
              .where("action", "=", "delete")
              .executeTakeFirstOrThrow()
          ).id;
        await deleteRows(rowDeps, await scope(visits), [first], meta);
        const gone = { type: "row_deleted" } as const;
        for (const [field, outcome] of [
          ["own", { status: "success" }],
          ["plans", refused("plans")],
        ] as const) {
          const saved = await mails(`Gone ${field}`, [field], owner, gone);
          expect(
            await played(saved, smtp, first, { auditId: await event(first) }),
          ).toMatchObject(outcome);
        }
        await relay.next("ada@example.org");

        // An author who sees the field on some rows sends it from those.
        const { id: gil } = await db
          .insertInto("users")
          .values({ email: `gil-${suffix}@example.com`, displayName: "Gil" })
          .returning("id")
          .executeTakeFirstOrThrow();
        await setMemberRole(db, owner, { baseId, userId: gil, role: "editor" });
        const second = await visit("Second");
        const third = await visit("Third");
        const see = (tableId: string, columns: unknown[]) =>
          narrowOn(db, owner, {
            tableId,
            userId: gil,
            rowFilter: null,
            columns: columns as never,
          });
        const own = await mails("Own", ["own"], gil);
        const theirs = await mails("Theirs", ["plans"], gil);
        await see(visits, [
          { column: "name", access: "write" },
          { column: "site", access: "write" },
          { column: "plans", access: "read" },
          {
            column: "own",
            access: "write",
            rows: {
              conjunction: "and",
              conditions: [{ column: "name", op: "is", value: "Second" }],
            },
          },
        ]);
        expect(await played(own, smtp, second)).toMatchObject({
          status: "success",
        });
        await relay.next("ada@example.org");
        expect(await played(own, smtp, third)).toMatchObject(refused("own"));

        // Nor does a lookup of a field hidden from them say it is empty.
        expect(await played(theirs, smtp, second)).toMatchObject({
          status: "success",
        });
        await relay.next("ada@example.org");
        await see(sites, [{ column: "name", access: "read" }]);
        expect(await played(theirs, smtp, second)).toMatchObject(
          refused("plans"),
        );
        expect(relay.received).toEqual([]);
      } finally {
        await relay.close();
      }
    });

    it("is copied to others, and answered where it says", async () => {
      const relay = await fakeSmtp();
      try {
        const smtp = {
          SMTP_HOST: "127.0.0.1",
          SMTP_PORT: relay.port,
          SMTP_FROM: "no-reply@example.org",
        };
        const mail = {
          type: "send_email" as const,
          to: "ada@example.org",
          subject: "Order",
          body: "Ready.",
        };
        const copied = await automation("Copied", byHand, [
          {
            ...mail,
            cc: "bo@example.org; cy@example.org",
            replyTo: "sales@example.org",
          },
        ]);
        expect(await played(copied, smtp)).toMatchObject({ status: "success" });
        // One mail, given to the relay twice: whom it is written to first.
        expect(relay.received.map((one) => one.to)).toEqual([
          ["ada@example.org"],
          ["bo@example.org", "cy@example.org"],
        ]);
        const [sent, copy] = [
          mailText(await relay.next("ada@example.org")),
          mailText(await relay.next("cy@example.org")),
        ];
        for (const text of [sent, copy]) {
          expect(text).toMatch(/^To: ada@example\.org$/m);
          expect(text).toMatch(/^Cc: bo@example\.org, cy@example\.org$/m);
          expect(text).toMatch(/^Reply-To: sales@example\.org$/m);
        }
        const id = /^Message-ID: .+$/im;
        expect(id.exec(sent)?.[0]).toBeTruthy();
        expect(id.exec(copy)?.[0]).toBe(id.exec(sent)?.[0]);

        // What puts nothing in leaves the mail as it was.
        const alone = await automation("Alone", byHand, [
          { ...mail, cc: "{{nobody}}", replyTo: "{{nobody}}" },
        ]);
        expect(await played(alone, smtp)).toMatchObject({ status: "success" });
        const plain = mailText(await relay.next("ada@example.org"));
        expect(plain).not.toMatch(/^(Cc|Reply-To):/m);

        // One address alone, and ten people in all.
        const two = await automation("Two answers", byHand, [
          { ...mail, replyTo: "sales@example.org, bo@example.org" },
        ]);
        expect(await played(two, smtp)).toMatchObject({
          status: "failed",
          error: expect.stringContaining("reply address") as string,
        });
        const many = Array.from(
          { length: 10 },
          (_, at) => `p${String(at)}@example.org`,
        );
        const eleven = await automation("Eleven", byHand, [
          { ...mail, cc: many.join(", ") },
        ]);
        expect(await played(eleven, smtp)).toMatchObject({
          status: "failed",
          error: expect.stringContaining("Recipients that are not") as string,
        });
        expect(relay.received).toEqual([]);
      } finally {
        await relay.close();
      }
    });

    it("fails, and copies nobody, while whom it is written to is refused it", async () => {
      const relay = await fakeSmtp();
      try {
        const smtp = {
          SMTP_HOST: "127.0.0.1",
          SMTP_PORT: relay.port,
          SMTP_FROM: "no-reply@example.org",
        };
        const copied = await automation("Copied to one", byHand, [
          {
            type: "send_email" as const,
            to: "ada@example.org",
            cc: "bo@example.org, cy@example.org",
            subject: "Order",
            body: "Ready.",
          },
        ]);
        // For good: the run says so, as it does without a copy.
        relay.refuse("ada@example.org", "550 no such mailbox", 1);
        expect(await played(copied, smtp)).toMatchObject({ status: "failed" });
        expect(relay.received).toEqual([]);

        // For now: sent again to that one, and copied once.
        relay.refuse("ada@example.org", "451 later", 1);
        expect(await played(copied, smtp)).toMatchObject({ status: "success" });
        expect(relay.received.map((one) => one.to)).toEqual([
          ["ada@example.org"],
          ["bo@example.org", "cy@example.org"],
        ]);
        relay.received.length = 0;

        // Copies refused fail nothing: the mail has left, and it is said.
        for (const [index, who] of ["bo", "cy"].entries()) {
          relay.refuse(`${who}@example.org`, "550 no such mailbox");
          expect(await played(copied, smtp)).toMatchObject({
            status: "success",
            steps: [{ ok: true, type: `1.send_email:${String(index + 1)}` }],
          });
        }
      } finally {
        await relay.close();
      }
    });
  });

  it("sends a call's secret to its host, and keeps it out of the list and the trail", async () => {
    const hook = "https://hooks.example.org/keyed";
    const ring = keyRing(key);
    const saved = await saveAutomation(
      db,
      {
        tableId: tasksId,
        createdBy: owner,
        name: "Call with a key",
        enabled: true,
        trigger: { type: "row_created" },
        actions: [
          {
            type: "call_webhook",
            url: hook,
            headers: {
              Authorization: "Bearer {{secret.TOKEN}}",
              "X-Name": "{{name}}",
            },
          },
        ],
        secrets: [
          { name: "TOKEN", host: "hooks.example.org", value: "s3cr3t-call" },
        ],
      },
      ring,
    );
    await expect(
      saveAutomation(
        db,
        {
          tableId: tasksId,
          createdBy: owner,
          name: "Call elsewhere",
          enabled: true,
          trigger: { type: "row_created" },
          actions: [
            {
              type: "call_webhook",
              url: "https://other.example.org/orders",
              headers: { Authorization: "Bearer {{secret.TOKEN}}" },
            },
          ],
          secrets: [
            { name: "TOKEN", host: "hooks.example.org", value: "s3cr3t-call" },
          ],
        },
        ring,
      ),
    ).rejects.toMatchObject({ code: "secret_for_another_host" });
    await expect(
      saveAutomation(
        db,
        {
          tableId: tasksId,
          createdBy: owner,
          name: "Call without a key",
          enabled: true,
          trigger: { type: "row_created" },
          actions: [
            {
              type: "call_webhook",
              url: hook,
              headers: { Authorization: "Bearer {{secret.MISSING}}" },
            },
          ],
        },
        ring,
      ),
    ).rejects.toMatchObject({ code: "unknown_secret" });

    const listed = (await listAutomations(db, tasksId)).find(
      (item) => item.id === saved.id,
    );
    expect(JSON.stringify(listed)).not.toContain("s3cr3t-call");
    expect(listed?.secrets).toEqual([
      {
        name: "TOKEN",
        host: "hooks.example.org",
        setAt: expect.any(String),
      },
    ]);

    const events = await db
      .selectFrom("auditEvents")
      .select(["newValue", "oldValue"])
      .where("catalogTable", "=", "automations")
      .execute();
    const written = JSON.stringify(events);
    expect(written).toContain('"Authorization"');
    expect(written).toContain('"X-Name"');
    expect(written).not.toContain("s3cr3t-call");
    expect(written).not.toContain("Bearer {{secret.TOKEN}}");

    posted.length = 0;
    await createRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [{ values: { name: "Ada" } }],
      meta,
    );
    await work();
    const call = posted.find((post) => post.url === hook);
    expect(call?.headers.Authorization).toBe("Bearer s3cr3t-call");
    expect(call?.headers["X-Name"]).toBe("Ada");

    // An address that says back what it was sent tells nobody the secret.
    const echo = await saveAutomation(
      db,
      {
        tableId: tasksId,
        createdBy: owner,
        name: "Call an echo",
        enabled: true,
        trigger: { type: "called" },
        actions: [
          {
            type: "call_webhook",
            method: "GET",
            url: `${hook}/echo`,
            headers: { Authorization: "Bearer {{secret.TOKEN}}" },
          },
          {
            type: "send_slack",
            url: `${hook}/chat`,
            message: "{{response_sent}} {{response}}",
          },
        ],
        secrets: [
          { name: "TOKEN", host: "hooks.example.org", value: 's3cr3t"call' },
        ],
      },
      ring,
    );
    posted.length = 0;
    await runAutomation(
      {
        db,
        bus,
        key: ring,
        smtp: {},
        webOrigin: "https://grid.example.org",
        files,
        log: () => undefined,
      },
      await db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", echo.id)
        .executeTakeFirstOrThrow()
        .then((stored) => {
          answers.push({
            status: 200,
            headers: {},
            body: JSON.stringify({ sent: 'Bearer s3cr3t"call' }),
          });
          return stored;
        }),
      { depth: 0, trigger: "manual" },
    );
    const told = posted.find((post) => post.url === `${hook}/chat`)?.body;
    expect(told).toContain("Bearer ••••");
    expect(told).not.toContain("s3cr3t");

    // A value no header can carry: the call does not leave, and the run
    // says which header.
    posted.length = 0;
    await createRows(
      { db, bus, log: () => undefined },
      await scope(tasksId),
      [{ values: { name: "Zoë → Łódź" } }],
      meta,
    );
    await work();
    expect(posted.filter((post) => post.url === hook)).toEqual([]);
    const failed = await db
      .selectFrom("automationRuns")
      .select(["status", "error"])
      .where("automationId", "=", saved.id)
      .where("status", "=", "failed")
      .execute();
    expect(failed).toEqual([
      { status: "failed", error: expect.stringContaining("header") },
    ]);
  });

  describe("a field that goes from one value to another", () => {
    let stagesId = "";
    let baseId = "";

    beforeAll(async () => {
      ({ baseId } = await db
        .selectFrom("dataTables")
        .select("baseId")
        .where("id", "=", tasksId)
        .executeTakeFirstOrThrow());
      stagesId = (
        await insertTable(db, owner, {
          baseId,
          name: "Stages",
          columns: [
            { name: "name", label: "Name", fieldType: "text" },
            {
              name: "stage",
              label: "Stage",
              fieldType: "single_select",
              config: {
                options: ["To do", "Doing", "Done"].map((name) => ({
                  name,
                  color: "gray" as const,
                })),
              },
            },
          ],
        })
      ).id;
    });

    const waits = (
      name: string,
      trigger: AutomationTrigger,
      createdBy = owner,
    ) =>
      saveAutomation(db, {
        tableId: stagesId,
        createdBy,
        name,
        enabled: true,
        trigger,
        actions: [
          { type: "notify", users: [owner], message: `${name}: {{name}}` },
        ],
      });

    const from = (
      left: string[] | undefined,
      taken: string[] | undefined,
    ): AutomationTrigger => ({
      type: "value_changed",
      column: "stage",
      ...(left ? { before: left } : {}),
      ...(taken ? { after: taken } : {}),
    });

    async function stage(name: string, held: string | null) {
      const [id] = await createRows(
        { db, bus, log: () => undefined },
        await scope(stagesId),
        [{ values: { name, stage: held } }],
        meta,
      );
      if (!id) throw new Error("no row");
      return id;
    }

    const move = async (rowId: string, values: Record<string, string | null>) =>
      updateRows(
        { db, bus, log: () => undefined },
        await scope(stagesId),
        [{ rowId, values }],
        meta,
      );

    const runsOf = async (id: string) => (await stepsOf(id)).length;

    it("starts on the change it names, told by the past and not by the row", async () => {
      const back = await waits("Back", from(["Done"], ["To do", "Doing"]));
      const emptied = await waits("Emptied", from(undefined, [""]));
      const any = await waits("Any", from(undefined, undefined));
      const row = await stage("Roof", "To do");
      await work();
      expect(await runsOf(any.id)).toBe(0);
      await move(row, { stage: "Done" });
      await work();
      expect(await runsOf(back.id)).toBe(0);
      // Moved twice before the queue reads the first: each change is its own.
      await move(row, { stage: "Doing" });
      await move(row, { stage: null });
      await work();
      expect([
        await runsOf(back.id),
        await runsOf(emptied.id),
        await runsOf(any.id),
      ]).toEqual([1, 1, 3]);
      // Another field alone is no change of this one.
      await move(row, { name: "Roof again" });
      await work();
      expect(await runsOf(any.id)).toBe(3);
      for (const { id } of [back, emptied, any]) {
        await setAutomationEnabled(db, owner, id, false);
      }
    });

    it("starts on a row made too, when asked", async () => {
      const both = await waits("Both", {
        type: "row_updated",
        columns: ["stage"],
        created: true,
      });
      const changes = await waits("Changes", {
        type: "row_updated",
        columns: ["stage"],
      });
      const row = await stage("Wall", null);
      await work();
      expect([await runsOf(both.id), await runsOf(changes.id)]).toEqual([1, 0]);
      await move(row, { stage: "Doing" });
      await work();
      expect([await runsOf(both.id), await runsOf(changes.id)]).toEqual([2, 1]);
      for (const { id } of [both, changes]) {
        await setAutomationEnabled(db, owner, id, false);
      }
    });

    it("says nothing of a change its author may not read", async () => {
      const author = async (
        name: string,
        rules: Pick<Parameters<typeof narrowOn>[2], "rowFilter" | "columns">,
      ) => {
        const { id } = await db
          .insertInto("users")
          .values({ email: `${name}-${suffix}@example.com`, displayName: name })
          .returning("id")
          .executeTakeFirstOrThrow();
        await setMemberRole(db, owner, { baseId, userId: id, role: "editor" });
        // Saved before the rule: what held when it was saved may not now.
        const saved = await waits(name, from(["To do"], ["Doing"]), id);
        await narrowOn(db, owner, { tableId: stagesId, userId: id, ...rules });
        return saved.id;
      };
      const whole = await author("stage-whole", {
        rowFilter: null,
        columns: [],
      });
      const byField = await author("stage-by-field", {
        rowFilter: null,
        columns: [{ column: "name", access: "write" }],
      });
      const byRow = await author("stage-by-row", {
        rowFilter: {
          conjunction: "and",
          conditions: [{ column: "name", op: "is", value: "Theirs" }],
        },
        columns: [],
      });
      const row = await stage("Not theirs", "To do");
      await move(row, { stage: "Doing" });
      await work();
      expect([
        await runsOf(whole),
        await runsOf(byField),
        await runsOf(byRow),
      ]).toEqual([1, 0, 0]);
      const theirs = await stage("Theirs", "To do");
      await move(theirs, { stage: "Doing" });
      await work();
      expect([
        await runsOf(whole),
        await runsOf(byField),
        await runsOf(byRow),
      ]).toEqual([2, 0, 1]);
      for (const id of [whole, byField, byRow]) {
        await setAutomationEnabled(db, owner, id, false);
      }
    });

    it("is saved on a single select its author sees, and no other field", async () => {
      const table = await findLiveTable(db, stagesId);
      if (!table) throw new Error("no table");
      const asked = (column: string) =>
        assertAutomation(
          db,
          table,
          {
            trigger: { type: "value_changed", column },
            actions: [{ type: "notify", users: [owner], message: "Moved" }],
          },
          owner,
        );
      await expect(asked("stage")).resolves.toBeUndefined();
      for (const column of ["name", "nowhere"]) {
        await expect(asked(column)).rejects.toMatchObject({
          code: "invalid_automation",
        });
      }
    });
  });

  describe("a notification to whoever a row names", () => {
    let baseId = "";
    let jobsId = "";
    let ada = "";
    let ben = "";

    /** An account with a role on the base. */
    async function member(name: string, role: "editor" | "viewer") {
      const { id } = await db
        .insertInto("users")
        .values({ email: `${name}-${suffix}@example.com`, displayName: name })
        .returning("id")
        .executeTakeFirstOrThrow();
      await setMemberRole(db, owner, { baseId, userId: id, role });
      return id;
    }

    /** Who an automation told of the jobs, and of which row. */
    async function toldBy(automationId: string) {
      const rows = await db
        .selectFrom("notifications")
        .select(["userId", "rowId", "data"])
        .where("kind", "=", "automation")
        .where("tableId", "=", jobsId)
        .execute();
      return rows
        .filter(
          ({ data }) =>
            (data as { automationId?: string }).automationId === automationId,
        )
        .map(({ userId, rowId, data }) => ({
          userId,
          rowId,
          message: (data as { message?: string }).message,
        }))
        .sort((a, b) => a.userId.localeCompare(b.userId));
    }

    const byAccount = <Item extends { userId: string }>(items: Item[]) =>
      items.sort((a, b) => a.userId.localeCompare(b.userId));

    async function tells(
      name: string,
      trigger: AutomationTrigger,
      step: { users?: string[]; columns: string[]; message?: string },
      createdBy = owner,
    ) {
      return saveAutomation(db, {
        tableId: jobsId,
        createdBy,
        name,
        enabled: true,
        trigger,
        actions: [
          { type: "notify", users: [], message: "{{name}}: yours", ...step },
        ],
      });
    }

    async function job(values: Record<string, string | string[]>) {
      const [id] = await createRows(
        { db, bus, log: () => undefined },
        await scope(jobsId),
        [{ values }],
        meta,
      );
      if (!id) throw new Error("no row");
      return id;
    }

    beforeAll(async () => {
      ({ baseId } = await db
        .selectFrom("dataTables")
        .select("baseId")
        .where("id", "=", tasksId)
        .executeTakeFirstOrThrow());
      jobsId = (
        await insertTable(db, owner, {
          baseId,
          name: "Jobs",
          columns: [
            { name: "name", label: "Name", fieldType: "text" },
            { name: "assignee", label: "Assignee", fieldType: "user" },
            {
              name: "watchers",
              label: "Watchers",
              fieldType: "user",
              config: { multiple: true },
            },
            { name: "made_by", label: "Made by", fieldType: "created_by" },
          ],
        })
      ).id;
      ada = await member("ada", "editor");
      ben = await member("ben", "viewer");
    });

    it("tells each person the row names once, with those it always tells", async () => {
      const saved = await tells(
        "Yours",
        { type: "row_created" },
        { users: [owner], columns: ["assignee", "watchers", "made_by"] },
      );
      const roof = await job({
        name: "Roof",
        assignee: [ada],
        watchers: [ada, ben],
      });
      await work();
      expect(await stepsOf(saved.id)).toMatchObject([
        { status: "success", steps: [{ type: "1.notify:3", ok: true }] },
      ]);
      // Ada is named twice, and the owner both made the row and is always told.
      expect(await toldBy(saved.id)).toEqual(
        byAccount(
          [ada, ben, owner].map((userId) => ({
            userId,
            rowId: roof,
            message: "Roof: yours",
          })),
        ),
      );
      await setAutomationEnabled(db, owner, saved.id, false);
    });

    it("tells nobody of a row that names nobody, and nobody who no longer reads the table", async () => {
      const saved = await tells(
        "Assigned",
        { type: "row_updated", columns: ["name"] },
        { columns: ["assignee", "watchers"] },
      );
      const cleo = await member("cleo", "viewer");
      const empty = await job({ name: "Nobody's" });
      const shared = await job({ name: "Gate", watchers: [ada, cleo] });
      // Cleo leaves the base, and the row goes on naming the account.
      await revokeMember(db, owner, { baseId, userId: cleo });
      await updateRows(
        { db, bus, log: () => undefined },
        await scope(jobsId),
        [
          { rowId: empty, values: { name: "Still nobody's" } },
          { rowId: shared, values: { name: "Gate 2" } },
        ],
        meta,
      );
      await work();
      // How many it told, and not that one it names could not be.
      expect(
        (await stepsOf(saved.id)).map((run) => run.steps?.[0]?.type).sort(),
      ).toEqual(["1.notify:1", "1.notify:unnamed"]);
      expect(await toldBy(saved.id)).toEqual([
        { userId: ada, rowId: shared, message: "Gate 2: yours" },
      ]);
      await setAutomationEnabled(db, owner, saved.id, false);
    });

    it("tells the people of a loop's row, and those a deleted row named", async () => {
      const looped = await automation("Each job", { type: "row_created" }, [
        {
          type: "for_each",
          tableId: jobsId,
          filter: {
            conjunction: "and",
            conditions: [{ column: "name", op: "is", value: "Fence" }],
          },
          limit: 5,
          actions: [
            {
              type: "notify",
              users: [],
              columns: ["assignee"],
              message: "{{name}} waits",
            },
          ],
        },
      ]);
      const fence = await job({ name: "Fence", assignee: [ben] });
      await createRows(
        { db, bus, log: () => undefined },
        await scope(tasksId),
        [{ values: { name: "Go round" } }],
        meta,
      );
      await work();
      expect(await toldBy(looped.id)).toEqual([
        { userId: ben, rowId: fence, message: "Fence waits" },
      ]);
      await setAutomationEnabled(db, owner, looped.id, false);

      const gone = await tells(
        "Gone",
        { type: "row_deleted" },
        { columns: ["assignee", "made_by"], message: "{{name}} was deleted" },
      );
      await deleteRows(
        { db, bus, log: () => undefined },
        await scope(jobsId),
        [fence],
        meta,
      );
      await work();
      expect(await stepsOf(gone.id)).toMatchObject([{ status: "success" }]);
      // The trail keeps what the row's own fields held: who made it is
      // not one of them.
      expect(await toldBy(gone.id)).toEqual([
        { userId: ben, rowId: null, message: "Fence was deleted" },
      ]);
      await setAutomationEnabled(db, owner, gone.id, false);
    });

    it("refuses, saved, a field that holds no people or that its author does not see", async () => {
      const jobs = await findLiveTable(db, jobsId);
      const tasks = await findLiveTable(db, tasksId);
      if (!jobs || !tasks) throw new Error("no table");
      const named = (columns: string[]) => ({
        type: "notify" as const,
        users: [],
        columns,
        message: "m",
      });
      const asked = (
        actions: AutomationAction[],
        authorId = owner,
        table = jobs,
      ) =>
        assertAutomation(
          db,
          table,
          { trigger: { type: "row_created" }, actions },
          authorId,
        );
      await expect(
        asked([named(["assignee", "made_by"])]),
      ).resolves.toBeUndefined();
      for (const columns of [["name"], ["nowhere"], ["assignee", "name"]]) {
        await expect(asked([named(columns)])).rejects.toMatchObject({
          code: "invalid_automation",
        });
      }
      // A loop's step names the fields of the loop's rows, not its own table's.
      const loop = (tableId: string): AutomationAction => ({
        type: "for_each",
        tableId,
        limit: 5,
        actions: [named(["assignee"])],
      });
      await expect(
        asked([loop(jobsId)], owner, tasks),
      ).resolves.toBeUndefined();
      await expect(asked([loop(tasksId)])).rejects.toMatchObject({
        code: "invalid_automation",
      });
      // Hidden from its author, a field names nobody they may tell.
      const dee = await member("dee", "editor");
      await expect(asked([named(["assignee"])], dee)).resolves.toBeUndefined();
      await narrowOn(db, owner, {
        tableId: jobsId,
        userId: dee,
        rowFilter: null,
        columns: [{ column: "name", access: "write" }],
      });
      await expect(asked([named(["assignee"])], dee)).rejects.toMatchObject({
        code: "invalid_automation",
      });
    });

    it("fails, run, on a field its author no longer sees, and past the people one step tells", async () => {
      const eve = await member("eve", "editor");
      const hidden = await tells(
        "Hidden since",
        { type: "row_created" },
        { columns: ["assignee"] },
        eve,
      );
      await narrowOn(db, owner, {
        tableId: jobsId,
        userId: eve,
        rowFilter: null,
        columns: [{ column: "name", access: "write" }],
      });
      await job({ name: "Shed", assignee: [ada] });
      await work();
      expect(await stepsOf(hidden.id)).toMatchObject([
        {
          status: "failed",
          steps: [
            { type: "1.notify", ok: false, error: "Invalid value: assignee" },
          ],
        },
      ]);
      expect(await toldBy(hidden.id)).toEqual([]);
      await setAutomationEnabled(db, owner, hidden.id, false);

      // Twenty always told and thirty-one the row names, one of them among
      // the twenty: fifty people, the most.
      const crowd: string[] = [];
      for (let index = 0; index < 51; index += 1) {
        crowd.push(await member(`crowd${String(index)}`, "viewer"));
      }
      const many = await tells(
        "Everyone",
        { type: "row_updated", columns: ["watchers"] },
        { users: crowd.slice(0, 20), columns: ["watchers"] },
      );
      const hall = await job({ name: "Hall" });
      const watched = (watchers: string[]) =>
        updateRows(
          { db, bus, log: () => undefined },
          scopeOfJobs,
          [{ rowId: hall, values: { watchers } }],
          meta,
        );
      const scopeOfJobs = await scope(jobsId);
      await watched(crowd.slice(19, 50));
      await work();
      expect(await toldBy(many.id)).toHaveLength(50);
      await watched(crowd.slice(19, 51));
      await work();
      expect(await stepsOf(many.id)).toMatchObject([
        { status: "success" },
        {
          status: "failed",
          steps: [
            { type: "1.notify", ok: false, error: "Too many people to notify" },
          ],
        },
      ]);
      // Nobody more: a step that fails tells none of its people.
      expect(await toldBy(many.id)).toHaveLength(50);
      await setAutomationEnabled(db, owner, many.id, false);
    });
  });
});
