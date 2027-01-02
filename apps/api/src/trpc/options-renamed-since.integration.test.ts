/**
 * What was kept under an option's former name comes back under the one it has
 * now: a row of the trash, an earlier version of a row, an undo in the grid or
 * by a program, and a list put back. A rule of rows that names the option goes
 * on holding the rows it held. And an undo in the grid gives back what its
 * cells held past a limit set since, and nothing else.
 */
import { randomBytes } from "node:crypto";
import {
  type CellValue,
  type FilterGroup,
  REMOVED_FIELD,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { keyRing } from "../auth/key-ring.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import {
  clientSource,
  type ClientSource,
} from "../sources/client-source.test-helpers.js";
import {
  createRecords,
  undoChange,
  updateRecords,
} from "../public-api/operations.js";
import type { Actor, PublicApiDeps } from "../public-api/types.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { cellsUndone } from "../services/undo-cells.js";
import {
  createRows,
  deleteRows,
  findLiveTable,
  loadRowScope,
  restoreRows,
  updateRows,
} from "../services/rows.js";
import { addColumn, updateColumn } from "../data/schema-ops.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode, type TestBrowser } from "./caller.test-helpers.js";

type Names = Array<{ from: string; to: string }>;

const options = (...names: string[]) => ({
  options: names.map((name) => ({ name, color: "gray" as const })),
});

