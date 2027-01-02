/**
 * An automation that follows a file at an address (ADR 0227), against a
 * real database: what it writes, leaves alone and refuses, and under whose
 * rights.
 */
import { emptyStore } from "./files/store.test-helpers.js";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import {
  dayInZone,
  type ImportFileAction,
  type Permission,
} from "@tableurdb/core";
import type { AutomationRow, Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadBindings } from "./auth/access.js";
import {
  assertAutomation,
  type AutomationDeps,
  runAutomation,
  runDueSchedules,
  saveAutomation,
  tryAutomation,
} from "./automations.js";
import { mappingByHeader } from "./automation-import.js";
import { withAudit } from "./data/audit-context.js";
import { whileHeld } from "./data/held-lock.js";
import { setMemberRole } from "./data/members.js";
import { readPage } from "./data/rows.js";
import { setTableAcl } from "./data/acl.js";
import { insertBase, insertTable, updateColumn } from "./data/schema-ops.js";
import { setTableRole } from "./data/sharing.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import {
  changeStatus,
  createRows,
  findLiveTable,
  loadRowScope,
} from "./services/rows.js";
import { writeSettings } from "./settings.js";
import { createTestDatabase } from "./test-database.js";

/** What the address answers: its host's name is public, and made up. */
const served = vi.hoisted(() => ({
  file: "",
  name: "stock.csv",
  asked: [] as string[],
  /** What each answer waits for, when a test makes the address slow. */
  slow: undefined as Promise<void> | undefined,
}));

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
    downloadOutbound: async (call: { url: string; path: string }) => {
      served.asked.push(call.url);
      await served.slow;
      await writeFile(call.path, served.file);
      return {
        url: call.url,
        size: Buffer.byteLength(served.file),
        contentType: "text/csv",
        filename: served.name,
      };
    },
  };
});

/** How many rows each deletion asked for, refused ones included. */
const deletions = vi.hoisted(() => [] as number[]);

vi.mock("./services/rows.js", async (original) => {
  const actual = await original<typeof import("./services/rows.js")>();
  return {
    ...actual,
    deleteRows: (...call: Parameters<typeof actual.deleteRows>) => {
      deletions.push(call[2].length);
      return actual.deleteRows(...call);
    },
  };
});

const suffix = randomBytes(6).toString("hex");
const { bus } = recordingBus();

const FOLLOW: ImportFileAction = {
  type: "import_file",
  url: "https://files.example.org/stock.csv",
  fields: [
    { header: "Ref", column: "ref" },
    { header: "Name", column: "name" },
    { header: "Left", column: "left_over" },
  ],
  key: "ref",
  addOptions: true,
};

