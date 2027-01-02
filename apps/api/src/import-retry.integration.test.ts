/**
 * An import job that stopped is taken up where it stood (ADR 0149), on a
 * real database and a staged file: the runner notes whether it can be
 * and, for one that only adds rows, the lines its batches kept; run again
 * from that note, each line of the file is written once. One by key is
 * taken up from its start, until a line with no key adds a row.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database, JobRow } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "./data/audit-context.js";
import { MAX_COPY_ROWS } from "./data/data-ops.js";
import { stageImport } from "./data/import-staging.js";
import { dropStagedUpload, purgeStagedUploads } from "./data/staged-uploads.js";
import { lastRename } from "./data/option-renames.js";
import { insertBase, insertTable, updateColumn } from "./data/schema-ops.js";
import { DiskStore } from "./files/index.js";
import { jobRunners } from "./job-runners.js";
import { jobCanRetry, JobStoppedAfter } from "./jobs.js";
import { unnoted } from "./jobs.test-helpers.js";
import { createTestDatabase } from "./test-database.js";

const suffix = randomBytes(6).toString("hex");
const LINES = 1_200;
const titles = (blank?: number) =>
  Array.from({ length: LINES }, (_, index) =>
    index + 1 === blank ? "" : `B-${String(index + 1)}`,
  );

describe("an import job taken up where it stood", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let files: DiskStore;
  let runners: ReturnType<typeof jobRunners>;
  let owner = "";
  let baseId = "";

  /** A table of its own, a staged file of its titles, and its job. */
  async function importOf(
    name: string,
    lines: readonly string[],
    keyed: boolean,
  ): Promise<{ job: JobRow; physical: string }> {
    const table = await insertTable(db, owner, {
      baseId,
      name,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "n", label: "N", fieldType: "number" },
      ],
    });
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", table.id)
      .executeTakeFirstOrThrow();
    const importId = await staged(
      name,
      ["Title", "N"],
      lines.map((title, index) => `${title},${String(index + 1)}`),
    );
    const job = await queued(table.id, {
      importId,
      tableId: table.id,
      mapping: [
        { source: 0, column: "title" },
        { source: 1, column: "n" },
      ],
      addOptions: false,
      ...(keyed ? { upsertSource: 0 } : {}),
    });
    return { job, physical: physicalName };
  }

  const staged = async (
    name: string,
    headers: string[],
    lines: readonly string[],
  ): Promise<string> => {
    const folder = await mkdtemp(join(tmpdir(), "import-retry-file-"));
    const path = join(folder, `${name}.csv`);
    const text = `${[headers.join(","), ...lines].join("\n")}\n`;
    await writeFile(path, text);
    return stageImport(db, files, {
      userId: owner,
      filename: `${name}.csv`,
      path,
      size: Buffer.byteLength(text),
      shape: {
        format: "csv",
        headers,
        delimiter: ",",
        headerLine: 1,
        total: lines.length,
      },
    });
  };
  /** An import as it is asked, and begun at once. */
  const queued = async (
    tableId: string,
    input: Record<string, unknown>,
  ): Promise<JobRow> =>
    db
      .insertInto("jobs")
      .values({
        kind: "import",
        userId: owner,
        tableId,
        status: "running",
        attempts: 1,
        input: { ...input, asOf: await lastRename(db, tableId) },
      })
      .returningAll()
      .executeTakeFirstOrThrow();

  /** Runs it until two batches are in, as an instance that stops. */
  const stopAfterTwo = async (job: JobRow) => {
    const stopped = await runners
      .import({
        job,
        making: unnoted,
        progress: async (done) => {
          if (done >= 1_000) throw new Error("the instance stopped");
        },
      })
      .catch((error: unknown) => error);
    expect(stopped).toBeInstanceOf(JobStoppedAfter);
    return db
      .selectFrom("jobs")
      .selectAll()
      .where("id", "=", job.id)
      .executeTakeFirstOrThrow();
  };
  const rowsOf = async (physical: string) =>
    (
      await sql<{ title: string | null }>`select title from ${sql.table(
        physical,
      )}`.execute(db)
    ).rows.map((row) => row.title ?? "");

  beforeAll(async () => {
    const created = await createTestDatabase("import_retry");
    db = created.db;
    close = created.close;
    files = new DiskStore(await mkdtemp(join(tmpdir(), "import-retry-")));
    owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.org`, displayName: "Olive" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, owner, { name: "Library" })).id;
    runners = jobRunners({
      db,
      bus: { publish: async () => undefined } as never,
      files,
      log: () => undefined,
    });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("goes on after the lines it kept, each line once", async () => {
    const { job, physical } = await importOf("Added", titles(), false);
    const after = await stopAfterTwo(job);
    expect(after.checkpoint).toMatchObject({
      resumable: true,
      lines: { line: 1_001, inserted: 1_000, failed: 0 },
    });
    expect(jobCanRetry({ ...after, status: "failed" })).toBe(true);

    const outcome = await runners.import({
      job: after,
      making: unnoted,
      progress: async () => undefined,
    });
    expect(outcome.result).toMatchObject({ inserted: LINES, failed: 0 });
    const kept = await rowsOf(physical);
    expect(kept).toHaveLength(LINES);
    expect(new Set(kept).size).toBe(LINES);
  });

  /** Hours after its file was sent: its deadline is past. */
  const hoursLater = (job: JobRow) =>
    db
      .updateTable("stagedUploads")
      .set({ expiresAt: new Date(Date.now() - 3_600_000) })
      .where("id", "=", (job.input as { importId: string }).importId)
      .execute();
  const fail = (job: JobRow) =>
    db
      .updateTable("jobs")
      .set({ status: "failed" })
      .where("id", "=", job.id)
      .execute();
  const rerun = async (job: JobRow) =>
    runners.import({
      job: await db
        .updateTable("jobs")
        .set((eb) => ({
          status: "running",
          attempts: eb("attempts", "+", 1),
        }))
        .where("id", "=", job.id)
        .returningAll()
        .executeTakeFirstOrThrow(),
      making: unnoted,
      progress: async () => undefined,
    });

  it("still has its file hours later, whatever was purged meanwhile", async () => {
    const { job, physical } = await importOf("Later", titles(), false);
    await stopAfterTwo(job);
    await fail(job);
    await hoursLater(job);
    await purgeStagedUploads(db, files, () => undefined);

    const outcome = await rerun(job);
    expect(outcome.result).toMatchObject({ inserted: LINES, failed: 0 });
    const kept = await rowsOf(physical);
    expect(kept).toHaveLength(LINES);
    expect(new Set(kept).size).toBe(LINES);
  });

  it.each([
    ["Gone", (id: string) => dropStagedUpload(db, files, id)],
    [
      "Lost",
      // Its line is there, and the store has lost the file.
      async (id: string) => {
        const { fileKey } = await db
          .selectFrom("stagedUploads")
          .select("fileKey")
          .where("id", "=", id)
          .executeTakeFirstOrThrow();
        await files.delete(fileKey);
      },
    ],
  ])("says what to leave out once its file is %s", async (name, lose) => {
    const { job, physical } = await importOf(name, titles(), false);
    await stopAfterTwo(job);
    await fail(job);
    await lose((job.input as { importId: string }).importId);

    // It kept what it had: the failure says so, with what it was.
    const failure = await rerun(job).catch((error: unknown) => error);
    expect(
      failure instanceof JobStoppedAfter ? failure.failure : failure,
    ).toMatchObject({ code: "import_file_gone" });
    expect(await rowsOf(physical)).toHaveLength(1_000);
    const after = await db
      .selectFrom("jobs")
      .selectAll()
      .where("id", "=", job.id)
      .executeTakeFirstOrThrow();
    expect(after.checkpoint).toMatchObject({
      resumable: false,
      lines: { inserted: 1_000 },
    });
    expect(jobCanRetry({ ...after, status: "failed" })).toBe(false);
  });

  it("by key, starts over, and each line finds the row it wrote", async () => {
    const { job, physical } = await importOf("Keyed", titles(), true);
    const after = await stopAfterTwo(job);
    expect(after.checkpoint).toEqual({
      resumable: true,
      written: { inserted: 1_000, updated: 0 },
    });
    expect(jobCanRetry({ ...after, status: "failed" })).toBe(true);

    const outcome = await runners.import({
      job: after,
      making: unnoted,
      progress: async () => undefined,
    });
    expect(outcome.result).toMatchObject({
      inserted: 200,
      updated: 0,
      unchanged: 1_000,
    });
    const kept = await rowsOf(physical);
    expect(kept).toHaveLength(LINES);
    expect(new Set(kept).size).toBe(LINES);
  });

  it("by key, is not offered again for a table of more rows than it can match", async () => {
    const { job, physical } = await importOf("Vast", ["B-1"], true);
    await withAudit(
      db,
      { userId: owner, tableId: job.tableId ?? "", source: "web" },
      (tx) =>
        sql`insert into ${sql.table(physical)} (title)
            select 'T-' || i from generate_series(1, ${MAX_COPY_ROWS + 1}) i`.execute(
          tx,
        ),
    );
    await expect(
      runners.import({
        job,
        making: unnoted,
        progress: async () => undefined,
      }),
    ).rejects.toMatchObject({ code: "key_too_many_rows" });
    const after = await db
      .selectFrom("jobs")
      .selectAll()
      .where("id", "=", job.id)
      .executeTakeFirstOrThrow();
    // The same file would meet the same table.
    expect(jobCanRetry({ ...after, status: "failed" })).toBe(false);
  });

  describe("once an option its lines name was renamed", () => {
    const PRIVATE = [{ from: "Secret", to: "Private" }];
    const options = (...names: string[]) => ({
      options: names.map((name) => ({ name, color: "gray" })),
    });
    /** One line in three each, and a name that the list lacks at the end. */
    const states = Array.from({ length: LINES }, (_, index) =>
      index === LINES - 1 ? "Late" : ["Secret", "Open", "secret"][index % 3],
    );
    const NOW = new Map([
      ["Secret", "Private"],
      ["secret", "Private"],
    ]);

    type Asked = {
      /** The field is there, or made by the import or with its table. */
      state?: "there" | "made" | "made with the table";
      addOptions?: boolean;
      /** Rows are found by this field. */
      key?: "title" | "state";
    };
    const importOfStates = async (name: string, asked: Asked) => {
      const { state = "there", addOptions = false, key } = asked;
      const { id } = await insertTable(db, owner, {
        baseId,
        name,
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          ...(state === "made"
            ? []
            : [
                {
                  name: "state",
                  label: "State",
                  fieldType: "single_select" as const,
                  config: options(
                    ...(state === "there" ? ["Open", "Secret"] : ["Option"]),
                  ),
                },
              ]),
        ],
      });
      const table = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
      const importId = await staged(
        name,
        ["Title", "State"],
        states.map((value, index) => `T-${String(index)},${value ?? ""}`),
      );
      const create = { label: "State", fieldType: "single_select" };
      const job = await queued(id, {
        importId,
        tableId: id,
        mapping: [
          {
            source: 0,
            ...(state === "made with the table"
              ? { create: { label: "Title", fieldType: "text" } }
              : { column: "title" }),
          },
          {
            source: 1,
            ...(state === "there" ? { column: "state" } : { create }),
          },
        ],
        addOptions,
        ...(key ? { upsertSource: key === "title" ? 0 : 1 } : {}),
        ...(state === "made with the table"
          ? { created: ["title", "state"] }
          : {}),
      });
      const rename = async () => {
        const list = await listOf(id);
        await updateColumn(db, owner, table, {
          name: "state",
          config: options(...list.map((option) => NOW.get(option) ?? option)),
          optionRenames: PRIVATE,
        });
      };
      const held = async () =>
        (
          await sql<{ state: string | null }>`
            select state from ${sql.table(table.physicalName)}
             order by substr(title, 3)::int
          `.execute(db)
        ).rows.map((row) => row.state);
      return { job, tableId: id, rename, held };
    };
    const listOf = async (tableId: string) => {
      const { config } = await db
        .selectFrom("dataColumns")
        .select("config")
        .where("tableId", "=", tableId)
        .where("name", "=", "state")
        .executeTakeFirstOrThrow();
      return ((config?.options ?? []) as Array<{ name: string }>).map(
        (option) => option.name,
      );
    };
    const goOn = (job: JobRow) =>
      runners.import({ job, making: unnoted, progress: async () => undefined });
    const expected = (late: string | null) =>
      states.map((state = "") =>
        state === "Late" ? late : (NOW.get(state) ?? state),
      );

    it.each([
      { name: "Kept", asked: {}, list: ["Open", "Private"] },
      {
        name: "Kept and added",
        asked: { addOptions: true },
        list: ["Open", "Private", "Late"],
      },
      {
        name: "Kept by key",
        asked: { addOptions: true, key: "title" as const },
        list: ["Open", "Private", "Late"],
      },
      {
        name: "Kept in a field it makes",
        asked: { state: "made" as const },
        list: ["Private", "Open", "Late"],
      },
      {
        name: "Kept in a table it makes",
        asked: { state: "made with the table" as const },
        list: ["Private", "Open", "Late"],
      },
    ])(
      "$name: goes on, each line under the name its option has now",
      async ({ name, asked, list }) => {
        const { job, tableId, rename, held } = await importOfStates(
          name,
          asked,
        );
        const after = await stopAfterTwo(job);
        await rename();
        const { result } = await goOn(after);
        const late = list.includes("Late") ? "Late" : null;
        expect(result).toMatchObject({ failed: late ? 0 : 1 });
        expect(await held()).toEqual(
          expected(late).slice(0, late ? LINES : LINES - 1),
        );
        expect(await listOf(tableId)).toEqual(list);
      },
      60_000,
    );

    it("follows a name given while it waited for its turn", async () => {
      const { job, tableId, rename, held } = await importOfStates("Waited", {
        addOptions: true,
      });
      await rename();
      await goOn(job);
      expect(await held()).toEqual(expected("Late"));
      expect(await listOf(tableId)).toEqual(["Open", "Private", "Late"]);
    }, 60_000);

    it("finds by their new name the rows its first run wrote", async () => {
      const { job, rename, held } = await importOfStates("Found", {
        addOptions: true,
        key: "state",
      });
      const after = await stopAfterTwo(job);
      await rename();
      await goOn(after);
      // One row a state: the lines after the first change it.
      expect((await held()).sort()).toEqual(["Late", "Open", "Private"]);
    }, 60_000);
  });

  it("by key, is not tried again once a line with no key added a row", async () => {
    const { job } = await importOf("Unkeyed", titles(7), true);
    const after = await stopAfterTwo(job);
    expect(after.checkpoint).toMatchObject({ resumable: false });
    expect(jobCanRetry({ ...after, status: "failed" })).toBe(false);
  });
});
