/**
 * The fields of a copied base or table, against a real database: each one
 * that reads others comes back as it was, with what it says, what it keeps
 * and its place, what no longer reads refuses no copy, and a field of each
 * kind keeps its settings whichever way its table was copied.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BaseSnapshot,
  baseSnapshotSchema,
  CREATABLE_TYPES,
  describeColumns,
  type FilterGroup,
  type FormulaExpr,
  madeNames,
  REMOVED_FIELD,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DiskStore } from "../files/index.js";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { importBaseSnapshot } from "./base-snapshot.js";
import { insertComputed } from "./computed.js";
import { duplicateTable } from "./data-ops.js";
import { columnConfig, loadEngine, sortColumns } from "./engine.js";
import { createFolder, moveTableToFolder } from "./folders.js";
import { addRelation, setLinks } from "./relations.js";
import { makeRestorePoint, restoreFromPoint } from "./restore-points.js";
import { createRowTemplate, rowTemplatesToCopy } from "./row-templates.js";
import { insertRows, readPage } from "./rows.js";
import {
  addColumn,
  insertBase,
  insertTable,
  updateColumn,
} from "./schema-ops.js";
import { snapshotOf } from "./snapshot.test-helpers.js";
import { trashColumn, trashTable } from "./trash.js";
import { emptyStore } from "../files/store.test-helpers.js";
import { createView } from "./views.js";

const on = (
  column: string,
  op: "is" | "gt" | "is_not_empty",
  value?: string | number,
): FilterGroup => ({
  conjunction: "and",
  conditions: [{ column, op, ...(value === undefined ? {} : { value }) }],
});
const col = (name: string): FormulaExpr => ({ op: "col", name });
const times = (name: string, value: number): FormulaExpr => ({
  op: "mul",
  left: col(name),
  right: { op: "num", value },
});

describe("the fields of a copy", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let files: DiskStore;
  let owner = "";

  beforeAll(async () => {
    const created = await createTestDatabase("field-copies");
    db = created.db;
    close = created.close;
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-")));
    owner = (
      await db
        .insertInto("users")
        .values({
          email: `fields-${randomBytes(6).toString("hex")}@example.com`,
          displayName: "Owner",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  }, 120_000);
  afterAll(async () => {
    await close?.();
  });

  const tableRow = (id: string) =>
    db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  async function tableNamed(baseId: string, name: string) {
    const found = await db
      .selectFrom("dataTables")
      .select("id")
      .where("baseId", "=", baseId)
      .where("name", "=", name)
      .executeTakeFirstOrThrow();
    return found.id;
  }

  const addFormula = (tableId: string, name: string, formula: FormulaExpr) =>
    addColumn(db, owner, tableId, {
      name,
      label: name,
      fieldType: "formula",
      formula,
    });
  const addComputed = (
    tableId: string,
    input: Omit<Parameters<typeof insertComputed>[2], "tableId">,
  ) => insertComputed(db, owner, { tableId, ...input }, () => true);
  async function addView(tableId: string, name: string, filter: FilterGroup) {
    const { engine } = await loadEngine(db, tableId, () => true);
    return createView(db, engine, owner, {
      tableId,
      name,
      viewType: "grid",
      config: { filter },
      ownerId: null,
    });
  }
  /** A view set straight in the catalog, as its own screen sets it. */
  const setView = (
    tableId: string,
    id: string,
    set: {
      locked?: boolean;
      deletedAt?: Date;
      config?: { filter: FilterGroup };
    },
  ) =>
    withAudit(db, { userId: owner, tableId }, (tx) =>
      tx.updateTable("views").set(set).where("id", "=", id).execute(),
    );
  async function change(
    tableId: string,
    input: Parameters<typeof updateColumn>[3],
  ) {
    await updateColumn(db, owner, await tableRow(tableId), input);
  }

  /** Two tables linked both ways: Teams, made first, reads Tasks. */
  async function twoTables() {
    const { id: baseId } = await insertBase(db, owner, { name: "Work" });
    const make = async (name: string) =>
      (
        await insertTable(db, owner, {
          baseId,
          name,
          columns: [
            { name: "title", label: "Title", fieldType: "text" },
            { name: "qty", label: "Qty", fieldType: "number" },
          ],
        })
      ).id;
    const teams = await make("Teams");
    const tasks = await make("Tasks");
    await addRelation(db, owner, {
      tableId: tasks,
      name: "team",
      label: "Team",
      kind: "one_to_many",
      targetTableId: teams,
      twoWay: true,
      inverseLabel: "Tasks",
      inverseName: "tasks",
    });
    return { baseId, teams, tasks };
  }

  /**
   * A table's fields in their order, as they are set, and as they read: the
   * kind of each, or its error. A view is said by its name.
   */
  async function fieldsOf(tableId: string) {
    const { engine, rows } = await loadEngine(db, tableId, () => true);
    const read = new Map(
      describeColumns(engine).map((field) => [
        field.name,
        field.error ?? field.kind,
      ]),
    );
    const names = new Map(
      (await db.selectFrom("views").select(["id", "name"]).execute()).map(
        (view) => [view.id, view.name],
      ),
    );
    return sortColumns(
      rows.columns.filter((column) => column.tableId === tableId),
    ).map((column) => {
      const { inverseOf, selectFrom, ...config } = columnConfig(column);
      return {
        name: column.name,
        label: column.label,
        type: column.fieldType,
        description: column.description,
        primary: column.isPrimary,
        required: column.required,
        unique: column.isUnique,
        reason: column.requireReason,
        config,
        inverse: inverseOf !== undefined,
        offers:
          selectFrom && "view" in selectFrom
            ? names.get(selectFrom.view)
            : selectFrom,
        reads: read.get(column.name),
      };
    });
  }

  /** Every cell of a table, its links by their labels. */
  async function cellsOf(tableId: string) {
    const { engine } = await loadEngine(db, tableId, () => true);
    const names = engine.table.columns
      .filter((column) => column.name !== "id")
      .map((column) => column.name);
    const { rows } = await readPage(
      db,
      engine,
      { limit: 100, sort: [{ column: "title", direction: "asc" }] },
      { total: false },
    );
    return rows.map((row) =>
      Object.fromEntries(
        names.map((name) => {
          const cell = row[name];
          return [
            name,
            Array.isArray(cell)
              ? cell.map((item: unknown) =>
                  typeof item === "object" && item !== null && "label" in item
                    ? item.label
                    : item,
                )
              : cell,
          ];
        }),
      ),
    );
  }

  const viewsOf = (tableId: string) =>
    db
      .selectFrom("views")
      .select(["name", "viewType", "config", "locked"])
      .where("tableId", "=", tableId)
      .orderBy("position")
      .execute();

  const ways = {
    "a restore point": async (baseId: string) => {
      const deps = { db, files, maxRows: 1_000 };
      const point = await makeRestorePoint(deps, { userId: owner, baseId });
      const restored = await restoreFromPoint(
        { ...deps, maxFileBytes: 1_024, names: madeNames() },
        { userId: owner, restorePointId: point.id, name: "Restored" },
      );
      return restored.baseId;
    },
    "a snapshot's file": async (baseId: string) => {
      const written = await snapshotOf(db, files, baseId, { withData: true });
      try {
        // As a file gives it: what its schema does not know is refused.
        const snapshot = JSON.parse(
          JSON.stringify(written.snapshot),
        ) as BaseSnapshot;
        const imported = await importBaseSnapshot(db, files, owner, snapshot, {
          readLines: written.readLines,
          maxRows: 1_000,
        });
        return imported.baseId;
      } finally {
        await written.close();
      }
    },
  };

  describe.each(Object.entries(ways))("in %s", (_name, copy) => {
    it("say, keep, offer and show what they did, in their order", async () => {
      const { baseId, teams, tasks } = await twoTables();
      await addRelation(db, owner, {
        tableId: tasks,
        name: "parent",
        label: "Parent",
        kind: "one_to_many",
        targetTableId: tasks,
      });
      // A rollup over another table's formula, a formula over the rollup, a
      // lookup of that formula from the first table, and back.
      await addFormula(tasks, "double", times("qty", 2));
      await addComputed(teams, {
        name: "big_total",
        label: "Big total",
        description: "Of the tasks above two",
        relation: "tasks",
        target: "double",
        fn: "sum",
        filter: on("double", "gt", 4),
        number: { style: "currency", currency: "EUR", precision: 2 },
      });
      await addFormula(teams, "score", times("big_total", 10));
      await addComputed(tasks, {
        name: "team_score",
        label: "Team score",
        relation: "team",
        target: "score",
      });
      await addComputed(teams, {
        name: "big_titles",
        label: "Big titles",
        relation: "tasks",
        target: "title",
        filter: on("qty", "gt", 2),
      });
      // A stored field after the links and the computed ones.
      await addColumn(db, owner, tasks, {
        name: "note",
        label: "Note",
        fieldType: "text",
      });
      await addView(teams, "Large", on("qty", "gt", 10));
      const large = await addView(teams, "Named", on("title", "is_not_empty"));
      await setView(teams, large.id, { locked: true });
      await change(tasks, {
        name: "team",
        description: "Who does it",
        config: { selectFrom: { view: large.id } },
      });
      await change(tasks, {
        name: "parent",
        config: { selectFrom: { filter: on("qty", "gt", 1) } },
      });
      await change(teams, {
        name: "tasks",
        description: "What it does",
        config: { selectFrom: { filter: on("double", "gt", 2) } },
      });

      const context = async (tableId: string) => {
        const row = await tableRow(tableId);
        return {
          userId: owner,
          tableId,
          physicalName: row.physicalName,
          baseId,
          reason: null,
          source: "web" as const,
        };
      };
      const engineOf = async (id: string) =>
        (await loadEngine(db, id, () => true)).engine;
      const [red = ""] = await insertRows(
        db,
        await engineOf(teams),
        await context(teams),
        [{ title: "Red", qty: 11 }],
      );
      const made = await insertRows(
        db,
        await engineOf(tasks),
        await context(tasks),
        [1, 2, 3, 4].map((qty) => ({ title: `T${qty}`, qty })),
      );
      const engine = await engineOf(tasks);
      const team = engine.table.columns.find((field) => field.name === "team");
      if (!team) throw new Error("no link");
      for (const rowId of made) {
        await setLinks(db, engine, {
          userId: owner,
          tableId: tasks,
          physicalName: (await tableRow(tasks)).physicalName,
          column: team,
          rowId,
          targetIds: [red],
          reason: null,
        });
      }
      const before = await cellsOf(teams);
      // Only T3 and T4 pass: 6 + 8, and not the 20 of all four.
      expect(before[0]).toMatchObject({
        big_total: "14",
        score: "140",
        big_titles: ["T3", "T4"],
      });

      const copied = await copy(baseId);
      for (const name of ["Teams", "Tasks"]) {
        const source = await tableNamed(baseId, name);
        const target = await tableNamed(copied, name);
        expect(await fieldsOf(target), name).toEqual(await fieldsOf(source));
        expect(await cellsOf(target), name).toEqual(await cellsOf(source));
        expect(await viewsOf(target), name).toEqual(await viewsOf(source));
      }
    });

    it("come as they were when they no longer read", async () => {
      const { baseId, teams, tasks } = await twoTables();
      await addColumn(db, owner, tasks, {
        name: "due",
        label: "Due",
        fieldType: "date",
      });
      await addColumn(db, owner, tasks, {
        name: "gone",
        label: "Gone",
        fieldType: "number",
      });
      // Stopped by a conversion: a rollup, what reads it, a formula, a view.
      await addComputed(teams, {
        name: "total",
        label: "Total",
        relation: "tasks",
        target: "qty",
        fn: "sum",
      });
      await addFormula(teams, "more", times("total", 2));
      await addFormula(tasks, "month", {
        op: "call",
        fn: "month",
        args: [col("due")],
      });
      await addView(tasks, "Stopped", on("qty", "gt", 3));
      // Stopped by a field deleted: a view, a rollup, a link's choices.
      await addView(tasks, "Kept", on("gone", "gt", 3));
      await addComputed(teams, {
        name: "kept_count",
        label: "Kept count",
        relation: "tasks",
        target: "title",
        fn: "count",
        filter: on("gone", "gt", 3),
      });
      await change(teams, {
        name: "tasks",
        config: { selectFrom: { filter: on("gone", "gt", 3) } },
      });
      const offered = await addView(teams, "Offered", on("qty", "gt", 3));
      await change(tasks, {
        name: "team",
        config: { selectFrom: { view: offered.id } },
      });
      // Read through a link to a table deleted since.
      const { id: places } = await insertTable(db, owner, {
        baseId,
        name: "Places",
        columns: [{ name: "city", label: "City", fieldType: "text" }],
      });
      await addRelation(db, owner, {
        tableId: teams,
        name: "place",
        label: "Place",
        kind: "one_to_many",
        targetTableId: places,
      });
      await addComputed(teams, {
        name: "city",
        label: "City",
        relation: "place",
        target: "city",
      });
      await addFormula(teams, "cities", col("city"));
      await addFormula(teams, "placed", {
        op: "call",
        fn: "is_blank",
        args: [col("place")],
      });

      await change(tasks, { name: "qty", fieldType: "text" });
      await change(tasks, { name: "due", fieldType: "text" });
      await trashColumn(db, owner, await tableRow(tasks), "gone");
      await trashTable(db, owner, await tableRow(places));
      await setView(teams, offered.id, { deletedAt: new Date() });

      const reads = async (tableId: string) =>
        new Map(
          (await fieldsOf(tableId)).map((field) => [field.name, field.reads]),
        );
      const copied = await copy(baseId);
      const target = {
        teams: await tableNamed(copied, "Teams"),
        tasks: await tableNamed(copied, "Tasks"),
      };
      const before = await reads(teams);
      const after = await reads(target.teams);
      // The link to the deleted table stays behind, and nothing else.
      expect([...after.keys()]).toEqual([
        "title",
        "qty",
        "tasks",
        "total",
        "more",
        "kept_count",
        "city",
        "cities",
        "placed",
      ]);
      // Each reads as it did, or says the same error, but for the name of
      // the field the copy does not have.
      expect(before.get("kept_count")).toBe("Unknown column: gone");
      expect(before.get("placed")).toBe("Unknown column: place");
      expect(after).toEqual(
        new Map([
          ...before,
          ["kept_count", `Unknown column: ${REMOVED_FIELD}`],
          ["placed", `Unknown column: ${REMOVED_FIELD}`],
        ]),
      );
      expect(after.get("total")).toBe("Invalid formula");
      expect(await reads(target.tasks)).toEqual(await reads(tasks));

      // What named a field left behind names none: a field made later under
      // its name takes nothing up.
      const removed = on(REMOVED_FIELD, "gt", 3);
      const teamsNow = await fieldsOf(target.teams);
      const field = (name: string) =>
        teamsNow.find((item) => item.name === name);
      expect(field("kept_count")?.config.filter).toEqual(removed);
      expect(field("tasks")?.offers).toEqual({ filter: removed });
      expect(field("city")?.config.relation).toBe(REMOVED_FIELD);
      expect(field("cities")?.config.expr).toEqual(col("city"));
      expect(
        (await fieldsOf(target.tasks)).find((item) => item.name === "team")
          ?.offers,
      ).toEqual({ filter: on(REMOVED_FIELD, "is_not_empty") });
      const views = new Map(
        (await viewsOf(target.tasks)).map((view) => [view.name, view.config]),
      );
      expect(views.get("Kept")).toMatchObject({ filter: removed });
      expect(views.get("Stopped")).toMatchObject({
        filter: on("qty", "gt", 3),
      });
    });
  });

  it("reads a file whose fields read each other, and says so on each", async () => {
    const snapshot = baseSnapshotSchema.parse({
      kind: "tableurdb.base",
      version: 3,
      base: { name: "Circle" },
      tables: [
        {
          key: "rows",
          name: "Rows",
          columns: [
            { name: "title", label: "Title", fieldType: "text" },
            {
              name: "first",
              label: "First",
              fieldType: "formula",
              formula: times("second", 2),
            },
            {
              name: "second",
              label: "Second",
              fieldType: "formula",
              formula: times("first", 2),
            },
          ],
        },
      ],
    });
    const { baseId } = await importBaseSnapshot(db, files, owner, snapshot, {
      maxRows: 10,
    });
    const fields = await fieldsOf(await tableNamed(baseId, "Rows"));
    expect(fields.map(({ name, reads }) => [name, reads])).toEqual([
      ["title", "text"],
      ["first", "Circular formula"],
      ["second", "Circular formula"],
    ]);
  });

  it("refuses a formula under a name already taken", async () => {
    const formula = (index: number) => ({
      name: `f${index}`,
      label: `F${index}`,
      fieldType: "formula" as const,
      formula: col("title"),
    });
    const snapshot = {
      kind: "tableurdb.base",
      version: 3,
      base: { name: "Wide" },
      tables: [
        {
          key: "rows",
          name: "Rows",
          columns: [
            { name: "title", label: "Title", fieldType: "text" },
            formula(1),
            { ...formula(2), name: "f1" },
          ],
        },
      ],
    };
    await expect(
      importBaseSnapshot(db, files, owner, baseSnapshotSchema.parse(snapshot), {
        maxRows: 10,
      }),
    ).rejects.toMatchObject({ code: "column_already_exists" });
  });

  /** What a table keeps beside its fields and its rows. */
  async function tableOf(tableId: string) {
    const row = await tableRow(tableId);
    const { engine } = await loadEngine(db, tableId, () => true);
    const folder = row.folderId
      ? await db
          .selectFrom("tableFolders")
          .select("name")
          .where("id", "=", row.folderId)
          .executeTakeFirstOrThrow()
      : undefined;
    return {
      description: row.description,
      trailReads: row.trailReads,
      folder: folder?.name,
      templates: await rowTemplatesToCopy(db, row, engine.table.columns),
      view: (await viewsOf(tableId))[0],
    };
  }

  it("keep each kind's settings alike in a table's copy and in a snapshot's file", async () => {
    const { id: baseId } = await insertBase(db, owner, { name: "Kinds" });
    const options = [
      { name: "Low", color: "gray" },
      { name: "High", color: "red" },
    ];
    const { id: things } = await insertTable(db, owner, {
      baseId,
      name: "Things",
      description: "One field of each kind",
      trailReads: true,
      columns: [
        {
          name: "code",
          label: "Code",
          fieldType: "text",
          description: "As printed on it",
          required: true,
          unique: true,
          config: { maxLength: 12, mask: "AA-###", defaultValue: "AB-001" },
        },
        {
          name: "body",
          label: "Body",
          fieldType: "long_text",
          requireReason: true,
          config: { richText: true, defaultValue: "To write" },
        },
        {
          name: "price",
          label: "Price",
          fieldType: "number",
          config: {
            number: { style: "currency", currency: "EUR", precision: 2 },
            min: "0",
            max: "999.99",
            defaultValue: 10,
          },
        },
        {
          name: "open",
          label: "Open",
          fieldType: "boolean",
          config: { defaultValue: true, appearance: "switch" },
        },
        {
          name: "due",
          label: "Due",
          fieldType: "date",
          config: {
            date: { format: "long" },
            min: "2026-01-01",
            max: "2030-12-31",
          },
        },
        {
          name: "seen",
          label: "Seen",
          fieldType: "datetime",
          config: {
            date: { format: "eu", hour12: true, timeZone: "Europe/Paris" },
            min: "2026-01-01T00:00:00Z",
          },
        },
        {
          name: "level",
          label: "Level",
          fieldType: "single_select",
          config: {
            options,
            preventNewOptions: true,
            defaultValue: "Low",
            appearance: "radio",
          },
        },
        {
          name: "tags",
          label: "Tags",
          fieldType: "multi_select",
          config: { options, preventNewOptions: true },
        },
        { name: "mail", label: "Mail", fieldType: "email", unique: true },
        {
          name: "site",
          label: "Site",
          fieldType: "url",
          config: { appearance: "qr" },
        },
        { name: "phone", label: "Phone", fieldType: "phone" },
        { name: "tint", label: "Tint", fieldType: "color" },
        { name: "spot", label: "Spot", fieldType: "place" },
        { name: "raw", label: "Raw", fieldType: "json" },
        {
          name: "stars",
          label: "Stars",
          fieldType: "rating",
          config: { ratingMax: 7, ratingIcon: "heart", ratingColor: "red" },
        },
        {
          name: "spent",
          label: "Spent",
          fieldType: "duration",
          config: { durationFormat: "h:mm:ss" },
        },
        {
          name: "keeper",
          label: "Keeper",
          fieldType: "user",
          config: { multiple: true, notify: true },
        },
        { name: "papers", label: "Papers", fieldType: "attachment" },
        {
          name: "made",
          label: "Made",
          fieldType: "created_time",
          config: { date: { format: "relative" } },
        },
        { name: "moved", label: "Moved", fieldType: "last_modified_time" },
        { name: "maker", label: "Maker", fieldType: "created_by" },
        { name: "mover", label: "Mover", fieldType: "last_modified_by" },
        { name: "rank", label: "Rank", fieldType: "autonumber" },
        {
          name: "key",
          label: "Key",
          fieldType: "row_id",
          config: { appearance: "barcode" },
        },
        { name: "step", label: "Step", fieldType: "row_state" },
        // A rule of the table's rows (ADR 0233).
        {
          name: "fair",
          label: "Fair",
          fieldType: "formula",
          formula: { op: "gte", left: col("price"), right: col("stars") },
          config: { check: true },
        },
        {
          name: "look",
          label: "Look",
          fieldType: "button",
          config: {
            button: {
              label: "Look it up",
              color: "teal",
              action: "open_url",
              url: "https://example.org/{code}",
              when: on("price", "gt", 1),
              confirm: "Sure?",
            },
          },
        },
      ],
    });
    const folder = await createFolder(db, owner, { baseId, name: "Stock" });
    await moveTableToFolder(db, owner, {
      tableId: things,
      folderId: folder.id,
    });
    const { engine } = await loadEngine(db, things, () => true);
    await createRowTemplate(
      db,
      owner,
      {
        tableId: things,
        name: "A dear one",
        values: { price: "500", level: "High", tags: ["Low", "High"] },
      },
      { columns: engine.table.columns, hidden: new Set() },
    );
    const first = await db
      .selectFrom("views")
      .select("id")
      .where("tableId", "=", things)
      .executeTakeFirstOrThrow();
    await setView(things, first.id, {
      config: { filter: on("price", "gt", 1) },
    });

    const source = {
      fields: await fieldsOf(things),
      ...(await tableOf(things)),
    };
    expect(source.fields.map((field) => field.type)).toEqual(
      expect.arrayContaining([...CREATABLE_TYPES]),
    );
    expect(source.templates).toHaveLength(1);
    const copy = await duplicateTable(db, owner, await tableRow(things), {
      files: emptyStore,
      name: "Things copy",
      withData: false,
    });
    const imported = await tableNamed(
      await ways["a snapshot's file"](baseId),
      "Things",
    );
    for (const [way, id] of [
      ["a copy", copy.id],
      ["a snapshot's file", imported],
    ] as const) {
      expect(
        { fields: await fieldsOf(id), ...(await tableOf(id)) },
        way,
      ).toEqual(source);
    }
  });

  it("come with a table copied into its base", async () => {
    const { teams, tasks } = await twoTables();
    await addRelation(db, owner, {
      tableId: tasks,
      name: "parts",
      label: "Parts",
      kind: "many_to_many",
      targetTableId: tasks,
    });
    await addFormula(tasks, "double", times("qty", 2));
    await addComputed(tasks, {
      name: "parts_total",
      label: "Parts total",
      description: "Of the parts above one",
      relation: "parts",
      target: "double",
      fn: "sum",
      filter: on("qty", "gt", 1),
      number: { precision: 2 },
    });
    await addComputed(tasks, {
      name: "team_title",
      label: "Team title",
      relation: "team",
      target: "title",
      filter: on("qty", "gt", 1),
    });
    const view = await addView(teams, "Large", on("qty", "gt", 10));
    const own = await addView(tasks, "Some", on("qty", "gt", 1));
    await change(tasks, {
      name: "team",
      description: "Who does it",
      config: { selectFrom: { view: view.id } },
    });
    await change(tasks, {
      name: "parts",
      config: { selectFrom: { view: own.id } },
    });
    const copy = await duplicateTable(db, owner, await tableRow(tasks), {
      files: emptyStore,
      name: "Tasks copy",
      withData: false,
    });
    const source = await fieldsOf(tasks);
    expect(await fieldsOf(copy.id)).toEqual(
      source.map((field) =>
        field.name === "parts"
          ? // The view is the source's: the copy keeps the rows it kept.
            { ...field, offers: { filter: on("qty", "gt", 1) } }
          : field,
      ),
    );

    // A table whose fields read through the other end of a link: the copy
    // has no such link, and leaves what reads through it.
    await addComputed(teams, {
      name: "total",
      label: "Total",
      relation: "tasks",
      target: "double",
      fn: "sum",
    });
    await addFormula(teams, "more", times("total", 2));
    await addFormula(teams, "own", times("qty", 2));
    const first = await db
      .selectFrom("views")
      .select("id")
      .where("tableId", "=", teams)
      .orderBy("position")
      .executeTakeFirstOrThrow();
    await setView(teams, first.id, { config: { filter: on("more", "gt", 1) } });
    const other = await duplicateTable(db, owner, await tableRow(teams), {
      files: emptyStore,
      name: "Teams copy",
      withData: false,
    });
    expect((await fieldsOf(other.id)).map((field) => field.name)).toEqual([
      "title",
      "qty",
      "own",
    ]);
    // Its first view filtered by one of them: a filter whose field is gone
    // shows no row, and the copy would open on nothing.
    expect((await viewsOf(other.id))[0]?.config).not.toHaveProperty("filter");
  });
});
