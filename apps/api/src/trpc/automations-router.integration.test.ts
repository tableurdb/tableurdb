/**
 * An automation's life on its settings page and in the grid, through the
 * real router on a migrated database: run now to try it, its history of
 * runs, turned off and on, deleted, and a button cell pressed. Who manages
 * a table's automations does each; who only writes its rows presses a
 * button, and the automation still acts as its author.
 */
import type { AutomationAction, AutomationTrigger } from "@tableurdb/core";
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
const MARK: AutomationAction[] = [
  { type: "update_record", values: { state: "checked" } },
];

describe("an automation run, listed, turned off, deleted, and pressed", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const owner = browser();
  const editor = browser();
  const viewer = browser();
  const stranger = browser();
  let baseId = "";
  let serial = 0;

  const account = (who: string, displayName: string) => ({
    email: `${who}-${suffix}@example.org`,
    displayName,
    password: PASSWORD,
  });

  /** A button field whose press runs the automations behind it. */
  const buttonField = async (tableId: string, label: string) =>
    (
      await owner.call().catalog.addColumn({
        tableId,
        label,
        fieldType: "button",
        config: { button: { label, action: "run_automation" } },
      })
    ).name;

  /** A table of its own, with a button field, and one row. */
  async function table(): Promise<{
    tableId: string;
    button: string;
    rowId: string;
  }> {
    serial += 1;
    const { id: tableId } = await owner.call().catalog.createTable({
      baseId,
      name: `Tasks ${String(serial)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "state", label: "State", fieldType: "text" },
      ],
    });
    const button = await buttonField(tableId, "Check");
    const { id: rowId } = await owner
      .call()
      .rows.insert({ tableId, values: { title: "Write the report" } });
    return { tableId, button, rowId };
  }

  async function automation(
    tableId: string,
    trigger: AutomationTrigger,
  ): Promise<string> {
    const { id } = await owner.call().automations.create({
      tableId,
      name: `Flow ${String(serial)}`,
      enabled: true,
      trigger,
      actions: MARK,
    });
    return id;
  }

  const stateOf = async (tableId: string, rowId: string) =>
    (await owner.call().rows.read({ tableId, limit: 10 })).rows.find(
      (row) => row.id === rowId,
    )?.state;

  const listed = async (tableId: string) =>
    (await owner.call().automations.list({ tableId })).automations;

  /** A click on a button cell, by who writes the rows. */
  const press = (tableId: string, rowId: string, column: string) =>
    editor.call().automations.pressButton({ tableId, rowId, column });

  const runsOf = async (automationId: string) =>
    (await owner.call().automations.runs({ automationId })).runs;

  it("keeps what it and its steps are there for, and puts it back", async () => {
    const { tableId } = await table();
    const [mark] = MARK;
    if (!mark) throw new Error("no action");
    const shape = {
      name: "Checks",
      enabled: true,
      trigger: { type: "row_created" },
      actions: [{ ...mark, description: "Asked by the auditors" }],
    } as const;
    const { id: automationId } = await owner.call().automations.create({
      tableId,
      ...shape,
      actions: [...shape.actions],
      description: "Marks what was read",
    });
    const kept = async () => (await listed(tableId))[0];
    expect(await kept()).toMatchObject({
      description: "Marks what was read",
      actions: [{ description: "Asked by the auditors" }],
    });
    const save = (description?: string) =>
      owner.call().automations.update({
        automationId,
        ...shape,
        actions: [...shape.actions],
        ...(description === undefined ? {} : { description }),
      });
    // A page opened before the update says nothing of it: it stays.
    await save();
    expect((await kept())?.description).toBe("Marks what was read");
    await save("");
    expect((await kept())?.description).toBeNull();

    // The trail holds it, and an earlier version gives it back.
    const { events } = await owner
      .call()
      .catalog.earlier({ kind: "automation", id: automationId });
    const event = events.find((item) =>
      item.changes.some((change) => change.field === "description"),
    );
    await owner.call().catalog.revert({
      kind: "automation",
      id: automationId,
      eventId: event?.id ?? "",
      field: "description",
      seen: { ...shape, description: null },
    });
    expect((await kept())?.description).toBe("Marks what was read");
  });

  beforeAll(async () => {
    const created = await createTestDatabase("automations_router");
    db = created.db;
    close = created.close;
    await owner.signUpFirst(account("owner", "Olive Owner"));
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Flows" })).id;
    for (const [page, who, name, role] of [
      [editor, "editor", "Ed Editor", "editor"],
      [viewer, "viewer", "Vera Viewer", "viewer"],
    ] as const) {
      const userId = await signUpProved(page, db, account(who, name));
      await joinBase(db, { baseId, userId, role });
    }
    await signUpProved(stranger, db, account("stranger", "Sam Stranger"));
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("runs an automation now, keeps the run with who started it, and says why one held by a field in the trash did nothing", async () => {
    const { tableId, rowId } = await table();
    const id = await automation(tableId, { type: "row_created" });
    await owner.call().catalog.deleteColumn({ tableId, name: "state" });
    expect(
      await owner.call().automations.runNow({ automationId: id, rowId }),
    ).toEqual({ status: "failed", error: "Field gone" });
    expect(await runsOf(id)).toMatchObject([
      {
        row: { id: rowId, title: "Write the report" },
        trigger: "manual",
        status: "failed",
        error: "Field gone",
        triggeredBy: "Olive Owner",
      },
    ]);
  });

  /**
   * A script that makes a row, lists the table and deletes the row: a run
   * asks to read, write and delete rows, whoever starts it.
   */
  async function scriptAutomation(
    tableId: string,
    trigger: AutomationTrigger,
  ): Promise<string> {
    const ownerId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", account("owner", "").email)
        .executeTakeFirstOrThrow()
    ).id;
    await writeSettings(db, ownerId, { automationScripts: true });
    const { id } = await owner.call().automations.create({
      tableId,
      name: `Script ${String(serial)}`,
      enabled: true,
      trigger,
      actions: [
        {
          type: "run_script",
          code: [
            'const made = await records.create(input.table.id, { title: "Made by hand" });',
            "const found = await records.list(input.table.id, {});",
            "await records.delete(input.table.id, made.id);",
            "return { seen: found.records.length };",
          ].join("\n"),
        },
      ],
    });
    return id;
  }

  const titlesOf = async (tableId: string) =>
    (await owner.call().rows.read({ tableId, limit: 10 })).rows.map(
      (row) => row.title,
    );

  // What a run asks is declared by the way in that runs it at once, as by
  // the queue's: the tests refuse a permission asked and not declared, and
  // the script then fails.
  it("runs a script now that makes, reads and deletes rows", async () => {
    const { tableId, rowId } = await table();
    const id = await scriptAutomation(tableId, { type: "row_created" });
    expect(
      await owner.call().automations.runNow({ automationId: id, rowId }),
    ).toEqual({ status: "success" });
    expect(await titlesOf(tableId)).toEqual(["Write the report"]);
  });

  it("runs, from a button pressed, a script that makes, reads and deletes rows", async () => {
    const { tableId, button, rowId } = await table();
    await scriptAutomation(tableId, { type: "button", column: button });
    expect(await press(tableId, rowId, button)).toEqual({
      results: [{ status: "success" }],
    });
    expect(await titlesOf(tableId)).toEqual(["Write the report"]);
  });

  it("runs nothing now for whoever may not manage the table's automations", async () => {
    const { tableId, rowId } = await table();
    const id = await automation(tableId, { type: "row_created" });
    const asked = { automationId: id, rowId };
    expect(await errorCode(editor.call().automations.runNow(asked))).toBe(
      "access_denied",
    );
    expect(await errorCode(viewer.call().automations.runNow(asked))).toBe(
      "access_denied",
    );
    expect(await errorCode(stranger.call().automations.runNow(asked))).toBe(
      "no_row",
    );
    expect(
      await errorCode(
        owner.call().automations.runNow({
          automationId: "00000000-0000-4000-8000-000000000002",
          rowId,
        }),
      ),
    ).toBe("no_row");
    expect(await stateOf(tableId, rowId)).toBeNull();
    expect(await runsOf(id)).toEqual([]);
  });

  it("lists an automation's runs newest first, as many as asked, and no other's", async () => {
    const { tableId, button, rowId } = await table();
    const { id: later } = await owner
      .call()
      .rows.insert({ tableId, values: { title: "Send it" } });
    const id = await automation(tableId, { type: "button", column: button });
    const otherButton = await buttonField(tableId, "Other");
    await automation(tableId, { type: "button", column: otherButton });
    await press(tableId, rowId, button);
    await press(tableId, later, button);
    await press(tableId, rowId, otherButton);
    expect((await runsOf(id)).map((run) => run.row?.id)).toEqual([
      later,
      rowId,
    ]);
    const newest = await owner
      .call()
      .automations.runs({ automationId: id, limit: 1 });
    expect(newest.runs.map((run) => run.row?.id)).toEqual([later]);
  });

  it("tells how an automation's last run ended, and nothing before one", async () => {
    const { tableId, rowId } = await table();
    const id = await automation(tableId, { type: "row_created" });
    const health = async () =>
      (await listed(tableId)).map((item) => item.lastRunStatus);
    const run = () =>
      owner.call().automations.runNow({ automationId: id, rowId });
    expect(await health()).toEqual([null]);
    await run();
    expect(await health()).toEqual(["success"]);
    await owner.call().catalog.deleteColumn({ tableId, name: "state" });
    await run();
    expect(await health()).toEqual(["failed"]);
  });

  it("names a run's row by its title, and says that it was deleted since", async () => {
    const { tableId, rowId } = await table();
    const id = await automation(tableId, { type: "row_created" });
    await owner.call().automations.runNow({ automationId: id, rowId });
    const rows = async () => (await runsOf(id)).map((run) => run.row);
    expect(await rows()).toEqual([{ id: rowId, title: "Write the report" }]);
    await owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    expect(await rows()).toEqual([{ id: rowId, title: null }]);
  });

  it("names the row of another table a loop stopped at, and keeps its id alone", async () => {
    const { tableId } = await table();
    const { id: orders } = await owner.call().catalog.createTable({
      baseId,
      name: `Orders ${String(serial)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "typed", label: "Typed", fieldType: "text" },
        { name: "amount", label: "Amount", fieldType: "number" },
      ],
    });
    await owner.call().rows.insertMany({
      tableId: orders,
      rows: [
        { title: "First", typed: "12" },
        { title: "Second", typed: "twelve" },
        { title: "Third", typed: "7" },
      ],
    });
    const second = (
      await owner.call().rows.read({ tableId: orders, limit: 10 })
    ).rows.find((row) => row.title === "Second")?.id;
    const { id } = await owner.call().automations.create({
      tableId,
      name: "Read the amounts",
      enabled: true,
      trigger: { type: "webhook" },
      actions: [
        {
          type: "for_each",
          tableId: orders,
          limit: 100,
          actions: [{ type: "update_record", values: { amount: "{{typed}}" } }],
        },
      ],
    });
    await owner.call().automations.runNow({ automationId: id });
    const stopped = { tableId: orders, id: second };
    const steps = async () => (await runsOf(id))[0]?.steps;
    expect(await steps()).toEqual([
      { type: "1.for_each:3", ok: true },
      { type: "1[1].1.update_record", ok: true },
      {
        type: "1[2].1.update_record",
        ok: false,
        error: "Invalid value: amount",
        row: { ...stopped, title: "Second" },
      },
    ]);
    const { steps: kept } = await db
      .selectFrom("automationRuns")
      .select("steps")
      .where("automationId", "=", id)
      .executeTakeFirstOrThrow();
    expect(kept?.at(-1)).toHaveProperty("row", stopped);
    await owner.call().rows.deleteMany({
      tableId: orders,
      rowIds: [second ?? ""],
    });
    expect((await steps())?.at(-1)).toHaveProperty("row", {
      ...stopped,
      title: null,
    });

    // Of the automation's base alone: what its log names in another one,
    // which its reader owns too, was not asked of that base.
    const elsewhere = (
      await owner.call().catalog.createBase({ name: "Elsewhere" })
    ).id;
    const { id: far } = await owner.call().catalog.createTable({
      baseId: elsewhere,
      name: "Far",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const { id: farRow } = await owner
      .call()
      .rows.insert({ tableId: far, values: { title: "Far away" } });
    await db
      .updateTable("automationRuns")
      .set({
        steps: sql`${JSON.stringify([{ ...kept?.at(-1), row: { tableId: far, id: farRow } }])}::jsonb`,
      })
      .where("automationId", "=", id)
      .execute();
    expect(await steps()).toEqual([
      {
        type: "1[2].1.update_record",
        ok: false,
        error: "Invalid value: amount",
      },
    ]);
  });

  it("shows no run to whoever may not manage the table's automations", async () => {
    const { tableId, button, rowId } = await table();
    const id = await automation(tableId, { type: "button", column: button });
    await press(tableId, rowId, button);
    expect(
      await errorCode(editor.call().automations.runs({ automationId: id })),
    ).toBe("access_denied");
    expect(
      await errorCode(viewer.call().automations.runs({ automationId: id })),
    ).toBe("access_denied");
    expect(
      await errorCode(stranger.call().automations.runs({ automationId: id })),
    ).toBe("no_row");
  });

  it("turns an automation off, which its button then no longer runs, and on again", async () => {
    const { tableId, button, rowId } = await table();
    const id = await automation(tableId, { type: "button", column: button });
    const press = () =>
      editor.call().automations.pressButton({ tableId, rowId, column: button });
    expect(
      await owner
        .call()
        .automations.setEnabled({ automationId: id, enabled: false }),
    ).toEqual({ ok: true });
    expect((await listed(tableId)).map((item) => item.enabled)).toEqual([
      false,
    ]);
    expect(await errorCode(press())).toBe("button_unused");
    expect(await stateOf(tableId, rowId)).toBeNull();

    await owner
      .call()
      .automations.setEnabled({ automationId: id, enabled: true });
    expect((await listed(tableId)).map((item) => item.enabled)).toEqual([true]);
    expect((await press()).results).toEqual([{ status: "success" }]);
    expect(await stateOf(tableId, rowId)).toBe("checked");
  });

  it("turns nothing off for whoever may not manage the table's automations", async () => {
    const { tableId } = await table();
    const id = await automation(tableId, { type: "row_created" });
    const asked = { automationId: id, enabled: false };
    expect(await errorCode(editor.call().automations.setEnabled(asked))).toBe(
      "access_denied",
    );
    expect(await errorCode(stranger.call().automations.setEnabled(asked))).toBe(
      "no_row",
    );
    expect((await listed(tableId)).map((item) => item.enabled)).toEqual([true]);
  });

  it("deletes an automation, its history with it", async () => {
    const { tableId, button, rowId } = await table();
    const kept = await automation(tableId, { type: "row_created" });
    const id = await automation(tableId, { type: "button", column: button });
    await press(tableId, rowId, button);
    expect(await runsOf(id)).toHaveLength(1);
    expect(await owner.call().automations.delete({ automationId: id })).toEqual(
      { ok: true },
    );
    expect((await listed(tableId)).map((item) => item.id)).toEqual([kept]);
    expect(
      await errorCode(owner.call().automations.runs({ automationId: id })),
    ).toBe("no_row");
    expect(
      await errorCode(owner.call().automations.delete({ automationId: id })),
    ).toBe("no_row");
  });

  it("deletes nothing for whoever may not manage the table's automations", async () => {
    const { tableId } = await table();
    const id = await automation(tableId, { type: "row_created" });
    expect(
      await errorCode(editor.call().automations.delete({ automationId: id })),
    ).toBe("access_denied");
    expect(
      await errorCode(stranger.call().automations.delete({ automationId: id })),
    ).toBe("no_row");
    expect((await listed(tableId)).map((item) => item.id)).toEqual([id]);
  });

  it("runs a button's automation for whoever writes the rows, once for a double click", async () => {
    const { tableId, button, rowId } = await table();
    const id = await automation(tableId, { type: "button", column: button });
    const press = () =>
      editor.call().automations.pressButton({ tableId, rowId, column: button });
    expect(await press()).toEqual({ results: [{ status: "success" }] });
    expect(await stateOf(tableId, rowId)).toBe("checked");
    expect(await press()).toEqual({
      results: [{ status: "skipped", error: "Rate limit" }],
    });
    const runs = await runsOf(id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      row: { id: rowId },
      trigger: "button",
      triggeredBy: "Ed Editor",
    });
  });

  it("presses no button for who may not write the rows, nor a field that is no button", async () => {
    const { tableId, button, rowId } = await table();
    const id = await automation(tableId, { type: "button", column: button });
    expect(
      await errorCode(
        viewer
          .call()
          .automations.pressButton({ tableId, rowId, column: button }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        stranger
          .call()
          .automations.pressButton({ tableId, rowId, column: button }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        editor
          .call()
          .automations.pressButton({ tableId, rowId, column: "title" }),
      ),
    ).toBe("invalid_automation");
    // A button no automation is behind.
    const lone = await buttonField(tableId, "Spare");
    expect(
      await errorCode(
        editor.call().automations.pressButton({ tableId, rowId, column: lone }),
      ),
    ).toBe("button_unused");
    expect(await stateOf(tableId, rowId)).toBeNull();
    expect(await runsOf(id)).toEqual([]);
  });
});
