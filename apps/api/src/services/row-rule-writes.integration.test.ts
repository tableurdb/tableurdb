/**
 * A row rule holds for what a row becomes, as for what it was, on a
 * migrated database: a writer neither creates a row outside it nor pushes
 * one out, and a refused write leaves nothing behind (ADR 0112).
 */
import { dayInZone } from "@tableurdb/core";
import { loadBindings } from "../auth/access.js";
import { setTableAcl } from "../data/acl.js";
import { withAudit } from "../data/audit-context.js";
import { setMemberRole } from "../data/members.js";
import { setTableRole } from "../data/sharing.js";
import { randomBytes } from "node:crypto";
import { runStatement, type Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { narrowOn } from "../data/rules.test-helpers.js";
import { importIntoTable } from "../data/import-commit.js";
import { rowsSource } from "../data/import-request.js";
import { listTrash, readPage } from "../data/rows.js";
import { addRelation } from "../data/relations.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { TASKS } from "../queue/jobs.js";
import { transactionEvents } from "../queue/row-events.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  createRows,
  deleteRows,
  findLiveTable,
  loadRowScope,
  moveRows,
  replaceLinks,
  restoreRows,
  updateRows,
} from "./rows.js";

const suffix = randomBytes(6).toString("hex");
const { bus } = recordingBus();
const META = { source: "test" };

