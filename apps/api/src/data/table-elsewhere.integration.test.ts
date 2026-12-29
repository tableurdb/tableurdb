/**
 * A table copied into another base: what goes, what stays, who may, and
 * what the trail says. A base has no link to another (ADR 0017), so a link
 * to another table leaves the names it showed.
 */
import { randomUUID } from "node:crypto";
import {
  AppError,
  CELL_TEXT_LIMITS,
  listItems,
  parseColumnConfig,
  REMOVED_FIELD,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEventsCsv } from "../admin-control.js";
import { instanceAudit } from "../admin.js";
import { loadBindings } from "../auth/access.js";
import { emptyStore } from "../files/store.test-helpers.js";
import { jobRunners } from "../job-runners.js";
import type { JobRow } from "../jobs.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { adminBench } from "../trpc/admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { runRows, withAudit } from "./audit-context.js";
import { addComment } from "./comments.js";
import { insertComputed } from "./computed.js";
import { duplicateTable } from "./data-ops.js";
import { createMadeRole } from "./made-roles.js";
import { grantMember, splitBaseRole } from "./members.js";
import { addRelation } from "./relations.js";
import { setRowStatus } from "./rows.js";
import { addColumn } from "./schema-ops.js";

const PASSWORD = "correct horse battery staple";
/** More than a page of a list shows of one link. */
const MANY = 150;

