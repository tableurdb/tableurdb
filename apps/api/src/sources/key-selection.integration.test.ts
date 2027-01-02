/**
 * A link field limited to some rows holds a client's foreign key to them,
 * whatever writes it: a link, the key written as a value (the API), or an
 * import. A key the row already holds stays when the selection changes.
 */
import type { CellValue, FilterGroup } from "@tableurdb/core";
import type { TableRow } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertAutomation } from "../automations.js";
import { importIntoTable } from "../data/import-commit.js";
import { rowsSource } from "../data/import-request.js";
import { linkCandidates } from "../data/link-candidates.js";
import { updateColumn } from "../data/schema-ops.js";
import {
  createRows,
  loadRowScope,
  type RowScope,
  updateRows,
} from "../services/rows.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";
import { exposeTables, setTableWrites } from "./expose.js";

describe("a client's foreign key limited to a selection", () => {
  let source: ClientSource;
  let invoices: TableRow;
  let scope: RowScope;
  /** The fields of the invoices, by their client's column. */
  let label = "";
  let customer = "";
  const owner = () => [
    { role: "owner" as const, scope: "base" as const, scopeId: source.baseId },
  ];
  const answer = (work: Promise<unknown>) =>
    work.then(
      () => "ok",
      (error: unknown) => (error as { code?: string }).code ?? String(error),
    );
  const create = (values: Record<string, CellValue>, links?: string[]) =>
    answer(
      createRows(
        source.services(),
        scope,
        [
          {
            values,
            ...(links
              ? { links: [{ column: customer, targetIds: links }] }
              : {}),
          },
        ],
        { source: "web" },
      ),
    );
  const update = (rowId: string, values: Record<string, CellValue>) =>
    answer(
      updateRows(source.services(), scope, [{ rowId, values }], {
        source: "web",
      }),
    );
  /** An invoice's id and the customer it names, by its label. */
  const invoice = async (text: string) => {
    const { rows } = await source.client.query<{
      id: number;
      customer_id: number | null;
    }>("select id, customer_id from invoices where label = $1", [text]);
    const [row] = rows;
    return row
      ? { id: String(row.id), customer: row.customer_id }
      : { id: "", customer: "none" };
  };

  beforeAll(async () => {
    source = await clientSource({
      name: "books",
      table: "customers",
      tables: (role) => [
        "create table customers (id int primary key, name text not null, city text)",
        "insert into customers values (1, 'Ada', 'Lyon'), (2, 'Bob', 'Lyon'), (3, 'Cy', null)",
        "create table invoices (id serial primary key, label text unique not null, customer_id int references customers (id))",
        "insert into invoices (label, customer_id) values ('held', 2), ('kept', 1)",
        `grant select on customers to ${role}`,
        `grant select, insert, update on invoices to ${role}`,
        `grant usage on sequence invoices_id_seq to ${role}`,
      ],
    });
    const { db, actor, deps } = source;
    const {
      tableIds: [invoicesId = ""],
    } = await exposeTables(deps, actor, {
      sourceId: source.sourceId,
      baseId: source.baseId,
      tables: [{ schema: "public", name: "invoices" }],
    });
    await setTableWrites(deps, actor, {
      tableId: invoicesId,
      update: true,
      insert: true,
      delete: false,
    });
    invoices = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", invoicesId)
      .executeTakeFirstOrThrow();
    const ownScope = await loadRowScope(
      db,
      { userId: actor, bindings: owner() },
      invoices,
    );
    const fieldOf = (physical: string) =>
      ownScope.engine.table.columns.find(
        (column) => column.physical?.name === physical,
      )?.name ?? physical;
    label = fieldOf("label");
    customer = fieldOf("customer_id");
    // Bob is offered no more; the invoice that names him keeps him.
    const offered: FilterGroup = {
      conjunction: "and",
      conditions: [
        { column: source.field("name"), op: "is_not", value: "Bob" },
      ],
    };
    await updateColumn(db, actor, invoices, {
      name: customer,
      config: { selectFrom: { filter: offered } },
    });
    scope = await loadRowScope(
      db,
      { userId: actor, bindings: owner() },
      invoices,
    );
  }, 120_000);

  afterAll(async () => {
    await source.close();
  });

  it("offers the rows within it, told apart by the client's own columns", async () => {
    const column = scope.engine.table.columns.find(
      (item) => item.name === customer,
    );
    if (!column) throw new Error("no link");
    const offered = async (search?: string) =>
      (
        await linkCandidates(
          source.db,
          scope.engine,
          column,
          { userId: source.actor, bindings: owner() },
          { search, limit: 10 },
        )
      ).map((row) => [row.id, row.label, row.details, row.byDetail]);
    const city = [{ field: source.field("city"), value: "Lyon" }];
    // Not the invoices of each: a customer may have thousands.
    expect(await offered()).toEqual([
      ["1", "Ada", city, undefined],
      ["3", "Cy", [], undefined],
    ]);
    expect(await offered("lyon")).toEqual([["1", "Ada", city, true]]);
  });

  it("refuses a key outside it, written as a link or as a value", async () => {
    expect(await create({ [label]: "link-bob" }, ["2"])).toBe(
      "link_outside_selection",
    );
    expect(await create({ [label]: "value-bob", [customer]: "2" })).toBe(
      "link_outside_selection",
    );
    expect((await invoice("value-bob")).customer).toBe("none");
    // Within it, both ways.
    expect(await create({ [label]: "link-ada" }, ["1"])).toBe("ok");
    expect(await create({ [label]: "value-cy", [customer]: "3" })).toBe("ok");
    expect((await invoice("value-cy")).customer).toBe(3);
  });

  it("keeps a key a row already holds, and refuses it to another", async () => {
    const held = await invoice("held");
    expect(await update(held.id, { [label]: "held", [customer]: "2" })).toBe(
      "ok",
    );
    expect((await invoice("held")).customer).toBe(2);
    const kept = await invoice("kept");
    expect(await update(kept.id, { [customer]: "2" })).toBe(
      "link_outside_selection",
    );
    expect((await invoice("kept")).customer).toBe(1);
    expect(await update(kept.id, { [customer]: null })).toBe("ok");
  });

  it("is filled by an automation on the side that holds the key, and on no other", async () => {
    const { db, actor, tableId } = source;
    const tableOf = (id: string) =>
      db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
    const customers = await loadRowScope(
      db,
      { userId: actor, bindings: owner() },
      await tableOf(tableId),
    );
    const inverse = customers.engine.table.columns.find(
      ({ relation }) => relation?.direction === "inverse",
    );
    if (!inverse) throw new Error("no other side");
    const writing = async (id: string, column: string) =>
      answer(
        assertAutomation(
          db,
          await tableOf(id),
          {
            trigger: { type: "row_updated" },
            actions: [
              { type: "update_record", values: { [column]: "{{record_id}}" } },
            ],
          },
          actor,
        ),
      );
    expect(await writing(invoices.id, customer)).toBe("ok");
    expect(await writing(tableId, inverse.name)).toBe("invalid_automation");
  });

  it("refuses an imported line whose key is outside it, and writes the rest", async () => {
    const result = await importIntoTable(source.db, {
      userId: source.actor,
      table: invoices,
      source: rowsSource(
        ["label", "customer"],
        [
          ["held", "2"],
          ["import-bob", "2"],
          ["import-ada", "1"],
        ],
      ),
      mapping: [
        { source: 0, column: label },
        { source: 1, column: customer },
      ],
      upsertSource: 0,
      addOptions: false,
      canManage: true,
      eventKey: "key-selection",
      bindings: owner(),
    });
    expect({
      inserted: result.inserted,
      updated: result.updated,
      failed: result.failed,
      errors: result.errors.map((error) => [error.line, error.code ?? null]),
    }).toEqual({
      inserted: 1,
      updated: 1,
      failed: 1,
      errors: [[3, "link_outside_selection"]],
    });
    expect((await invoice("import-bob")).customer).toBe("none");
    expect((await invoice("import-ada")).customer).toBe(1);
    expect((await invoice("held")).customer).toBe(2);
  });

  it("finds an imported line's row by the key it holds, not by the label that key shows", async () => {
    const result = await importIntoTable(source.db, {
      userId: source.actor,
      table: invoices,
      source: rowsSource(["label", "customer"], [["found-by-cy", "3"]]),
      mapping: [
        { source: 0, column: label },
        { source: 1, column: customer },
      ],
      upsertSource: 1,
      addOptions: false,
      canManage: true,
      eventKey: "key-as-key",
      bindings: owner(),
    });
    expect(result).toMatchObject({ inserted: 0, updated: 1, failed: 0 });
    expect((await invoice("found-by-cy")).customer).toBe(3);
  });
});
