/**
 * A webhook and an automation that wait for a change of a formula: started by
 * an update of a field it reads, when its own value changed, and told to who
 * reads all it is made of. What nothing tells is refused, and one saved so
 * before is not refused the rest of its settings.
 */
import { emptyStore } from "./files/store.test-helpers.js";
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import type { TaskList } from "graphile-worker";
import type pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { keyRing } from "./auth/key-ring.js";
import { saveAutomation, setAutomationEnabled } from "./automations.js";
import { withAudit } from "./data/audit-context.js";
import { type Env, readEnv } from "./env.js";
import { TASKS } from "./queue/jobs.js";
import { runJobs } from "./queue/run-once.test-helpers.js";
import { taskGroups } from "./queue/tasks.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { applicationPool, createTestDatabase } from "./test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  signUpProved,
} from "./trpc/caller.test-helpers.js";
import {
  createWebhook,
  deleteWebhook,
  type WebhookPayload,
} from "./webhooks.js";

/** The receiver's name is public, whatever this machine resolves. */
vi.mock("./outbound/index.js", async (original) => {
  const actual = await original<typeof import("./outbound/index.js")>();
  return {
    ...actual,
    assertOutboundTarget: (
      target: string,
      options: Parameters<typeof actual.assertOutboundTarget>[1],
    ) =>
      actual.assertOutboundTarget(target, {
        ...options,
        resolve: () =>
          Promise.resolve([{ address: "203.0.113.10", family: 4 }]),
      }),
  };
});

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
const TARGET = "https://hooks.example.org/orders";