describe("an automation that follows a file at an address", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let deps: AutomationDeps;
  let owner = "";
  let editor = "";
  let baseId = "";
  let tableId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("automation-import");
    ({ db, close } = created);
    const [first, second] = await db
      .insertInto("users")
      .values(
        ["owner", "editor"].map((name) => ({
          email: `${name}-${suffix}@example.com`,
          displayName: name,
        })),
      )
      .returning("id")
      .execute();
    owner = first?.id ?? "";
    editor = second?.id ?? "";
    baseId = (await insertBase(db, owner, { name: "Shop" })).id;
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Stock",
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          { name: "name", label: "Name", fieldType: "text" },
          { name: "left_over", label: "Left", fieldType: "number" },
        ],
      })
    ).id;
    deps = {
      db,
      bus,
      smtp: {},
      files: emptyStore,
      webOrigin: "https://tableurdb.example.org",
      log: () => undefined,
    };
  });

  afterAll(async () => {
    await close?.();
  });

  async function follow(
    action: Partial<ImportFileAction> = {},
    createdBy = owner,
  ): Promise<AutomationRow> {
    const saved = await saveAutomation(db, {
      tableId,
      createdBy,
      name: "Follow the stock",
      enabled: true,
      trigger: { type: "webhook" },
      actions: [{ ...FOLLOW, ...action }],
    });
    return db
      .selectFrom("automations")
      .selectAll()
      .where("id", "=", saved.id)
      .executeTakeFirstOrThrow();
  }

  const run = (automation: AutomationRow) =>
    runAutomation(deps, automation, { depth: 0, trigger: "webhook" });

  async function lastStep(automation: AutomationRow) {
    const last = await db
      .selectFrom("automationRuns")
      .select("steps")
      .where("automationId", "=", automation.id)
      .orderBy("startedAt", "desc")
      .executeTakeFirstOrThrow();
    return (last.steps as Array<Record<string, unknown>>)[0];
  }

  async function rows() {
    const table = await findLiveTable(db, tableId);
    if (!table) throw new Error("no table");
    const { engine } = await loadRowScope(
      db,
      { userId: owner, bindings: await loadBindings(db, owner) },
      table,
    );
    const page = await readPage(
      db,
      engine,
      { limit: 100, timeZone: "UTC", me: owner },
      { total: false },
    );
    return page.rows
      .map((row) => [row.ref, row.name, row.left_over])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  }

  /** The locks this database's sessions hold until they let them go. */
  const locksHeld = () =>
    sql<{ held: string }>`
      select count(*) as held from pg_locks
       where locktype = 'advisory'
         and database = (select oid from pg_database
                          where datname = current_database())
    `.execute(db);

  const trail = () =>
    db
      .selectFrom("auditEvents")
      .select(["action", "source", "reason"])
      .where("tableId", "=", tableId)
      .where("recordId", "is not", null)
      .orderBy("occurredAt")
      .execute();

  it("adds the rows, then writes only what differs, wherever its columns moved", async () => {
    const automation = await follow();
    served.file = "Ref,Name,Left\nA,Apple,3\nB,Bread,4\n";
    expect(await run(automation)).toEqual({ status: "success" });
    expect(await lastStep(automation)).toEqual({
      type: "1.import_file",
      ok: true,
      report: { inserted: 2, updated: 0, unchanged: 0, failed: 0, errors: [] },
    });
    const before = await trail();
    expect(before).toHaveLength(2);
    expect(before[0]).toMatchObject({
      source: `automation:${automation.id}`,
    });
    expect(before[0]?.reason).toContain("Follow the stock");

    // The columns changed places, one row changed, one is new, one is gone.
    served.file = "Left,Note,Ref,Name\n3,x,A,Apple\n1,y,C,Cake\n";
    expect(await run(automation)).toEqual({ status: "success" });
    expect(await lastStep(automation)).toMatchObject({
      report: { inserted: 1, updated: 0, unchanged: 1, failed: 0 },
    });
    expect(await rows()).toEqual([
      ["A", "Apple", "3"],
      ["B", "Bread", "4"],
      ["C", "Cake", "1"],
    ]);
    expect(await trail()).toHaveLength(3);
  });

  it("dates a new row where the instance is, and reads the file's hours where its maker was", async () => {
    const { id: arrivals } = await insertTable(db, owner, {
      baseId,
      name: "Arrivals",
      columns: [
        { name: "ref", label: "Ref", fieldType: "text" },
        { name: "came", label: "Came", fieldType: "datetime" },
        {
          name: "noted",
          label: "Noted",
          fieldType: "date",
          config: { defaultValue: "today" },
        },
      ],
    });
    const saved = await saveAutomation(db, {
      tableId: arrivals,
      createdBy: owner,
      name: "Follow the arrivals",
      enabled: true,
      trigger: { type: "webhook" },
      actions: [
        {
          type: "import_file",
          url: FOLLOW.url,
          fields: [
            { header: "Ref", column: "ref" },
            { header: "Came", column: "came" },
          ],
          key: "ref",
          addOptions: false,
          timeZone: "Pacific/Pago_Pago",
        },
      ],
    });
    served.file = "Ref,Came\nA,2026-12-07 09:00\n";
    await writeSettings(db, owner, { defaultTimeZone: "Pacific/Kiritimati" });
    try {
      const automation = await db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", saved.id)
        .executeTakeFirstOrThrow();
      expect(await run(automation)).toEqual({ status: "success" });
      const table = await findLiveTable(db, arrivals);
      if (!table) throw new Error("no table");
      const { engine } = await loadRowScope(
        db,
        { userId: owner, bindings: await loadBindings(db, owner) },
        table,
      );
      const { rows: made } = await readPage(
        db,
        engine,
        { limit: 5 },
        { total: false },
      );
      expect(made).toMatchObject([
        { ref: "A", noted: dayInZone(new Date(), "Pacific/Kiritimati") },
      ]);
      expect(new Date(String(made[0]?.came)).toISOString()).toBe(
        "2026-12-07T20:00:00.000Z",
      );
    } finally {
      await writeSettings(db, owner, { defaultTimeZone: "UTC" });
    }
  });

  it("refuses a line without a key, and says which without its values", async () => {
    const automation = await follow();
    served.file = "Ref,Name,Left\n,Nameless,3\nA,Apple,lots\nB,Bread,5\n";
    const count = (await rows()).length;
    expect(await run(automation)).toEqual({ status: "success" });
    const step = await lastStep(automation);
    expect(step).toMatchObject({
      ok: true,
      report: { inserted: 0, updated: 1, failed: 2 },
    });
    expect(JSON.stringify(step)).toContain("value_required");
    expect(JSON.stringify(step)).not.toContain("lots");
    expect(await rows()).toHaveLength(count);
  });

  it("fails when every line is refused, and when a column is gone", async () => {
    const automation = await follow();
    served.file = "Ref,Name,Left\nA,Apple,lots\n";
    expect(await run(automation)).toEqual({
      status: "failed",
      error: "Every line of the file was refused",
    });
    const kept = await rows();
    served.file = "Ref,Title,Left\nA,Apple,9\n";
    expect(await run(automation)).toEqual({
      status: "failed",
      error: "The file no longer has this column: Name",
    });
    expect(await rows()).toEqual(kept);
  });

  it("is passed over when its author asked to go on without the file", async () => {
    served.file = "Ref,Title,Left\nA,Apple,9\n";
    const automation = await follow({ goOn: true });
    expect(await run(automation)).toEqual({ status: "success", passed: 1 });
    expect(await lastStep(automation)).toEqual({
      type: "1.import_file",
      ok: false,
      error: "The file no longer has this column: Name",
    });
  });

  it("finds a calendar's columns in the language they were named in", async () => {
    served.name = "team.ics";
    served.file = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:fair",
      "SUMMARY:Fair",
      "DTSTART:20270104T090000Z",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n");
    const fields = [
      { header: "Identifiant", column: "ref" },
      { header: "Titre", column: "name" },
    ];
    expect(await run(await follow({ fields, locale: "fr" }))).toEqual({
      status: "success",
    });
    expect(await run(await follow({ fields, locale: "en" }))).toMatchObject({
      status: "failed",
    });
    expect(await rows()).toContainEqual(["fair", "Fair", null]);
    served.name = "stock.csv";
  });

  describe("rows gone from the file", () => {
    const refs = async () => (await rows()).map(([ref]) => ref);

    it("puts them in the trash when asked, and only them", async () => {
      served.file = "Ref,Name,Left\nG1,One,1\nG2,Two,2\nG3,Three,3\n";
      const kept = await follow();
      const trashing = await follow({ gone: "trash" });
      expect(await run(kept)).toEqual({ status: "success" });
      const table = await findLiveTable(db, tableId);
      if (!table) throw new Error("no table");
      const scope = await loadRowScope(
        db,
        { userId: owner, bindings: await loadBindings(db, owner) },
        table,
      );
      await createRows(deps, scope, [{ values: { name: "By hand" } }], {
        source: "web",
      });
      const before = await refs();

      // G3's line is refused for another cell: it has not left the file.
      served.file = "Ref,Name,Left\nG1,One,1\nG3,Three,many\n";
      expect(await run(kept)).toEqual({ status: "success" });
      expect(await refs()).toEqual(before);
      expect(await run(trashing)).toEqual({ status: "success" });
      expect(await refs()).toEqual(["G1", "G3", null]);
      const { report } = (await lastStep(trashing)) as {
        report: Record<string, unknown>;
      };
      expect(report).toMatchObject({ failed: 1, kept: 0 });
      expect(report.trashed).toBe(before.length - 3);
      const trashed = await db
        .selectFrom("auditEvents")
        .select(["source"])
        .where("tableId", "=", tableId)
        .where("action", "=", "delete")
        .execute();
      expect(new Set(trashed.map((event) => event.source))).toEqual(
        new Set([`automation:${trashing.id}`]),
      );
    });

    it("puts every row of a key in the trash in one run", async () => {
      const before = await refs();
      const table = await findLiveTable(db, tableId);
      if (!table) throw new Error("no table");
      const scope = await loadRowScope(
        db,
        { userId: owner, bindings: await loadBindings(db, owner) },
        table,
      );
      await createRows(
        deps,
        scope,
        [{ values: { ref: "Twice" } }, { values: { ref: "Twice" } }],
        { source: "web" },
      );
      const trashing = await follow({ gone: "trash" });
      served.file = "Ref,Name,Left\nG1,One,1\nG3,Three,3\n";
      expect(await run(trashing)).toEqual({ status: "success" });
      expect(await refs()).toEqual(before);
      expect(await lastStep(trashing)).toMatchObject({
        report: { trashed: 2, kept: 0 },
      });
    });

    it("keeps the rows of a file whose key is a moment, however it writes it", async () => {
      const { id: shifts } = await insertTable(db, owner, {
        baseId,
        name: "Shifts",
        columns: [
          { name: "starts", label: "Starts", fieldType: "datetime" },
          { name: "name", label: "Name", fieldType: "text" },
        ],
      });
      const saved = await saveAutomation(db, {
        tableId: shifts,
        createdBy: owner,
        name: "Follow the shifts",
        enabled: true,
        trigger: { type: "webhook" },
        actions: [
          {
            ...FOLLOW,
            fields: [
              { header: "Starts", column: "starts" },
              { header: "Name", column: "name" },
            ],
            key: "starts",
            timeZone: "Europe/Paris",
            gone: "trash",
          },
        ],
      });
      const automation = await db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", saved.id)
        .executeTakeFirstOrThrow();
      served.file =
        "Starts,Name\n2027-01-04 08:00,Early\n2027-01-04 09:00,Late\n";
      expect(await run(automation)).toEqual({ status: "success" });
      for (const file of [
        served.file,
        "Starts,Name\n2027-01-04T07:00:00Z,Early\n2027-01-04T09:00:00+01:00,Late\n",
      ]) {
        served.file = file;
        expect(await run(automation)).toEqual({ status: "success" });
        expect(await lastStep(automation)).toMatchObject({
          report: { inserted: 0, unchanged: 2, trashed: 0, kept: 0 },
        });
      }
    });

    it("finds the one sealed row among many in a few deletions", async () => {
      const before = await refs();
      const table = await findLiveTable(db, tableId);
      if (!table) throw new Error("no table");
      const scope = await loadRowScope(
        db,
        { userId: owner, bindings: await loadBindings(db, owner) },
        table,
      );
      const made = await createRows(
        deps,
        scope,
        Array.from({ length: 150 }, (_, at) => ({
          values: { ref: `Old ${String(at)}` },
        })),
        { source: "web" },
      );
      const sealed = made[70] ?? "";
      const asOwner = { ...scope, role: "owner" as const };
      await changeStatus(deps, asOwner, sealed, "submitted", { source: "web" });
      await changeStatus(deps, asOwner, sealed, "locked", { source: "web" });
      const trashing = await follow({ gone: "trash" });
      served.file = "Ref,Name,Left\nG1,One,1\nG3,Three,3\n";
      deletions.length = 0;
      expect(await run(trashing)).toEqual({ status: "success" });
      expect(await lastStep(trashing)).toMatchObject({
        report: { trashed: 149, kept: 1 },
      });
      // One by one, a sealed row would cost 151 of them, at each run.
      expect(deletions.length).toBeLessThanOrEqual(20);
      expect(await refs()).toEqual([...before, "Old 70"]);

      // The next run finds it alone, and still leaves it.
      deletions.length = 0;
      expect(await run(trashing)).toEqual({ status: "success" });
      expect(await lastStep(trashing)).toMatchObject({
        report: { trashed: 0, kept: 1 },
      });
      expect(deletions).toEqual([1]);
    });

    it("takes nothing out for an empty file or a key it cannot read", async () => {
      const trashing = await follow({ gone: "trash" });
      const before = await refs();
      served.file = "Ref,Name,Left\n";
      expect(await run(trashing)).toMatchObject({ status: "failed" });
      expect(await refs()).toEqual(before);
      // Its one line is refused: the run fails, and a failure deletes nothing.
      served.file = "Ref,Name,Left\nG1,One,many\n";
      expect(await run(trashing)).toMatchObject({ status: "failed" });
      expect(await refs()).toEqual(before);
      // Whose row the second line is cannot be told: no row has left.
      const byCount = await follow({ gone: "trash", key: "left_over" });
      served.file = "Ref,Name,Left\nG1,One,1\nG3,Three,many\n";
      expect(await run(byCount)).toEqual({ status: "success" });
      expect(await lastStep(byCount)).toMatchObject({
        report: { failed: 1, trashed: 0, kept: 0 },
      });
      expect(await refs()).toEqual(before);
    });

    it("asks the right to delete at each run, before it writes", async () => {
      const permissions: Permission[] = [
        "rows.read",
        "rows.write",
        "data.import",
      ];
      const made = await withAudit(db, { userId: owner, source: "web" }, (tx) =>
        tx
          .insertInto("madeRoles")
          .values({ name: "Imports only", permissions })
          .returning(["id", "name"])
          .executeTakeFirstOrThrow(),
      );
      await setMemberRole(db, owner, {
        baseId,
        userId: editor,
        role: { ...made, permissions },
      });
      served.file = "Ref,Name,Left\nG9,Nine,9\n";
      const before = await refs();
      expect(await run(await follow({ gone: "trash" }, editor))).toEqual({
        status: "failed",
        error: "Access denied",
      });
      expect(await refs()).toEqual(before);
      // The same person's import that takes nothing out goes on.
      expect(await run(await follow({}, editor))).toEqual({
        status: "success",
      });
    });
  });

  it("waits with the imports, not with the other automations", async () => {
    const queued = async () => {
      const { rows: jobs } = await sql<{ task: string }>`
        select task_identifier as task from graphile_worker.jobs
        where task_identifier like 'automation_%'`.execute(db);
      return jobs.map((job) => job.task);
    };
    const saved = await saveAutomation(db, {
      tableId,
      createdBy: owner,
      name: "Every hour",
      enabled: true,
      trigger: {
        type: "schedule",
        every: "hour",
        at: "09:00",
        timeZone: "UTC",
      },
      actions: [FOLLOW],
    });
    await db
      .updateTable("automations")
      .set({ nextRunAt: new Date(0) })
      .where("id", "=", saved.id)
      .execute();
    expect(await runDueSchedules(deps)).toBe(1);
    expect(await queued()).toEqual(["automation_import"]);
  });

  it("reads the file when it is tried, and writes nothing", async () => {
    const automation = await follow();
    const kept = await rows();
    served.file = "Ref,Name,Left\nZ,Zest,1\n";
    served.asked.length = 0;
    expect(await tryAutomation(deps, automation, { depth: 0 })).toMatchObject({
      status: "success",
      steps: [{ type: "1.import_file", ok: true }],
    });
    expect(served.asked).toEqual([FOLLOW.url]);
    expect(await rows()).toEqual(kept);
  });

  it("stops with its author's right to import", async () => {
    await setMemberRole(db, owner, {
      baseId,
      userId: editor,
      role: "editor",
    });
    const automation = await follow({}, editor);
    served.file = "Ref,Name,Left\nE,Egg,6\n";
    expect(await run(automation)).toEqual({ status: "success" });
    await setMemberRole(db, owner, {
      baseId,
      userId: editor,
      role: "viewer",
    });
    served.asked.length = 0;
    expect(await run(automation)).toEqual({
      status: "failed",
      error: "Access denied",
    });
    expect(served.asked).toEqual([]);
  });

  it("does not start while the one before it reads", async () => {
    const automation = await follow();
    served.file = "Ref,Name,Left\nA,Apple,3\n";
    const both = await Promise.all([run(automation), run(automation)]);
    expect(both.map((done) => done.status).sort()).toEqual([
      "failed",
      "success",
    ]);
    expect(both).toContainEqual({
      status: "failed",
      error: "The import before this one is not finished",
    });
  });

  it("waits for another import by key into its table, and tells who runs it by hand", async () => {
    const automation = await follow();
    served.file = "Ref,Name,Left\nW,Wine,2\n";
    let waiting: ReturnType<typeof run> | undefined;
    await whileHeld(db, `tableurdb_import:${tableId}`, async () => {
      expect(
        await runAutomation(deps, automation, { depth: 0, trigger: "manual" }),
      ).toEqual({
        status: "failed",
        error: "The import before this one is not finished",
      });
      served.asked.length = 0;
      waiting = run(automation);
      await vi.waitFor(() => expect(served.asked).toHaveLength(1));
      await setTimeout(500);
      expect((await rows()).map(([ref]) => ref)).not.toContain("W");
    });
    expect(await waiting).toEqual({ status: "success" });
    expect((await rows()).map(([ref]) => ref)).toContain("W");
  });

  describe("an option renamed while it waits for its turn", () => {
    const named = (...names: string[]) => ({
      options: names.map((name) => ({ name, color: "gray" as const })),
    });

    /** Runs it behind another import, the option "Secret" renamed meanwhile. */
    const renamedUnder = async (own: string, automation: AutomationRow) => {
      const table = await findLiveTable(db, own);
      if (!table) throw new Error("no table");
      let waiting: ReturnType<typeof run> | undefined;
      await whileHeld(db, `tableurdb_import:${own}`, async () => {
        served.asked.length = 0;
        waiting = run(automation);
        await vi.waitFor(() => expect(served.asked).toHaveLength(1));
        await updateColumn(db, owner, table, {
          name: "state",
          config: named("Open", "Private"),
          optionRenames: [{ from: "Secret", to: "Private" }],
        });
      });
      expect(await waiting).toEqual({ status: "success" });
    };

    async function shelf(name: string, held: readonly string[][]) {
      const { id } = await insertTable(db, owner, {
        baseId,
        name,
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          {
            name: "state",
            label: "State",
            fieldType: "single_select",
            config: named("Open", "Secret"),
          },
        ],
      });
      const table = await findLiveTable(db, id);
      if (!table) throw new Error("no table");
      const scope = async () =>
        loadRowScope(
          db,
          { userId: owner, bindings: await loadBindings(db, owner) },
          table,
        );
      await createRows(
        deps,
        await scope(),
        held.map(([ref = "", state = ""]) => ({ values: { ref, state } })),
        { source: "web" },
      );
      const read = async () =>
        (
          await readPage(
            db,
            (await scope()).engine,
            { limit: 100, timeZone: "UTC", me: owner },
            { total: false },
          )
        ).rows
          .map((row) => [row.ref, row.state])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      return { id, read };
    }

    /** One that follows the two fields of such a table. */
    async function followStates(
      own: string,
      action: Partial<ImportFileAction>,
      createdBy = owner,
    ) {
      const saved = await saveAutomation(db, {
        tableId: own,
        createdBy,
        name: "Follow the states",
        enabled: true,
        trigger: { type: "webhook" },
        actions: [
          {
            ...FOLLOW,
            fields: [
              { header: "Ref", column: "ref" },
              { header: "State", column: "state" },
            ],
            ...action,
          },
        ],
      });
      return db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", saved.id)
        .executeTakeFirstOrThrow();
    }

    it("writes each line under the name its option has now", async () => {
      const { id, read } = await shelf("Renamed", [["A", "Open"]]);
      served.file = "Ref,State\nA,Secret\nB,Secret\nC,Late\n";
      await renamedUnder(id, await followStates(id, { addOptions: true }));
      expect(await read()).toEqual([
        ["A", "Private"],
        ["B", "Private"],
        ["C", "Late"],
      ]);
      const { config } = await db
        .selectFrom("dataColumns")
        .select("config")
        .where("tableId", "=", id)
        .where("name", "=", "state")
        .executeTakeFirstOrThrow();
      expect(
        (config?.options as Array<{ name: string }>).map(({ name }) => name),
      ).toEqual(["Open", "Private", "Late"]);
    });

    it("takes out no row its author's rule keeps from them", async () => {
      const { id, read } = await shelf("Ruled", [
        ["A", "Open"],
        ["B", "Open"],
        ["S", "Secret"],
      ]);
      const member = (
        await db
          .insertInto("users")
          .values({ email: `ruled-${suffix}@example.com`, displayName: "Rule" })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      const groupId = await withAudit(
        db,
        { userId: owner, source: "web" },
        async (tx) => {
          const group = await tx
            .insertInto("groups")
            .values({ displayName: `Keepers ${suffix}` })
            .returning("id")
            .executeTakeFirstOrThrow();
          await tx
            .insertInto("groupMembers")
            .values({ groupId: group.id, userId: member })
            .execute();
          return group.id;
        },
      );
      await setTableRole(db, owner, { id, baseId }, { groupId }, "editor");
      await setTableAcl(db, owner, {
        tableId: id,
        groupId,
        rowFilter: {
          conjunction: "and",
          conditions: [{ column: "state", op: "is_not", value: "Secret" }],
        },
        columns: [],
      });
      const trashing = await followStates(id, { gone: "trash" }, member);
      served.file = "Ref,State\nA,Open\n";
      await renamedUnder(id, trashing);
      expect(await read()).toEqual([
        ["A", "Open"],
        ["S", "Private"],
      ]);
      expect(await lastStep(trashing)).toMatchObject({
        report: { trashed: 1, kept: 1 },
      });
    });
  });

  it("gives those who run one by hand a few places, and each of them one", async () => {
    const [first, second, third] = await Promise.all([
      follow(),
      follow(),
      follow(),
    ]);
    served.file = "Ref,Name,Left\nA,Apple,3\n";
    const { rows: before } = await locksHeld();
    let answer: () => void = () => undefined;
    served.slow = new Promise((resolve) => (answer = resolve));
    served.asked.length = 0;
    const busy = "Too many files read at once";
    try {
      const byHand = { depth: 0, trigger: "manual" } as const;
      const trying = tryAutomation(deps, first, { depth: 0 });
      await vi.waitFor(() => expect(served.asked).toHaveLength(1));
      // A trial writes nothing: no other run has to wait for it.
      expect((await locksHeld()).rows).toEqual(before);
      expect(await runAutomation(deps, second, byHand)).toEqual({
        status: "failed",
        error: busy,
      });
      expect(await tryAutomation(deps, third, { depth: 0 })).toMatchObject({
        status: "failed",
        error: busy,
      });
      expect(served.asked).toHaveLength(1);
      // What the queue starts keeps its own places.
      const queued = run(second);
      await vi.waitFor(() => expect(served.asked).toHaveLength(2));
      answer();
      expect(await trying).toMatchObject({ status: "success" });
      expect(await queued).toEqual({ status: "success" });
      // Its place is given back.
      expect(await runAutomation(deps, third, byHand)).toEqual({
        status: "success",
      });
    } finally {
      answer();
      served.slow = undefined;
    }
  });

  it("is refused a private address and a field its table lacks", async () => {
    await expect(
      follow({ url: "https://10.0.0.7/stock.csv" }),
    ).rejects.toMatchObject({ code: "download_address_refused" });
    const table = await findLiveTable(db, tableId);
    if (!table) throw new Error("no table");
    const saved = (column: string) =>
      assertAutomation(
        db,
        table,
        {
          trigger: { type: "webhook" },
          actions: [
            { ...FOLLOW, key: column, fields: [{ header: "Ref", column }] },
          ],
        },
        owner,
      );
    await expect(saved("ref")).resolves.toBeUndefined();
    await expect(saved("nowhere")).rejects.toMatchObject({
      code: "invalid_automation",
    });
  });
});

describe("mappingByHeader", () => {
  it("finds each column by its name, and says which one is gone", () => {
    expect(mappingByHeader(FOLLOW, ["Left", "Name", "Ref"])).toEqual({
      mapping: [
        { source: 2, column: "ref" },
        { source: 1, column: "name" },
        { source: 0, column: "left_over" },
      ],
      upsertSource: 2,
    });
    expect(() => mappingByHeader(FOLLOW, ["Ref", "Name"])).toThrow(
      expect.objectContaining({ code: "import_column_gone", detail: "Left" }),
    );
  });
});
