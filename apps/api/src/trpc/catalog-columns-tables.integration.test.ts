/**
 * A base's structure through the real router on a migrated database: a
 * field copied with its values, the field that names a table's rows, and
 * the order of its tables, each changed only by who may shape the base.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  errorCode,
  joinBase,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";

describe("the structure of a base", () => {
  let world: BaseWorld;
  let editor: TestBrowser;
  let stranger: TestBrowser;
  let made = 0;
  const suffix = randomBytes(6).toString("hex");

  /** A table of the base, with three rows. */
  async function table(baseId = world.baseId) {
    made += 1;
    const { id } = await world.owner.call().catalog.createTable({
      baseId,
      name: `Orders ${String(made)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "amount", label: "Amount", fieldType: "number" },
        { name: "code", label: "Code", fieldType: "text" },
        { name: "paid", label: "Paid", fieldType: "boolean" },
        { name: "made", label: "Made", fieldType: "created_time" },
      ],
    });
    await world.owner.call().rows.insertMany({
      tableId: id,
      rows: [
        { title: "First", amount: 10, code: "A-1", paid: true },
        { title: "Second", amount: 25.5, code: "A-2", paid: false },
        { title: "Third", code: "A-3" },
      ],
    });
    return id;
  }

  /** A table's fields as the catalog shows them, in their order. */
  async function fields(tableId: string) {
    const bases = await world.owner.call().catalog.list();
    const found = bases
      .flatMap((base) => base.tables)
      .find((item) => item.id === tableId);
    if (!found) throw new Error("no such table");
    return [...found.columns].sort((a, b) => a.position - b.position);
  }

  /** The tables of a base, in the order the catalog lists them. */
  async function tablesOf(baseId: string) {
    const base = (await world.owner.call().catalog.list()).find(
      (item) => item.id === baseId,
    );
    return (base?.tables ?? []).map((item) => item.id);
  }

  beforeAll(async () => {
    world = await baseWorld("catalog_structure", "Sales");
    const browsers = plainBrowsers(() => world.db);
    editor = browsers();
    const editorId = await signUpProved(editor, world.db, {
      email: `editor-${suffix}@example.org`,
      displayName: "Eddie Editor",
      password: PASSWORD,
    });
    await joinBase(world.db, {
      baseId: world.baseId,
      userId: editorId,
      role: "editor",
    });
    stranger = browsers();
    await signUpProved(stranger, world.db, {
      email: `stranger-${suffix}@example.org`,
      displayName: "Sam Stranger",
      password: PASSWORD,
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  describe("a table made", () => {
    const made = (fieldType: "json" | "date") =>
      world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: `Made ${fieldType}`,
        columns: [
          { name: "flag", label: "Flag", fieldType: "boolean" },
          { name: "held", label: "Held", fieldType },
        ],
      });

    it("holds a field that can name its rows", async () => {
      expect(await errorCode(made("json"))).toBe("primary_field_needed");
      const { id } = await made("date");
      expect(
        (await fields(id))
          .filter((field) => field.isPrimary)
          .map((field) => field.name),
      ).toEqual(["held"]);
    });
  });

  describe("a field copied", () => {
    it("lands beside its original, under a free name, with every row's value", async () => {
      const tableId = await table();
      const copy = await world.owner
        .call()
        .catalog.duplicateColumn({ tableId, name: "amount" });
      expect(copy.skipped).toBe(0);
      const labels = async () =>
        (await fields(tableId)).map((field) => field.label);
      expect(await labels()).toEqual([
        "Title",
        "Amount",
        "Amount (copy)",
        "Code",
        "Paid",
        "Made",
      ]);
      expect(
        (await fields(tableId)).find((field) => field.name === copy.name),
      ).toMatchObject({ fieldType: "number", isPrimary: false });
      const again = await world.owner
        .call()
        .catalog.duplicateColumn({ tableId, name: "amount" });
      expect((await labels()).slice(1, 4)).toEqual([
        "Amount",
        "Amount (copy 2)",
        "Amount (copy)",
      ]);
      const { rows } = await world.owner
        .call()
        .rows.read({ tableId, limit: 10 });
      for (const row of rows) {
        expect(row[copy.name]).toEqual(row.amount);
        expect(row[again.name]).toEqual(row.amount);
      }
      expect(rows.map((row) => row[copy.name])).toEqual(["10", "25.5", null]);
    });

    it("is hidden in the views that hide its original, and on their links", async () => {
      const tableId = await table();
      const call = () => world.owner.call();
      const view = async (name: string, hiddenFields: string[]) =>
        (
          await call().catalog.createView({
            tableId,
            name,
            viewType: "grid",
            config: { hiddenFields },
          })
        ).id;
      const narrow = await view("Narrow", ["amount", "code"]);
      const open = await view("Open", ["code"]);
      const { token } = await call().catalog.createShare({ viewId: narrow });
      const copy = await call().catalog.duplicateColumn({
        tableId,
        name: "amount",
      });
      const { views } = await call().catalog.views({ tableId });
      const hiddenIn = (id: string) =>
        views.find((item) => item.id === id)?.config.hiddenFields;
      expect(hiddenIn(narrow)).toEqual(["amount", "code", copy.name]);
      expect(hiddenIn(open)).toEqual(["code"]);
      const shown = await plainBrowsers(() => world.db)()
        .call()
        .share.rows({ token });
      expect(shown.rows).toHaveLength(3);
      // By name: an amount may be read by chance in the instant a row was made.
      for (const row of shown.rows) {
        expect(Object.keys(row).sort()).toEqual([
          "id",
          "made",
          "paid",
          "tableurdb_seq",
          "title",
        ]);
      }
    });

    it("is refused for a field that does not hold values of its own, or is not there", async () => {
      const tableId = await table();
      for (const name of ["made", "nothing"]) {
        expect(
          await errorCode(
            world.owner.call().catalog.duplicateColumn({ tableId, name }),
          ),
        ).toBe("invalid_column");
      }
    });

    it("is refused to who may not shape the table", async () => {
      const tableId = await table();
      const before = (await fields(tableId)).length;
      for (const who of [world.viewer, editor, stranger]) {
        expect(
          await errorCode(
            who.call().catalog.duplicateColumn({ tableId, name: "amount" }),
          ),
        ).toBe("access_denied");
      }
      expect(await fields(tableId)).toHaveLength(before);
    });
  });

  describe("the field that names a table's rows", () => {
    it("is one field at a time, the one last chosen", async () => {
      const tableId = await table();
      const primary = async () =>
        (await fields(tableId))
          .filter((field) => field.isPrimary)
          .map((field) => field.name);
      expect(await primary()).toEqual(["title"]);
      expect(
        await world.owner
          .call()
          .catalog.setPrimaryColumn({ tableId, name: "code" }),
      ).toEqual({ ok: true });
      expect(await primary()).toEqual(["code"]);
    });

    it("is refused to a field that cannot name a row, or that is not there", async () => {
      const tableId = await table();
      expect(
        await errorCode(
          world.owner
            .call()
            .catalog.setPrimaryColumn({ tableId, name: "paid" }),
        ),
      ).toBe("invalid_column");
      expect(
        await errorCode(
          world.owner
            .call()
            .catalog.setPrimaryColumn({ tableId, name: "nothing" }),
        ),
      ).toBe("unknown_column");
    });

    it("is not changed by who may not shape the table", async () => {
      const tableId = await table();
      for (const who of [world.viewer, editor, stranger]) {
        expect(
          await errorCode(
            who.call().catalog.setPrimaryColumn({ tableId, name: "code" }),
          ),
        ).toBe("access_denied");
      }
      expect(
        (await fields(tableId)).find((field) => field.isPrimary)?.name,
      ).toBe("title");
    });
  });

  describe("the order of a base's tables", () => {
    let baseId = "";
    let ids: string[] = [];

    beforeAll(async () => {
      baseId = (await world.owner.call().catalog.createBase({ name: "Order" }))
        .id;
      ids = [await table(baseId), await table(baseId), await table(baseId)];
    });

    it("is the order given", async () => {
      const [first, second, third] = ids as [string, string, string];
      expect(await tablesOf(baseId)).toEqual([first, second, third]);
      expect(
        await world.owner
          .call()
          .catalog.reorderTables({ baseId, order: [third, first, second] }),
      ).toEqual({ ok: true });
      expect(await tablesOf(baseId)).toEqual([third, first, second]);
    });

    it("names every table of the base, and no other", async () => {
      const before = await tablesOf(baseId);
      const elsewhere = await table();
      const [first, second] = before as [string, string];
      for (const order of [
        before.slice(1),
        [...before.slice(1), elsewhere],
        [first, first, second],
      ]) {
        expect(
          await errorCode(
            world.owner.call().catalog.reorderTables({ baseId, order }),
          ),
        ).toBe("invalid_order");
      }
      expect(await tablesOf(baseId)).toEqual(before);
    });

    it("is not changed by who may not shape the base", async () => {
      await joinBase(world.db, {
        baseId,
        userId: world.viewerId,
        role: "viewer",
      });
      const before = await tablesOf(baseId);
      for (const who of [world.viewer, stranger]) {
        expect(
          await errorCode(
            who
              .call()
              .catalog.reorderTables({ baseId, order: [...before].reverse() }),
          ),
        ).toBe("access_denied");
      }
      expect(await tablesOf(baseId)).toEqual(before);
    });
  });
});