describe("a table copied into another base", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner: TestBrowser;
  let ownerId = "";
  const ids = {
    sales: "",
    archive: "",
    teams: "",
    orders: "",
    folder: "",
    both: "",
  };
  const rows = { first: "", second: "", alone: "" };
  const { browser, account, start } = adminBench("table-elsewhere", PASSWORD);

  const person = async (who: string) => {
    const signedIn = browser();
    const id = await signUpProved(signedIn, db, account(who));
    // Asked of whoever owns a base.
    await enrollTotp(signedIn);
    return { browser: signedIn, id };
  };
  const tableOf = (id: string) =>
    db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  /** The copy as its job makes it, for whoever asks. */
  async function copied(input: {
    userId?: string;
    tableId?: string;
    baseId?: string;
    withData?: boolean;
    progress?: (done: number) => Promise<void>;
  }) {
    const runners = jobRunners({
      db,
      bus: recordingBus().bus,
      files: emptyStore,
      log: () => undefined,
    });
    const { result } = await runners.duplicate_table({
      job: {
        id: randomUUID(),
        userId: input.userId ?? ownerId,
        input: {
          tableId: input.tableId ?? ids.orders,
          ...(input.baseId ? { baseId: input.baseId } : {}),
          // No two tables of a base share a name.
          name: `Orders ${randomUUID()}`,
          withData: input.withData ?? true,
        },
      } as unknown as JobRow,
      making: () => async () => undefined,
      progress: input.progress ?? (async () => undefined),
    });
    return result as {
      tableId: string;
      baseId: string;
      report?: {
        fieldsLeft?: string[];
        peopleDropped?: number;
        textsCut?: number;
      };
    };
  }
  const fieldsOf = async (tableId: string) =>
    (
      await db
        .selectFrom("dataColumns")
        .select(["name", "fieldType"])
        .where("tableId", "=", tableId)
        .orderBy("position")
        .execute()
    ).map((field) => `${field.name}: ${field.fieldType}`);
  const read = async (tableId: string) =>
    (await owner.call().rows.read({ tableId, limit: 10 })).rows as Array<
      Record<string, unknown>
    >;
  /** What is said of each row beside its cells. */
  const stamps = async (tableId: string) =>
    (
      await runRows(db as never, {
        text: `select "tableurdb_seq"::text as "seq", "tableurdb_status" as "status", "tableurdb_created_at"::text as "created", "tableurdb_updated_at"::text as "updated", "tableurdb_updated_by"::text as "by" from "${(await tableOf(tableId)).physicalName}" order by "tableurdb_seq"`,
        values: [],
      })
    ).map((row) => ({ ...row }));
  const exportsOf = async (tableId: string) =>
    (
      await db
        .selectFrom("auditEvents")
        .select(["newValue", "userId"])
        .where("tableId", "=", tableId)
        .where("action", "=", "export")
        .orderBy("occurredAt")
        .execute()
    ).map((event) => event.newValue);

  beforeAll(async () => {
    ({ db, close } = await start());
    const made = await person("owner");
    owner = made.browser;
    ownerId = made.id;
    const call = owner.call();
    ids.sales = (await call.catalog.createBase({ name: "Sales" })).id;
    ids.archive = (await call.catalog.createBase({ name: "Archive" })).id;
    const title = { name: "title", label: "Title", fieldType: "text" } as const;
    ids.teams = (
      await call.catalog.createTable({
        baseId: ids.sales,
        name: "Teams",
        columns: [title],
      })
    ).id;
    ids.orders = (
      await call.catalog.createTable({
        baseId: ids.sales,
        name: "Orders",
        columns: [
          title,
          { name: "qty", label: "Qty", fieldType: "number" },
          {
            name: "who",
            label: "Who",
            fieldType: "user",
            config: { multiple: true },
          },
        ],
      })
    ).id;
    for (const [name, label, kind, targetTableId] of [
      ["team", "Team", "one_to_many", ids.teams],
      ["helpers", "Helpers", "many_to_many", ids.teams],
      ["parent", "Parent", "one_to_many", ids.orders],
    ] as const) {
      await addRelation(db, ownerId, {
        tableId: ids.orders,
        name,
        label,
        kind,
        targetTableId,
      });
    }
    await insertComputed(
      db,
      ownerId,
      {
        tableId: ids.orders,
        name: "team_title",
        label: "Team title",
        relation: "team",
        target: "title",
      },
      () => true,
    );
    for (const [name, label, column] of [
      ["double", "Double", "qty"],
      ["shout", "Shout", "team_title"],
    ] as const) {
      await addColumn(db, ownerId, ids.orders, {
        name,
        label,
        fieldType: "formula",
        formula: { op: "col", name: column },
      });
    }
    // Two who work on the orders; one of them on the archive too.
    const [here, both] = [await person("here"), await person("both")];
    for (const [baseId, userId] of [
      [ids.sales, here.id],
      [ids.sales, both.id],
      [ids.archive, both.id],
    ] as const) {
      await joinBase(db, { baseId, userId, role: "viewer" });
    }
    ids.both = both.id;
    const teams: string[] = [];
    for (let index = 0; index < MANY; index += 1) {
      teams.push(
        (
          await call.rows.insert({
            tableId: ids.teams,
            values: { title: `Team ${String(index + 1)}` },
          })
        ).id,
      );
    }
    const order = async (values: Record<string, string | number | string[]>) =>
      (await call.rows.insert({ tableId: ids.orders, values })).id;
    rows.first = await order({
      title: "First",
      qty: 2,
      team: teams.slice(0, 1),
      helpers: teams,
      who: [here.id, both.id],
    });
    rows.second = await order({
      title: "Second",
      qty: 3,
      parent: [rows.first],
      helpers: teams.slice(1, 3),
      who: [here.id],
    });
    rows.alone = await order({ title: "Alone" });
    await setRowStatus(db, {
      userId: ownerId,
      role: "owner",
      table: await tableOf(ids.orders),
      rowId: rows.second,
      status: "submitted",
    });
    const helpers = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", ids.orders)
      .where("name", "=", "helpers")
      .executeTakeFirstOrThrow();
    await addComment(db, {
      tableId: ids.orders,
      rowId: rows.first,
      authorId: ownerId,
      body: "All of them?",
      columnId: helpers.id,
    });
    ids.folder = (
      await call.catalog.createFolder({ baseId: ids.sales, name: "Running" })
    ).id;
    await call.catalog.moveTableToFolder({
      tableId: ids.orders,
      folderId: ids.folder,
    });
    const view = (await call.catalog.views({ tableId: ids.orders })).views[0];
    await call.catalog.updateView({
      viewId: view?.id ?? "",
      patch: {
        hiddenFields: ["helpers", "shout"],
        fieldOrder: ["team", "shout", "title"],
        groupBy: [{ column: "team", direction: "asc" }],
        sort: [{ column: "qty", direction: "desc" }],
        filter: {
          conjunction: "or",
          conditions: [
            { column: "team", op: "is_not_empty" },
            { column: "title", op: "is_not_empty" },
          ],
        },
      },
    });
    // Someone's own, which they keep before the others.
    const own = await call.catalog.createView({
      tableId: ids.orders,
      name: "My own",
      viewType: "grid",
      personal: true,
      config: { hiddenFields: ["title"] },
    });
    await call.catalog.reorderViews({
      tableId: ids.orders,
      order: [own.id, view?.id ?? ""],
    });
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  it("goes with its rows, its links to other tables as the names they showed", async () => {
    const before = await stamps(ids.orders);
    const made = await copied({ baseId: ids.archive });
    expect(made.baseId).toBe(ids.archive);
    const copy = await tableOf(made.tableId);
    // Its folder is of the base it left.
    expect(copy).toMatchObject({ baseId: ids.archive, folderId: null });
    expect(await fieldsOf(made.tableId)).toEqual([
      "title: text",
      "qty: number",
      "who: user",
      "team: long_text",
      "helpers: long_text",
      "parent: relation_one_to_many",
      "double: formula",
    ]);
    // What read through a link that stayed has nothing to read there.
    expect(made.report).toEqual({
      fieldsLeft: ["Team title", "Shout"],
      peopleDropped: 1,
    });

    const [first, second, alone] = await read(made.tableId);
    expect(first).toMatchObject({ title: "First", team: "Team 1" });
    // Every one of them, not the page's worth a cell shows.
    const names = String(first?.helpers).split(", ");
    expect(names).toHaveLength(MANY);
    expect(new Set(names).size).toBe(MANY);
    expect(second).toMatchObject({ title: "Second", team: null });
    expect(String(second?.helpers).split(", ").sort()).toEqual([
      "Team 2",
      "Team 3",
    ]);
    // Who has no role there is nobody a field of its people may hold.
    expect([first?.who, second?.who, alone?.who]).toEqual([
      [ids.both],
      null,
      null,
    ]);
    // A link to a row of the table leads to that row's copy.
    expect(second?.parent).toEqual([
      expect.objectContaining({ id: first?.id, label: "First" }),
    ]);
    expect(first?.id).not.toBe(rows.first);
    expect(alone).toMatchObject({ title: "Alone", team: null, helpers: null });
    // Writing the names after the rows moved no date, author or state.
    expect(await stamps(made.tableId)).toEqual(before);
    expect(before.map((row) => row.status)).toContain("submitted");

    // What was said of the link is on the names it left.
    const comments = await db
      .selectFrom("comments as c")
      .innerJoin("dataColumns as f", "f.id", "c.columnId")
      .select(["c.body", "f.name", "f.tableId"])
      .where("c.tableId", "=", made.tableId)
      .execute();
    expect(comments).toEqual([
      { body: "All of them?", name: "helpers", tableId: made.tableId },
    ]);

    // The first that is everyone's. It keeps the names where the link was,
    // and neither groups nor filters by it any more: it would show no row.
    const { views } = await owner
      .call()
      .catalog.views({ tableId: made.tableId });
    expect(views.map(({ name }) => name)).toEqual(["Grid"]);
    expect(views[0]?.config).toEqual({
      hiddenFields: ["helpers"],
      fieldOrder: ["team", "title"],
      groupBy: [],
      sort: [{ column: "qty", direction: "desc" }],
    });
  });

  it("is told on the trail as rows that left their base", async () => {
    const before = (await exportsOf(ids.orders)).length;
    await copied({ baseId: ids.archive });
    // Neither without its rows, nor into its own base.
    await copied({ baseId: ids.archive, withData: false });
    await copied({ baseId: ids.sales });
    await copied({});
    expect((await exportsOf(ids.orders)).slice(before)).toEqual([
      { kind: "table", format: "copy", rows: 3, baseId: ids.archive },
    ]);
    // One stopped on its way has let its first rows be read there.
    expect(
      await errorCode(
        copied({
          baseId: ids.archive,
          progress: async (done) => {
            if (done > 0) throw new AppError("access_denied");
          },
        }),
      ),
    ).toBe("access_denied");
    expect(await exportsOf(ids.orders)).toHaveLength(before + 2);
    const { events } = await instanceAudit(db, {
      limit: 5,
      action: "export",
    });
    expect(events[0]).toMatchObject({
      baseName: "Sales",
      tableName: "Orders",
      exported: { kind: "table", format: "copy", rows: 3, into: "Archive" },
    });
    // The trail's file names where they went too.
    expect(auditEventsCsv(events)).toContain("table copy 3 rows into Archive");
  });

  it("goes empty when asked without its rows", async () => {
    const made = await copied({ baseId: ids.archive, withData: false });
    expect(await read(made.tableId)).toEqual([]);
    expect(await fieldsOf(made.tableId)).toContain("team: long_text");
  });

  it("keeps a button's condition, which acts on no row where it names a field that stayed", async () => {
    const { catalog } = owner.call();
    const { id: tableId } = await catalog.createTable({
      baseId: ids.sales,
      name: "Calls",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    await addRelation(db, ownerId, {
      tableId,
      name: "team",
      label: "Team",
      kind: "one_to_many",
      targetTableId: ids.teams,
    });
    for (const column of ["title", "team"]) {
      await catalog.addColumn({
        tableId,
        name: `by_${column}`,
        label: `By ${column}`,
        fieldType: "button",
        config: {
          button: {
            label: "Call",
            action: "run_automation",
            when: {
              conjunction: "and",
              conditions: [{ column, op: "is_not_empty" }],
            },
          },
        },
      });
    }
    const conditions = async (baseId: string) =>
      conditionsOf(
        (await copied({ tableId, baseId, withData: false })).tableId,
      );
    const conditionsOf = async (copyId: string) => {
      const fields = await db
        .selectFrom("dataColumns")
        .select(["name", "config"])
        .where("tableId", "=", copyId)
        .where("fieldType", "=", "button")
        .orderBy("position")
        .execute();
      return fields.map(({ config }) => {
        const { button } = parseColumnConfig("button", config);
        return button?.when?.conditions.flatMap((node) =>
          "column" in node ? [node.column] : [],
        );
      });
    };
    expect(await conditions(ids.sales)).toEqual([["title"], ["team"]]);
    // There the link is a text of the names it showed.
    expect(await conditions(ids.archive)).toEqual([["title"], [REMOVED_FIELD]]);

    // The copy would tell what its taker was not told: the teams they do
    // not read.
    const manager = `manager-${randomUUID()}@example.org`;
    const { id: userId } = await db
      .insertInto("users")
      .values({ email: manager, displayName: "Manager" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await withAudit(db, { userId: ownerId }, (tx) =>
      tx
        .insertInto("attributions")
        .values({ userId, role: "editor", scope: "table", scopeId: tableId })
        .execute(),
    );
    const taken = await duplicateTable(db, ownerId, await tableOf(tableId), {
      files: emptyStore,
      name: "Taken",
      withData: false,
      into: {
        baseId: ids.sales,
        reader: { userId, bindings: await loadBindings(db, userId) },
      },
    });
    expect(await conditionsOf(taken.id)).toEqual([["title"], [REMOVED_FIELD]]);
    await catalog.deleteTable({ tableId });
  });

  it("is a plain copy when the base named is its own", async () => {
    const made = await copied({ baseId: ids.sales });
    expect(await fieldsOf(made.tableId)).toContain(
      "team: relation_one_to_many",
    );
    expect(made.report).toBeUndefined();
    expect((await read(made.tableId))[0]?.who).toHaveLength(2);
    expect((await tableOf(made.tableId)).folderId).toBe(ids.folder);
  });

  it("takes who builds both bases, asked when it is asked and when it runs", async () => {
    const ada = await person("ada");
    await joinBase(db, {
      baseId: ids.sales,
      userId: ada.id,
      role: "owner",
    });
    const ask = (baseId: string, withData = false) =>
      errorCode(
        ada.browser.call().catalog.duplicateTable({
          tableId: ids.orders,
          baseId,
          withData,
        }),
      );
    // A base they hold nothing on, and one that is not.
    const refused = await ask(ids.archive);
    expect(refused).toBe(await ask(randomUUID()));
    expect(refused).toBe("access_denied");
    await joinBase(db, {
      baseId: ids.archive,
      userId: ada.id,
      role: "editor",
    });
    expect(await ask(ids.archive)).toBe("access_denied");
    expect(
      await errorCode(copied({ userId: ada.id, baseId: ids.archive })),
    ).toBe("access_denied");
    await joinBase(db, {
      baseId: ids.archive,
      userId: ada.id,
      role: "owner",
    });
    expect(await ask(ids.archive, true)).toBe("ok");
    expect(
      await errorCode(copied({ userId: ada.id, baseId: ids.archive })),
    ).toBe("ok");
    // Of the base it goes to alone, the table is not theirs to take.
    const bob = await person("bob");
    await joinBase(db, {
      baseId: ids.archive,
      userId: bob.id,
      role: "owner",
    });
    expect(
      await errorCode(
        bob.browser.call().catalog.duplicateTable({
          tableId: ids.orders,
          baseId: ids.archive,
        }),
      ),
    ).toBe("access_denied");
  });

  it("asks both bases of who holds a role on the table alone", async () => {
    const dora = await person("dora");
    for (const baseId of [ids.sales, ids.archive]) {
      await joinBase(db, { baseId, userId: dora.id, role: "owner" });
    }
    await splitBaseRole(db, ownerId, { baseId: ids.sales, userId: dora.id });
    // Its structure alone holds fields and choices no rule was asked about.
    for (const withData of [false, true]) {
      const asked = { baseId: ids.archive, withData };
      expect(
        await errorCode(
          dora.browser
            .call()
            .catalog.duplicateTable({ tableId: ids.orders, ...asked }),
        ),
      ).toBe("access_denied");
      expect(await errorCode(copied({ userId: dora.id, ...asked }))).toBe(
        "access_denied",
      );
    }
  });

  it("leaves a link's names where who copies may not take them out", async () => {
    // They read the whole base and build it; the orders alone they export.
    const cleo = await person("cleo");
    await grantMember(db, ownerId, {
      baseId: ids.sales,
      email: account("cleo").email,
      role: await createMadeRole(db, ownerId, {
        name: "Builder",
        permissions: ["rows.read", "schema.manage"],
      }),
    });
    await joinBase(db, {
      baseId: ids.archive,
      userId: cleo.id,
      role: "owner",
    });
    await owner.call().catalog.setTableRole({
      tableId: ids.orders,
      userId: cleo.id,
      role: "viewer",
    });
    const made = await copied({ userId: cleo.id, baseId: ids.archive });
    expect(await fieldsOf(made.tableId)).toEqual([
      "title: text",
      "qty: number",
      "who: user",
      "parent: relation_one_to_many",
      "double: formula",
    ]);
    expect(made.report?.fieldsLeft).toEqual([
      "Team",
      "Helpers",
      "Team title",
      "Shout",
    ]);
    expect(JSON.stringify(await read(made.tableId))).not.toContain("Team 1");
    // Without its rows no name leaves: the field may be there to be filled.
    const empty = await copied({
      userId: cleo.id,
      baseId: ids.archive,
      withData: false,
    });
    expect(await fieldsOf(empty.tableId)).toContain("team: long_text");
  });

  it("writes the names of a link as a list that reads back", async () => {
    const call = owner.call();
    const title = { name: "title", label: "Title", fieldType: "text" } as const;
    const [firms, notes] = [
      await call.catalog.createTable({
        baseId: ids.sales,
        name: "Firms",
        columns: [title],
      }),
      await call.catalog.createTable({
        baseId: ids.sales,
        name: "Notes",
        columns: [title],
      }),
    ];
    await addRelation(db, ownerId, {
      tableId: notes.id,
      name: "firms",
      label: "Firms",
      kind: "many_to_many",
      targetTableId: firms.id,
    });
    const firm = async (values: Record<string, string>) =>
      (await call.rows.insert({ tableId: firms.id, values })).id;
    const long: string[] = [];
    for (let index = 0; index < 110; index += 1) {
      long.push(await firm({ title: `${String(index)} `.padEnd(200, "x") }));
    }
    const unnamed = [await firm({}), await firm({})];
    for (const [name, linked] of [
      [
        "Two",
        [
          await firm({ title: "Dupont, SARL" }),
          await firm({ title: "Martin" }),
          unnamed[0] ?? "",
        ],
      ],
      ["Unnamed", unnamed],
      ["Many", long],
    ] as const) {
      await call.rows.insert({
        tableId: notes.id,
        values: { title: name, firms: [...linked] },
      });
    }
    const made = await copied({ tableId: notes.id, baseId: ids.archive });
    const [two, none, many] = await read(made.tableId);
    expect(listItems(String(two?.firms)).sort()).toEqual([
      "Dupont, SARL",
      "Martin",
    ]);
    expect(none?.firms).toBeNull();
    // What a text cannot hold is cut, and counted.
    expect(String(many?.firms)).toHaveLength(CELL_TEXT_LIMITS.long_text);
    expect(made.report).toEqual({ textsCut: 1 });
  });

  it("says nothing of a field that stays with the table beside its copy", async () => {
    // The other end of a two-way link is not the copy's, and never was.
    const call = owner.call().catalog;
    const { id: tableId } = await call.createTable({
      baseId: ids.sales,
      name: "Two ways",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    await call.addRelation({
      tableId: ids.teams,
      name: "ways",
      label: "Ways",
      kind: "one_to_many",
      targetTableId: tableId,
      twoWay: true,
    });
    expect((await copied({ tableId })).report).toBeUndefined();
    expect(
      (await copied({ tableId, baseId: ids.archive })).report?.fieldsLeft,
    ).toHaveLength(1);
  });

  it("leaves the rows either table gains meanwhile where they are", async () => {
    let copyId = "";
    let raced = false;
    const made = await duplicateTable(db, ownerId, await tableOf(ids.orders), {
      files: emptyStore,
      name: "Raced",
      withData: true,
      into: {
        baseId: ids.archive,
        reader: {
          userId: ownerId,
          bindings: await loadBindings(db, ownerId),
        },
      },
      onCreated: async (_tx, id) => {
        copyId = id;
      },
      onProgress: async (done) => {
        if (done === 0 || raced) return;
        raced = true;
        // Each table gains a row, of the same number.
        const call = owner.call().rows;
        const team = (await read(ids.teams))[0]?.id as string;
        await call.insert({
          tableId: ids.orders,
          values: { title: "Late", team: [team] },
        });
        await call.insert({ tableId: copyId, values: { title: "Theirs" } });
      },
    });
    const rowsMade = await read(made.id);
    expect(rowsMade.map((row) => [row.title, row.team])).toEqual([
      ["First", "Team 1"],
      ["Second", null],
      ["Alone", null],
      ["Theirs", null],
    ]);
    const late = (await read(ids.orders)).find((row) => row.title === "Late");
    await owner.call().rows.deleteMany({
      tableId: ids.orders,
      rowIds: [String(late?.id)],
    });
  });

  it("keeps its name in another base, until a table there has it", async () => {
    const call = owner.call().catalog;
    const { id: baseId } = await call.createBase({ name: "Names" });
    const nameOf = async (name?: string) => {
      const { jobId } = await call.duplicateTable({
        tableId: ids.orders,
        baseId,
        ...(name ? { name } : {}),
      });
      const { input } = await db
        .deleteFrom("jobs")
        .where("id", "=", jobId)
        .returning("input")
        .executeTakeFirstOrThrow();
      return (input as { name: string }).name;
    };
    expect(await nameOf()).toBe("Orders");
    await call.createTable({
      baseId,
      name: "Orders",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    expect(await nameOf()).toBe("Orders (copy)");
    expect(await nameOf("Mine")).toBe("Mine");
    expect(await errorCode(nameOf("Orders"))).toBe("table_already_exists");
  });

  it("goes to no base in the trash", async () => {
    const call = owner.call();
    const { id } = await call.catalog.createBase({ name: "Gone" });
    await call.catalog.deleteBase({ baseId: id });
    expect(
      await errorCode(
        call.catalog.duplicateTable({ tableId: ids.orders, baseId: id }),
      ),
    ).not.toBe("ok");
    expect(await errorCode(copied({ baseId: id }))).not.toBe("ok");
    expect(
      await db
        .selectFrom("dataTables")
        .select("id")
        .where("baseId", "=", id)
        .execute(),
    ).toEqual([]);
  });

  // Its tables are the source's, and none is made there from a copy.
  it("goes to no base whose tables live in a source", async () => {
    const call = owner.call();
    const { id } = await call.catalog.createBase({ name: "Elsewhere" });
    await withAudit(db, { userId: ownerId, source: "test" }, async (tx) => {
      const source = await tx
        .insertInto("sources")
        .values({
          name: "Warehouse",
          engine: "postgres",
          host: "db.example.org",
          port: 5432,
          database: "warehouse",
          username: "reader",
          passwordCiphertext: Buffer.alloc(1),
          passwordNonce: Buffer.alloc(1),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await tx
        .updateTable("bases")
        .set({ homeSourceId: source.id, homeSchema: "home" })
        .where("id", "=", id)
        .execute();
    });
    // Said when it is asked, and by the task if the base changed since.
    const asked = () =>
      call.catalog.duplicateTable({ tableId: ids.orders, baseId: id });
    for (const refused of [asked, () => copied({ baseId: id })]) {
      expect(await errorCode(refused())).toBe("source_home_not_duplicated");
    }
  });
});
