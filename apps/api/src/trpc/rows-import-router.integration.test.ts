/**
 * A file staged by an import's preview, then committed through the real
 * router on a migrated database: the job it queues writes the file's rows,
 * into a table that exists or one made from the file for whoever manages
 * the base. Someone else's file, a column past the file's, and what the
 * caller's role does not give are refused, and queue nothing.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVENT_COLUMNS, madeNames } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { stageImport } from "../data/import-staging.js";
import type { Env } from "../env.js";
import { DiskStore } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import { claimJob, runJob } from "../jobs.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
const LINES = ["Title,Pages", "Dune,412", "Emma,474"];

describe("an import committed", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let files: DiskStore;
  let folder = "";
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const owner = browser();
  const editor = browser();
  const viewer = browser();
  const ids: Record<string, string> = {};
  let baseId = "";
  let tableId = "";
  let serial = 0;

  const account = (who: string) => ({
    email: `${who}-${suffix}@example.org`,
    displayName: who,
    password: PASSWORD,
  });

  /** What the preview leaves: the file kept for its uploader, and its shape. */
  async function staged(who: string): Promise<string> {
    serial += 1;
    const path = join(folder, `books-${String(serial)}.csv`);
    const text = `${LINES.join("\n")}\n`;
    await writeFile(path, text);
    return stageImport(db, files, {
      userId: ids[who] ?? "",
      filename: "books.csv",
      path,
      size: Buffer.byteLength(text),
      shape: {
        format: "csv",
        headers: ["Title", "Pages"],
        delimiter: ",",
        headerLine: 1,
        total: LINES.length - 1,
      },
    });
  }

  /** The queue's worker, taking the job up and running it to its end. */
  async function work(jobId: string) {
    const { bus } = recordingBus();
    const log = () => undefined;
    const job = await claimJob(db, jobId);
    if (!job) throw new Error("the job was not queued");
    return runJob(
      { db, bus, files, log },
      job,
      jobRunners({ db, bus, files, log }).import,
      new AbortController().signal,
    );
  }

  const importsOf = async (who: string) =>
    (
      await db
        .selectFrom("jobs")
        .select("id")
        .where("kind", "=", "import")
        .where("userId", "=", ids[who] ?? "")
        .execute()
    ).length;

  const titles = async (inTable: string) =>
    (await owner.call().rows.read({ tableId: inTable, limit: 100 })).rows.map(
      (row) => [row.title, row.pages],
    );

  beforeAll(async () => {
    const created = await createTestDatabase("rows_import_router");
    db = created.db;
    close = created.close;
    folder = await mkdtemp(join(tmpdir(), "import-commit-"));
    files = new DiskStore(await mkdtemp(join(tmpdir(), "import-store-")));
    await owner.signUpFirst(account("owner"));
    await enrollTotp(owner);
    ids.owner = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", account("owner").email)
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await owner.call().catalog.createBase({ name: "Library" })).id;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Books",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "pages", label: "Pages", fieldType: "number" },
        ],
      })
    ).id;
    for (const [page, who, role] of [
      [editor, "editor", "editor"],
      [viewer, "viewer", "viewer"],
    ] as const) {
      ids[who] = await signUpProved(page, db, account(who));
      await joinBase(db, { baseId, userId: ids[who] ?? "", role });
    }
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("queues an import into a table that exists, whose job writes the file's rows", async () => {
    const committed = await editor.call().rows.importCommit({
      importId: await staged("editor"),
      target: { kind: "existing", tableId },
      mapping: [
        { source: 0, column: "title" },
        { source: 1, column: "pages" },
      ],
    });
    expect(committed.tableId).toBe(tableId);
    expect(
      await editor.call().jobs.get({ jobId: committed.jobId }),
    ).toMatchObject({ kind: "import", status: "queued" });
    expect(await titles(tableId)).toEqual([]);

    await work(committed.jobId);
    expect(
      await editor.call().jobs.get({ jobId: committed.jobId }),
    ).toMatchObject({ status: "done" });
    expect(await titles(tableId)).toEqual([
      ["Dune", "412"],
      ["Emma", "474"],
    ]);
  });

  it("writes an option renamed while the job waits under its new name", async () => {
    const options = (...names: string[]) => ({
      options: names.map((name) => ({ name, color: "gray" })),
    });
    const { id: listed } = await owner.call().catalog.createTable({
      baseId,
      name: "Titles held",
      columns: [
        {
          name: "title",
          label: "Title",
          fieldType: "single_select",
          config: options("Dune", "Emma"),
        },
        { name: "pages", label: "Pages", fieldType: "number" },
      ],
    });
    const committed = await owner.call().rows.importCommit({
      importId: await staged("owner"),
      target: { kind: "existing", tableId: listed },
      mapping: [
        { source: 0, column: "title" },
        { source: 1, column: "pages" },
      ],
    });
    await owner.call().catalog.updateColumn({
      tableId: listed,
      name: "title",
      config: options("Dune, the novel", "Emma"),
      optionRenames: [{ from: "Dune", to: "Dune, the novel" }],
    });
    await work(committed.jobId);
    expect(await titles(listed)).toEqual([
      ["Dune, the novel", "412"],
      ["Emma", "474"],
    ]);
  });

  it("makes a new table from the file for who manages the base", async () => {
    const committed = await owner.call().rows.importCommit({
      importId: await staged("owner"),
      target: { kind: "new", baseId, name: "Shelf" },
      mapping: [
        { source: 0, create: { label: "Name", fieldType: "text" } },
        { source: 1, create: { label: "Length", fieldType: "number" } },
      ],
    });
    expect(committed.tableId).not.toBe(tableId);
    const { views } = await owner
      .call()
      .catalog.views({ tableId: committed.tableId });
    expect(views.length).toBeGreaterThan(0);
    await work(committed.jobId);
    const read = await owner
      .call()
      .rows.read({ tableId: committed.tableId, limit: 100 });
    const made = await db
      .selectFrom("dataColumns")
      .select(["name", "label"])
      .where("tableId", "=", committed.tableId)
      .where("label", "in", ["Name", "Length"])
      .orderBy("position")
      .execute();
    expect(made.map((column) => column.label)).toEqual(["Name", "Length"]);
    expect(
      read.rows.map((row) => made.map((column) => row[column.name])),
    ).toEqual([
      ["Dune", "412"],
      ["Emma", "474"],
    ]);
  });

  it("commits no file staged by someone else, nor a column past the file's", async () => {
    const before = await importsOf("editor");
    expect(
      await errorCode(
        editor.call().rows.importCommit({
          importId: await staged("owner"),
          target: { kind: "existing", tableId },
          mapping: [{ source: 0, column: "title" }],
        }),
      ),
    ).toBe("unknown_import");
    expect(
      await errorCode(
        editor.call().rows.importCommit({
          importId: await staged("editor"),
          target: { kind: "existing", tableId },
          mapping: [{ source: 2, column: "title" }],
        }),
      ),
    ).toBe("invalid_mapping");
    expect(await importsOf("editor")).toBe(before);
  });

  it("commits nothing a role does not give: rows to a viewer, a new table or new fields to an editor", async () => {
    const tables = async () =>
      (
        await db
          .selectFrom("dataTables")
          .select("id")
          .where("baseId", "=", baseId)
          .execute()
      ).length;
    const tablesBefore = await tables();
    const before = {
      editor: await importsOf("editor"),
      viewer: await importsOf("viewer"),
    };
    expect(
      await errorCode(
        viewer.call().rows.importCommit({
          importId: await staged("viewer"),
          target: { kind: "existing", tableId },
          mapping: [{ source: 0, column: "title" }],
        }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        editor.call().rows.importCommit({
          importId: await staged("editor"),
          target: { kind: "new", baseId, name: "Not theirs" },
          mapping: [
            { source: 0, create: { label: "Name", fieldType: "text" } },
          ],
        }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        editor.call().rows.importCommit({
          importId: await staged("editor"),
          target: { kind: "existing", tableId },
          mapping: [
            { source: 0, column: "title" },
            { source: 1, create: { label: "Length", fieldType: "number" } },
          ],
        }),
      ),
    ).toBe("access_denied");
    expect(await importsOf("editor")).toBe(before.editor);
    expect(await importsOf("viewer")).toBe(before.viewer);
    expect(await tables()).toBe(tablesBefore);
  });

  it("refuses a new field whose name is taken before any is made, and queues nothing", async () => {
    const fields = async () =>
      (
        await db
          .selectFrom("dataColumns")
          .select("label")
          .where("tableId", "=", tableId)
          .where("deletedAt", "is", null)
          .orderBy("position")
          .execute()
      ).map((column) => column.label);
    const before = { fields: await fields(), jobs: await importsOf("owner") };
    const text = (label: string) => ({ label, fieldType: "text" as const });
    const refused = async (first: string, second: string) =>
      errorCode(
        owner.call().rows.importCommit({
          importId: await staged("owner"),
          target: { kind: "existing", tableId },
          mapping: [
            { source: 0, create: text(first) },
            { source: 1, create: text(second) },
          ],
        }),
      );
    expect(await refused("Same", "same ")).toBe("column_already_exists");
    expect(await refused("Free", "Pages")).toBe("column_already_exists");
    expect(await fields()).toEqual(before.fields);
    expect(await importsOf("owner")).toBe(before.jobs);
  });

  it("names the lines a rule of the table refuses, and writes the others", async () => {
    const { id: shelf } = await owner.call().catalog.createTable({
      baseId,
      name: "Long reads",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "pages", label: "Pages", fieldType: "number" },
        {
          name: "long",
          label: "Long enough",
          fieldType: "formula",
          formulaSource: "{Pages} >= 450",
          config: { check: true },
        },
      ],
    });
    const committed = await owner.call().rows.importCommit({
      importId: await staged("owner"),
      target: { kind: "existing", tableId: shelf },
      mapping: [
        { source: 0, column: "title" },
        { source: 1, column: "pages" },
      ],
    });
    await work(committed.jobId);
    const job = await owner.call().jobs.get({ jobId: committed.jobId });
    expect(job).toMatchObject({
      status: "done",
      result: {
        inserted: 1,
        failed: 1,
        errors: [{ line: 2, code: "row_check_failed", detail: "Long enough" }],
      },
    });
    expect(await titles(shelf)).toEqual([["Emma", "474"]]);
  });

  it("is the one it began when its answer was lost and it is asked again", async () => {
    const { id: shelf } = await owner.call().catalog.createTable({
      baseId,
      name: "Asked again",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "pages", label: "Pages", fieldType: "number" },
      ],
    });
    const asked = {
      importId: await staged("owner"),
      target: { kind: "existing" as const, tableId: shelf },
      mapping: [
        { source: 0, column: "title" },
        { source: 1, column: "pages" },
      ],
    };
    const first = await owner.call().rows.importCommit(asked);
    expect(await owner.call().rows.importCommit(asked)).toEqual(first);
    await work(first.jobId);
    // Its file went with its last line.
    expect(await owner.call().rows.importCommit(asked)).toEqual(first);
    expect(await titles(shelf)).toHaveLength(2);
  });

  it("makes one table of a file asked for again", async () => {
    const asked = {
      importId: await staged("owner"),
      target: { kind: "new" as const, baseId, name: "Made once" },
      mapping: [
        { source: 0, create: { label: "Title", fieldType: "text" as const } },
      ],
    };
    const first = await owner.call().rows.importCommit(asked);
    expect(await owner.call().rows.importCommit(asked)).toEqual(first);
  });

  /** A calendar of one event, staged as its preview leaves it. */
  async function stagedCalendar(): Promise<string> {
    serial += 1;
    const path = join(folder, `team-${String(serial)}.ics`);
    const text = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:fair",
      "SUMMARY:Fair",
      "DTSTART:20270104T090000Z",
      "DTEND:20270105T170000Z",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n");
    await writeFile(path, text);
    return stageImport(db, files, {
      userId: ids.owner ?? "",
      filename: "team.ics",
      path,
      size: Buffer.byteLength(text),
      shape: {
        format: "ics",
        headers: EVENT_COLUMNS.map((column) => madeNames("en").event[column]),
        headerLine: 1,
        total: 1,
        until: "2027-12-31",
      },
    });
  }

  const viewsOf = async (inTable: string) =>
    (await owner.call().catalog.views({ tableId: inTable })).views;

  it("opens a table made from a calendar on a calendar too", async () => {
    const committed = await owner.call().rows.importCommit({
      importId: await stagedCalendar(),
      target: { kind: "new", baseId, name: "Team" },
      mapping: [
        { source: 0, create: { label: "What", fieldType: "text" } },
        { source: 2, create: { label: "Until", fieldType: "datetime" } },
        { source: 1, create: { label: "From", fieldType: "datetime" } },
      ],
    });
    const views = await viewsOf(committed.tableId);
    expect(views.map((view) => [view.name, view.viewType])).toEqual([
      ["Grid", "grid"],
      ["Calendar", "calendar"],
    ]);
    const [, calendar] = views;
    await work(committed.jobId);
    const { rows } = await owner.call().rows.read({
      tableId: committed.tableId,
      limit: 10,
    });
    const { startColumn = "", endColumn = "" } = calendar?.config ?? {};
    expect(
      [startColumn, endColumn].map((name) =>
        new Date(String(rows[0]?.[name])).toISOString(),
      ),
    ).toEqual(["2027-01-04T09:00:00.000Z", "2027-01-05T17:00:00.000Z"]);
  });

  it("leaves a table of another file, or without a start, to its grid", async () => {
    const books = await owner.call().rows.importCommit({
      importId: await staged("owner"),
      target: { kind: "new", baseId, name: "Dated books" },
      mapping: [
        { source: 0, create: { label: "Title", fieldType: "text" } },
        { source: 1, create: { label: "Pages", fieldType: "date" } },
      ],
    });
    const untimed = await owner.call().rows.importCommit({
      importId: await stagedCalendar(),
      target: { kind: "new", baseId, name: "Titles" },
      mapping: [{ source: 0, create: { label: "What", fieldType: "text" } }],
    });
    for (const { tableId: made } of [books, untimed]) {
      expect((await viewsOf(made)).map((view) => view.viewType)).toEqual([
        "grid",
      ]);
    }
  });
});
