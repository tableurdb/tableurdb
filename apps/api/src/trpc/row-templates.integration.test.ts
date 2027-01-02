/**
 * What a new row may start from (ADR 0228), through the real router: who
 * writes one, what each person sees of it, and what becomes of its values
 * when the table changes, is copied, or a field goes for good.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "@tableurdb/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApiToken } from "../auth/tokens.js";
import { setTableAcl } from "../data/acl.js";
import { withAudit } from "../data/audit-context.js";
import { importBaseSnapshot } from "../data/base-snapshot.js";
import { duplicateTable } from "../data/data-ops.js";
import { freeFormerNames } from "../data/former-fields.test-helpers.js";
import { grantMember, revokeMember, splitBaseRole } from "../data/members.js";
import { addColumn, insertBase, insertTable } from "../data/schema-ops.js";
import { snapshotOf } from "../data/snapshot.test-helpers.js";
import { purgeItem, trashColumn } from "../data/trash.js";
import { DiskStore } from "../files/disk.js";
import { findLiveTable } from "../services/rows.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { emptyStore } from "../files/store.test-helpers.js";
import { errorCode, plainBrowsers } from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

/** Every field theirs but the cost: a rule hides what it does not name. */
const COST_HIDDEN = [
  ...["title", "effort", "who", "doc", "kind"].map((column) => ({
    column,
    access: "write" as const,
  })),
  { column: "cost", access: "hide" as const },
];

