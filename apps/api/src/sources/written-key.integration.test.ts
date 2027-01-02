/**
 * A client's row goes by its key, and so does all that is kept for it: a write
 * gives a row its key once, when it is added, and never another one after.
 */
import { AppError, type CellValue } from "@tableurdb/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { loadEngine } from "../data/engine.js";
import { importIntoTable } from "../data/import-commit.js";
import { rowsSource } from "../data/import-request.js";
import { readPage } from "../data/rows.js";
import { createRows, updateRows } from "../services/rows.js";
import { publicColumns } from "../trpc/catalog-shared.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";

describe("the key of a client's row", () => {
  let source: ClientSource;
  let code = "";
  let label = "";
  let note = "";

  beforeAll(async () => {
    source = await clientSource({
      name: "written_key",
      table: "orders",
      tables: (role) => [
        "create table orders (code text primary key, label text, slug text)",
        // A rule of the client's own gives the row another key as it changes.
        `create function keyed() returns trigger language plpgsql as $$
           begin new.code := coalesce(new.slug, new.code); return new; end $$`,
        "create trigger keyed before update on orders for each row execute function keyed()",
        `grant select, insert, update on orders to ${role}`,
      ],
      writes: { update: true, insert: true, delete: false },
      kept: ["Note"],
    });
    code = source.field("code");
    label = source.field("label");
    note = source.kept[0] ?? "";
  });

  afterAll(async () => {
    await source.close();
  });

  beforeEach(async () => {
    await source.client.query(
      "truncate orders; insert into orders values ('A', 'Open'), ('B', 'Open')",
    );
  });

  const update = (rowId: string, values: Record<string, CellValue>) =>
    updateRows(source.services(), source.scope, [{ rowId, values }], {
      source: "web",
    }).catch((error: unknown) =>
      error instanceof AppError
        ? { refused: error.code, detail: error.detail }
        : String(error),
    );
  const rows = async () =>
    (await source.client.query("select * from orders order by code")).rows;
  const notes = async () =>
    (
      await readPage(
        source.db,
        source.scope.engine,
        { limit: 10, timeZone: "UTC" },
        { total: false },
      )
    ).rows.map((row) => [row.id, row[note]]);

  it("is given when the row is added, and not changed after", async () => {
    const added = await createRows(
      source.services(),
      source.scope,
      [{ values: { [code]: "C", [note]: "Call back" } }],
      { source: "web" },
    );
    expect(added).toEqual(["C"]);
    expect(await update("C", { [code]: "Z", [label]: "Paid" })).toEqual({
      refused: "column_is_read_only",
      detail: "code",
    });
    expect((await rows()).map((row: { code: string }) => row.code)).toEqual([
      "A",
      "B",
      "C",
    ]);
    expect(await notes()).toContainEqual(["C", "Call back"]);
  });

  it("is shown as one to read, that a new row takes", async () => {
    const { engine, rows } = await loadEngine(
      source.db,
      source.tableId,
      () => true,
    );
    const shown = (name: string) =>
      publicColumns(engine, rows).find((column) => column.name === name);
    expect(shown(code)).toMatchObject({ access: "read", insertable: true });
    expect(shown(label)).toMatchObject({ access: "write", insertable: true });
  });

  it("is no change when it is the one the row has", async () => {
    expect(await update("A", { [code]: "A", [label]: "Paid" })).toEqual(["A"]);
    expect(await update("B", { [code]: "B" })).toEqual(["B"]);
    expect(await rows()).toMatchObject([
      { code: "A", label: "Paid" },
      { code: "B", label: "Open" },
    ]);
  });

  it("finds the rows that an import by key changes", async () => {
    const report = await importIntoTable(source.db, {
      userId: source.actor,
      table: source.scope.table,
      source: rowsSource(
        ["code", "label", "Note"],
        [
          ["A ", "Paid", "Seen"],
          ["D", "New", ""],
        ],
      ),
      mapping: [
        { source: 0, column: code },
        { source: 1, column: label },
        { source: 2, column: note },
      ],
      upsertSource: 0,
      addOptions: false,
      canManage: true,
      eventKey: "import:written-key",
      bindings: await loadBindings(source.db, source.actor),
    });
    expect(report).toMatchObject({ inserted: 1, updated: 1, errors: [] });
    expect(await notes()).toContainEqual(["A", "Seen"]);
  });

  it("undoes a write after which the client's database gives the row another", async () => {
    expect(
      await update("A", { [source.field("slug")]: "Z", [note]: "Kept" }),
    ).toEqual({ refused: "source_key_changed", detail: undefined });
    // Of several, the refusal says which one.
    await expect(
      updateRows(
        source.services(),
        source.scope,
        [
          { rowId: "A", values: { [label]: "Paid" } },
          { rowId: "B", values: { [source.field("slug")]: "Z" } },
        ],
        { source: "web" },
      ),
    ).rejects.toMatchObject({ code: "source_key_changed", record: 1 });
    expect(await rows()).toMatchObject([
      { code: "A", label: "Open", slug: null },
      { code: "B" },
    ]);
  });
});
