/**
 * A field of a row's state (ADR 0133), against a real database: it reads
 * the state the database keeps, filters and groups by its key, sorts in
 * the table's circuit's order, follows a step, and takes no write.
 */
import { randomBytes } from "node:crypto";
import { definitionOf } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { enrollTotp, errorCode, plainBrowsers } from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

describe("a field of the row's state", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const browser = plainBrowsers(() => db);
  const owner = browser();
  let baseId = "";
  let tableId = "";
  const rowIds: Record<string, string> = {};

  beforeAll(async () => {
    const created = await createTestDatabase("row_state_field");
    db = created.db;
    close = created.close;
    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: "correct horse battery staple",
    });
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Ledger" })).id;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Samples",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    await owner.call().catalog.addColumn({
      tableId,
      name: "state",
      label: "State",
      fieldType: "row_state",
    });
    for (const title of ["kept", "sent", "also kept"]) {
      rowIds[title] = (
        await owner.call().rows.insert({ tableId, values: { title } })
      ).id;
    }
    await owner.call().rows.transition({
      tableId,
      rowId: rowIds.sent ?? "",
      transitionKey: "submit",
    });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  const read = (input: Record<string, unknown>) =>
    owner.call().rows.read({ tableId, fields: ["title", "state"], ...input });

  it("reads each row's state, and follows a step", async () => {
    const { rows } = await read({
      sort: [{ column: "title", direction: "asc" }],
    });
    expect(rows.map((row) => [row.title, row.state])).toEqual([
      ["also kept", "draft"],
      ["kept", "draft"],
      ["sent", "submitted"],
    ]);
  });

  it("filters by a state's key, and sorts and groups in the circuit's order", async () => {
    const chosen = await read({
      filter: {
        conjunction: "and",
        conditions: [{ column: "state", op: "is", value: "submitted" }],
      },
    });
    expect(chosen.rows.map((row) => row.title)).toEqual(["sent"]);
    // The compliance circuit: draft, submitted, locked, signed.
    const sorted = await read({
      sort: [
        { column: "state", direction: "desc" },
        { column: "title", direction: "asc" },
      ],
    });
    expect(sorted.rows.map((row) => row.title)).toEqual([
      "sent",
      "also kept",
      "kept",
    ]);
    const grouped = await read({
      groupBy: [{ column: "state", direction: "asc" }],
    });
    expect(grouped.groups.map((group) => [group.keys[0], group.count])).toEqual(
      [
        ["draft", 2],
        ["submitted", 1],
      ],
    );
  });

  it("takes no write: a state changes by a step only", async () => {
    // As a created time: a field the system keeps is refused as computed.
    expect(
      await errorCode(
        owner.call().rows.updateMany({
          tableId,
          updates: [{ rowId: rowIds.kept ?? "", values: { state: "signed" } }],
        }),
      ),
    ).toBe("formula_column_is_computed");
    const { rows } = await read({
      filter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is", value: "kept" }],
      },
    });
    expect(rows[0]?.state).toBe("draft");
  });

  it("gives its circuit's names, in its order, where no circuit is read", async () => {
    const drawn = definitionOf(
      await owner.call().catalog.getCircuit({ tableId }),
    );
    // In this order the names, their keys and the shipped circuit disagree.
    const named = [
      { key: "submitted", label: "Weighed" },
      { key: "draft", label: "Received" },
    ];
    await owner.call().catalog.saveCircuit({
      tableId,
      circuit: {
        ...drawn,
        states: named.flatMap(({ key, label }) =>
          drawn.states
            .filter((state) => state.key === key)
            .map((state) => ({ ...state, label })),
        ),
        steps: drawn.steps.filter((step) => step.key === "submit"),
      },
    });

    const view = await owner
      .call()
      .catalog.createView({ tableId, name: "All", viewType: "grid" });
    const { token } = await owner
      .call()
      .catalog.createShare({ viewId: view.id });
    const opened = await browser().call().share.open({ token });
    expect(
      opened.columns.map((column) => [column.name, column.states]),
    ).toEqual([
      ["title", null],
      ["state", named],
    ]);

    // Brought by a lookup, they are told to the table's own readers; a link's
    // visitor is not told the names no row shows.
    const { id: boxes } = await owner.call().catalog.createTable({
      baseId,
      name: "Boxes",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const { name: sample } = await owner.call().catalog.addRelation({
      tableId: boxes,
      name: "sample",
      label: "Sample",
      kind: "one_to_many",
      targetTableId: tableId,
      twoWay: false,
    });
    const { name: brought } = await owner.call().catalog.addLookup({
      tableId: boxes,
      relation: sample,
      target: "state",
    });
    const base = (await owner.call().catalog.list()).find(
      ({ id }) => id === baseId,
    );
    const step = base?.tables
      .find(({ id }) => id === boxes)
      ?.columns.find(({ name }) => name === brought);
    expect(step?.states).toEqual(named);
    const shown = await owner
      .call()
      .catalog.createView({ tableId: boxes, name: "All", viewType: "grid" });
    const share = await owner.call().catalog.createShare({ viewId: shown.id });
    const visited = await browser().call().share.open({ token: share.token });
    expect(
      visited.columns.find(({ name }) => name === brought)?.states,
    ).toBeNull();

    const board = await owner
      .call()
      .dashboards.create({ baseId, name: "Samples" });
    const chart = async (groupBy: string) => {
      const { id } = await owner.call().dashboards.upsertWidget({
        dashboardId: board.id,
        title: groupBy,
        kind: "chart",
        config: {
          tableId,
          chartType: "bar",
          groupBy,
          column: groupBy,
          fn: "count_all",
        },
      });
      return owner
        .call()
        .dashboards.widgetData({ dashboardId: board.id, widgetId: id });
    };
    expect(await chart("state")).toMatchObject({
      categories: ["submitted", "draft"],
      states: named,
    });
    // By another field, its states are not told.
    expect(await chart("title")).toMatchObject({ states: null });
  });
});
