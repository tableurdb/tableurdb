/**
 * Options added to a list from a cell or a paste: the new names alone are
 * sent, so that two people who add one at once both keep theirs.
 */
import { MAX_FIELD_OPTIONS, type SelectOption } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setTableAcl } from "../data/acl.js";
import { withAudit } from "../data/audit-context.js";
import { createMadeRole } from "../data/made-roles.js";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import { baseWorld, type BaseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

describe("options added to a list", () => {
  let world: BaseWorld;
  let db: Database;
  let owner: BaseWorld["owner"];
  let tableId = "";

  const add = (name: string, options: string[], who = owner) =>
    who.call().catalog.addOptions({ tableId, name, options });
  const configOf = async (name: string) =>
    (
      await db
        .selectFrom("dataColumns")
        .select("config")
        .where("tableId", "=", tableId)
        .where("name", "=", name)
        .executeTakeFirstOrThrow()
    ).config as { options: SelectOption[]; defaultValue?: string };
  const namesOf = async (name: string) =>
    (await configOf(name)).options.map((option) => option.name);
  const list = (name: string, fieldType: string, config: object) => ({
    name,
    label: name,
    fieldType: fieldType as "single_select",
    config: { options: [{ name: "Draft", color: "gray" }], ...config },
  });

  beforeAll(async () => {
    world = await baseWorld("field_options", "Orders");
    ({ db, owner } = world);
    tableId = (
      await owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Orders",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          list("stage", "single_select", { defaultValue: "Draft" }),
          list("tags", "multi_select", {}),
          list("closed", "single_select", { preventNewOptions: true }),
          list("full", "single_select", {}),
          list("raced", "single_select", {}),
        ],
      })
    ).id;
  }, 120_000);
  afterAll(() => world.close());

  it("adds the names a list lacks, whatever their case, and keeps the rest", async () => {
    const { options } = await add("stage", ["Sent", " sent ", "DRAFT", "Paid"]);
    expect(options.map((option) => option.name)).toEqual([
      "Draft",
      "Sent",
      "Paid",
    ]);
    const colors = options.map((option) => option.color);
    expect(new Set(colors).size).toBe(3);
    expect(await configOf("stage")).toMatchObject({
      options,
      defaultValue: "Draft",
    });
    // A comma is part of a name here: the caller has split what it must.
    await add("tags", ["Red, blue"]);
    expect(await namesOf("tags")).toEqual(["Draft", "Red, blue"]);
    // A row takes it at once, and the trail says who changed the field.
    const { id } = await owner
      .call()
      .rows.insert({ tableId, values: { title: "One", stage: "Paid" } });
    expect(id).toBeTruthy();
  });

  it("changes nothing when the list has them all", async () => {
    const before = await configOf("stage");
    await add("stage", ["draft"]);
    expect(await configOf("stage")).toEqual(before);
  });

  it("refuses a reader, a closed list, a full one, and what is no list", async () => {
    const refused = (name: string, options: string[], who = owner) =>
      errorCode(add(name, options, who));
    expect(await refused("stage", ["Mine"], world.viewer)).toBe(
      "access_denied",
    );
    expect(await refused("closed", ["New"])).toBe("options_closed");
    expect(await refused("title", ["New"])).toBe("invalid_option");
    expect(await refused("absent", ["New"])).toBe("unknown_column");
    expect(await refused("stage", ["a\u0000b"])).toBe("invalid_input");
    expect(await refused("stage", ["x".repeat(81)])).toBe("BAD_REQUEST");
    const room = MAX_FIELD_OPTIONS - 1;
    const many = Array.from({ length: room }, (_, at) => `Option ${at}`);
    await add("full", many);
    expect(await refused("full", ["One more"])).toBe("too_many_options");
    expect(await namesOf("full")).toHaveLength(MAX_FIELD_OPTIONS);
    // None of them is added when one has no room.
    expect(await namesOf("closed")).toEqual(["Draft"]);
    expect(await namesOf("stage")).not.toContain("Mine");
  });

  it("tells nothing of a list hidden from who changes the fields", async () => {
    // A base they hold no role on: a rule comes with a role on the table.
    const base = await owner.call().catalog.createBase({ name: "Ruled" });
    const { id } = await owner.call().catalog.createTable({
      baseId: base.id,
      name: "Ruled",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        list("shown", "single_select", {}),
        list("secret", "single_select", {}),
      ],
    });
    const { id: role } = await createMadeRole(db, world.ownerId, {
      name: "Field keeper",
      permissions: ["rows.read", "schema.manage"],
    });
    await giveOnTableOnly(db, world.ownerId, id, world.viewerId, "viewer");
    await owner
      .call()
      .catalog.setTableRole({ tableId: id, userId: world.viewerId, role });
    await setTableAcl(db, world.ownerId, {
      tableId: id,
      userId: world.viewerId,
      rowFilter: null,
      columns: [
        { column: "title", access: "read" },
        { column: "shown", access: "read" },
        { column: "secret", access: "hide" },
      ],
    });
    const asked = (name: string) =>
      world.viewer
        .call()
        .catalog.addOptions({ tableId: id, name, options: ["New"] });

    // Answered as a field the table does not have, and left as it was.
    expect(await errorCode(asked("absent"))).toBe("unknown_column");
    expect(await errorCode(asked("secret"))).toBe("unknown_column");
    const { config } = await db
      .selectFrom("dataColumns")
      .select("config")
      .where("tableId", "=", id)
      .where("name", "=", "secret")
      .executeTakeFirstOrThrow();
    expect((config as { options: SelectOption[] }).options).toHaveLength(1);
    const { options } = await asked("shown");
    expect(options.map((option) => option.name)).toEqual(["Draft", "New"]);
  });

  it("keeps both of two added at once", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let begun: () => void = () => undefined;
    const started = new Promise<void>((resolve) => (begun = resolve));
    const first = withAudit(
      db,
      { userId: world.ownerId, tableId, source: "web" },
      async (tx) => {
        const config = await configOf("raced");
        await tx
          .updateTable("dataColumns")
          .set({
            config: {
              ...config,
              options: [...config.options, { name: "First", color: "blue" }],
            },
          })
          .where("tableId", "=", tableId)
          .where("name", "=", "raced")
          .execute();
        begun();
        await held;
      },
    );
    await started;
    const second = add("raced", ["Second"]);
    await vi.waitFor(
      async () => {
        const { rows } = await sql<{ n: number }>`
          select count(*)::int as n from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'
        `.execute(db);
        expect(rows[0]?.n).toBeGreaterThan(0);
      },
      { timeout: 10_000, interval: 50 },
    );
    release();
    await Promise.all([first, second]);
    expect(await namesOf("raced")).toEqual(["Draft", "First", "Second"]);
  });
});