describe("a row rule on what is written", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let editor = "";
  let baseId = "";
  let tableId = "";
  let linkedId = "";
  let linkTable = "";
  let target = "";
  let other = "";
  let dealsId = "";

  const deps = () => ({ db, bus, log: () => undefined });
  // Read as each request reads them: the rules ride on the roles.
  const scopeOf = async (id: string, userId = editor) => {
    const table = await findLiveTable(db, id);
    if (!table) throw new Error("no table");
    return loadRowScope(
      db,
      { userId, bindings: await loadBindings(db, userId) },
      table,
    );
  };
  const physical = async (id: string) =>
    (await findLiveTable(db, id))?.physicalName ?? "";
  const stored = async (rowId: string) => {
    const name = await physical(tableId);
    const [row] = await runStatement<{ region: string | null }>(db, {
      text: `select region from "${name}" where id = $1`,
      values: [rowId],
    });
    return row?.region;
  };
  /** The rows a table holds that are not in its trash. */
  const count = async (id: string) => {
    const name = await physical(id);
    const [row] = await runStatement<{ total: string }>(db, {
      text: `select count(*)::text as total from "${name}"`,
      values: [],
    });
    return Number(row?.total ?? 0);
  };
  /** What waits to be told of rows written: webhooks, automations, the bell. */
  const rowEventsQueued = async () => {
    const [row] = await runStatement<{ total: string }>(db, {
      text: "select count(*)::text as total from graphile_worker.jobs where task_identifier = $1",
      values: [TASKS.rowEvents],
    });
    return Number(row?.total ?? 0);
  };

  beforeAll(async () => {
    const created = await createTestDatabase("row_rule_writes");
    db = created.db;
    close = created.close;
    [owner, editor] = (
      await db
        .insertInto("users")
        .values([
          { email: `owner-${suffix}@example.org`, displayName: "Owner" },
          { email: `editor-${suffix}@example.org`, displayName: "Editor" },
        ])
        .returning("id")
        .execute()
    ).map((row) => row.id) as [string, string];
    baseId = (await insertBase(db, owner, { name: "B" })).id;
    await setMemberRole(db, owner, { baseId, userId: editor, role: "editor" });
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Sales",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "region", label: "Region", fieldType: "text" },
        ],
      })
    ).id;
    await narrowOn(db, owner, {
      tableId,
      userId: editor,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "region", op: "is", value: "EU" }],
      },
      columns: [],
    });

    linkedId = (
      await insertTable(db, owner, {
        baseId,
        name: "Targets",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    // Made after the editor's role went table by table: given apart.
    await setTableRole(
      db,
      owner,
      { id: linkedId, baseId },
      { userId: editor },
      "editor",
    );
    [target] = await createRows(
      deps(),
      await scopeOf(linkedId, owner),
      [{ values: { title: "t" } }],
      META,
    ).then((ids) => ids as [string]);
    linkTable = (
      await insertTable(db, owner, {
        baseId,
        name: "Linked",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    await addRelation(db, owner, {
      tableId: linkTable,
      name: "lien",
      kind: "many_to_many",
      targetTableId: linkedId,
    });
    // A table made after the editor's role went table by table gives
    // them nothing until someone gives it (ADR 0131).
    await setTableRole(
      db,
      owner,
      { id: linkTable, baseId },
      { userId: editor },
      "editor",
    );
    await narrowOn(db, owner, {
      tableId: linkTable,
      userId: editor,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "lien", op: "is_not_empty" }],
      },
      columns: [],
    });

    [other] = await createRows(
      deps(),
      await scopeOf(linkedId, owner),
      [{ values: { title: "other" } }],
      META,
    ).then((ids) => ids as [string]);
    dealsId = (
      await insertTable(db, owner, {
        baseId,
        name: "Deals",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "region", label: "Region", fieldType: "text" },
        ],
      })
    ).id;
    await addRelation(db, owner, {
      tableId: dealsId,
      name: "lien",
      kind: "one_to_many",
      targetTableId: linkedId,
    });
    // A table made after the editor's role went table by table gives
    // them nothing until someone gives it (ADR 0131).
    await setTableRole(
      db,
      owner,
      { id: dealsId, baseId },
      { userId: editor },
      "editor",
    );
    await narrowOn(db, owner, {
      tableId: dealsId,
      userId: editor,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "region", op: "is", value: "EU" }],
      },
      columns: [],
    });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("creates a row inside the rule, and refuses one outside it", async () => {
    const scope = await scopeOf(tableId);
    const before = await count(tableId);
    const [inside] = await createRows(
      deps(),
      scope,
      [{ values: { title: "in", region: "EU" } }],
      META,
    );
    expect(await stored(inside ?? "")).toBe("EU");
    await expect(
      createRows(
        deps(),
        scope,
        [{ values: { title: "out", region: "US" } }],
        META,
      ),
    ).rejects.toMatchObject({ code: "row_outside_rule" });
    expect(await count(tableId)).toBe(before + 1);
  });

  it("refuses a whole batch when one of its rows is outside", async () => {
    const scope = await scopeOf(tableId);
    const before = await count(tableId);
    await expect(
      createRows(
        deps(),
        scope,
        [
          { values: { title: "a", region: "EU" } },
          { values: { title: "b", region: "US" } },
        ],
        META,
      ),
    ).rejects.toMatchObject({ code: "row_outside_rule" });
    expect(await count(tableId)).toBe(before);
  });

  it("refuses to push a row out of the rule, and keeps its value", async () => {
    const scope = await scopeOf(tableId);
    const [rowId] = await createRows(
      deps(),
      scope,
      [{ values: { title: "kept", region: "EU" } }],
      META,
    );
    await expect(
      updateRows(
        deps(),
        scope,
        [{ rowId: rowId ?? "", values: { region: "US" } }],
        META,
      ),
    ).rejects.toMatchObject({ code: "row_outside_rule" });
    expect(await stored(rowId ?? "")).toBe("EU");
    await updateRows(
      deps(),
      scope,
      [{ rowId: rowId ?? "", values: { title: "still in" } }],
      META,
    );
  });

  it("leaves someone with no rule free to write anywhere", async () => {
    const scope = await scopeOf(tableId, owner);
    const [rowId] = await createRows(
      deps(),
      scope,
      [{ values: { title: "any", region: "US" } }],
      META,
    );
    expect(await stored(rowId ?? "")).toBe("US");
  });

  it("puts a moved row back beside one of theirs, and names no other", async () => {
    const [above, , row, below] = await createRows(
      deps(),
      await scopeOf(tableId, owner),
      ["EU", "US", "EU", "EU"].map((region) => ({
        values: { title: "order", region },
      })),
      META,
    );
    if (!above || !row || !below) throw new Error("no row");
    const { former } = await moveRows(
      deps(),
      await scopeOf(tableId),
      [row],
      { after: below },
      META,
    );
    expect(former).toEqual({ after: above });
    await expect(
      moveRows(deps(), await scopeOf(tableId), [row], former, META),
    ).resolves.toMatchObject({ former: { after: below } });
  });

  it("asks a rule that reads a link once the new row has its links", async () => {
    const scope = await scopeOf(linkTable);
    const [rowId] = await createRows(
      deps(),
      scope,
      [
        {
          values: { title: "linked" },
          links: [{ column: "lien", targetIds: [target] }],
        },
      ],
      META,
    );
    expect(rowId).toBeTruthy();
  });

  it("leaves nothing of a new row that ends up outside the rule: no row, no trail, no event, no trash", async () => {
    const scope = await scopeOf(linkTable);
    const left = async () => ({
      rows: await count(linkTable),
      trail: (
        await db
          .selectFrom("auditEvents")
          .select((eb) => eb.fn.countAll<string>().as("count"))
          .where("tableId", "=", linkTable)
          .executeTakeFirstOrThrow()
      ).count,
      events: await rowEventsQueued(),
      trash: (
        await listTrash(
          db,
          scope.engine,
          { tableId: linkTable, physicalName: await physical(linkTable) },
          100,
        )
      ).length,
    });
    const before = await left();
    await expect(
      createRows(
        deps(),
        scope,
        [
          {
            values: { title: "no link" },
            links: [{ column: "lien", targetIds: [] }],
          },
        ],
        META,
      ),
    ).rejects.toMatchObject({ code: "row_outside_rule" });
    expect(await left()).toEqual(before);
  });

  it("tells of a new row and its links once, together", async () => {
    /** What the row's latest write is told as, outside. */
    const told = async (rowId: string) => {
      const { xactId } = await db
        .selectFrom("auditEvents")
        .select("xactId")
        .where("recordId", "=", rowId)
        .orderBy("writeOrder", "desc")
        .executeTakeFirstOrThrow();
      const events = await transactionEvents(db, { xact: String(xactId) }, 0);
      return events
        .filter((event) => event.rowId === rowId)
        .map(({ event, columns }) => [event, ...(columns ?? [])]);
    };
    const before = await rowEventsQueued();
    const scope = await scopeOf(linkTable);
    const [rowId = ""] = await createRows(
      deps(),
      scope,
      [
        {
          values: { title: "told once" },
          links: [{ column: "lien", targetIds: [target] }],
        },
      ],
      META,
    );
    expect(await rowEventsQueued()).toBe(before + 1);
    expect(await told(rowId)).toEqual([["insert"]]);
    // Linked later, it is changed.
    await replaceLinks(
      deps(),
      await scopeOf(linkTable, owner),
      rowId,
      { column: "lien", targetIds: [] },
      META,
    );
    expect(await told(rowId)).toEqual([["update", "lien"]]);
  });

  it("refuses to remove the link a rule depends on, and keeps it", async () => {
    const scope = await scopeOf(linkTable);
    const [rowId] = await createRows(
      deps(),
      scope,
      [
        {
          values: { title: "stays" },
          links: [{ column: "lien", targetIds: [target] }],
        },
      ],
      META,
    );
    await expect(
      replaceLinks(
        deps(),
        scope,
        rowId ?? "",
        { column: "lien", targetIds: [] },
        META,
      ),
    ).rejects.toMatchObject({ code: "row_outside_rule" });
    await expect(
      replaceLinks(
        deps(),
        scope,
        rowId ?? "",
        { column: "lien", targetIds: [target] },
        META,
      ),
    ).resolves.toBeUndefined();
  });

  describe("a new row whose link cannot be written", () => {
    const create = async (region: string, targetIds: string[]) =>
      createRows(
        deps(),
        await scopeOf(dealsId),
        [
          {
            values: { title: "deal", region },
            links: [{ column: "lien", targetIds }],
          },
        ],
        META,
      );

    it("leaves nothing behind for a target that does not exist", async () => {
      const before = await count(dealsId);
      await expect(
        create("US", ["00000000-0000-4000-8000-000000000000"]),
      ).rejects.toBeDefined();
      expect(await count(dealsId)).toBe(before);
    });

    it("leaves nothing behind for two targets on a single link", async () => {
      const before = await count(dealsId);
      await expect(create("US", [target, other])).rejects.toMatchObject({
        code: "invalid_link_count",
      });
      expect(await count(dealsId)).toBe(before);
    });

    it("leaves nothing behind for a row inside the rule either", async () => {
      const before = await count(dealsId);
      await expect(create("EU", [target, other])).rejects.toMatchObject({
        code: "invalid_link_count",
      });
      expect(await count(dealsId)).toBe(before);
    });

    it("still creates a row inside the rule with its link", async () => {
      const [rowId] = await create("EU", [target]);
      expect(rowId).toBeTruthy();
    });
  });

  describe("an import by someone who may read more rows than they write", () => {
    // A viewer of the whole base, in a group that edits one region of a
    // table: every row is read, only those of that region are written.
    let reader = "";
    let region = "";
    let group = "";
    const IN_EUROPE = {
      conjunction: "and" as const,
      conditions: [{ column: "region", op: "is" as const, value: "EU" }],
    };

    /** A table of two rows, one in Europe, its group's rule on it. */
    const ruled = async (
      name: string,
      rule: Pick<Parameters<typeof setTableAcl>[2], "rowFilter" | "columns">,
    ) => {
      const { id } = await insertTable(db, owner, {
        baseId,
        name,
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "region", label: "Region", fieldType: "text" },
          { name: "note", label: "Note", fieldType: "text" },
        ],
      });
      await setTableRole(
        db,
        owner,
        { id, baseId },
        { groupId: group },
        "editor",
      );
      await setTableAcl(db, owner, { tableId: id, groupId: group, ...rule });
      await createRows(
        deps(),
        await scopeOf(id, owner),
        [
          { values: { title: "mine", region: "EU" } },
          { values: { title: "theirs", region: "US" } },
        ],
        META,
      );
      return id;
    };
    const importByTitle = async (
      id: string,
      mapped: readonly string[],
      rows: ReadonlyArray<readonly string[]>,
    ) => {
      const scope = await scopeOf(id, reader);
      return importIntoTable(db, {
        userId: reader,
        table: scope.table,
        source: rowsSource(mapped, rows),
        mapping: mapped.map((column, source) => ({ source, column })),
        upsertSource: 0,
        addOptions: false,
        canManage: false,
        eventKey: `test:${randomBytes(4).toString("hex")}`,
        rowScope: () => Promise.resolve(scope.engine),
      });
    };
    /** What an edit of the row titled `title` answers the same person. */
    const edit = async (
      id: string,
      title: string,
      values: Record<string, string>,
    ) => {
      const scope = await scopeOf(id, reader);
      const page = await readPage(
        db,
        scope.engine,
        { limit: 10 },
        { total: false },
      );
      const row = page.rows.find((item) => item.title === title);
      expect(row, "read").toBeDefined();
      return updateRows(
        deps(),
        scope,
        [{ rowId: row?.id ?? "", values }],
        META,
      );
    };
    const held = async (id: string) =>
      runStatement(db, {
        text: `select title, region, note from "${await physical(id)}" order by title`,
        values: [],
      });

    beforeAll(async () => {
      reader = (
        await db
          .insertInto("users")
          .values({
            email: `reader-${suffix}@example.org`,
            displayName: "Reader",
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      await setMemberRole(db, owner, {
        baseId,
        userId: reader,
        role: "viewer",
      });
      group = await withAudit(
        db,
        { userId: owner, source: "test" },
        async (tx) => {
          const { id } = await tx
            .insertInto("groups")
            .values({ displayName: `Europe ${suffix}` })
            .returning("id")
            .executeTakeFirstOrThrow();
          await tx
            .insertInto("groupMembers")
            .values({ groupId: id, userId: reader })
            .execute();
          return id;
        },
      );
      region = await ruled("By region", { rowFilter: IN_EUROPE, columns: [] });
    });

    it("refuses on its line the row an edit is refused", async () => {
      await expect(edit(region, "theirs", { region: "EU" })).rejects.toThrow(
        expect.objectContaining({ code: "access_denied" }),
      );
      // Sent with others, it is named by its place, changed or deleted.
      const { rows } = await readPage(
        db,
        (await scopeOf(region, owner)).engine,
        { limit: 10 },
        { total: false },
      );
      const both = ["mine", "theirs"].map(
        (title) => rows.find((row) => row.title === title)?.id ?? "",
      );
      const scope = await scopeOf(region, reader);
      for (const sent of [both, [...both].reverse()]) {
        const named = {
          code: "access_denied",
          record: sent.indexOf(both[1] ?? ""),
        };
        await expect(
          updateRows(
            deps(),
            scope,
            sent.map((rowId) => ({ rowId, values: { note: "x" } })),
            META,
          ),
        ).rejects.toMatchObject(named);
        await expect(
          deleteRows(deps(), scope, sent, META),
        ).rejects.toMatchObject(named);
      }
      const result = await importByTitle(
        region,
        ["title", "region", "note"],
        [
          ["mine", "EU", "changed"],
          ["theirs", "EU", "changed"],
        ],
      );
      expect(result).toMatchObject({ inserted: 0, updated: 1, failed: 1 });
      expect(result.errors).toEqual([
        expect.objectContaining({ line: 3, code: "access_denied" }),
      ]);
      expect(await held(region)).toEqual([
        { title: "mine", region: "EU", note: "changed" },
        { title: "theirs", region: "US", note: null },
      ]);
    });

    it("refuses a field on the rows where it may not be written", async () => {
      const fields = await ruled("By field", {
        rowFilter: null,
        columns: [
          { column: "title", access: "write" },
          { column: "region", access: "write" },
          { column: "note", access: "write", rows: IN_EUROPE },
        ],
      });
      await expect(
        edit(fields, "theirs", { region: "EU", note: "changed" }),
      ).rejects.toThrow(expect.objectContaining({ code: "access_denied" }));
      // Moving the row to where the field may be written gives no right to
      // it, and the line beside is kept.
      const result = await importByTitle(
        fields,
        ["title", "region", "note"],
        [
          ["theirs", "EU", "changed"],
          ["mine", "EU", "changed"],
        ],
      );
      expect(result.errors).toEqual([
        expect.objectContaining({ line: 2, code: "access_denied" }),
      ]);
      expect(result).toMatchObject({ inserted: 0, updated: 1, failed: 1 });
      expect(await held(fields)).toEqual([
        { title: "mine", region: "EU", note: "changed" },
        { title: "theirs", region: "US", note: null },
      ]);
      // Another field of the same row is theirs to write.
      expect(
        await importByTitle(fields, ["title", "region"], [["theirs", "CH"]]),
      ).toMatchObject({ updated: 1, failed: 0 });
    });
  });

  describe("an import by someone under a row rule", () => {
    const importFile = async (
      rows: ReadonlyArray<readonly string[]>,
      upsertSource?: number,
    ) => {
      const scope = await scopeOf(tableId);
      return importIntoTable(db, {
        userId: editor,
        table: scope.table,
        source: rowsSource(["title", "region"], rows),
        mapping: [
          { source: 0, column: "title" },
          { source: 1, column: "region" },
        ],
        upsertSource,
        addOptions: false,
        canManage: false,
        eventKey: `test:${randomBytes(4).toString("hex")}`,
        rowScope: () => Promise.resolve(scope.engine),
      });
    };
    const titled = async (title: string) => {
      const name = await physical(tableId);
      return runStatement<{ id: string; region: string | null }>(db, {
        text: `select id, region from "${name}" where title = $1`,
        values: [title],
      });
    };

    it("refuses a line outside the rule and writes the others", async () => {
      const before = await count(tableId);
      const result = await importFile([
        ["import in", "EU"],
        ["import out", "US"],
        ["import in too", "EU"],
      ]);
      expect(result).toMatchObject({ inserted: 2, updated: 0, failed: 1 });
      expect(result.errors).toEqual([
        expect.objectContaining({ line: 3, code: "row_outside_rule" }),
      ]);
      expect(await count(tableId)).toBe(before + 2);
      expect(await titled("import out")).toEqual([]);
    });

    it("updates a key inside the rule, and refuses one outside", async () => {
      await createRows(
        deps(),
        await scopeOf(tableId, owner),
        [
          { values: { title: "key in", region: "EU" } },
          { values: { title: "key out", region: "US" } },
        ],
        META,
      );
      const result = await importFile(
        [
          ["key in", "EU"],
          ["key out", "EU"],
        ],
        0,
      );
      expect(result).toMatchObject({ inserted: 0, unchanged: 1, failed: 1 });
      expect(result.errors).toEqual([
        expect.objectContaining({ line: 3, code: "access_denied" }),
      ]);
      expect((await titled("key out"))[0]?.region).toBe("US");
    });

    it("refuses a key whose line would push its row out", async () => {
      await createRows(
        deps(),
        await scopeOf(tableId),
        [{ values: { title: "key moved", region: "EU" } }],
        META,
      );
      const result = await importFile([["key moved", "US"]], 0);
      expect(result).toMatchObject({ inserted: 0, updated: 0, failed: 1 });
      expect(result.errors).toEqual([
        expect.objectContaining({ line: 2, code: "row_outside_rule" }),
      ]);
      expect((await titled("key moved"))[0]?.region).toBe("EU");
    });
  });

  it("restores a row of theirs only inside their rule as it stands", async () => {
    const sales = await scopeOf(tableId);
    const [kept = ""] = await createRows(
      deps(),
      sales,
      [{ values: { title: "back", region: "EU" } }],
      META,
    );
    await deleteRows(deps(), sales, [kept], META);
    const restored = await restoreRows(deps(), sales, [kept], META);
    expect(restored.ids).toEqual([kept]);
    // Deleted again, then their rule narrows to another region.
    await deleteRows(deps(), sales, [kept], META);
    await narrowOn(db, owner, {
      tableId,
      userId: editor,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "region", op: "is", value: "US" }],
      },
      columns: [],
    });
    await expect(
      restoreRows(deps(), await scopeOf(tableId), [kept], META),
    ).rejects.toMatchObject({ code: "row_outside_rule" });
    expect(await stored(kept)).toBeUndefined();
  });

  it("reads its day where the instance is, for a read as for a write, whatever zone is named", async () => {
    // No hour is the same day in both.
    const here = "Pacific/Kiritimati";
    const there = "Pacific/Pago_Pago";
    const today = (zone: string) => dayInZone(new Date(), zone);
    const { id: shifts } = await insertTable(db, owner, {
      baseId,
      name: "Shifts",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "day", label: "Day", fieldType: "date" },
      ],
    });
    await setTableRole(
      db,
      owner,
      { id: shifts, baseId },
      { userId: editor },
      "editor",
    );
    await setTableAcl(db, owner, {
      tableId: shifts,
      userId: editor,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "day", op: "is", value: { mode: "today" } }],
      },
      columns: [],
    });
    const [ours = ""] = await createRows(
      deps(),
      await scopeOf(shifts, owner),
      [here, there].map((zone) => ({
        values: { title: zone, day: today(zone) },
      })),
      META,
    );
    await writeSettings(db, owner, { defaultTimeZone: here });
    try {
      for (const timeZone of [here, there, "UTC"]) {
        const { rows } = await readPage(
          db,
          (await scopeOf(shifts)).engine,
          { limit: 10, timeZone },
          { total: false },
        );
        expect(rows.map((row) => row.title)).toEqual([here]);
      }
      const write = async (values: Record<string, string>) =>
        updateRows(
          deps(),
          await scopeOf(shifts),
          [{ rowId: ours, values }],
          META,
        ).then(
          () => "ok",
          (error: unknown) => (error as { code?: string }).code,
        );
      expect(await write({ title: "Seen" })).toBe("ok");
      expect(await write({ day: today(there) })).toBe("row_outside_rule");
    } finally {
      await writeSettings(db, owner, { defaultTimeZone: "UTC" });
    }
  });
});
