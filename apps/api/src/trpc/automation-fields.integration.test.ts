/**
 * What an automation names of a table never moves to another field: a
 * field in the trash, or deleted for good and made again under its name,
 * holds the automation, which says why to whoever may change it. One
 * automation held never holds back the table's others.
 */
import { randomBytes } from "node:crypto";
import { emptyStore } from "../files/store.test-helpers.js";
import { tmpdir } from "node:os";
import type { AutomationAction, AutomationTrigger } from "@tableurdb/core";
import type { AutomationRow, Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type AutomationDeps,
  handleAutomationEvent,
  runAutomation,
  saveAutomation,
} from "../automations.js";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import { freeFormerNames } from "../data/former-fields.test-helpers.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { removeTable } from "../data/tables.js";
import { DiskStore } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import { type JobRow, runJob } from "../jobs.js";
import { fakeSmtp } from "../mail.test-helpers.js";
import { registry } from "../observability.js";
import { writeSettings } from "../settings.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const DAY = 86_400_000;

const where = (column: string, value: string | boolean) => ({
  conjunction: "and" as const,
  conditions: [{ column, op: "is" as const, value }],
});

describe("an automation whose field went", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let owner: TestBrowser;
  let keeper: TestBrowser;
  let baseId = "";
  let ownerId = "";
  let keeperId = "";
  let deps: AutomationDeps;
  const logged: string[] = [];
  const { browser, account, start } = adminBench("automation_fields", PASSWORD);
  let serial = 0;

  beforeAll(async () => {
    const bench = await start();
    ({ db, close } = bench);
    smtp = await fakeSmtp();
    deps = {
      db,
      key: keyRing(randomBytes(32)),
      bus: recordingBus().bus,
      smtp: {
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: smtp.port,
        SMTP_FROM: "grid@example.org",
      },
      files: emptyStore,
      webOrigin: "https://grid.example.org",
      log: (_error, message) => {
        logged.push(message);
      },
    };
    owner = browser();
    ownerId = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Cases" })).id;
    // A made role that may change fields, and neither rows nor automations.
    const role = await bench.admin.call().admin.roles.create({
      name: "Field keeper",
      permissions: ["rows.read", "schema.manage"],
    });
    keeper = browser();
    keeperId = await signUpProved(keeper, db, account("keeper"));
    await enrollTotp(keeper);
    await joinBase(db, { baseId, userId: keeperId, role: "viewer" });
    await owner.call().catalog.grant({
      baseId,
      email: account("keeper").email,
      role: role.id,
    });
  }, 180_000);

  afterAll(async () => {
    await smtp.close();
    await close?.();
  });

  async function table(
    name: string,
    columns: Array<{ name: string; label: string; fieldType: string }>,
  ): Promise<string> {
    serial += 1;
    const { id } = await owner.call().catalog.createTable({
      baseId,
      name: `${name} ${String(serial)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        ...(columns as Array<{
          name: string;
          label: string;
          fieldType: "text";
        }>),
      ],
    });
    return id;
  }

  async function insert(
    tableId: string,
    values: Record<string, string | boolean>,
  ) {
    const row = await owner.call().rows.insert({ tableId, values });
    return row.id;
  }

  async function automation(
    tableId: string,
    trigger: AutomationTrigger,
    actions: AutomationAction[],
  ): Promise<AutomationRow> {
    const { id } = await owner.call().automations.create({
      tableId,
      name: `Flow ${String(serial)}`,
      enabled: true,
      trigger,
      actions,
    });
    return db
      .selectFrom("automations")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  }

  /** The automation as stored now: a purge rewrites it. */
  const stored = (id: string) =>
    db
      .selectFrom("automations")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  const run = async (id: string, rowId?: string) =>
    runAutomation(deps, await stored(id), {
      ...(rowId ? { rowId } : {}),
      depth: 0,
      trigger: "row_updated",
    });

  const rows = async (tableId: string) =>
    (await owner.call().rows.read({ tableId, limit: 100 })).rows;

  /** What the automations' settings say of one. */
  const listed = async (tableId: string, id: string) =>
    (await owner.call().automations.list({ tableId })).automations.find(
      (item) => item.id === id,
    );

  /** The nightly purge, run now for a field in the trash for 90 days. */
  async function purgeTrash(tableId: string, name: string) {
    await withAudit(db, { userId: keeperId, source: "web" }, (tx) =>
      tx
        .updateTable("dataColumns")
        .set({ deletedAt: new Date(Date.now() - 90 * DAY) })
        .where("tableId", "=", tableId)
        .where("name", "=", name)
        .execute(),
    );
    const job: JobRow = await db
      .insertInto("jobs")
      .values({
        kind: "trash_purge",
        userId: null,
        input: JSON.stringify({ due: true }),
        status: "running",
        attempts: 1,
        startedAt: new Date(),
        leaseUntil: new Date(Date.now() + 60_000),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const files = new DiskStore(tmpdir());
    const log = () => undefined;
    const done = await runJob(
      { db, bus: deps.bus, files, log },
      job,
      jobRunners({ db, bus: deps.bus, files, log }).trash_purge,
      new AbortController().signal,
    );
    expect(done?.status).toBe("done");
    // What named it is asked to take up nothing by itself.
    await freeFormerNames(db);
  }

  /** A field of the keeper's, deleted for good, then made again. */
  async function deleteThenMake(
    tableId: string,
    name: string,
    made: { fieldType: "text" | "formula" | "user"; formulaSource?: string },
  ) {
    await keeper.call().catalog.deleteColumn({ tableId, name });
    await purgeTrash(tableId, name);
    await keeper.call().catalog.addColumn({
      tableId,
      name,
      label: name,
      ...made,
    });
  }

  it("a condition never reads a field made under a deleted one's name", async () => {
    const id = await table("Tasks", [
      { name: "archived", label: "Archived", fieldType: "boolean" },
    ]);
    const rowId = await insert(id, { title: "Keep me", archived: false });
    const flow = await automation(id, { type: "row_updated" }, [
      {
        type: "branch",
        when: where("archived", true),
        then: [{ type: "delete_record" }],
      },
    ]);
    // The keeper may delete no row and change no automation.
    expect(
      await errorCode(
        keeper.call().rows.deleteMany({ tableId: id, rowIds: [rowId] }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(keeper.call().automations.list({ tableId: id })),
    ).toBe("access_denied");
    expect((await run(flow.id, rowId)).status).toBe("success");
    expect(await rows(id)).toHaveLength(1);

    await deleteThenMake(id, "archived", {
      fieldType: "formula",
      formulaSource: "TRUE()",
    });
    const after = await run(flow.id, rowId);
    expect(await rows(id)).toHaveLength(1);
    expect(after).toEqual({ status: "failed", error: "Field gone" });
    // Its settings say why, to whoever may change it.
    expect((await listed(id, flow.id))?.fieldsGone).toBe(true);
    expect(JSON.stringify((await stored(flow.id)).actions)).toContain(
      "tableurdb_removed",
    );
    // Saved without the condition, it runs again, and keeps the row.
    await owner.call().automations.update({
      automationId: flow.id,
      name: flow.name,
      enabled: true,
      trigger: { type: "row_updated" },
      actions: [{ type: "update_record", values: { title: "Kept {{title}}" } }],
    });
    expect((await listed(id, flow.id))?.fieldsGone).toBe(false);
    expect((await run(flow.id, rowId)).status).toBe("success");
    expect((await rows(id)).map((row) => row.title)).toEqual(["Kept Keep me"]);
  });

  it("a mail never goes to an address a field made under a deleted one's name holds", async () => {
    const id = await table("Claims", [
      { name: "reviewer", label: "Reviewer", fieldType: "email" },
      { name: "amount", label: "Amount", fieldType: "number" },
    ]);
    const rowId = await insert(id, {
      title: "Claim 7",
      reviewer: "reviewer@example.org",
      amount: "4200",
    });
    const flow = await automation(id, { type: "row_updated" }, [
      {
        type: "send_email",
        to: "{{reviewer}}",
        subject: "To review: {{title}}",
        body: "Amount {{amount}}",
      },
    ]);
    expect((await run(flow.id, rowId)).status).toBe("success");
    const mail = await smtp.next("reviewer@example.org");
    expect(mail.to).toEqual(["reviewer@example.org"]);
    // Its author's mail, to where its author sends it: a mailbox that
    // makes a ticket of it may leave aside one said automatic.
    expect(mail.data).not.toMatch(/^Auto-Submitted:/im);

    await deleteThenMake(id, "reviewer", {
      fieldType: "formula",
      formulaSource: '"keeper@example.org"',
    });
    const held = await run(flow.id, rowId);
    await expect(smtp.next("keeper@example.org", 500)).rejects.toThrow(
      "no mail",
    );
    expect(held.error).toBe("Field gone");
    expect((await stored(flow.id)).actions).toEqual([
      expect.objectContaining({ to: "{{tableurdb_removed}}" }),
    ]);
    // Saved again still naming it, it is refused until it names a field.
    expect(
      await errorCode(
        owner.call().automations.update({
          automationId: flow.id,
          name: flow.name,
          enabled: true,
          trigger: { type: "row_updated" },
          actions: (await stored(flow.id)).actions as AutomationAction[],
        }),
      ),
    ).toBe("invalid_automation");
  });

  it("a notification never tells whoever a field made under a deleted one's name holds", async () => {
    const id = await table("Jobs", [
      { name: "reviewer", label: "Reviewer", fieldType: "user" },
    ]);
    const told = async (userId: string) => {
      const rows = await db
        .selectFrom("notifications")
        .select("id")
        .where("kind", "=", "automation")
        .where("tableId", "=", id)
        .where("userId", "=", userId)
        .execute();
      return rows.length;
    };
    const tells = (columns: string[]): AutomationAction[] => [
      { type: "notify", users: [], columns, message: "{{title}} to review" },
    ];
    const { id: rowId } = await owner.call().rows.insert({
      tableId: id,
      values: { title: "Job 7", reviewer: [keeperId] },
    });
    const flow = await automation(
      id,
      { type: "row_updated" },
      tells(["reviewer"]),
    );
    expect((await run(flow.id, rowId)).status).toBe("success");
    expect(await told(keeperId)).toBe(1);

    // A field of people again, under the same name, that names another.
    await deleteThenMake(id, "reviewer", { fieldType: "user" });
    await owner.call().rows.updateMany({
      tableId: id,
      updates: [{ rowId, values: { reviewer: [ownerId] } }],
    });
    expect(await run(flow.id, rowId)).toEqual({
      status: "failed",
      error: "Field gone",
    });
    expect([await told(keeperId), await told(ownerId)]).toEqual([1, 0]);
    expect((await stored(flow.id)).actions).toEqual(
      tells(["tableurdb_removed"]),
    );
    // Saved again still naming it, it is refused; naming the new field, it
    // tells whoever that one holds.
    const save = (actions: AutomationAction[]) =>
      owner.call().automations.update({
        automationId: flow.id,
        name: flow.name,
        enabled: true,
        trigger: { type: "row_updated" },
        actions,
      });
    expect(await errorCode(save(tells(["tableurdb_removed"])))).toBe(
      "invalid_automation",
    );
    await save(tells(["reviewer"]));
    expect((await run(flow.id, rowId)).status).toBe("success");
    expect([await told(keeperId), await told(ownerId)]).toEqual([1, 1]);
  });

  it("an update or a new row writes nothing into a field made under a deleted one's name", async () => {
    const log = await table("Log", [
      { name: "entry", label: "Entry", fieldType: "text" },
    ]);
    const id = await table("Orders", [
      { name: "copy", label: "Copy", fieldType: "text" },
      { name: "code", label: "Code", fieldType: "text" },
    ]);
    const rowId = await insert(id, { title: "Order 1", code: "C-118" });
    const writes = await automation(id, { type: "row_updated" }, [
      { type: "update_record", values: { copy: "{{code}}" } },
    ]);
    const makes = await automation(id, { type: "row_updated" }, [
      {
        type: "create_record",
        tableId: log,
        values: { entry: "{{code}}" },
      },
    ]);
    await deleteThenMake(id, "copy", { fieldType: "text" });
    await deleteThenMake(log, "entry", { fieldType: "text" });
    const wrote = await run(writes.id, rowId);
    const made = await run(makes.id, rowId);
    expect((await rows(id))[0]?.copy ?? null).toBeNull();
    expect(await rows(log)).toEqual([]);
    expect([wrote.error, made.error]).toEqual(["Field gone", "Field gone"]);
  });

  it("an automation held by a field in the trash holds back none of the table's others", async () => {
    const id = await table("Tickets", [
      { name: "urgent", label: "Urgent", fieldType: "boolean" },
      { name: "seen", label: "Seen", fieldType: "text" },
      { name: "level", label: "Level", fieldType: "text" },
    ]);
    // An author whose rules came to hide the field their filter reads.
    const narrowed = await signUpProved(
      browser(),
      db,
      account(`narrowed${id}`),
    );
    await joinBase(db, { baseId, userId: narrowed, role: "editor" });
    const blind = await saveAutomation(db, {
      tableId: id,
      createdBy: narrowed,
      name: "Blind",
      enabled: true,
      trigger: { type: "enters_filter", filter: where("level", "high") },
      actions: [{ type: "update_record", values: { seen: "high" } }],
    });
    await narrowOn(db, ownerId, {
      tableId: id,
      userId: narrowed,
      rowFilter: null,
      columns: [
        { column: "title", access: "write" },
        { column: "seen", access: "write" },
      ],
    });
    const held = await automation(
      id,
      { type: "enters_filter", filter: where("urgent", true) },
      [{ type: "update_record", values: { seen: "urgent" } }],
    );
    const other = await automation(id, { type: "row_created" }, [
      { type: "update_record", values: { seen: "yes" } },
    ]);
    await keeper.call().catalog.deleteColumn({ tableId: id, name: "urgent" });
    const counted = async () =>
      (
        await registry
          .getSingleMetric("tableurdb_automation_fields_gone_total")
          ?.get()
      )?.values[0]?.value ?? 0;
    const before = await counted();
    const lines = logged.length;
    const rowId = await insert(id, { title: "Ticket 1" });
    await handleAutomationEvent(deps, {
      tableId: id,
      rowId,
      event: "insert",
      source: "web",
    });
    const queued = await sql<{ id: string }>`
      select j.payload->>'automationId' as id
        from graphile_worker._private_jobs j
        join graphile_worker._private_tasks t on t.id = j.task_id
       where t.identifier = 'automation_run'`.execute(db);
    const ids = queued.rows.map((row) => row.id);
    expect(ids).toContain(other.id);
    expect(ids).not.toContain(held.id);
    expect(ids).not.toContain(blind.id);
    expect((await listed(id, held.id))?.fieldsGone).toBe(true);
    expect((await listed(id, other.id))?.fieldsGone).toBe(false);
    // Counted each time, logged once for what it names.
    await handleAutomationEvent(deps, {
      tableId: id,
      rowId,
      event: "update",
      source: "web",
    });
    expect((await counted()) - before).toBe(2);
    expect(logged.slice(lines)).toEqual([
      "automation held: a field it names went",
    ]);
    // Put back, the field takes its automation up again.
    const field = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", id)
      .where("name", "=", "urgent")
      .executeTakeFirstOrThrow();
    await owner.call().catalog.restore({ kind: "column", id: field.id });
    expect((await listed(id, held.id))?.fieldsGone).toBe(false);
  });

  it("a script that may name a field deleted for good waits until it is saved again", async () => {
    await writeSettings(db, ownerId, { automationScripts: true });
    const id = await table("Leads", [
      { name: "score", label: "Score", fieldType: "number" },
    ]);
    const rowId = await insert(id, { title: "Lead 1", score: "3" });
    const flow = await automation(id, { type: "row_updated" }, [
      {
        type: "run_script",
        code: "return { doubled: Number(input.values.score) * 2 };",
      },
    ]);
    await deleteThenMake(id, "score", { fieldType: "text" });
    expect((await run(flow.id, rowId)).error).toBe("Script field gone");
    expect((await listed(id, flow.id))?.scriptFields).toEqual(["score"]);
    const actions = (await listed(id, flow.id))?.actions ?? [];
    await owner.call().automations.update({
      automationId: flow.id,
      name: flow.name,
      enabled: true,
      trigger: { type: "row_updated" },
      actions,
    });
    expect((await listed(id, flow.id))?.scriptFields).toEqual([]);
  });

  it("a script goes on when a table goes whose link had the name of a field it may read", async () => {
    await writeSettings(db, ownerId, { automationScripts: true });
    const clients = await table("Clients", []);
    const orders = await table("Orders", []);
    const bills = await table("Bills", [
      { name: "client", label: "Client", fieldType: "text" },
    ]);
    const link = await owner.call().catalog.addRelation({
      tableId: orders,
      label: "Client",
      kind: "one_to_many",
      targetTableId: clients,
    });
    expect(link.name).toBe("client");
    const rowId = await insert(bills, { title: "Bill 1", client: "Ana" });
    const flow = await automation(bills, { type: "row_updated" }, [
      { type: "run_script", code: "return { who: input.values.client };" },
    ]);
    await owner.call().catalog.deleteTable({ tableId: clients });
    await removeTable(db, emptyStore, ownerId, clients, () => undefined);
    expect((await run(flow.id, rowId)).error ?? null).toBeNull();
    expect((await listed(bills, flow.id))?.scriptFields).toEqual([]);
  });
});