describe("a formula waited for", () => {
  const secret = randomBytes(32);
  const key = keyRing(secret);
  const env = {
    AUTH_ENCRYPTION_KEY: key,
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const { bus } = recordingBus();
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let pool: pg.Pool;
  let tasks: TaskList;
  const browser = browserFactory({ db: () => db, env, hub, bus: () => bus });
  const owner = browser();
  let ownerId = "";
  let keeperId = "";
  let tableId = "";
  let logId = "";
  let rowId = "";
  const hooks: string[] = [];
  const automations: string[] = [];
  const logged: string[] = [];

  beforeAll(async () => {
    const created = await createTestDatabase("watched_formulas");
    db = created.db;
    close = created.close;
    pool = applicationPool(created.url, 4);
    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: PASSWORD,
    });
    await enrollTotp(owner);
    ownerId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("displayName", "=", "Olive Owner")
        .executeTakeFirstOrThrow()
    ).id;
    const { catalog, rows } = owner.call();
    const baseId = (await catalog.createBase({ name: "Shop" })).id;
    tableId = (
      await catalog.createTable({
        baseId,
        name: "Orders",
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          { name: "qty", label: "Quantity", fieldType: "number" },
          { name: "price", label: "Price", fieldType: "number" },
          { name: "due", label: "Due", fieldType: "date" },
          { name: "code", label: "Code", fieldType: "text" },
          { name: "num", label: "Number", fieldType: "autonumber" },
          { name: "born", label: "Created", fieldType: "created_time" },
          { name: "maker", label: "Created by", fieldType: "created_by" },
          { name: "key", label: "Id", fieldType: "row_id" },
        ],
      })
    ).id;
    logId = (
      await catalog.createTable({
        baseId,
        name: "Log",
        columns: [{ name: "note", label: "Note", fieldType: "text" }],
      })
    ).id;
    for (const [name, label, formulaSource] of [
      ["total", "Total", "{qty} * {price}"],
      ["size", "Size", 'IF({total} > 100, "big", "small")'],
      ["late", "Late", "{due} < TODAY()"],
      ["mark", "Mark", '{code} & "!"'],
      ["tag", "Tag", '{num} & {born} & {maker} & {key} & "-" & {ref}'],
    ] as const) {
      await catalog.addColumn({
        tableId,
        name,
        label,
        fieldType: "formula",
        formulaSource,
      });
    }
    rowId = (
      await rows.insert({ tableId, values: { ref: "A", qty: 2, price: 10 } })
    ).id;
    keeperId = await signUpProved(browser(), db, {
      email: `keeper-${suffix}@example.org`,
      displayName: "Kim Keeper",
      password: PASSWORD,
    });
    await owner.call().admin.stepUp({ password: PASSWORD });
    const role = await owner.call().admin.roles.create({
      name: "Keeper",
      permissions: [
        "rows.read",
        "rows.write",
        "automations.manage",
        "webhooks.manage",
        "data.export",
      ],
    });
    await withAudit(db, { userId: ownerId, tableId, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values(
          [tableId, logId].map((scopeId) => ({
            userId: keeperId,
            madeRoleId: role.id,
            scope: "table" as const,
            scopeId,
            givenBy: ownerId,
          })),
        )
        .execute(),
    );
    // They see the total, and never the price it is made of.
    await catalog.setTableAcl({
      tableId,
      userId: keeperId,
      rowFilter: null,
      columns: [
        { column: "price", access: "hide" },
        ...["qty", "code", "total", "mark"].map((column) => ({
          column,
          access: "read" as const,
        })),
      ],
    });
    const groups = taskGroups({
      db,
      bus,
      env: readEnv({
        DATABASE_URL: created.url,
        AUTH_ENCRYPTION_KEY: secret.toString("base64"),
      }),
      files: emptyStore,
      log: (_error, message) => {
        logged.push(message);
      },
    });
    tasks = {
      ...(Object.assign({}, ...groups.map((group) => group.tasks)) as TaskList),
      // What is sent is read where it waits: nobody listens here.
      [TASKS.deliveryAttempt]: () => Promise.resolve(),
    };
  }, 120_000);

  const write = (values: Record<string, string | number | null>) =>
    owner.call().rows.updateMany({ tableId, updates: [{ rowId, values }] });

  beforeEach(async () => {
    for (const id of hooks.splice(0)) await deleteWebhook(db, ownerId, id);
    for (const id of automations.splice(0)) {
      await setAutomationEnabled(db, ownerId, id, false);
    }
    await write({ ref: "A", qty: 2, price: 10 });
    await runJobs(pool, tasks);
    logged.length = 0;
  });

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  /** A webhook as stored: what saves one now is asked by the API alone. */
  async function hook(createdBy: string, ...watchColumns: string[]) {
    const { id } = await createWebhook(db, key, {
      tableId,
      createdBy,
      kind: "http",
      target: TARGET,
      events: ["update"],
      includeValues: true,
      watchColumns,
    });
    hooks.push(id);
    return id;
  }

  async function told(webhookId: string): Promise<WebhookPayload[]> {
    await runJobs(pool, tasks);
    const list = await db
      .selectFrom("deliveries")
      .select("payload")
      .where("webhookId", "=", webhookId)
      .orderBy("createdAt")
      .execute();
    return list.map((item) => item.payload as WebhookPayload);
  }

  async function automation(createdBy: string, ...columns: string[]) {
    const { id } = await saveAutomation(db, {
      tableId,
      createdBy,
      name: "Told",
      enabled: true,
      trigger: { type: "row_updated", columns },
      actions: [
        { type: "create_record", tableId: logId, values: { note: "seen" } },
      ],
    });
    automations.push(id);
    return id;
  }

  async function runs(automationId: string) {
    await runJobs(pool, tasks);
    const list = await db
      .selectFrom("automationRuns")
      .select("id")
      .where("automationId", "=", automationId)
      .execute();
    return list.length;
  }

  it("calls the webhook when its value changed, and says which fields did", async () => {
    const total = await hook(ownerId, "total");
    const size = await hook(ownerId, "size");
    await write({ qty: 5 });
    expect(await told(total)).toMatchObject([
      { event: "update", rowId, changed: ["qty", "total"] },
    ]);
    // Read through another formula, which stayed what it was.
    expect(await told(size)).toEqual([]);
    await write({ qty: 50 });
    expect(await told(size)).toMatchObject([{ changed: ["qty", "size"] }]);
  });

  it("compares one that reads the number, the date or the maker of its row", async () => {
    const tag = await hook(ownerId, "tag");
    await write({ qty: 9 });
    expect(await told(tag)).toEqual([]);
    await write({ ref: "B" });
    expect(await told(tag)).toMatchObject([{ changed: ["ref", "tag"] }]);
    expect(logged).toEqual([]);
  });

  it("says nothing of an update that leaves its value as it was", async () => {
    const total = await hook(ownerId, "total");
    await write({ qty: 4, price: 5 });
    await write({ ref: "B" });
    expect(await told(total)).toEqual([]);
  });

  it("starts the automation the same way", async () => {
    const total = await automation(ownerId, "total");
    await write({ qty: 4, price: 5 });
    await write({ ref: "B" });
    expect(await runs(total)).toBe(0);
    await write({ qty: 5 });
    expect(await runs(total)).toBe(1);
  });

  it("tells nobody that a field kept from them moved it", async () => {
    const theirs = await hook(keeperId, "total", "mark");
    const flow = await automation(keeperId, "total", "mark");
    await write({ price: 12 });
    // Nor by the field beside it, which they see.
    await write({ price: 14, qty: 3 });
    expect(await told(theirs)).toEqual([]);
    expect(await runs(flow)).toBe(0);
    // Of one they see whole, they are told.
    await write({ code: "b" });
    expect(await told(theirs)).toMatchObject([{ changed: ["code", "mark"] }]);
    expect(await runs(flow)).toBe(1);
  });

  it("counts as changed what it can work out no more", async () => {
    const mark = await hook(ownerId, "mark");
    await write({ code: "seven" });
    // Before the queue looks at it, the text it held becomes no number.
    await owner.call().catalog.updateColumn({
      tableId,
      name: "code",
      fieldType: "number",
    });
    expect((await told(mark))[0]).toMatchObject({ changed: ["code", "mark"] });
    expect(logged).toContain("watched formulas not compared: told as changed");
  });

  it("is refused for what nothing tells, by its name", async () => {
    const asked = {
      tableId,
      kind: "http" as const,
      target: TARGET,
      events: ["update" as const],
    };
    const { catalog, automations: flows } = owner.call();
    const flow = (columns: string[]) =>
      flows.create({
        tableId,
        name: "Waits",
        enabled: false,
        trigger: { type: "row_updated", columns },
        actions: [
          { type: "create_record", tableId: logId, values: { note: "seen" } },
        ],
      });
    expect(
      await errorCode(
        catalog.createWebhook({ ...asked, watchColumns: ["late"] }),
      ),
    ).toBe("field_never_told");
    expect(await errorCode(flow(["qty", "late"]))).toBe("field_never_told");
    hooks.push(
      (await catalog.createWebhook({ ...asked, watchColumns: ["total"] })).id,
    );
    await flow(["total", "tag"]);
  });

  it("keeps what was saved before, and its other settings are saved", async () => {
    const { catalog, automations: flows } = owner.call();
    const webhookId = await hook(ownerId, "late");
    await catalog.updateWebhook({
      webhookId,
      name: "Renamed",
      watchColumns: ["late", "total"],
    });
    const id = await automation(ownerId, "late");
    const save = (columns: string[]) =>
      flows.update({
        automationId: id,
        name: "Renamed",
        enabled: true,
        trigger: { type: "row_updated", columns },
        actions: [
          { type: "create_record", tableId: logId, values: { note: "seen" } },
        ],
      });
    await save(["late", "qty"]);
    await save(["qty"]);
    expect(await errorCode(save(["late"]))).toBe("field_never_told");
  });
});
