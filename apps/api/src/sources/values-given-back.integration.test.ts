/**
 * On a client's table too, a value already there when its field was given a
 * limit comes back as it was: from the trash, from its row's history, in the
 * copy of its field, whether the client's table holds it or TableurDB does.
 * What someone writes anew is held to every limit.
 */
import type { CellValue } from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { duplicateColumn } from "../data/data-ops.js";
import { readPage } from "../data/rows.js";
import { addColumn, updateColumn } from "../data/schema-ops.js";
import { revertRow } from "../services/revert-row.js";
import {
  deleteRows,
  findLiveTable,
  loadRowScope,
  restoreRows,
  type RowScope,
  updateRows,
} from "../services/rows.js";
import { errorCode } from "../trpc/caller.test-helpers.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";

const WEB = { source: "web" } as const;

describe("a value of a client's row, past a limit set since", () => {
  let source: ClientSource;
  /** Each field: what a row held, and what its field takes still. */
  let held: Record<string, CellValue> = {};
  let taken: Record<string, CellValue> = {};

  const table = async () => {
    const found = await findLiveTable(source.db, source.tableId);
    if (!found) throw new Error("no table");
    return found;
  };
  const scope = async (): Promise<RowScope> =>
    loadRowScope(
      source.db,
      { userId: source.actor, bindings: source.scope.bindings },
      await table(),
    );
  const read = async (names: readonly string[]) => {
    const { rows } = await readPage(
      source.db,
      (await scope()).engine,
      { rowIds: ["1"], limit: 1, timeZone: "UTC" },
      { total: false },
    );
    return Object.fromEntries(names.map((name) => [name, rows[0]?.[name]]));
  };
  const write = async (values: Record<string, CellValue>) =>
    updateRows(source.services(), await scope(), [{ rowId: "1", values }], WEB);

  beforeAll(async () => {
    source = await clientSource({
      name: "given_back",
      table: "orders",
      tables: (role) => [
        "create table orders (id int primary key, qty numeric, code varchar(20), day date)",
        "insert into orders values (1, 500, 'eleven char', '1999-01-01')",
        `grant select, insert, update, delete on orders to ${role}`,
      ],
      writes: { update: true, insert: true, delete: true },
      kept: ["Note"],
    });
    const { db, actor, tableId } = source;
    const state = await addColumn(db, actor, tableId, {
      label: "State",
      fieldType: "single_select",
      config: {
        options: [
          { name: "Open", color: "gray" },
          { name: "Waiting", color: "red" },
        ],
      },
    });
    const stars = await addColumn(db, actor, tableId, {
      label: "Stars",
      fieldType: "rating",
    });
    const [qty, code, day] = ["qty", "code", "day"].map(source.field) as [
      string,
      string,
      string,
    ];
    const note = source.kept[0] ?? "";
    held = {
      [qty]: "500",
      [code]: "eleven char",
      [day]: "1999-01-01",
      [note]: "free",
      [state.name]: "Waiting",
      [stars.name]: 5,
    };
    taken = {
      [qty]: "7",
      [code]: "four",
      [day]: "2024-05-06",
      [note]: "12",
      [state.name]: "Open",
      [stars.name]: 2,
    };
    await write({ [note]: "free", [state.name]: "Waiting", [stars.name]: 5 });
    const limits: Record<string, Record<string, unknown>> = {
      [qty]: { max: "100" },
      [code]: { maxLength: 4 },
      [day]: { min: "2020-01-01" },
      [note]: { mask: "##" },
      [state.name]: { options: [{ name: "Open", color: "gray" }] },
      [stars.name]: { ratingMax: 3 },
    };
    for (const [name, config] of Object.entries(limits)) {
      await updateColumn(db, actor, await table(), { name, config });
    }
  });

  afterAll(async () => {
    await source.close();
  });

  it("is refused when typed anew", async () => {
    for (const [name, value] of Object.entries(held)) {
      expect(await errorCode(write({ [name]: value })), name).toMatch(
        /^(invalid_cell|value_(out_of_range|too_long|mismatch))$/,
      );
    }
  });

  it("comes back from the trash with its row", async () => {
    await deleteRows(source.services(), await scope(), ["1"], WEB);
    await restoreRows(source.services(), await scope(), ["1"], WEB);
    expect(await read(Object.keys(held))).toEqual(held);
  });

  it("comes back from its row's history", async () => {
    await write(taken);
    expect(await read(Object.keys(held))).toEqual(taken);
    const { id } = await source.db
      .selectFrom("externalWrites")
      .select("id")
      .where("tableId", "=", source.tableId)
      .where("action", "=", "update")
      .orderBy("requestedAt", "desc")
      .executeTakeFirstOrThrow();
    await revertRow(source.services(), await scope(), {
      recordId: "1",
      eventId: id,
      seen: taken,
    });
    expect(await read(Object.keys(held))).toEqual(held);
  });

  it("is in the copy of its field", async () => {
    const { db, actor } = source;
    for (const name of Object.keys(held)) {
      const copy = await duplicateColumn(db, actor, await table(), name);
      expect(await read([copy.name])).toEqual({ [copy.name]: held[name] });
    }
  });
});
