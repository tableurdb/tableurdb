/**
 * What a new row takes where its writer says nothing (ADR 0254), through the
 * real router on a migrated database: the day, the instant and the person of
 * every way to make a row, a field whose value its writer may not choose,
 * and the rows a field with a default finds when it is added.
 */
import { randomBytes } from "node:crypto";
import type { CellValue } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { importIntoTable } from "../data/import-commit.js";
import { rowsSource } from "../data/import-request.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { quietDeps } from "../public-api/callers.test-helpers.js";
import { createRecords, saveRecords } from "../public-api/operations.js";
import type { Actor } from "../public-api/types.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  joinBase,
  makeTokenHolders,
  plainBrowsers,
  sessionCalls,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
/** No hour of the day is the same day in both. */
const EAST = "Pacific/Kiritimati";
const WEST = "Pacific/Pago_Pago";

const dayIn = (timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" }).format(
    new Date(),
  );

/** The code and detail of a refusal, or "ok". */
async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
    return "ok";
  } catch (error) {
    const { code, detail } =
      (error as { cause?: { code?: string; detail?: string } }).cause ?? {};
    return { code, detail };
  }
}

describe("what a new row takes where its writer says nothing", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const browsers = plainBrowsers(() => db);
  const page = browsers();
  const session = sessionCalls(browsers, () => db);
  const ids = { owner: "", editor: "", ruled: "" };
  const tokens = { owner: "", editor: "", ruled: "" };
  let baseId = "";

  const as = (who: keyof typeof ids) =>
    page.call({ authorization: `Bearer ${tokens[who]}` });
  const read = async (tableId: string) =>
    (await as("owner").rows.read({ tableId, limit: 50 })).rows as Array<
      Record<string, unknown>
    >;
  const add = (
    tableId: string,
    values: Record<string, CellValue>,
    timeZone = "UTC",
    who: keyof typeof ids = "owner",
  ) => as(who).rows.insert({ tableId, values, timeZone });

  /** A table of tasks, dated and given to whoever adds them. */
  const tasks = async (
    name: string,
    more: { required?: boolean; max?: string } = {},
  ) =>
    (
      await insertTable(db, ids.owner, {
        baseId,
        name,
        columns: [
          { name: "title", label: "Title", fieldType: "text", unique: true },
          {
            name: "due",
            label: "Due",
            fieldType: "date",
            required: more.required ?? false,
            config: {
              defaultValue: "today",
              ...(more.max ? { max: more.max } : {}),
            },
          },
          {
            name: "seen",
            label: "Seen",
            fieldType: "datetime",
            config: { defaultValue: "now" },
          },
          {
            name: "lead",
            label: "Lead",
            fieldType: "user",
            required: more.required ?? false,
            config: { defaultValue: "me" },
          },
        ],
      })
    ).id;

  beforeAll(async () => {
    const created = await createTestDatabase("field_defaults");
    db = created.db;
    close = created.close;
    await makeTokenHolders(db, ids, tokens, suffix);
    await writeSettings(db, ids.owner, { mfaScope: "admins" });
    baseId = (await insertBase(db, ids.owner, { name: "Studio" })).id;
    await joinBase(db, { baseId, userId: ids.editor, role: "editor" });
    await joinBase(db, { baseId, userId: ids.ruled, role: "editor" });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("dates it in its writer's zone, and gives it to them", async () => {
    const tableId = await tasks("Tasks");
    const before = Date.now();
    await add(tableId, { title: "East" }, EAST);
    await add(tableId, { title: "West" }, WEST, "editor");
    const rows = await read(tableId);
    expect(rows).toMatchObject([
      { title: "East", due: dayIn(EAST), lead: [ids.owner] },
      { title: "West", due: dayIn(WEST), lead: [ids.editor] },
    ]);
    for (const row of rows) {
      const seen = Date.parse(String(row.seen));
      expect(seen).toBeGreaterThanOrEqual(before);
      expect(seen).toBeLessThanOrEqual(Date.now());
    }
  });

  it("leaves alone what the writer says, emptiness included", async () => {
    const tableId = await tasks("Said");
    await add(tableId, { title: "Said", due: "2020-02-29", lead: null });
    expect(await read(tableId)).toMatchObject([
      { title: "Said", due: "2020-02-29", lead: null },
    ]);
  });

  it("fills a required field, unless the field refuses the day", async () => {
    const required = await tasks("Required", { required: true });
    expect(await refusal(add(required, { title: "A" }))).toBe("ok");
    expect(
      await refusal(add(required, { title: "B", lead: null })),
    ).toMatchObject({ code: "value_required", detail: "Lead" });
    const past = { max: "2020-12-31" };
    const late = await tasks("Late", { required: true, ...past });
    expect(await refusal(add(late, { title: "A" }))).toMatchObject({
      code: "value_required",
      detail: "Due",
    });
    const free = await tasks("Free", past);
    await add(free, { title: "A" });
    expect(await read(free)).toMatchObject([{ due: null, lead: [ids.owner] }]);
  });

  it("gives it in fields its writer may only read", async () => {
    const tableId = await tasks("Ruled");
    await narrowOn(db, ids.owner, {
      tableId,
      userId: ids.ruled,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "lead", op: "has_any_of", value: ["me"] }],
      },
      columns: [
        { column: "title", access: "write" },
        { column: "due", access: "read" },
        { column: "lead", access: "read" },
      ],
    });
    expect(
      await refusal(
        add(tableId, { title: "Chosen", due: "2020-01-01" }, "UTC", "ruled"),
      ),
    ).not.toBe("ok");
    await add(tableId, { title: "Mine" }, EAST, "ruled");
    expect(await read(tableId)).toMatchObject([
      { title: "Mine", due: dayIn(EAST), lead: [ids.ruled] },
    ]);
  });

  it("gives a form's answer its day, and nobody", async () => {
    const tableId = await tasks("Asked", { required: true });
    const owner = await session(ids.owner);
    const form = await owner.catalog.createView({
      tableId,
      name: "Ask",
      viewType: "form",
      config: { form: { fields: [{ column: "title" }] } },
    });
    const { token } = await owner.catalog.createShare({ viewId: form.id });
    await page.call().share.submit({
      token,
      values: { title: "Chair" },
      timeZone: WEST,
    });
    expect(await read(tableId)).toMatchObject([
      { title: "Chair", due: dayIn(WEST), lead: null },
    ]);
  });

  it("has a form ask for a required day its field no longer takes", async () => {
    const tableId = await tasks("Past", { required: true, max: "2020-12-31" });
    const owner = await session(ids.owner);
    const form = await owner.catalog.createView({
      tableId,
      name: "Ask",
      viewType: "form",
      config: { form: { fields: [{ column: "title" }] } },
    });
    const { token } = await owner.catalog.createShare({ viewId: form.id });
    const { view, columns } = await page.call().share.open({ token });
    expect(columns.map(({ name }) => name)).toEqual(["title", "due"]);
    expect(view?.config.form?.fields).toEqual([
      { column: "title" },
      { column: "due", required: true },
    ]);
    await page.call().share.submit({
      token,
      values: { title: "Chair", due: "2020-02-29" },
      timeZone: WEST,
    });
    expect(await read(tableId)).toMatchObject([
      { title: "Chair", due: "2020-02-29", lead: null },
    ]);
  });

  it("gives it to the records of the API, made or saved by their key", async () => {
    const tableId = await tasks("Synced");
    const { email } = await db
      .selectFrom("users")
      .select("email")
      .where("id", "=", ids.editor)
      .executeTakeFirstOrThrow();
    const actor = {
      user: { id: ids.editor, email, displayName: "editor" },
      bindings: await loadBindings(db, ids.editor),
    } as unknown as Actor;
    const deps = quietDeps(db);
    await createRecords(deps, actor, tableId, {
      records: [{ fields: { title: "Made", due: "2020-01-01" } }],
    });
    await saveRecords(deps, actor, tableId, {
      key: "title",
      records: [{ fields: { title: "Made" } }, { fields: { title: "Saved" } }],
    });
    expect(await read(tableId)).toMatchObject([
      { title: "Made", due: "2020-01-01", lead: [ids.editor] },
      { title: "Saved", due: dayIn("UTC"), lead: [ids.editor] },
    ]);
  });

  it("dates a program's records where the instance is", async () => {
    const tableId = await tasks("Programs");
    const { email } = await db
      .selectFrom("users")
      .select("email")
      .where("id", "=", ids.editor)
      .executeTakeFirstOrThrow();
    const actor = {
      user: { id: ids.editor, email, displayName: "editor" },
      bindings: await loadBindings(db, ids.editor),
    } as unknown as Actor;
    const days: string[] = [];
    try {
      for (const defaultTimeZone of [EAST, WEST]) {
        await writeSettings(db, ids.owner, { defaultTimeZone });
        days.push(dayIn(defaultTimeZone));
        await createRecords(quietDeps(db), actor, tableId, {
          records: [{ fields: { title: defaultTimeZone } }],
        });
      }
      // Whoever says where they are is still read there.
      await add(tableId, { title: "Said" }, EAST);
    } finally {
      await writeSettings(db, ids.owner, { defaultTimeZone: "UTC" });
    }
    expect(await read(tableId)).toMatchObject([
      { title: EAST, due: days[0] },
      { title: WEST, due: days[1] },
      { title: "Said", due: days[0] },
    ]);
  });

  it("gives it to a file's rows, in the fields the file does not hold", async () => {
    const tableId = await tasks("Imported", { required: true });
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const result = await importIntoTable(db, {
      userId: ids.editor,
      table,
      source: rowsSource(["Title"], [["Lamp"], ["Desk"]]),
      mapping: [{ source: 0, column: "title" }],
      timeZone: EAST,
      canManage: false,
      addOptions: false,
      eventKey: `import:defaults-${suffix}`,
    });
    expect(result).toMatchObject({ inserted: 2, failed: 0 });
    expect(await read(tableId)).toMatchObject([
      { title: "Lamp", due: dayIn(EAST), lead: [ids.editor] },
      { title: "Desk", due: dayIn(EAST), lead: [ids.editor] },
    ]);
  });

  it("writes nothing on the rows a new field finds", async () => {
    const { id: tableId } = await insertTable(db, ids.owner, {
      baseId,
      name: "Older",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    await add(tableId, { title: "Before" });
    for (const [name, fieldType, defaultValue] of [
      ["stage", "text", "Open"],
      ["ready", "boolean", true],
      ["due", "date", "today"],
      ["lead", "user", "me"],
    ] as const) {
      await as("owner").catalog.addColumn({
        tableId,
        name,
        label: name,
        fieldType,
        config: { defaultValue },
      });
    }
    await add(tableId, { title: "After" });
    expect(await read(tableId)).toMatchObject([
      { title: "Before", stage: null, ready: null, due: null, lead: null },
      {
        title: "After",
        stage: "Open",
        ready: true,
        due: dayIn("UTC"),
        lead: [ids.owner],
      },
    ]);
  });

  it("stops once the setting is taken away, and starts on a field there was", async () => {
    const tableId = await tasks("Changed");
    const set = (name: string, config: Record<string, string>) =>
      as("owner").catalog.updateColumn({ tableId, name, config });
    await set("due", {});
    await set("lead", {});
    await add(tableId, { title: "Bare" });
    await set("due", { defaultValue: "today" });
    await add(tableId, { title: "Dated" });
    expect(await read(tableId)).toMatchObject([
      { title: "Bare", due: null, lead: null },
      { title: "Dated", due: dayIn("UTC"), lead: null },
    ]);
  });
});
