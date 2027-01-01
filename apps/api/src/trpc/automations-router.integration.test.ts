/**
 * An automation's life on its settings page and in the grid, through the
 * real router on a migrated database: run now to try it, its history of
 * runs, turned off and on, deleted, and a button cell pressed. Who manages
 * a table's automations does each; who only writes its rows presses a
 * button, and the automation still acts as its author.
 */
import {
  type AutomationAction,
  type AutomationTrigger,
  type FilterGroup,
  REMOVED_FIELD,
} from "@tableurdb/core";
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { purgeColumn } from "../data/schema-ops.js";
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
  /** As the owner of the tables, which the product is not. */
  let ownerDb: Database;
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
    ownerDb = created.owner.db;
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
    ).toMatchObject({ ok: true });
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
    expect(await press()).toEqual({ results: [{ status: "running" }] });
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

  describe("on some rows alone", () => {
    const idOf = async (who: string) =>
      (
        await db
          .selectFrom("users")
          .select("id")
          .where("email", "=", account(who, "").email)
          .executeTakeFirstOrThrow()
      ).id;
    /** One condition, or both. */
    const all = (...conditions: FilterGroup["conditions"]): FilterGroup => ({
      conjunction: "and",
      conditions,
    });
    const settle = (tableId: string, name: string, when?: FilterGroup) =>
      owner.call().catalog.updateColumn({
        tableId,
        name,
        config: {
          button: {
            label: "Check",
            action: "run_automation",
            ...(when ? { when } : {}),
          },
        },
      });
    const write = (tableId: string, rowId: string, values: object) =>
      owner.call().rows.updateMany({
        tableId,
        updates: [
          { rowId, values: values as Record<string, string | string[]> },
        ],
      });
    const buttonOf = async (who: typeof owner, tableId: string) =>
      (await who.call().catalog.list())
        .find((base) => base.id === baseId)
        ?.tables.find((item) => item.id === tableId)
        ?.columns.find((column) => column.fieldType === "button")?.config
        .button;

    it("runs where the row meets its condition, for who presses, and says so elsewhere", async () => {
      const { tableId, button, rowId } = await table();
      await owner.call().catalog.addColumn({
        tableId,
        name: "buyer",
        label: "Buyer",
        fieldType: "user",
      });
      const id = await automation(tableId, { type: "button", column: button });
      await settle(
        tableId,
        button,
        all(
          { column: "title", op: "contains", value: "report" },
          { column: "buyer", op: "has_any_of", value: ["me"] },
        ),
      );
      const attempt = () => errorCode(press(tableId, rowId, button));
      expect(await attempt()).toBe("button_inactive");
      await write(tableId, rowId, { buyer: [await idOf("owner")] });
      expect(await attempt()).toBe("button_inactive");
      expect(await stateOf(tableId, rowId)).toBeNull();
      expect(await runsOf(id)).toEqual([]);
      await write(tableId, rowId, { buyer: [await idOf("editor")] });
      // One refused ran nothing: it holds no other back.
      expect(await press(tableId, rowId, button)).toEqual({
        results: [{ status: "success" }],
      });
      expect(await stateOf(tableId, rowId)).toBe("checked");
    });

    it("runs every automation behind it, whatever the first one writes", async () => {
      const { tableId, button, rowId } = await table();
      await automation(tableId, { type: "button", column: button });
      await automation(tableId, { type: "button", column: button });
      await settle(tableId, button, all({ column: "state", op: "is_empty" }));
      expect(await press(tableId, rowId, button)).toEqual({
        results: [{ status: "success" }, { status: "success" }],
      });
      // Its row left it behind: the second of a double click runs nothing.
      expect(await press(tableId, rowId, button)).toEqual({
        results: [{ status: "running" }, { status: "running" }],
      });
      await sql`delete from ephemeral_locks`.execute(db);
      expect(await errorCode(press(tableId, rowId, button))).toBe(
        "button_inactive",
      );
      // Two at once: all of them for the one, none for the other.
      const { id: next } = await owner
        .call()
        .rows.insert({ tableId, values: { title: "Send it" } });
      const both = await Promise.all([
        press(tableId, next, button),
        press(tableId, next, button),
      ]);
      expect(
        both
          .map(({ results }) => results.map((result) => result.status))
          .sort(),
      ).toEqual([
        ["running", "running"],
        ["success", "success"],
      ]);
    });

    it("takes no condition that would let every row through", async () => {
      const { tableId, button } = await table();
      for (const [wrong, code] of [
        [all({ column: "nowhere", op: "is", value: "x" }), "unknown_column"],
        [all({ column: "title", op: "gt", value: 3 }), "invalid_filter"],
        // A value still to be given, a group without one, a rule's own word.
        [all({ column: "title", op: "contains", value: "" }), "invalid_filter"],
        [all(), "invalid_filter"],
        [
          all(
            { column: "title", op: "is_not_empty" },
            { conjunction: "or", conditions: [] },
          ),
          "invalid_filter",
        ],
        [
          all({ column: "title", op: "is", value: { attribute: "ward" } }),
          "invalid_filter",
        ],
      ] as const) {
        expect(await errorCode(settle(tableId, button, wrong))).toBe(code);
        expect(
          await errorCode(
            owner.call().catalog.addColumn({
              tableId,
              label: "Other",
              fieldType: "button",
              config: {
                button: { label: "Go", action: "run_automation", when: wrong },
              },
            }),
          ),
        ).toBe(code);
      }
    });

    it("follows an option renamed, and acts on no row once a field it names is gone", async () => {
      const { tableId, button, rowId } = await table();
      const step = (names: readonly string[]) => ({
        options: names.map((name) => ({ name, color: "gray" })),
      });
      await owner.call().catalog.addColumn({
        tableId,
        name: "step",
        label: "Step",
        fieldType: "single_select",
        config: step(["Draft", "Submitted"]),
      });
      await write(tableId, rowId, { step: "Submitted" });
      await automation(tableId, { type: "button", column: button });
      await settle(
        tableId,
        button,
        all({ column: "step", op: "is", value: "Submitted" }),
      );
      await owner.call().catalog.updateColumn({
        tableId,
        name: "step",
        config: step(["Draft", "Sent"]),
        optionRenames: [{ from: "Submitted", to: "Sent" }],
      });
      expect((await buttonOf(owner, tableId))?.when).toEqual(
        all({ column: "step", op: "is", value: "Sent" }),
      );
      expect((await press(tableId, rowId, button)).results).toEqual([
        { status: "success" },
      ]);

      await owner.call().catalog.deleteColumn({ tableId, name: "step" });
      await sql`delete from ephemeral_locks`.execute(db);
      expect(await errorCode(press(tableId, rowId, button))).toBe(
        "button_unread",
      );
      // Its label still changes, its condition as it was.
      await owner
        .call()
        .catalog.updateColumn({ tableId, name: button, label: "Verify" });
      const { items } = await owner.call().catalog.trash({ baseId });
      const gone = items.find((item) => item.tableId === tableId);
      await purgeColumn(db, await idOf("owner"), gone?.id ?? "");
      expect((await buttonOf(owner, tableId))?.when?.conditions).toEqual([
        { column: REMOVED_FIELD, op: "is", value: "Sent" },
      ]);
      expect(await errorCode(press(tableId, rowId, button))).toBe(
        "button_unread",
      );
    });

    it("is pressed on several rows, each held to it on its own", async () => {
      const { tableId, button, rowId } = await table();
      const { ids } = await owner.call().rows.insertMany({
        tableId,
        rows: ["Second", "Third"].map((title) => ({ title })),
      });
      const [second = "", third = ""] = ids;
      const automationId = await automation(tableId, {
        type: "button",
        column: button,
      });
      await settle(tableId, button, all({ column: "state", op: "is_empty" }));
      await write(tableId, third, { state: "ready" });
      const pressAll = (rowIds: string[], who = editor) =>
        who
          .call()
          .automations.pressButtonOnRows({ tableId, rowIds, column: button });
      const { rows } = await pressAll([rowId, second, third, rowId]);
      expect(rows).toEqual([
        { rowId, status: "success" },
        { rowId: second, status: "success" },
        { rowId: third, status: "left" },
      ]);
      expect(await stateOf(tableId, second)).toBe("checked");
      expect(await stateOf(tableId, third)).toBe("ready");

      // Behind a button nothing runs, no row is answered for.
      await owner.call().automations.setEnabled({
        automationId,
        enabled: false,
      });
      expect(await errorCode(pressAll([rowId, second], owner))).toBe(
        "button_unused",
      );
    });

    it("runs none of a button's automations when one has no place left this minute", async () => {
      const { tableId, button, rowId } = await table();
      const first = await automation(tableId, {
        type: "button",
        column: button,
      });
      const full = await automation(tableId, {
        type: "button",
        column: button,
      });
      // This minute and those of the test: all taken for the second one.
      await sql`
        insert into automation_run_pace
          (automation_id, started_minute, started, reserved_minute, reserved)
        values (${full}, date_trunc('minute', now()) + interval '1 hour',
                1000000, date_trunc('minute', now()), 0)
      `.execute(db);
      expect((await press(tableId, rowId, button)).results).toEqual([
        { status: "paced", error: "Rate limit" },
        { status: "paced", error: "Rate limit" },
      ]);
      const pressAll = () =>
        editor.call().automations.pressButtonOnRows({
          tableId,
          rowIds: [rowId],
          column: button,
        });
      expect(await pressAll()).toEqual({ rows: [], paced: true });
      expect(await stateOf(tableId, rowId)).toBeNull();
      expect(await runsOf(first)).toEqual([]);

      // The press was let go: it is taken as soon as there is a place.
      await sql`
        delete from automation_run_pace where automation_id = ${full}
      `.execute(db);
      expect(await pressAll()).toEqual({
        rows: [{ rowId, status: "success" }],
        paced: false,
      });
      expect(await stateOf(tableId, rowId)).toBe("checked");
    });

    it("tells a fault met once the press was taken as its row's, and goes on", async () => {
      const { tableId, button, rowId } = await table();
      const { id: second } = await owner
        .call()
        .rows.insert({ tableId, values: { title: "Second" } });
      await automation(tableId, { type: "button", column: button });
      // The rows no longer read: as a client's database gone meanwhile.
      const { name } = await db
        .selectFrom("dataTables")
        .select("physicalName as name")
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow();
      const away = sql.id(`${name}_away`);
      await sql`alter table ${sql.id(name)} rename to ${away}`.execute(ownerDb);
      const { rows } = await editor.call().automations.pressButtonOnRows({
        tableId,
        rowIds: [rowId, second],
        column: button,
      });
      await sql`alter table ${away} rename to ${sql.id(name)}`.execute(ownerDb);
      expect(rows).toEqual([
        { rowId, status: "failed", error: expect.any(String) },
        { rowId: second, status: "failed", error: expect.any(String) },
      ]);
    });

    it("holds by a field hidden from who presses, and tells them no more than that", async () => {
      const { tableId, button, rowId } = await table();
      await automation(tableId, { type: "button", column: button });
      const when = all({ column: "state", op: "is", value: "ready" });
      await settle(tableId, button, when);
      await narrowOn(db, await idOf("owner"), {
        tableId,
        userId: await idOf("editor"),
        rowFilter: null,
        columns: [
          // One the rule does not name is hidden: the state.
          { column: "title", access: "write" },
          { column: button, access: "read" },
        ],
      });
      const told = await buttonOf(editor, tableId);
      expect(told).toMatchObject({ label: "Check" });
      expect(told).not.toHaveProperty("when");
      expect((await buttonOf(owner, tableId))?.when).toEqual(when);
      expect(await errorCode(press(tableId, rowId, button))).toBe(
        "button_inactive",
      );
      await write(tableId, rowId, { state: "ready" });
      expect((await press(tableId, rowId, button)).results).toEqual([
        { status: "success" },
      ]);

      // Pressed on several, a row out of their reach is left with the others,
      // and no word says which.
      const { ids } = await owner.call().rows.insertMany({
        tableId,
        rows: [
          { title: "Out of reach", state: "ready" },
          { title: "Report", state: "ready" },
        ],
      });
      const [away = "", near = ""] = ids;
      await owner.call().catalog.setTableAcl({
        tableId,
        userId: await idOf("editor"),
        rowFilter: all({ column: "title", op: "is", value: "Report" }),
        columns: [
          { column: "title", access: "write" },
          { column: button, access: "read" },
        ],
      });
      const { rows } = await editor.call().automations.pressButtonOnRows({
        tableId,
        rowIds: [away, near],
        column: button,
      });
      expect(rows).toEqual([
        { rowId: away, status: "left" },
        { rowId: near, status: "success" },
      ]);
    });
  });
});