describe("row templates", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let folder = "";
  const page = plainBrowsers(() => db)();
  const people = { owner: "", editor: "", viewer: "" };
  const tokens = { owner: "", editor: "", viewer: "" };
  type Who = keyof typeof people;
  let baseId = "";
  let tableId = "";

  const as = (who: Who) =>
    page.call({ authorization: `Bearer ${tokens[who]}` });
  const list = async (who: Who, of = tableId) =>
    (await as(who).catalog.rowTemplates({ tableId: of })).templates;
  const make = (name: string, values: Record<string, unknown>, who: Who) =>
    as(who).catalog.createRowTemplate({
      tableId,
      name,
      values: values as Record<string, string>,
    });
  const row = async (id = tableId) => {
    const table = await findLiveTable(db, id);
    if (!table) throw new Error("no table");
    return table;
  };
  const clear = async () => {
    for (const { id } of await list("owner")) {
      await as("owner").catalog.deleteRowTemplate({ templateId: id });
    }
  };

  beforeAll(async () => {
    const created = await createTestDatabase("row_templates");
    db = created.db;
    close = created.close;
    folder = await mkdtemp(join(tmpdir(), "tableurdb-templates-"));
    for (const who of Object.keys(people) as Who[]) {
      people[who] = (
        await db
          .insertInto("users")
          .values({ email: `${who}-${suffix}@example.org`, displayName: who })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      tokens[who] = (
        await createApiToken(db, people[who], who, { days: 1 })
      ).token;
    }
    await writeSettings(db, people.owner, { mfaScope: "admins" });
    baseId = (await insertBase(db, people.owner, { name: "Desk" })).id;
    tableId = (
      await insertTable(db, people.owner, {
        baseId,
        name: "Requests",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "effort", label: "Effort", fieldType: "number" },
          { name: "cost", label: "Cost", fieldType: "number" },
          { name: "who", label: "Who", fieldType: "user" },
          { name: "doc", label: "Doc", fieldType: "attachment" },
          {
            name: "kind",
            label: "Kind",
            fieldType: "single_select",
            config: {
              options: [
                { name: "Bug", color: "red" },
                { name: "Idea", color: "blue" },
              ],
            },
          },
        ],
      })
    ).id;
    for (const role of ["editor", "viewer"] as const) {
      await grantMember(db, people.owner, {
        baseId,
        email: `${role}-${suffix}@example.org`,
        role,
      });
      await splitBaseRole(db, people.owner, { baseId, userId: people[role] });
      await setTableAcl(db, people.owner, {
        tableId,
        userId: people[role],
        rowFilter: null,
        columns: COST_HIDDEN,
        viewIds: null,
      });
    }
  }, 120_000);

  afterEach(clear);

  afterAll(async () => {
    await close?.();
    await rm(folder, { recursive: true, force: true });
  });

  it("is written by who manages the views, and found by name by who reads", async () => {
    await make("Idea", { kind: "Idea" }, "editor");
    await make("Bug", { kind: "Bug", effort: 3, title: " " }, "owner");
    expect(await errorCode(make("Mine", { kind: "Bug" }, "viewer"))).toBe(
      "access_denied",
    );
    expect(
      (await list("viewer")).map(({ name, values }) => [name, values]),
    ).toEqual([
      ["Bug", { kind: "Bug", effort: 3 }],
      ["Idea", { kind: "Idea" }],
    ]);
    expect(await errorCode(make("Bug", {}, "owner"))).toBe(
      "row_template_already_exists",
    );
  });

  it("refuses a value its field would refuse, a file and an unknown field", async () => {
    expect(await errorCode(make("A", { effort: "many" }, "owner"))).toBe(
      "invalid_cell",
    );
    expect(await errorCode(make("A", { doc: ["some-key"] }, "owner"))).toBe(
      "invalid_attachment",
    );
    expect(await errorCode(make("A", { nowhere: "x" }, "owner"))).toBe(
      "unknown_column",
    );
    expect(await list("owner")).toEqual([]);
  });

  it("tells nobody of a field hidden from them, and keeps what it puts there", async () => {
    const { id } = await make("Bug", { cost: 900, effort: 1 }, "owner");
    expect((await list("editor"))[0]?.values).toEqual({ effort: 1 });
    expect(await errorCode(make("B", { cost: 1 }, "editor"))).toBe(
      "unknown_column",
    );
    await as("editor").catalog.updateRowTemplate({
      templateId: id,
      name: "Defect",
      values: { title: "New", effort: null },
    });
    expect(await list("owner")).toEqual([
      { id, name: "Defect", values: { title: "New", cost: 900 } },
    ]);
    // Nor does the trail, which more people read than the field.
    const trail = await db
      .selectFrom("auditEvents")
      .select(["oldValue", "newValue"])
      .where("catalogTable", "=", "row_templates")
      .where("tableId", "=", tableId)
      .execute();
    expect(trail.length).toBeGreaterThan(1);
    expect(JSON.stringify(trail)).toContain('"cost"');
    // Looked for as a value, wherever it would be kept: the text of the
    // trail holds identifiers and instants, which may spell any digits.
    const holds = (kept: unknown): boolean =>
      kept === 900 ||
      kept === "900" ||
      (typeof kept === "object" &&
        kept !== null &&
        Object.values(kept).some(holds));
    expect(holds(trail)).toBe(false);
    expect(JSON.stringify(trail)).not.toContain("field_values");
  });

  it("says nothing to who is limited to some views", async () => {
    await make("Bug", { kind: "Bug" }, "owner");
    const view = await withAudit(
      db,
      { userId: people.owner, tableId, source: "web" },
      (tx) =>
        tx
          .insertInto("views")
          .values({ tableId, name: "Titles", viewType: "grid", config: {} })
          .returning("id")
          .executeTakeFirstOrThrow(),
    );
    const limit = (viewIds: string[] | null) =>
      setTableAcl(db, people.owner, {
        tableId,
        userId: people.editor,
        rowFilter: null,
        columns: COST_HIDDEN,
        viewIds,
      });
    await limit([view.id]);
    expect(await list("editor")).toEqual([]);
    expect(await errorCode(make("Mine", { kind: "Bug" }, "editor"))).toBe(
      "access_denied",
    );
    await limit(null);
  });

  it("leaves out what a field no longer takes, and fills nothing under a name used again", async () => {
    await make("Bug", { kind: "Bug", effort: 2 }, "owner");
    const { id: columnId } = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", "effort")
      .executeTakeFirstOrThrow();
    await trashColumn(db, people.owner, await row(), "effort");
    expect((await list("owner"))[0]?.values).toEqual({ kind: "Bug" });
    await purgeItem(
      { db, files: new DiskStore(folder), log: () => undefined },
      { kind: "column", id: columnId, actorId: people.owner },
    );
    await freeFormerNames(db);
    await addColumn(db, people.owner, tableId, {
      name: "effort",
      label: "Effort",
      fieldType: "number",
    });
    expect((await list("owner"))[0]?.values).toEqual({ kind: "Bug" });
  });

  it("follows an option renamed, and forgets one taken away", async () => {
    await make("Bug", { kind: "Bug", title: "Bug" }, "owner");
    const options = (...names: string[]) => ({
      options: names.map((name) => ({ name, color: "gray" })),
    });
    const change = (
      names: string[],
      optionRenames?: Array<{ from: string; to: string }>,
    ) =>
      as("owner").catalog.updateColumn({
        tableId,
        name: "kind",
        config: options(...names),
        optionRenames,
      });
    await change(["Defect", "Idea"], [{ from: "Bug", to: "Defect" }]);
    expect((await list("owner"))[0]?.values).toEqual({
      kind: "Defect",
      title: "Bug",
    });
    await change(["Idea"]);
    expect((await list("owner"))[0]?.values).toEqual({ title: "Bug" });
    await change(["Bug", "Idea"]);
  });

  it("leaves out a person who no longer reaches the base", async () => {
    const email = `guest-${suffix}@example.org`;
    const { id: guest } = await db
      .insertInto("users")
      .values({ email, displayName: "guest" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await grantMember(db, people.owner, { baseId, email, role: "viewer" });
    const values = { who: [guest], title: "Visit" };
    await make("Visit", values, "owner");
    expect((await list("owner"))[0]?.values).toEqual(values);
    await revokeMember(db, people.owner, { baseId, userId: guest });
    expect((await list("owner"))[0]?.values).toEqual({ title: "Visit" });
  });

  it("follows its table in a copy and in a base's file, people left out", async () => {
    await make("Bug", { kind: "Bug", who: [people.owner] }, "owner");
    expect((await list("owner"))[0]?.values).toHaveProperty("who");
    const copy = await duplicateTable(db, people.owner, await row(), {
      files: emptyStore,
      name: "Requests again",
      withData: false,
    });
    const expected = [
      expect.objectContaining({ name: "Bug", values: { kind: "Bug" } }),
    ];
    expect(await list("owner", copy.id)).toEqual(expected);

    const files = new DiskStore(folder);
    const written = await snapshotOf(db, files, baseId, { withData: true });
    const imported = await importBaseSnapshot(
      db,
      files,
      people.owner,
      written.snapshot,
      { readLines: written.readLines, maxRows: 1_000 },
    ).finally(() => written.close());
    const tables = await db
      .selectFrom("dataTables")
      .select("id")
      .where("baseId", "=", imported.baseId)
      .execute();
    expect(tables).toHaveLength(2);
    for (const { id } of tables) {
      expect(await list("owner", id)).toEqual(expected);
    }
  });

  it("holds fifty at most", async () => {
    for (let index = 0; index < 50; index += 1) {
      await make(`T${String(index)}`, {}, "owner");
    }
    expect(await errorCode(make("One more", {}, "owner"))).toBe(
      "too_many_row_templates",
    );
  });
});
