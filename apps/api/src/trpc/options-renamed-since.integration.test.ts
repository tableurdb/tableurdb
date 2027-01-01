/**
 * What was kept under an option's former name comes back under the one it has
 * now: a row of the trash, an earlier version of a row, an undo in the grid or
 * by a program, and a list put back. A rule of rows that names the option goes
 * on holding the rows it held. And an undo in the grid gives back what its
 * cells held past a limit set since, and nothing else.
 */
import { randomBytes } from "node:crypto";
import type { CellValue, FilterGroup } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { keyRing } from "../auth/key-ring.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import {
  clientSource,
  type ClientSource,
} from "../sources/client-source.test-helpers.js";
import { undoChange, updateRecords } from "../public-api/operations.js";
import type { Actor, PublicApiDeps } from "../public-api/types.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { cellsUndone } from "../services/undo-cells.js";
import { findLiveTable, loadRowScope, updateRows } from "../services/rows.js";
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
  let tables = 0;

  const rowsOf = async (who: TestBrowser = owner) =>
    (await who.call().rows.read({ tableId, limit: 100 })).rows;
  const row = async () => {
    const [held] = await rowsOf();
    return held && { state: held.state, tags: held.tags, qty: held.qty };
  };
  const write = (values: Record<string, CellValue>) =>
    owner.call().rows.updateMany({ tableId, updates: [{ rowId, values }] });
  const undo = (
    values: Record<string, CellValue>,
    expected: Record<string, CellValue>,
  ) =>
    owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values, expected }],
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

  it("is given back by the undo of a program's write, compared under its new name too", async () => {
    const actor: Actor = {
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
    };
    const deps: PublicApiDeps = {
      db,
      bus: recordingBus().bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    };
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
        `grant select, update on orders to ${role}`,
      ],
      writes: { update: true, insert: false, delete: false },
    });
  });
  afterAll(() => source.close());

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
    const table = async () => {
      const found = await findLiveTable(db, tableId);
      if (!found) throw new Error("no table");
      return found;
    };
    const scope = async () =>
      loadRowScope(
        db,
        { userId: actor, bindings: source.scope.bindings },
        await table(),
      );
    const write = async (
      values: Record<string, CellValue>,
      undoes: boolean,
    ) => {
      const given = [{ rowId: "1", values }];
      const into = undoes
        ? await cellsUndone(db, await scope(), given)
        : { scope: await scope(), updates: given };
      await updateRows(source.services(), into.scope, into.updates, {
        source: "web",
      });
    };
    await write({ [state]: "Waiting" }, false);
    await write({ [qty]: "7", [state]: "Open" }, false);
    await updateColumn(db, actor, await table(), {
      name: qty,
      config: { max: "100" },
    });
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
    const { rows } = await source.client.query<{ qty: string }>(
      "select qty from orders",
    );
    expect(rows).toEqual([{ qty: "500" }]);
  });
});
