/**
 * A batch of records on a client's table, refused for one of them, says which
 * one, whoever refuses it: TableurDB before it writes or after, or the client's
 * own database as it takes the row.
 */
import { AppError, type CellValue } from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRows,
  deleteRows,
  type RowUpdate,
  updateRows,
} from "../services/rows.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";

describe("a batch refused for one of its records", () => {
  let source: ClientSource;
  let label = "";
  let code = "";
  let note = "";

  beforeAll(async () => {
    source = await clientSource({
      name: "refused_record",
      table: "orders",
      tables: (role) => [
        "create table orders (id int primary key, label text constraint said check (label <> 'refused'), code varchar(5) not null default 'c', place int constraint placed unique deferrable initially deferred)",
        "insert into orders select g, 'Open' from generate_series(1, 5) g",
        "create table lines (order_id int constraint ordered references orders)",
        "insert into lines values (3)",
        `grant select, insert, update, delete on orders to ${role}`,
      ],
      writes: { update: true, insert: true, delete: true },
      kept: ["Note"],
    });
    label = source.field("label");
    code = source.field("code");
    note = source.kept[0] ?? "";
  });

  afterAll(async () => {
    await source.close();
  });

  const web = { source: "web" } as const;
  const refused = (writing: Promise<unknown>) =>
    writing.then(
      () => "written",
      (error: unknown) =>
        error instanceof AppError
          ? { code: error.code, detail: error.detail, record: error.record }
          : String(error),
    );
  const update = (updates: readonly RowUpdate[]) =>
    refused(updateRows(source.services(), source.scope, updates, web));
  const create = (rows: ReadonlyArray<Record<string, CellValue>>) =>
    refused(
      createRows(
        source.services(),
        source.scope,
        rows.map((values) => ({ values })),
        web,
      ),
    );
  const held = async () =>
    (
      await source.client.query<{ held: string }>(
        "select string_agg(id || label || code, ' ' order by id) as held from orders",
      )
    ).rows[0]?.held;

  it("names the one that no longer holds what was seen", async () => {
    const before = await held();
    expect(
      await update([
        { rowId: "1", values: { [label]: "Paid" } },
        // Nothing to write here: it counts among the records all the same.
        { rowId: "4", values: {} },
        {
          rowId: "2",
          values: { [label]: "Paid" },
          expected: { [label]: "Sent" },
        },
      ]),
    ).toEqual({ code: "source_conflict", detail: "label", record: 2 });
    expect(
      await update([
        { rowId: "1", values: { [note]: "a" } },
        { rowId: "2", values: { [note]: "b" }, expected: { [note]: "seen" } },
      ]),
    ).toEqual({ code: "source_conflict", detail: "Note", record: 1 });
    expect(await held()).toBe(before);
  });

  it("names the one that is not there, when it has nothing to write", async () => {
    expect(
      await update([
        { rowId: "1", values: {} },
        { rowId: "99", values: {} },
      ]),
    ).toEqual({ code: "no_row", detail: undefined, record: 1 });
  });

  it("names the one the client's database refuses", async () => {
    const before = await held();
    expect(
      await update([
        { rowId: "1", values: { [label]: "Paid" } },
        { rowId: "2", values: { [label]: "refused" } },
        { rowId: "3", values: { [label]: "Paid" } },
      ]),
    ).toEqual({ code: "source_value_check", detail: "said", record: 1 });
    expect(
      await create([
        { [source.field("id")]: "10", [label]: "Open" },
        { [source.field("id")]: "1", [label]: "Open" },
      ]),
    ).toEqual({
      code: "source_value_duplicate",
      detail: "orders_pkey",
      record: 1,
    });
    expect(
      await refused(
        deleteRows(source.services(), source.scope, ["4", "5", "3"], web),
      ),
    ).toEqual({ code: "source_value_reference", detail: "ordered", record: 2 });
    expect(await held()).toBe(before);
  });

  it("names it still where the field goes by another name", async () => {
    const { table } = source.scope.engine;
    const scope = {
      ...source.scope,
      engine: {
        ...source.scope.engine,
        table: {
          ...table,
          columns: table.columns.map((column) =>
            column.name === code ? { ...column, label: "Order code" } : column,
          ),
        },
      },
    };
    expect(
      await refused(
        updateRows(
          source.services(),
          scope,
          [
            { rowId: "1", values: { [label]: "Paid" } },
            { rowId: "2", values: { [code]: null } },
          ],
          web,
        ),
      ),
    ).toEqual({
      code: "source_value_required",
      detail: "Order code",
      record: 1,
    });
  });

  it("names none when the client's database refuses them together", async () => {
    // Asked as the change is committed: the last one written is not at fault.
    const place = source.field("place");
    expect(
      await update([
        { rowId: "1", values: { [place]: "7" } },
        { rowId: "2", values: { [place]: "7" } },
        { rowId: "3", values: { [place]: "8" } },
      ]),
    ).toEqual({
      code: "source_value_duplicate",
      detail: "placed",
      record: undefined,
    });
  });

  it("names none when the refusal is of them all", async () => {
    await source.client.query(`revoke update on orders from ${source.role}`);
    try {
      expect(
        await update([
          { rowId: "1", values: { [label]: "Paid" } },
          { rowId: "2", values: { [label]: "Paid" } },
        ]),
      ).toMatchObject({ code: "source_write_denied", record: undefined });
    } finally {
      await source.client.query(`grant update on orders to ${source.role}`);
    }
  });
});
