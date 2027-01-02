/**
 * The fields TableurDB keeps for a client's rows (ADR 0046) through a
 * row's life: added with it, verified with it, in the trash with it and
 * back from there, and never another row's.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readPage } from "../data/rows.js";
import {
  createRows,
  deleteRows,
  restoreRows,
  type RowScope,
  updateRows,
} from "../services/rows.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";
import { loadEnrichmentValues } from "./enrichment-values.js";
import { readExternalAudit, settleExternalWrites } from "./writes.js";

describe("a value kept beside a client's row", () => {
  let source: ClientSource;
  let label = "";
  let note = "";
  const web = { source: "web" } as const;

  beforeAll(async () => {
    source = await clientSource({
      name: "kept_values",
      table: "orders",
      tables: (role) => [
        "create table orders (id int primary key, label text)",
        "insert into orders values (1, 'Open'), (2, 'Bare')",
        `grant select, insert, update, delete on orders to ${role}`,
      ],
      writes: { update: true, insert: true, delete: true },
      kept: ["Note"],
    });
    label = source.field("label");
    note = source.kept[0] ?? "";
  });

  afterAll(async () => {
    await source.close();
  });

  const read = async (rowId: string) =>
    (
      await readPage(
        source.db,
        source.scope.engine,
        { rowIds: [rowId], limit: 1, timeZone: "UTC" },
        { total: false },
      )
    ).rows[0];

  const keptOf = async (rowId: string) =>
    (await loadEnrichmentValues(source.db, source.tableId, [rowId])).get(rowId);

  const fieldId = async () =>
    (
      await source.db
        .selectFrom("dataColumns")
        .select("id")
        .where("tableId", "=", source.tableId)
        .where("name", "=", note)
        .executeTakeFirstOrThrow()
    ).id;

  it("is added with its row, and the addition is verified", async () => {
    const id = source.field("id");
    await createRows(
      source.services(),
      source.scope,
      [{ values: { [id]: "7", [label]: "New", [note]: "Call back" } }],
      web,
    );
    expect(await read("7")).toMatchObject({ [note]: "Call back" });
    await settleExternalWrites(source.db, () => undefined);
    const added = await source.db
      .selectFrom("externalWriteSteps as s")
      .innerJoin("externalWrites as w", "w.id", "s.writeId")
      .select("s.step")
      .where("w.tableId", "=", source.tableId)
      .where("w.action", "=", "insert")
      .orderBy("s.at")
      .execute();
    expect(added.map(({ step }) => step)).toEqual(["applied", "confirmed"]);
  });

  it("goes to the trash with its row, and comes back with it", async () => {
    await updateRows(
      source.services(),
      source.scope,
      [{ rowId: "1", values: { [note]: "Paid twice" } }],
      web,
    );
    await deleteRows(source.services(), source.scope, ["1"], web);
    const [deleted] = await readExternalAudit(source.db, source.tableId, "1");
    expect(deleted).toMatchObject({
      action: "delete",
      oldValue: { [label]: "Open", [note]: "Paid twice" },
    });
    await restoreRows(source.services(), source.scope, ["1"], web);
    expect(await read("1")).toMatchObject({
      [label]: "Open",
      [note]: "Paid twice",
    });
  });

  it("goes with its row: a new row of the same key starts with none of it", async () => {
    const id = source.field("id");
    const add = (values: Record<string, string>) =>
      createRows(
        source.services(),
        source.scope,
        [{ values: { [id]: "8", ...values } }],
        web,
      );
    await add({ [label]: "Ada", [note]: "On leave" });
    await deleteRows(source.services(), source.scope, ["8"], web);
    expect(await keptOf("8")).toBeUndefined();
    await add({ [label]: "Grace" });
    expect(await read("8")).toMatchObject({ [label]: "Grace", [note]: null });

    // Deleted elsewhere, nothing said so here: what it held stays, until
    // a row added here takes its key.
    await updateRows(
      source.services(),
      source.scope,
      [{ rowId: "8", values: { [note]: "Of Grace" } }],
      web,
    );
    await source.client.query("delete from orders where id = 8");
    expect(await keptOf("8")).toEqual({ [await fieldId()]: "Of Grace" });
    await add({ [label]: "Edsger" });
    expect(await read("8")).toMatchObject({ [label]: "Edsger", [note]: null });
  });

  it("is recorded by who deletes its row without seeing it, for who puts the row back", async () => {
    await updateRows(
      source.services(),
      source.scope,
      [{ rowId: "1", values: { [note]: "For the owner" } }],
      web,
    );
    const { engine } = source.scope;
    const blind: RowScope = {
      ...source.scope,
      engine: {
        ...engine,
        access: {
          hidden: (_table, name) => name === note,
          readOnly: () => false,
          rowFilter: () => undefined,
        },
      },
    };
    await deleteRows(source.services(), blind, ["1"], web);
    const [seen] = await readExternalAudit(
      source.db,
      source.tableId,
      "1",
      (name) => name === note,
    );
    expect(seen).toMatchObject({ action: "delete" });
    expect(JSON.stringify(seen)).not.toContain("For the owner");
    await restoreRows(source.services(), source.scope, ["1"], web);
    expect(await read("1")).toMatchObject({ [note]: "For the owner" });
  });

  it("keeps what a delete of an older version did not record", async () => {
    await deleteRows(source.services(), source.scope, ["2"], web);
    await source.db
      .insertInto("externalEnrichmentValues")
      .values({
        tableId: source.tableId,
        rowId: "2",
        values: { [await fieldId()]: "Still there" },
        updatedAt: new Date(Date.now() - 86_400_000),
      })
      .execute();
    await restoreRows(source.services(), source.scope, ["2"], web);
    expect(await read("2")).toMatchObject({
      [label]: "Bare",
      [note]: "Still there",
    });
  });
});
