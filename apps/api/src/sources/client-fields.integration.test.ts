/**
 * The fields of a client's table: what TableurDB says of them (a name, a
 * description, a list's options) changes in its own catalog, and the
 * client's table is never altered.
 */
import { AppError } from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertAutomation } from "../automations.js";
import { lockColumnPositions } from "../data/column-lock.js";
import { openStep, settledOrWaiting } from "../data/races.test-helpers.js";
import { addColumn, updateColumn } from "../data/schema-ops.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";
import { exposeTables, refreshExposedTable } from "./expose.js";
import { updateSource } from "./sources.js";

describe("a field of a client's table", () => {
  let source: ClientSource;

  beforeAll(async () => {
    source = await clientSource({
      name: "fields",
      table: "orders",
      tables: (role) => [
        "create table orders (id int primary key, label text, state text default 'open' check (state in ('open', 'paid')))",
        "insert into orders values (1, 'First', 'open')",
        "create table lines (id int primary key, order_id int references orders)",
        `grant select, update on orders, lines to ${role}`,
        `create schema side authorization ${role}`,
      ],
      writes: { update: true, insert: false, delete: false },
    });
  });

  afterAll(async () => {
    await source.close();
  });

  const table = () =>
    source.db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", source.tableId)
      .executeTakeFirstOrThrow();
  const change = async (
    name: string,
    input: Omit<Parameters<typeof updateColumn>[3], "name">,
  ) =>
    updateColumn(source.db, source.actor, await table(), {
      name,
      ...input,
    }).then(
      () => "changed",
      (error: unknown) =>
        error instanceof AppError ? error.code : String(error),
    );
  const said = (name: string) =>
    source.db
      .selectFrom("dataColumns")
      .select(["label", "description", "requireReason", "config"])
      .where("tableId", "=", source.tableId)
      .where("name", "=", name)
      .executeTakeFirstOrThrow();
  const theirs = async () =>
    (
      await source.client.query(
        "select column_name, data_type, column_default from information_schema.columns where table_name = 'orders' order by ordinal_position",
      )
    ).rows as unknown[];

  it("takes a new name, a description and a reason to give, and stays the client's", async () => {
    const before = await theirs();
    const label = source.field("label");
    expect(
      await change(label, {
        label: "Customer order",
        description: "As the shop wrote it",
        requireReason: true,
      }),
    ).toBe("changed");
    expect(await said(label)).toMatchObject({
      label: "Customer order",
      description: "As the shop wrote it",
      requireReason: true,
    });
    const state = source.field("state");
    expect(await change(state, { label: "Step" })).toBe("changed");
    expect(await theirs()).toEqual(before);
    // Its type and its uniqueness are the client's to change.
    expect(await change(label, { fieldType: "number" })).toBe(
      "external_table_schema",
    );
    expect(await change(label, { unique: true })).toBe("external_table_schema");
  });

  it("changes the options of a list, and leaves under its name one the rows hold", async () => {
    const open = { name: "Open", color: "gray" };
    const { name } = await addColumn(source.db, source.actor, source.tableId, {
      label: "Follow-up",
      fieldType: "single_select",
      config: { options: [open] },
    });
    const options = [open, { name: "Done", color: "green" }];
    expect(await change(name, { config: { options } })).toBe("changed");
    expect((await said(name)).config).toMatchObject({ options });
    expect(
      await change(name, {
        config: { options: [{ name: "To do", color: "gray" }, options[1]] },
        optionRenames: [{ from: "Open", to: "To do" }],
      }),
    ).toBe("external_option_kept");
    expect((await said(name)).config).toMatchObject({ options });
  });

  it("starts no automation by the options it goes between, which nothing keeps", async () => {
    const { name } = await addColumn(source.db, source.actor, source.tableId, {
      label: "Stage",
      fieldType: "single_select",
      config: { options: [{ name: "Open", color: "gray" }] },
    });
    const starting = async (
      trigger: Parameters<typeof assertAutomation>[2]["trigger"],
    ) =>
      assertAutomation(
        source.db,
        await table(),
        { trigger, actions: [] },
        source.actor,
      ).then(
        () => "taken",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    expect(await starting({ type: "value_changed", column: name })).toBe(
      "invalid_automation",
    );
    // A change of the field, whatever it held, is told there as anywhere.
    expect(await starting({ type: "row_updated", columns: [name] })).toBe(
      "taken",
    );
  });

  it("gives a name to one of two fields added beside its columns at once", async () => {
    const add = (name: string, label: string) =>
      addColumn(source.db, source.actor, source.tableId, {
        name,
        label,
        fieldType: "text",
      }).then(
        () => "added",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    const both = async (names: readonly [string, string], label: string) =>
      (await Promise.all(names.map((name) => add(name, label)))).sort();
    const answers = ["added", "column_already_exists"];
    // Kept in TableurDB's database, then in a schema of the client's.
    expect(await both(["asked_a", "asked_b"], "Asked twice")).toEqual(answers);
    await updateSource(source.deps, source.actor, {
      id: source.sourceId,
      sideSchema: "side",
    });
    expect(await both(["again_a", "again_b"], "Asked again")).toEqual(answers);
    expect(await both(["same", "same"], "The same")).toEqual(answers);
  });

  it("names what its database adds apart from a field renamed at that moment", async () => {
    const { name } = await addColumn(source.db, source.actor, source.tableId, {
      label: "Kept",
      fieldType: "text",
    });
    /** `work` asked while the field takes `label`, in a change not over. */
    const whileNamed = async (label: string, work: () => Promise<unknown>) => {
      const naming = await openStep(
        source.db,
        { userId: source.actor, tableId: source.tableId },
        async (tx) => {
          await lockColumnPositions(tx, source.tableId);
          await tx
            .updateTable("dataColumns")
            .set({ label })
            .where("tableId", "=", source.tableId)
            .where("name", "=", name)
            .execute();
        },
      );
      const asked = work();
      await settledOrWaiting(source.db, asked);
      naming.release();
      await naming.done;
      await asked;
      const labels = (
        await source.db
          .selectFrom("dataColumns")
          .select("label")
          .where("tableId", "=", source.tableId)
          .where("deletedAt", "is", null)
          .execute()
      ).map((field) => field.label);
      expect(new Set(labels).size).toBe(labels.length);
      return labels;
    };
    await source.client.query("alter table orders add column region text");
    expect(
      await whileNamed("region", () =>
        refreshExposedTable(source.deps, source.actor, source.tableId),
      ),
    ).toContain("region 2");
    // The list of the rows that point here is a field of this table.
    expect(
      await whileNamed("lines", () =>
        exposeTables(source.deps, source.actor, {
          sourceId: source.sourceId,
          baseId: source.baseId,
          tables: [{ schema: "public", name: "lines" }],
        }),
      ),
    ).toContain("lines (order_id)");
  });
});