describe("what was kept under an option's former name", () => {
  let world: BaseWorld;
  let db: Database;
  let owner: TestBrowser;
  let tableId = "";
  let rowId = "";
  /** What the last write answered: the page's undo of it says it back. */
  let asOf: string | null = null;
  let tables = 0;

  const rowsOf = async (who: TestBrowser = owner) =>
    (await who.call().rows.read({ tableId, limit: 100 })).rows;
  const row = async () => {
    const [held] = await rowsOf();
    return held && { state: held.state, tags: held.tags, qty: held.qty };
  };
  const write = async (values: Record<string, CellValue>) => {
    ({ asOf } = await owner
      .call()
      .rows.updateMany({ tableId, updates: [{ rowId, values }] }));
  };
  const undo = (
    values: Record<string, CellValue>,
    expected: Record<string, CellValue>,
    since = asOf,
  ) =>
    owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values, expected, asOf: since }],
      undoes: true,
    });
  /** Renames options of both lists, which end with `names`. */
  const rename = async (optionRenames: Names, ...names: string[]) => {
    for (const name of ["state", "tags"]) {
      await owner.call().catalog.updateColumn({
        tableId,
        name,
        config: options(...names),
        ...(optionRenames.length > 0 ? { optionRenames } : {}),
      });
    }
  };
  const lastEvent = async () => {
    const { events } = await owner
      .call()
      .rows.audit({ tableId, recordId: rowId });
    return events[0]?.id ?? "";
  };
  const revert = async (eventId: string, field?: string) => {
    const [held] = await rowsOf();
    return owner.call().rows.revert({
      tableId,
      recordId: rowId,
      eventId,
      ...(field ? { field } : {}),
      seen: held ?? {},
    });
  };

  /** The owner, as a program that calls the API for them. */
  const program = async (): Promise<[PublicApiDeps, Actor]> => [
    {
      db,
      bus: recordingBus().bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    },
    {
      user: {
        id: world.ownerId,
        email: "owner@example.org",
        displayName: "Olive Owner",
        isAdmin: false,
        isSupport: false,
        isAuditor: false,
        instanceRoles: [],
      },
      bindings: await loadBindings(db, world.ownerId),
    },
  ];

  beforeAll(async () => {
    world = await baseWorld("renamed_since", "Renamed since");
    ({ db, owner } = world);
  });
  afterAll(() => world.close());

  beforeEach(async () => {
    tables += 1;
    tableId = (
      await owner.call().catalog.createTable({
        baseId: world.baseId,
        name: `Orders ${String(tables)}`,
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "qty", label: "Quantity", fieldType: "number" },
          {
            name: "state",
            label: "State",
            fieldType: "single_select",
            config: options("Open", "Waiting"),
          },
          {
            name: "tags",
            label: "Tags",
            fieldType: "multi_select",
            config: options("Open", "Waiting"),
          },
        ],
      })
    ).id;
    rowId = (
      await owner.call().rows.insert({
        tableId,
        values: {
          title: "First",
          qty: "500",
          state: "Waiting",
          tags: ["Waiting", "Open"],
        },
      })
    ).id;
  });

  it("comes back from the trash under its new name, where a rule of rows holds it still", async () => {
    const is = (state: string): FilterGroup => ({
      conjunction: "and",
      conditions: [{ column: "state", op: "is_not", value: state }],
    });
    await narrowOn(db, world.ownerId, {
      tableId,
      userId: world.viewerId,
      rowFilter: is("Waiting"),
      columns: [],
    });
    expect(await rowsOf(world.viewer)).toEqual([]);
    await owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
    await owner.call().rows.restore({ tableId, rowIds: [rowId] });
    expect(await row()).toMatchObject({
      state: "On hold",
      tags: ["On hold", "Open"],
    });
    expect(await rowsOf(world.viewer)).toEqual([]);
  });

  it("follows each change in turn, and never takes a name another option was given", async () => {
    await owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
    // Another option takes the former name.
    await rename([], "Open", "On hold", "Waiting");
    // Two names change hands.
    await rename(
      [
        { from: "Open", to: "On hold" },
        { from: "On hold", to: "Open" },
      ],
      "On hold",
      "Open",
      "Waiting",
    );
    await owner.call().rows.restore({ tableId, rowIds: [rowId] });
    expect(await row()).toMatchObject({
      state: "Open",
      tags: ["Open", "On hold"],
    });
  });

  it("keeps its name when its option was merely taken off the list", async () => {
    await owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    await rename([], "Open");
    await owner.call().rows.restore({ tableId, rowIds: [rowId] });
    expect(await row()).toMatchObject({
      state: "Waiting",
      tags: ["Waiting", "Open"],
    });
  });

  it("is put back from the row's history under its new name", async () => {
    await write({ state: "Open", tags: ["Open"] });
    const written = await lastEvent();
    await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
    await revert(written, "state");
    expect(await row()).toMatchObject({ state: "On hold", tags: ["Open"] });
    await revert(written, "tags");
    expect(await row()).toMatchObject({ tags: ["On hold", "Open"] });
  });

  it("comes back with the whole row, past a limit set since and with its link, or not at all", async () => {
    const call = owner.call();
    const { id: clients } = await call.catalog.createTable({
      baseId: world.baseId,
      name: `Clients ${String(tables)}`,
      columns: [{ name: "name", label: "Name", fieldType: "text" }],
    });
    await call.catalog.addRelation({
      tableId,
      targetTableId: clients,
      name: "client",
      label: "Client",
      kind: "one_to_many",
    });
    const { ids } = await call.rows.insertMany({
      tableId: clients,
      rows: [{ name: "North" }, { name: "South" }],
    });
    const [north = "", south = ""] = ids;
    const whole = async () => {
      const [held] = await rowsOf();
      const links = held?.client as Array<{ label: string }> | undefined;
      return { ...(await row()), client: links?.map(({ label }) => label) };
    };
    await write({ client: [north] });
    await write({ qty: "3", state: "Open", tags: [] });
    const written = await lastEvent();
    await write({ client: [south] });
    await call.catalog.updateColumn({
      tableId,
      name: "qty",
      config: { max: "5" },
    });
    await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
    const now = { qty: "3", state: "Open", tags: [], client: ["South"] };
    expect(await whole()).toEqual(now);

    // The row it named is in the trash: nothing of the row is written.
    await call.rows.deleteMany({ tableId: clients, rowIds: [north] });
    expect(await errorCode(revert(written))).toBe("unknown_row");
    expect(await whole()).toEqual(now);

    await call.rows.restore({ tableId: clients, rowIds: [north] });
    await revert(written);
    expect(await whole()).toEqual({
      qty: "500",
      state: "On hold",
      tags: ["On hold", "Open"],
      client: ["North"],
    });
  });

  it("is given back by the undo of a program's write, compared under its new name too", async () => {
    const [deps, actor] = await program();
    const { change } = await updateRecords(deps, actor, tableId, {
      records: [{ id: rowId, fields: { state: "Open", tags: ["Open"] } }],
    });
    await rename(
      [
        { from: "Waiting", to: "On hold" },
        { from: "Open", to: "Opened" },
      ],
      "Opened",
      "On hold",
    );
    await undoChange(deps, actor, tableId, change ?? "");
    expect(await row()).toMatchObject({
      state: "On hold",
      tags: ["On hold", "Opened"],
    });
  });

  it("lets a program undo the rows it added, unless they were written since", async () => {
    const [deps, actor] = await program();
    const create = () =>
      createRecords(deps, actor, tableId, {
        records: [{ fields: { title: "Second", state: "Waiting" } }],
      });
    const [left, written] = [await create(), await create()];
    await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
    await updateRecords(deps, actor, tableId, {
      records: [
        { id: written.records[0]?.id ?? "", fields: { state: "Open" } },
      ],
    });
    const undone = async (change: string | undefined) =>
      errorCode(undoChange(deps, actor, tableId, change ?? ""));
    expect(await undone(written.change)).toBe("revert_stale");
    expect(await undone(left.change)).toBe("ok");
    expect((await rowsOf()).map(({ id }) => id)).toEqual([
      rowId,
      written.records[0]?.id,
    ]);
  });

  it("gives a list its former names back with its rows, when the list is put back", async () => {
    await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
    const column = await db
      .selectFrom("dataColumns")
      .select(["id", "config"])
      .where("tableId", "=", tableId)
      .where("name", "=", "state")
      .executeTakeFirstOrThrow();
    const { events } = await owner
      .call()
      .catalog.earlier({ kind: "column", id: column.id });
    const renamed = events.find(({ verb }) => verb === "edited");
    await owner.call().catalog.revert({
      kind: "column",
      id: column.id,
      eventId: renamed?.id ?? "",
      field: "config",
      seen: { config: column.config },
    });
    expect(await row()).toMatchObject({
      state: "Waiting",
      tags: ["On hold", "Open"],
    });
  });

  describe("put back in the settings that name it", () => {
    const where = (
      option: string,
      column = "state",
      op: "is_not" | "has_none_of" = "is_not",
    ): FilterGroup => ({
      conjunction: "and",
      conditions: [{ column, op, value: op === "is_not" ? option : [option] }],
    });
    type Kind = "view" | "webhook" | "automation" | "column";
    /** Puts back what its last change, or `back` ones before, replaced. */
    const putBack = async (kind: Kind, id: string, field: string, back = 0) => {
      const { events } = await owner.call().catalog.earlier({ kind, id });
      const edited = events.filter(
        ({ verb, changes }) =>
          verb === "edited" && changes.some((change) => change.field === field),
      );
      await owner.call().catalog.revert({
        kind,
        id,
        eventId: edited[back]?.id ?? "",
        field,
        seen: { [field]: await stored(kind, id, field) },
      });
    };
    const stored = async (kind: Kind, id: string, field: string) => {
      const table = {
        view: "views",
        webhook: "webhooks",
        automation: "automations",
        column: "dataColumns",
      } as const;
      const row = await db
        .selectFrom(table[kind] as "views")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
      return (row as Record<string, unknown>)[field];
    };
    const renameTwice = async () => {
      await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
      // Another option takes the former name, and the first a third one.
      await rename(
        [{ from: "On hold", to: "Later" }],
        "Open",
        "Later",
        "Waiting",
      );
    };

    it("a view's filter goes on keeping out the rows it kept out, through a link too", async () => {
      const call = owner.call();
      const view = await call.catalog.createView({
        tableId,
        name: "Held back",
        viewType: "grid",
        config: { filter: where("Waiting") },
      });
      const { id: notes } = await call.catalog.createTable({
        baseId: world.baseId,
        name: `Notes ${String(tables)}`,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      const link = await call.catalog.addRelation({
        tableId: notes,
        targetTableId: tableId,
        kind: "one_to_many",
        label: "Order",
      });
      const shown = await call.catalog.addLookup({
        tableId: notes,
        relation: link.name,
        target: "state",
      });
      const far = await call.catalog.createView({
        tableId: notes,
        name: "Held back",
        viewType: "grid",
        config: { filter: where("Waiting", shown.name, "has_none_of") },
      });
      for (const { id } of [view, far]) {
        await call.catalog.updateView({ viewId: id, config: {} });
      }
      await renameTwice();
      for (const { id } of [view, far]) await putBack("view", id, "config");
      expect(await stored("view", view.id, "config")).toMatchObject({
        filter: where("Later"),
      });
      expect(await stored("view", far.id, "config")).toMatchObject({
        filter: where("Later", shown.name, "has_none_of"),
      });
      // What it names now is read as it is: another option has that name.
      await call.catalog.updateView({
        viewId: view.id,
        config: { filter: where("Waiting") },
      });
      await call.catalog.updateView({ viewId: view.id, config: {} });
      await putBack("view", view.id, "config");
      expect(await stored("view", view.id, "config")).toMatchObject({
        filter: where("Waiting"),
      });
    });

    it("says the new name too in what the renaming itself replaced", async () => {
      const call = owner.call();
      const view = await call.catalog.createView({
        tableId,
        name: "Held back",
        viewType: "grid",
        config: { filter: where("Waiting") },
      });
      const { id: hook } = await call.catalog.createWebhook({
        tableId,
        kind: "smtp",
        target: "desk@example.org",
        events: ["insert"],
        filter: where("Waiting"),
      });
      await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
      await putBack("view", view.id, "config");
      await putBack("webhook", hook, "filter");
      expect(await stored("view", view.id, "config")).toMatchObject({
        filter: where("On hold"),
      });
      expect(await stored("webhook", hook, "filter")).toEqual(where("On hold"));
    });

    it("keeps every row out where two options became one", async () => {
      const call = owner.call();
      const view = await call.catalog.createView({
        tableId,
        name: "Held back",
        viewType: "grid",
        config: { filter: where("Waiting") },
      });
      await call.catalog.updateView({ viewId: view.id, config: {} });
      await rename([{ from: "Waiting", to: "Open" }], "Open");
      // Its rows are no longer told from the others': it names no field.
      await putBack("view", view.id, "config");
      // Its rows are no longer told from the others': it names no field.
      expect(await stored("view", view.id, "config")).toMatchObject({
        filter: where("Waiting", REMOVED_FIELD),
      });
      const shown = await call.rows.read({ tableId, viewId: view.id });
      expect(shown.rows).toEqual([]);
    });

    it("a webhook's filter, an automation and a field's conditions follow it", async () => {
      const call = owner.call();
      const { id: hook } = await call.catalog.createWebhook({
        tableId,
        kind: "smtp",
        target: "desk@example.org",
        events: ["insert"],
        filter: where("Waiting"),
      });
      const automation = {
        name: "Hold",
        trigger: { type: "enters_filter" as const, filter: where("Waiting") },
        actions: [
          { type: "update_record" as const, values: { state: "Waiting" } },
        ],
      };
      const { id: held } = await call.automations.create({
        tableId,
        ...automation,
      });
      const flag = await call.catalog.addColumn({
        tableId,
        name: "flag",
        label: "Flag",
        fieldType: "formula",
        formulaSource: 'IF({state} = "Waiting", "no", "yes")',
      });
      const button = {
        label: "Open",
        action: "open_url" as const,
        url: "https://example.org",
      };
      const press = await call.catalog.addColumn({
        tableId,
        name: "press",
        label: "Press",
        fieldType: "button",
        config: { button: { ...button, when: where("Waiting") } },
      });
      const { id: teams } = await call.catalog.createTable({
        baseId: world.baseId,
        name: `Teams ${String(tables)}`,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      const link = await call.catalog.addRelation({
        tableId: teams,
        targetTableId: tableId,
        kind: "many_to_many",
        label: "Orders",
      });
      const change = (
        table: string,
        name: string,
        config: Record<string, unknown>,
      ) => call.catalog.updateColumn({ tableId: table, name, config });
      await change(teams, link.name, {
        selectFrom: { filter: where("Waiting") },
      });
      const count = await call.catalog.addRollup({
        tableId: teams,
        label: "Left",
        relation: link.name,
        target: "title",
        fn: "count",
        filter: where("Waiting"),
      });

      await call.catalog.updateWebhook({ webhookId: hook, filter: null });
      await call.automations.update({
        automationId: held,
        ...automation,
        enabled: true,
        trigger: { type: "row_created" },
        actions: [{ type: "update_record", values: { state: "Open" } }],
      });
      await call.catalog.updateColumn({
        tableId,
        name: "flag",
        formulaSource: '"yes"',
      });
      await change(tableId, "press", { button });
      await change(teams, link.name, {});
      await change(teams, count.name, {});
      await renameTwice();

      await putBack("webhook", hook, "filter");
      expect(await stored("webhook", hook, "filter")).toEqual(where("Later"));
      await putBack("automation", held, "trigger");
      expect(await stored("automation", held, "trigger")).toMatchObject({
        filter: where("Later"),
      });
      await putBack("automation", held, "actions");
      expect(await stored("automation", held, "actions")).toMatchObject([
        { values: { state: "Later" } },
      ]);
      await putBack("column", flag.id, "config");
      expect((await rowsOf())[0]).toMatchObject({ flag: "no" });
      await putBack("column", press.id, "config");
      expect(await stored("column", press.id, "config")).toMatchObject({
        button: { when: where("Later") },
      });
      await putBack("column", link.id, "config");
      expect(await stored("column", link.id, "config")).toMatchObject({
        selectFrom: { filter: where("Later") },
      });
      await putBack("column", count.id, "config");
      expect(await stored("column", count.id, "config")).toMatchObject({
        filter: where("Later"),
      });
    });
  });

  describe("undone in the grid", () => {
    it("is given back past a limit set since, and redone", async () => {
      await write({ qty: "7" });
      await owner
        .call()
        .catalog.updateColumn({ tableId, name: "qty", config: { max: "5" } });
      await undo({ qty: "500" }, { qty: "7" });
      expect(await row()).toMatchObject({ qty: "500" });
      await undo({ qty: "7" }, { qty: "500" });
      expect(await row()).toMatchObject({ qty: "7" });
    });

    it("leaves a cell empty again, though its field is required since", async () => {
      await write({ qty: null });
      await write({ qty: "3" });
      await owner
        .call()
        .catalog.updateColumn({ tableId, name: "qty", required: true });
      await undo({ qty: null }, { qty: "3" });
      expect(await row()).toMatchObject({ qty: null });
    });

    it("takes the name its option has now", async () => {
      await write({ state: "Open", tags: ["Open"] });
      await rename(
        [
          { from: "Waiting", to: "On hold" },
          { from: "Open", to: "Opened" },
        ],
        "Opened",
        "On hold",
        // The former name is another option's.
        "Waiting",
      );
      await undo(
        { state: "Waiting", tags: ["Waiting", "Open"] },
        { state: "Open", tags: ["Open"] },
      );
      expect(await row()).toMatchObject({
        state: "On hold",
        tags: ["On hold", "Opened"],
      });
    });

    it("is undone and redone under the names of now, whenever they changed", async () => {
      const waiting = { state: "Waiting", tags: ["Waiting", "Open"] };
      const open = { state: "Open", tags: ["Open"] };
      await write(open);
      // Only the name that the cells no longer hold: no row is written.
      await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
      await undo(waiting, open);
      expect(await row()).toMatchObject({
        state: "On hold",
        tags: ["On hold", "Open"],
      });
      await undo(open, waiting);
      expect(await row()).toMatchObject(open);
      await rename([{ from: "Open", to: "Opened" }], "Opened", "On hold");
      await undo(waiting, open);
      expect(await row()).toMatchObject({
        state: "On hold",
        tags: ["On hold", "Opened"],
      });
    });

    const exchanged = [
      { from: "Open", to: "Waiting" },
      { from: "Waiting", to: "Open" },
    ];

    it.each([
      {
        how: "two options exchange their names",
        renames: exchanged,
        list: ["Waiting", "Open", "Third"],
        was: "Open",
        left: "Waiting",
      },
      {
        how: "the option chosen takes the name of the one it replaced",
        renames: [
          { from: "Waiting", to: "Former" },
          { from: "Open", to: "Waiting" },
        ],
        list: ["Waiting", "Former", "Third"],
        was: "Former",
        left: "Waiting",
      },
      {
        how: "the option replaced takes the name of the one chosen",
        renames: [
          { from: "Open", to: "Later" },
          { from: "Waiting", to: "Open" },
        ],
        list: ["Later", "Open", "Third"],
        was: "Open",
        left: "Later",
      },
      {
        how: "three names go round",
        renames: [
          { from: "Waiting", to: "Open" },
          { from: "Open", to: "Third" },
          { from: "Third", to: "Waiting" },
        ],
        list: ["Third", "Open", "Waiting"],
        was: "Open",
        left: "Third",
      },
    ])(
      "gives back the option it was, each time, once $how",
      async ({ renames, list, was, left }) => {
        await rename([], "Open", "Waiting", "Third");
        const waiting = { state: "Waiting", tags: ["Waiting", "Open"] };
        const open = { state: "Open", tags: ["Open"] };
        await write(open);
        await rename(renames, ...list);
        const undone = { state: was, tags: [was, left] };
        const done = { state: left, tags: [left] };
        expect(await row()).toMatchObject(done);
        for (const _ of ["once", "again"]) {
          await undo(waiting, open);
          expect(await row()).toMatchObject(undone);
          // Sent a second time, it finds the cell taken back already.
          expect(await errorCode(undo(waiting, open))).toBe("row_conflict");
          expect(await row()).toMatchObject(undone);
          await undo(open, waiting);
          expect(await row()).toMatchObject(done);
        }
      },
    );

    it("follows names exchanged between an undo and its redo, then again", async () => {
      await write({ state: "Open" });
      await undo({ state: "Waiting" }, { state: "Open" });
      await rename(exchanged, "Waiting", "Open");
      await undo({ state: "Open" }, { state: "Waiting" });
      expect(await row()).toMatchObject({ state: "Waiting" });
      await rename(exchanged, "Open", "Waiting");
      await undo({ state: "Waiting" }, { state: "Open" });
      expect(await row()).toMatchObject({ state: "Waiting" });
    });

    it("reads each row of one step since its own write", async () => {
      const second = (
        await owner
          .call()
          .rows.insert({ tableId, values: { state: "Waiting" } })
      ).id;
      const change = (id: string) =>
        owner.call().rows.updateMany({
          tableId,
          updates: [{ rowId: id, values: { state: "Open" } }],
        });
      const before = await change(rowId);
      await rename(exchanged, "Waiting", "Open");
      // It held the option now named "Open": it takes the other one.
      await owner.call().rows.updateMany({
        tableId,
        updates: [{ rowId: second, values: { state: "Waiting" } }],
      });
      const after = await change(second);
      const held = async () => (await rowsOf()).map(({ state }) => state);
      expect(await held()).toEqual(["Waiting", "Open"]);
      await owner.call().rows.updateMany({
        tableId,
        updates: [
          { rowId, asOf: before.asOf },
          { rowId: second, asOf: after.asOf },
        ].map((update) => ({
          ...update,
          values: { state: "Waiting" },
          expected: { state: "Open" },
        })),
        undoes: true,
      });
      expect(await held()).toEqual(["Open", "Waiting"]);
    });

    it("gives back an option taken off the list since, under the last name it had", async () => {
      await write({ state: "Open" });
      const mine = asOf;
      await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
      await rename([], "Open");
      // That name was the option's no more when this was written.
      await write({ state: null });
      expect(await errorCode(undo({ state: "Waiting" }, { state: null }))).toBe(
        "invalid_cell",
      );
      await write({ state: "Open" });
      await undo({ state: "Waiting" }, { state: "Open" }, mine);
      expect(await row()).toMatchObject({ state: "On hold" });
    });

    it("gives back an option taken off the list since, whose name another had first", async () => {
      await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
      await rename([], "Open", "On hold", "Waiting");
      await write({ state: "Waiting" });
      await write({ state: "Open" });
      await rename([], "Open", "On hold");
      await undo({ state: "Waiting" }, { state: "Open" });
      expect(await row()).toMatchObject({ state: "Waiting" });
    });

    it("follows the options of a list that has become a text", async () => {
      await write({ state: "Open" });
      await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
      await owner
        .call()
        .catalog.updateColumn({ tableId, name: "state", fieldType: "text" });
      await undo({ state: "Waiting" }, { state: "Open" });
      expect(await row()).toMatchObject({ state: "On hold" });
    });

    it("leaves a cell empty again, and filled again, after a rename", async () => {
      const filled = { state: "Waiting", tags: ["Waiting"] };
      const empty = { state: null, tags: [] };
      await write(filled);
      await write(empty);
      await rename([{ from: "Waiting", to: "On hold" }], "Open", "On hold");
      await undo(filled, empty);
      expect(await row()).toMatchObject({
        state: "On hold",
        tags: ["On hold"],
      });
      await undo(empty, filled);
      expect(await row()).toMatchObject({ state: null, tags: [] });
    });

    it("leaves what someone has chosen since, though it has the name of before", async () => {
      await write({ state: "Open" });
      const mine = asOf;
      await rename(
        [{ from: "Open", to: "Opened" }],
        "Opened",
        "Waiting",
        "Open",
      );
      await write({ state: "Open" });
      expect(
        await errorCode(undo({ state: "Waiting" }, { state: "Open" }, mine)),
      ).toBe("row_conflict");
      // Its own step is undone: the name is the one it was given.
      await undo({ state: "Opened" }, { state: "Open" });
      expect(await row()).toMatchObject({ state: "Opened" });
    });

    it("is held to every limit when its cell never held it", async () => {
      await write({ qty: "7" });
      await owner
        .call()
        .catalog.updateColumn({ tableId, name: "qty", config: { max: "5" } });
      expect(await errorCode(undo({ qty: "400" }, { qty: "7" }))).toBe(
        "value_out_of_range",
      );
      // Nor for one that did, when nothing says that it is undone.
      expect(await errorCode(write({ qty: "500" }))).toBe("value_out_of_range");
      // What another row held says nothing of this one.
      const other = await owner
        .call()
        .rows.insert({ tableId, values: { qty: "3" } });
      expect(
        await errorCode(
          owner.call().rows.updateMany({
            tableId,
            updates: [{ rowId: other.id, values: { qty: "500" } }],
            undoes: true,
          }),
        ),
      ).toBe("value_out_of_range");
    });
  });
});

describe("an undo in the grid of a client's table", () => {
  let source: ClientSource;

  beforeAll(async () => {
    source = await clientSource({
      name: "undone_client",
      table: "orders",
      tables: (role) => [
        "create table orders (id int primary key, qty numeric)",
        "insert into orders values (1, 500)",
        `grant select, insert, update, delete on orders to ${role}`,
      ],
      writes: { update: true, insert: true, delete: true },
    });
  });
  afterAll(() => source.close());

  const table = async () => {
    const found = await findLiveTable(source.db, source.tableId);
    if (!found) throw new Error("no table");
    return found;
  };
  const scope = async () =>
    loadRowScope(
      source.db,
      { userId: source.actor, bindings: source.scope.bindings },
      await table(),
    );
  const write = async (values: Record<string, CellValue>, undoes: boolean) => {
    const given = [{ rowId: "1", values }];
    const into = undoes
      ? await cellsUndone(source.db, await scope(), given)
      : { scope: await scope(), updates: given };
    await updateRows(source.services(), into.scope, into.updates, {
      source: "web",
    });
  };
  const limit = async (max: string) =>
    updateColumn(source.db, source.actor, await table(), {
      name: source.field("qty"),
      config: { max },
    });
  const held = async () =>
    (await source.client.query<{ qty: string }>("select qty from orders")).rows;

  it("gives back what its cells held past a limit set since, and nothing else", async () => {
    const { db, actor, tableId } = source;
    const qty = source.field("qty");
    const state = (
      await addColumn(db, actor, tableId, {
        label: "State",
        fieldType: "single_select",
        config: options("Open", "Waiting"),
      })
    ).name;
    await write({ [state]: "Waiting" }, false);
    await write({ [qty]: "7", [state]: "Open" }, false);
    await limit("100");
    await updateColumn(db, actor, await table(), {
      name: state,
      config: options("Open"),
    });
    expect(await errorCode(write({ [qty]: "500" }, false))).toBe(
      "value_out_of_range",
    );
    expect(await errorCode(write({ [qty]: "400" }, true))).toBe(
      "value_out_of_range",
    );
    await write({ [qty]: "500", [state]: "Waiting" }, true);
    expect(await held()).toEqual([{ qty: "500" }]);
  });

  it("takes nothing from a row that had the same key before", async () => {
    const qty = source.field("qty");
    // Another program deletes the row, and a new one takes its key.
    await source.client.query("delete from orders");
    await createRows(
      source.services(),
      await scope(),
      [{ values: { [source.field("id")]: "1", [qty]: "7" } }],
      { source: "web" },
    );
    expect(await errorCode(write({ [qty]: "500" }, true))).toBe(
      "value_out_of_range",
    );
    await limit("1000");
    await write({ [qty]: "600" }, false);
    await write({ [qty]: "8" }, false);
    await limit("100");
    await write({ [qty]: "600" }, true);
    expect(await held()).toEqual([{ qty: "600" }]);
    // Deleted here and put back, it is the row it was.
    await write({ [qty]: "9" }, false);
    const web = { source: "web" };
    await deleteRows(source.services(), await scope(), ["1"], web);
    await restoreRows(source.services(), await scope(), ["1"], web);
    await write({ [qty]: "600" }, true);
    expect(await held()).toEqual([{ qty: "600" }]);
  });
});
