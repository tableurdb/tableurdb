/**
 * The fields of a client's table: what TableurDB says of them (a name, a
 * description, a list's options) changes in its own catalog, and the
 * client's table is never altered.
 */
import { AppError } from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertAutomation } from "../automations.js";
import { addColumn, updateColumn } from "../data/schema-ops.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";

describe("a field of a client's table", () => {
  let source: ClientSource;

  beforeAll(async () => {
    source = await clientSource({
      name: "fields",
      table: "orders",
      tables: (role) => [
        "create table orders (id int primary key, label text, state text default 'open' check (state in ('open', 'paid')))",
        "insert into orders values (1, 'First', 'open')",
        `grant select, update on orders to ${role}`,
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
});
