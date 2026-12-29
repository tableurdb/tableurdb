/**
 * A comment as webhooks and automations are told of it: written through the
 * API, then by the queue's own tasks. Each is told what its author may read,
 * and of nothing else.
 */
import { emptyStore } from "./files/store.test-helpers.js";
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AutomationTrigger } from "@tableurdb/core";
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
import { storeAttachment } from "./attachments.js";
import { keyRing } from "./auth/key-ring.js";
import {
  saveAutomation,
  setAutomationEnabled,
  tryAutomation,
} from "./automations.js";
import { type Env, readEnv } from "./env.js";
import { DiskStore } from "./files/index.js";
import { TASKS } from "./queue/jobs.js";
import { runJobs } from "./queue/run-once.test-helpers.js";
import { taskGroups } from "./queue/tasks.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { applicationPool, createTestDatabase } from "./test-database.js";
import {
  browserFactory,
  enrollTotp,
  joinBase,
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

describe("a comment, told to webhooks and automations", () => {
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
  const editor = browser();
  let ownerId = "";
  let editorId = "";
  let tableId = "";
  let logId = "";
  let open = "";
  let kept = "";
  let stored: DiskStore;
  const hooks: string[] = [];
  const automations: string[] = [];

  beforeAll(async () => {
    const created = await createTestDatabase("comment_events");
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
    const baseId = (await catalog.createBase({ name: "Lab" })).id;
    tableId = (
      await catalog.createTable({
        baseId,
        name: "Samples",
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          { name: "price", label: "Price", fieldType: "number" },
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
    open = (await rows.insert({ tableId, values: { ref: "open" } })).id;
    kept = (await rows.insert({ tableId, values: { ref: "kept" } })).id;
    editorId = await signUpProved(editor, db, {
      email: `editor-${suffix}@example.org`,
      displayName: "Ed Editor",
      password: PASSWORD,
    });
    await joinBase(db, { baseId, userId: editorId, role: "editor" });
    // The editor reads the open row, and never the price.
    await catalog.splitBaseRole({ baseId, userId: editorId });
    await catalog.setTableAcl({
      tableId,
      userId: editorId,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "ref", op: "is", value: "open" }],
      },
      columns: [
        { column: "ref", access: "write" },
        { column: "price", access: "hide" },
      ],
    });
    stored = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-")));
    const groups = taskGroups({
      db,
      bus,
      env: readEnv({
        DATABASE_URL: created.url,
        AUTH_ENCRYPTION_KEY: secret.toString("base64"),
      }),
      files: stored,
      log: () => undefined,
    });
    tasks = {
      ...(Object.assign({}, ...groups.map((group) => group.tasks)) as TaskList),
      // What is sent is read where it waits: nobody listens here.
      [TASKS.deliveryAttempt]: () => Promise.resolve(),
    };
  }, 120_000);

  beforeEach(async () => {
    await pool.query(`delete from graphile_worker._private_jobs`);
    await db.deleteFrom("deliveries").execute();
    for (const id of hooks.splice(0)) await deleteWebhook(db, ownerId, id);
    for (const id of automations.splice(0)) {
      await setAutomationEnabled(db, ownerId, id, false);
    }
  });

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  const say = async (
    body: string,
    about: {
      rowId?: string;
      field?: string;
      parentId?: string;
      files?: string[];
    } = {},
  ) =>
    (
      await owner
        .call()
        .rows.addComment({ tableId, rowId: open, body, ...about })
    ).id;

  async function hook(
    createdBy: string,
    includeValues: boolean,
    filter?: string,
  ) {
    const { id } = await createWebhook(db, key, {
      tableId,
      createdBy,
      kind: "http",
      target: "https://hooks.example.org/comments",
      events: ["comment", "comment_resolved"],
      includeValues,
      ...(filter
        ? {
            filter: {
              conjunction: "and",
              conditions: [{ column: "ref", op: "is", value: filter }],
            },
          }
        : {}),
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

  const noted = {
    type: "create_record" as const,
    tableId: "",
    values: {
      note: "{{ref}}: {{comment_by}} [{{comment_field}}] {{comment_text}}",
    },
  };

  async function automation(
    createdBy: string,
    trigger: AutomationTrigger = { type: "commented", on: "added" },
  ) {
    const { id } = await saveAutomation(db, {
      tableId,
      createdBy,
      name: "Told",
      enabled: true,
      trigger,
      actions: [{ ...noted, tableId: logId }],
    });
    automations.push(id);
    return id;
  }

  async function runs(id: string) {
    await runJobs(pool, tasks);
    return db
      .selectFrom("automationRuns")
      .select(["status", "error", "rowId", "trigger"])
      .where("automationId", "=", id)
      .execute();
  }

  async function notes(): Promise<unknown[]> {
    const { rows } = await owner
      .call()
      .rows.read({ tableId: logId, limit: 50 });
    return rows.map((row) => row.note).filter(Boolean);
  }

  it("sends a webhook what was said, its thread and its field, with the values alone", async () => {
    const full = await hook(ownerId, true);
    const bare = await hook(ownerId, false);
    const thread = await say(`Is it right, @[Ed Editor](${editorId})?`, {
      field: "price",
    });
    const reply = await say("It is", { parentId: thread });
    const [first, second] = await told(full);
    expect(first).toMatchObject({
      event: "comment",
      rowId: open,
      changed: null,
      source: "web",
      comment: {
        id: thread,
        replyTo: null,
        field: "price",
        text: "Is it right, @Ed Editor?",
        by: "Olive Owner",
      },
      row: { fields: { ref: "open" } },
    });
    expect(second).toMatchObject({
      event: "comment",
      comment: { id: reply, replyTo: thread, field: "price", text: "It is" },
    });
    const [named] = await told(bare);
    expect(named?.row).toBeNull();
    expect(named?.comment).toEqual({
      id: thread,
      replyTo: null,
      field: "price",
    });
  });

  it("tells of the files a comment carries, and names them where it says nothing", async () => {
    const [key, second] = await Promise.all(
      ["screen.png", "notes.txt"].map(async (filename) => {
        const { key: sent } = await storeAttachment(db, stored, {
          tableId,
          userId: ownerId,
          filename,
          bytes: Buffer.from("made up"),
        });
        return sent;
      }),
    );
    if (!key || !second) throw new Error("not sent");
    const full = await hook(ownerId, true);
    const bare = await hook(ownerId, false);
    await automation(ownerId);
    await say("", { files: [key, second] });
    const [first] = await told(full);
    expect(first?.comment).toMatchObject({
      text: "",
      files: [
        { key, filename: "screen.png", size: 7 },
        { key: second, filename: "notes.txt", size: 7 },
      ],
    });
    const [named] = await told(bare);
    expect(named?.comment).not.toHaveProperty("files");
    expect(await notes()).toContain(
      "open: Olive Owner [] screen.png, notes.txt",
    );
  });

  it("tells once that a thread was resolved, and not that it was opened again", async () => {
    const id = await hook(ownerId, true);
    const thread = await say("Checked?");
    const { rows } = owner.call();
    await rows.resolveComment({ commentId: thread, resolved: true });
    await rows.resolveComment({ commentId: thread, resolved: true });
    const events = ["comment", "comment_resolved"];
    expect((await told(id)).map(({ event }) => event)).toEqual(events);
    await rows.resolveComment({ commentId: thread, resolved: false });
    expect((await told(id)).map(({ event }) => event)).toEqual(events);
  });

  it("tells nothing of a thread opened again before it was told", async () => {
    const id = await hook(ownerId, true);
    const thread = await say("Checked?");
    const { rows } = owner.call();
    await rows.resolveComment({ commentId: thread, resolved: true });
    await say("Not yet", { parentId: thread });
    expect((await told(id)).map(({ event }) => event)).toEqual([
      "comment",
      "comment",
    ]);
  });

  it("holds a webhook to its condition", async () => {
    const id = await hook(ownerId, false, "kept");
    await say("On the open row");
    await say("On the kept row", { rowId: kept });
    expect((await told(id)).map(({ rowId }) => rowId)).toEqual([kept]);
  });

  it("tells a webhook nothing of a row, or a field, kept from its maker", async () => {
    const id = await hook(editorId, true);
    await say("On a row they do not read", { rowId: kept });
    await say("On a field they do not read", { field: "price" });
    const seen = await say("For everyone", { field: "ref" });
    expect((await told(id)).map(({ comment }) => comment?.id)).toEqual([seen]);
  });

  it("tells nothing of a comment deleted before it was told", async () => {
    const id = await hook(ownerId, true);
    const gone = await say("Withdrawn");
    await owner.call().rows.deleteComment({ commentId: gone });
    expect(await told(id)).toEqual([]);
  });

  it("starts an automation on its row, which writes who said what of which field", async () => {
    const id = await automation(ownerId);
    await say("Too much", { field: "price" });
    expect(await runs(id)).toEqual([
      { status: "success", error: null, rowId: open, trigger: "commented" },
    ]);
    expect(await notes()).toContain("open: Olive Owner [Price] Too much");
  });

  it("starts the one that waits for a thread resolved with who resolved it", async () => {
    const added = await automation(ownerId);
    const resolved = await automation(ownerId, {
      type: "commented",
      on: "resolved",
    });
    const thread = (
      await editor
        .call()
        .rows.addComment({ tableId, rowId: open, body: "Seen" })
    ).id;
    expect(await runs(added)).toHaveLength(1);
    expect(await runs(resolved)).toHaveLength(0);
    await owner
      .call()
      .rows.resolveComment({ commentId: thread, resolved: true });
    expect(await runs(added)).toHaveLength(1);
    expect(await runs(resolved)).toHaveLength(1);
    expect(await notes()).toEqual(
      expect.arrayContaining([
        "open: Ed Editor [] Seen",
        "open: Olive Owner [] Seen",
      ]),
    );
  });

  it("starts nothing for an author the row or the field is kept from", async () => {
    const id = await automation(editorId);
    await say("On a row they do not read", { rowId: kept });
    await say("On a field they do not read", { field: "price" });
    expect(await runs(id)).toEqual([]);
    await say("For everyone");
    expect(await runs(id)).toHaveLength(1);
  });

  it("is tried on the last comment its author reads, or on a row without one", async () => {
    const deps = {
      db,
      bus,
      smtp: {},
      files: emptyStore,
      webOrigin: "https://grid.example.org",
      log: () => undefined,
    };
    const attempt = async (createdBy: string, on: "added" | "resolved") => {
      const id = await automation(createdBy, { type: "commented", on });
      const saved = await db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
      const done = await tryAutomation(deps, saved, { depth: 0 });
      return { meets: done.row?.meets, would: done.steps[0]?.would };
    };
    await say("The last one read by both", { field: "ref" });
    await say("Of the price", { field: "price" });
    expect(JSON.stringify(await attempt(ownerId, "added"))).toContain(
      "open: Olive Owner [Price] Of the price",
    );
    const tried = JSON.stringify(await attempt(editorId, "added"));
    expect(tried).toContain("[Ref] The last one read by both");
    expect(tried).not.toContain("price");
    await db.updateTable("comments").set({ resolvedAt: null }).execute();
    expect(await attempt(ownerId, "resolved")).toMatchObject({ meets: false });
  });
});
