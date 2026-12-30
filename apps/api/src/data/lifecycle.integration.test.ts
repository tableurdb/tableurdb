/**
 * Jobs, the trash, and job authors against a real database: the behavior
 * the unit tests used to check through fakes of the query builder.
 */
import { randomBytes, randomUUID } from "node:crypto";
import {
  AppError,
  BASE_TEMPLATES,
  type ColumnDefinition,
  findTemplate,
  formFields,
  LOCALES,
  localizeTemplate,
  madeNames,
  JOB_RUNS,
} from "@tableurdb/core";
import type { Database, JobRow } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { authorTable } from "../job-runners.js";
import { JobStoppedAfter, runJob } from "../jobs.js";
import { mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiskStore, isMark } from "../files/index.js";
import { sweepOrphanFiles } from "../files/sweep.js";
import { exportKey } from "../storage.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { noFiles } from "../jobs.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import { runRows, withAudit } from "./audit-context.js";
import {
  copyStagedImport,
  dropStagedImport,
  loadStagedImport,
  stageImport,
} from "./import-staging.js";
import { purgeStagedUploads } from "./staged-uploads.js";
import { insertRows, setRowStatus, signRow, updateRows } from "./rows.js";
import { insertBase, insertTable } from "./schema-ops.js";
import {
  dueTrashItems,
  listTrash,
  purgeItem,
  restoreColumn,
  trashBase,
  trashColumn,
  trashTable,
} from "./trash.js";
import { writeSettings } from "../settings.js";
import {
  createView,
  listViews,
  loadView,
  trashView,
  updateView,
} from "./views.js";
import { loadEngine } from "./engine.js";
import { applyTemplate, duplicateColumn } from "./data-ops.js";
import { storeAttachment } from "../attachments.js";
import { readPage } from "./rows.js";
import { ownerOf } from "./views.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

describe("jobs, trash, and authors", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let viewer = "";

  beforeAll(async () => {
    const created = await createTestDatabase("lifecycle");
    db = created.db;
    close = created.close;
    const people = await db
      .insertInto("users")
      .values([
        { email: `owner-${suffix}@example.com`, displayName: "Owner" },
        { email: `viewer-${suffix}@example.com`, displayName: "Viewer" },
      ])
      .returning("id")
      .execute();
    owner = people[0]?.id ?? "";
    viewer = people[1]?.id ?? "";
  });

  afterAll(async () => {
    await close?.();
  });

  async function runningJob(attempts = 1): Promise<JobRow> {
    const job = await db
      .insertInto("jobs")
      .values({
        kind: "export",
        userId: owner,
        input: {},
        status: "running",
        attempts,
        startedAt: new Date(),
        leaseUntil: new Date(Date.now() + 60_000),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return job;
  }

  const live = new AbortController().signal;

  describe("runJob", () => {
    it("records progress and finishes with the runner's result", async () => {
      const job = await runningJob();
      const { bus, published } = recordingBus();
      const finished = await runJob(
        { db, bus, files: noFiles, log: vi.fn() },
        job,
        async ({ progress }) => {
          await progress(0, 2);
          await progress(1);
          return { result: { rows: 2 } };
        },
        live,
      );
      expect(finished).toMatchObject({
        status: "done",
        result: { rows: 2 },
        progressDone: 2,
        progressTotal: 2,
      });
      expect(published.at(0)).toMatchObject({
        channel: `grid:${owner}`,
        message: { type: "job", jobId: job.id, status: "running", total: 2 },
      });
      expect(published.at(-1)?.message).toMatchObject({ status: "done" });
    });

    it("keeps what a job kept when the instance stops it for good", async () => {
      const job = await runningJob(JOB_RUNS);
      const stopping = new AbortController();
      stopping.abort();
      const finished = await runJob(
        {
          db,
          bus: recordingBus().bus,
          files: noFiles,
          log: vi.fn(),
        },
        job,
        async ({ progress }) => {
          try {
            await progress(1, 2);
          } catch (error) {
            throw new JobStoppedAfter(error, { inserted: 500 });
          }
          return {};
        },
        stopping.signal,
      );
      expect(finished).toMatchObject({
        status: "failed",
        errorCode: "interrupted",
        result: { inserted: 500 },
      });
    });

    it("stops at the next report once the author cancelled", async () => {
      const job = await runningJob();
      await db
        .updateTable("jobs")
        .set({ cancelRequested: true })
        .where("id", "=", job.id)
        .execute();
      const { bus } = recordingBus();
      const finished = await runJob(
        { db, bus, files: noFiles, log: vi.fn() },
        job,
        async ({ progress }) => {
          await progress(1, 10);
          return {};
        },
        live,
      );
      expect(finished).toMatchObject({ status: "cancelled", error: null });
    });

    it("fails with a public message, and hides internal errors", async () => {
      const log = vi.fn();
      const { bus } = recordingBus();
      const first = await runJob(
        { db, bus, files: noFiles, log },
        await runningJob(),
        () => Promise.reject(new AppError("too_many_rows")),
        live,
      );
      expect(first).toMatchObject({
        status: "failed",
        error: "Too many rows",
        errorCode: "too_many_rows",
      });
      expect(log).not.toHaveBeenCalled();
      const second = await runJob(
        { db, bus, files: noFiles, log },
        await runningJob(),
        () => Promise.reject(new Error("connect ECONNREFUSED 10.0.0.3:5432")),
        live,
      );
      expect(second).toMatchObject({
        error: "Internal error",
        errorCode: "internal_error",
      });
      expect(log).toHaveBeenCalledOnce();
    });

    it("puts a job back on the queue when the worker stops, a few times", async () => {
      const stopping = new AbortController();
      stopping.abort();
      const { bus, published } = recordingBus();
      const stopped = async (attempts: number) =>
        runJob(
          { db, bus, files: noFiles, log: vi.fn() },
          await runningJob(attempts),
          async ({ progress }) => {
            await progress(1, 5);
            return {};
          },
          stopping.signal,
        );
      expect(await stopped(1)).toMatchObject({
        status: "queued",
        attempts: 1,
        error: null,
        progressDone: 0,
        leaseUntil: null,
      });
      expect(published.at(-1)?.message).toMatchObject({ status: "queued" });
      expect(await stopped(JOB_RUNS)).toMatchObject({
        status: "failed",
        error: "Interrupted",
      });
    });

    it("refuses a kind without a runner", async () => {
      const { bus } = recordingBus();
      const finished = await runJob(
        { db, bus, files: noFiles, log: vi.fn() },
        await runningJob(),
        undefined,
        live,
      );
      expect(finished).toMatchObject({ error: "Invalid job" });
    });
  });

  describe("identifiers", () => {
    it("gives catalog and user rows UUIDv7 ids that sort by creation", async () => {
      const first = (await insertBase(db, owner, { name: "First" })).id;
      const second = (await insertBase(db, owner, { name: "Second" })).id;
      const table = await insertTable(db, owner, {
        baseId: second,
        name: "Items",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      const version = (id: string) => id.charAt(14);
      expect([first, second, table.id].map(version)).toEqual(["7", "7", "7"]);
      // Time-ordered: the 48-bit millisecond prefix never goes back.
      expect(first.slice(0, 13) <= second.slice(0, 13)).toBe(true);
      const physical = await db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", table.id)
        .executeTakeFirstOrThrow();
      const row = await withAudit(
        db,
        { userId: owner, tableId: table.id, source: "web" },
        (tx) =>
          runRows(tx, {
            text: `insert into "${physical.physicalName}" ("title") values ('a') returning "id"`,
            values: [],
          }),
      );
      expect(version(String(row[0]?.id))).toBe("7");
    });
  });

  /** Stages a small CSV file, as the preview route does. */
  async function stageCsv(files: DiskStore, name: string): Promise<string> {
    const folder = await mkdtemp(join(tmpdir(), "tableurdb-staging-"));
    const path = join(folder, name);
    await writeFile(path, "a\n1\n");
    return stageImport(db, files, {
      userId: owner,
      filename: name,
      path,
      size: 4,
      shape: {
        format: "csv",
        headers: ["a"],
        delimiter: ",",
        headerLine: 1,
        total: 1,
      },
    });
  }

  describe("staged uploads", () => {
    it("returns an upload to its owner only, until it is dropped or expires", async () => {
      const files = new DiskStore(
        await mkdtemp(join(tmpdir(), "tableurdb-files-")),
      );
      const id = await stageCsv(files, "a.csv");
      const staged = await loadStagedImport(db, id, owner);
      expect(staged.shape.headers).toEqual(["a"]);
      const copy = join(await mkdtemp(join(tmpdir(), "tableurdb-copy-")), "a");
      await copyStagedImport(db, files, staged, copy);
      expect(await readFile(copy, "utf8")).toBe("a\n1\n");
      await expect(loadStagedImport(db, id, viewer)).rejects.toThrow(
        "Unknown import",
      );
      await dropStagedImport(db, files, id);
      await expect(loadStagedImport(db, id, owner)).rejects.toThrow(
        "Unknown import",
      );
      const expired = await stageCsv(files, "b.csv");
      await db
        .updateTable("stagedUploads")
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where("id", "=", expired)
        .execute();
      await expect(loadStagedImport(db, expired, owner)).rejects.toThrow(
        "Unknown import",
      );
      expect(await purgeStagedUploads(db, files, () => undefined)).toBe(1);
      const left: string[] = [];
      for await (const entry of files.list()) left.push(entry.key);
      expect(left).toEqual([]);
    });
  });

  describe("orphan files", () => {
    it("deletes old files no row names, and keeps the rest", async () => {
      const root = await mkdtemp(join(tmpdir(), "tableurdb-files-"));
      const files = new DiskStore(root);
      const baseId = (await insertBase(db, owner, { name: "Files" })).id;
      const table = await insertTable(db, owner, {
        baseId,
        name: "Docs",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      const put = (key: string) =>
        files.put(key, Buffer.from(key), "application/octet-stream");

      const attachment = `att${"k".repeat(32)}`;
      const thumbnail = `att${"t".repeat(32)}`;
      const lostAttachment = `att${"l".repeat(32)}`;
      const young = `att${"y".repeat(32)}`;
      for (const key of [attachment, thumbnail, lostAttachment, young])
        await put(key);
      await db
        .insertInto("attachments")
        .values({
          key: attachment,
          tableId: table.id,
          filename: "a.png",
          mime: "image/png",
          size: 1,
          thumbKey: thumbnail,
          createdBy: owner,
        })
        .execute();

      const job = await runningJob();
      const exported = exportKey(job.id);
      await put(exported);
      await db
        .updateTable("jobs")
        .set({ fileKey: exported })
        .where("id", "=", job.id)
        .execute();
      const lostExport = `exports/${randomUUID()}`;
      await put(lostExport);

      const stagedId = await stageCsv(files, "a.csv");
      const staged = await db
        .selectFrom("stagedUploads")
        .select("fileKey")
        .where("id", "=", stagedId)
        .executeTakeFirstOrThrow();
      const lostStaged = `staged/${randomUUID()}`;
      await put(lostStaged);

      const old = new Date(Date.now() - 3 * 86_400_000);
      for (const key of [
        attachment,
        thumbnail,
        lostAttachment,
        exported,
        lostExport,
        staged.fileKey,
        lostStaged,
      ])
        await utimes(join(root, key), old, old);

      const orphans: string[] = [];
      const onError = vi.fn();
      const dry = await sweepOrphanFiles(
        { db, files },
        { dryRun: true, onOrphan: (key) => orphans.push(key), onError },
      );
      expect(dry).toMatchObject({ checked: 7, removed: 0, tidied: 0 });
      expect(dry.kept).toMatchObject({ count: 3, shared: false });
      expect(orphans.sort()).toEqual(
        [lostAttachment, lostExport, lostStaged].sort(),
      );
      const listed = async () => {
        const keys: string[] = [];
        for await (const entry of files.list()) keys.push(entry.key);
        return keys.sort();
      };
      expect(await listed()).toHaveLength(8);

      expect(
        await sweepOrphanFiles({ db, files }, { force: true, onError }),
      ).toMatchObject({ removed: 3, kept: null });
      expect((await listed()).filter((key) => !isMark(key))).toEqual(
        [attachment, thumbnail, young, exported, staged.fileKey].sort(),
      );
      expect(onError).not.toHaveBeenCalled();
    });
  });

  describe("trash", () => {
    it("stamps who deleted a base, and refuses one already in the trash", async () => {
      const baseId = (await insertBase(db, owner, { name: "Trashed" })).id;
      await trashBase(db, owner, baseId);
      const base = await db
        .selectFrom("bases")
        .select(["deletedAt", "deletedBy"])
        .where("id", "=", baseId)
        .executeTakeFirstOrThrow();
      expect(base.deletedBy).toBe(owner);
      expect(base.deletedAt).toBeInstanceOf(Date);
      await expect(trashBase(db, owner, baseId)).rejects.toThrow("No row");
    });

    it("keeps the last shared view of a table, and purges a trashed one", async () => {
      const baseId = (await insertBase(db, owner, { name: "Views" })).id;
      const tableId = (
        await insertTable(db, owner, {
          baseId,
          name: "Items",
          columns: [{ name: "title", label: "Title", fieldType: "text" }],
        })
      ).id;
      const [first] = await db
        .selectFrom("views")
        .selectAll()
        .where("tableId", "=", tableId)
        .execute();
      if (!first) throw new Error("no default view");
      await expect(trashView(db, owner, first)).rejects.toThrow("Invalid view");
      const { engine } = await loadEngine(db, tableId, () => true);
      const second = await createView(db, engine, owner, {
        tableId,
        name: "Second",
        viewType: "grid",
        ownerId: null,
      });
      await trashView(db, owner, first);
      await expect(loadView(db, first.id)).rejects.toThrow("Unknown view");
      const deps = {
        db,
        files: new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-"))),
        log: vi.fn(),
      };
      expect(
        await purgeItem(deps, { kind: "view", id: first.id, actorId: owner }),
      ).toBe(true);
      expect(
        await purgeItem(deps, { kind: "view", id: second.id, actorId: owner }),
      ).toBe(false);
    });
  });

  describe("a view and a field in the trash", () => {
    /** A base of one table of these fields, and that table. */
    const tableOf = async (
      name: string,
      columns: readonly ColumnDefinition[],
    ) => {
      const baseId = (await insertBase(db, owner, { name })).id;
      const { id } = await insertTable(db, owner, { baseId, name, columns });
      return db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
    };
    /** What the owner's own writes to that table run with. */
    const asOwner = (table: Awaited<ReturnType<typeof tableOf>>) => ({
      userId: owner,
      tableId: table.id,
      physicalName: table.physicalName,
      baseId: table.baseId,
      reason: null,
      source: "test",
    });
    const engineOf = async (tableId: string) =>
      (await loadEngine(db, tableId, () => true)).engine;

    it("keeps a field a signed row holds a value in, and purges an empty one", async () => {
      const table = await tableOf("Reviewed", [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "remark", label: "Remark", fieldType: "text" },
        { name: "unused", label: "Unused", fieldType: "text" },
      ]);
      const tableId = table.id;
      const [rowId] = await insertRows(
        db,
        await engineOf(tableId),
        asOwner(table),
        [{ title: "a", remark: "as signed" }],
      );
      for (const status of ["submitted", "locked"] as const) {
        await setRowStatus(db, {
          userId: owner,
          role: "owner",
          table,
          rowId: rowId ?? "",
          status,
        });
      }
      await signRow(db, {
        userId: owner,
        table,
        rowId: rowId ?? "",
        meaning: "Reviewed",
      });
      await trashColumn(db, owner, table, "remark");
      await trashColumn(db, owner, table, "unused");
      const idOf = async (name: string) =>
        (
          await db
            .selectFrom("dataColumns")
            .select("id")
            .where("tableId", "=", tableId)
            .where("name", "=", name)
            .executeTakeFirstOrThrow()
        ).id;
      const deps = {
        db,
        files: new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-"))),
        log: vi.fn(),
      };
      const remark = await idOf("remark");
      expect(
        await purgeItem(deps, { kind: "column", id: remark, actorId: owner }),
      ).toBe(false);
      expect(deps.log).toHaveBeenCalledOnce();
      expect(await idOf("remark")).toBe(remark);
      expect(
        await purgeItem(deps, {
          kind: "column",
          id: await idOf("unused"),
          actorId: owner,
        }),
      ).toBe(true);
    });

    it("keeps the files another field holds when a field of files is purged", async () => {
      const table = await tableOf("Scans", [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "scan", label: "Scan", fieldType: "attachment" },
      ]);
      const files = new DiskStore(
        await mkdtemp(join(tmpdir(), "tableurdb-files-")),
      );
      const stored = (filename: string) =>
        storeAttachment(db, files, {
          tableId: table.id,
          userId: owner,
          filename,
          bytes: Buffer.from(filename),
        });
      const [kept, own] = [await stored("kept.txt"), await stored("own.txt")];
      const [rowId] = await insertRows(
        db,
        await engineOf(table.id),
        asOwner(table),
        [{ title: "a", scan: [kept.key] }],
      );
      // The field copied with its values: both now name the same file.
      const copy = await duplicateColumn(db, owner, table, "scan");
      await updateRows(db, await engineOf(table.id), asOwner(table), [
        { rowId: rowId ?? "", values: { [copy.name]: [kept.key, own.key] } },
      ]);
      // The original in the trash as well: it may come back, with its file.
      await trashColumn(db, owner, table, "scan");
      await trashColumn(db, owner, table, copy.name);
      const copyId = (
        await db
          .selectFrom("dataColumns")
          .select("id")
          .where("tableId", "=", table.id)
          .where("name", "=", copy.name)
          .executeTakeFirstOrThrow()
      ).id;
      expect(
        await purgeItem(
          { db, files, log: vi.fn() },
          { kind: "column", id: copyId, actorId: owner },
        ),
      ).toBe(true);
      // The original's file is still there; the copy's own went.
      expect(await files.open(kept.key)).toBeDefined();
      expect(await files.open(own.key)).toBeUndefined();
    });

    it("keeps the field's place, settings, colours and conditions in a view saved meanwhile", async () => {
      const tableId = (
        await tableOf("Items", [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "remark", label: "Remark", fieldType: "text" },
          { name: "size", label: "Size", fieldType: "number" },
        ])
      ).id;
      const view = await db
        .selectFrom("views")
        .selectAll()
        .where("tableId", "=", tableId)
        .executeTakeFirstOrThrow();
      const { engine } = await loadEngine(db, tableId, () => true);
      const onRemark = { column: "remark", op: "is_not_empty" } as const;
      const onSize = { column: "size", op: "gt", value: 3 } as const;
      const rules = [
        {
          color: "red" as const,
          filter: { conjunction: "and" as const, conditions: [onRemark] },
        },
        {
          color: "blue" as const,
          filter: {
            conjunction: "and" as const,
            conditions: [onSize, onRemark],
          },
        },
      ];
      const showIf = {
        conjunction: "and" as const,
        conditions: [onRemark],
      };
      await updateView(db, engine, ownerOf(owner), view, {
        patch: {
          fieldOrder: ["title", "remark", "size"],
          hiddenFields: ["remark"],
          sort: [{ column: "remark", direction: "desc" }],
          color: { mode: "rules", rules },
          form: { fields: [{ column: "title" }, { column: "size", showIf }] },
        },
      });
      const table = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow();
      await trashColumn(db, owner, table, "remark");

      // Saved as the person sees it, without the field.
      const [seen] = await listViews(db, tableId, owner);
      expect(seen?.config.fieldOrder).toEqual(["title", "size"]);
      expect(seen?.config.color?.rules).toEqual([
        { color: "blue", filter: { conjunction: "and", conditions: [onSize] } },
      ]);
      expect(seen?.config.form?.fields?.[1]?.showIf?.conditions).toEqual([]);
      const live = await loadEngine(db, tableId, () => true);
      const painted = {
        color: "green" as const,
        filter: { conjunction: "and" as const, conditions: [onSize] },
      };
      await updateView(
        db,
        live.engine,
        ownerOf(owner),
        await loadView(db, view.id),
        {
          patch: {
            fieldOrder: ["size", "title"],
            hiddenFields: null,
            sort: null,
            color: {
              mode: "rules",
              rules: [...(seen?.config.color?.rules ?? []), painted],
            },
            form: {
              fields: formFields(seen?.config.form?.fields).map((field) =>
                field.column === "title" ? { ...field, label: "Name" } : field,
              ),
            },
          },
        },
      );

      const remark = await db
        .selectFrom("dataColumns")
        .select("id")
        .where("tableId", "=", tableId)
        .where("name", "=", "remark")
        .executeTakeFirstOrThrow();
      await restoreColumn(db, owner, remark.id);
      const [back] = await listViews(db, tableId, owner);
      expect(back?.config.fieldOrder).toEqual(["size", "title", "remark"]);
      expect(back?.config.hiddenFields).toEqual(["remark"]);
      expect(back?.config.sort).toEqual([
        { column: "remark", direction: "desc" },
      ]);
      expect(back?.config.color?.rules).toEqual([...rules, painted]);
      expect(back?.config.form?.fields).toEqual([
        { column: "title", label: "Name" },
        { column: "size", showIf },
      ]);
    });
  });

  describe("a template", () => {
    it("makes a base in the asker's language, its links and formulas working", async () => {
      const template = findTemplate("crm");
      if (!template) throw new Error("no CRM template");
      const baseId = (await insertBase(db, owner, { name: "CRM" })).id;
      const [companies, , deals] = await applyTemplate(
        db,
        owner,
        baseId,
        template,
        madeNames("fr"),
        new Date("2026-06-28T12:00:00Z"),
      );
      const tables = await db
        .selectFrom("dataTables")
        .select("name")
        .where("baseId", "=", baseId)
        .orderBy("position")
        .execute();
      expect(tables.map((table) => table.name)).toEqual([
        "Entreprises",
        "Contacts",
        "Affaires",
      ]);
      const read = async (tableId: string | undefined) => {
        const { engine } = await loadEngine(db, tableId ?? "", () => true);
        const page = await readPage(
          db,
          engine,
          { limit: 10 },
          { total: false },
        );
        return { engine, rows: page.rows };
      };
      const company = await read(companies);
      const total = company.engine.table.columns.find(
        (column) => column.label === "Montant total",
      );
      expect(total?.fieldType).toBe("rollup");
      const acme = company.rows.find((row) => row.name === "Acme");
      expect(String(acme?.[total?.name ?? ""])).toBe("48000");
      expect(company.rows.map((row) => row.industry)).toContain("Industrie");
      const deal = await read(deals);
      const weighted = deal.engine.table.columns.find(
        (column) => column.label === "Montant pondéré",
      );
      const line = deal.rows.find((row) => row.title === "Ligne de production");
      expect(String(line?.[weighted?.name ?? ""])).toBe("28800");
      expect(line?.stage).toBe("Proposition");
      // Its dates are counted from the day the base is made: this deal
      // closes four days later, in the month after.
      expect(line?.expected_close).toBe("2026-07-02");
      const views = await db
        .selectFrom("views")
        .select("name")
        .where("tableId", "=", deals ?? "")
        .orderBy("position")
        .execute();
      expect(views.map((view) => view.name)).toEqual([
        "Grille",
        "Pipeline",
        "Échéances",
      ]);
    });

    it("makes a view that names a link the template makes", async () => {
      const baseId = (await insertBase(db, owner, { name: "Orders" })).id;
      const [orders] = await applyTemplate(
        db,
        owner,
        baseId,
        {
          id: "orders",
          name: "Orders",
          description: "Orders and who placed them",
          tables: [
            {
              key: "orders",
              name: "Orders",
              columns: [{ name: "title", label: "Title", fieldType: "text" }],
              rows: [{ title: "First" }, { title: "Second" }],
              views: [
                {
                  name: "Placed",
                  viewType: "grid",
                  config: {
                    filter: {
                      conjunction: "and",
                      conditions: [{ column: "buyer", op: "is_not_empty" }],
                    },
                  },
                },
              ],
            },
            {
              key: "people",
              name: "People",
              columns: [{ name: "name", label: "Name", fieldType: "text" }],
              rows: [{ name: "Ada" }],
            },
          ],
          links: [
            {
              from: "orders",
              to: "people",
              label: "Buyer",
              inverseLabel: "Orders",
              name: "buyer",
              inverseName: "orders",
              multiple: false,
              rows: [[0, 0]],
            },
          ],
        },
        madeNames("en"),
      );
      const views = await db
        .selectFrom("views")
        .select(["name", "config"])
        .where("tableId", "=", orders ?? "")
        .orderBy("position")
        .execute();
      expect(views.map((view) => view.name)).toEqual(["Grid", "Placed"]);
      expect(views[1]?.config).toMatchObject({
        filter: { conditions: [{ column: "buyer", op: "is_not_empty" }] },
      });
      const { engine } = await loadEngine(db, orders ?? "", () => true);
      const page = await readPage(
        db,
        engine,
        {
          limit: 10,
          filter: {
            conjunction: "and",
            conditions: [{ column: "buyer", op: "is_not_empty" }],
          },
        },
        { total: false },
      );
      expect(page.rows.map((row) => row.title)).toEqual(["First"]);
    });

    it.each(BASE_TEMPLATES.map((template) => [template.id, template] as const))(
      "makes %s whole in each language: rows, links, fields, views",
      async (id, template) => {
        for (const locale of LOCALES) {
          const baseId = (
            await insertBase(db, owner, { name: `${id} ${locale}` })
          ).id;
          const ids = await applyTemplate(
            db,
            owner,
            baseId,
            template,
            madeNames(locale),
          );
          expect(ids).toHaveLength(template.tables.length);
          const tableOf = (key: string) =>
            ids[template.tables.findIndex((table) => table.key === key)] ?? "";
          for (const [index, table] of template.tables.entries()) {
            const tableId = ids[index] ?? "";
            const { engine } = await loadEngine(db, tableId, () => true);
            const page = await readPage(
              db,
              engine,
              { limit: 100 },
              { total: false },
            );
            expect(page.rows, `${id} ${table.key}`).toHaveLength(
              table.rows?.length ?? 0,
            );
            const views = await db
              .selectFrom("views")
              .select("viewType")
              .where("tableId", "=", tableId)
              .orderBy("position")
              .execute();
            expect(views.map((view) => view.viewType)).toEqual([
              "grid",
              ...(table.views ?? []).map((view) => view.viewType),
            ]);
          }
          for (const link of template.links ?? []) {
            const { engine } = await loadEngine(
              db,
              tableOf(link.from),
              () => true,
            );
            const page = await readPage(
              db,
              engine,
              { limit: 100 },
              { total: false },
            );
            // Each row holds as many links as the template gives it.
            const held = page.rows
              .map((row) => (row[link.name] as unknown[] | null)?.length ?? 0)
              .sort();
            const given = (
              template.tables.find((table) => table.key === link.from)?.rows ??
              []
            ).map(
              (_, position) =>
                (link.rows ?? []).filter(([from]) => from === position).length,
            );
            expect(held, `${id} ${link.name}`).toEqual(given.sort());
          }
          for (const computed of localizeTemplate(template, locale).computed ??
            []) {
            const { engine } = await loadEngine(
              db,
              tableOf(computed.table),
              () => true,
            );
            const field = engine.table.columns.find(
              (column) => column.label === computed.label,
            );
            expect(field?.fieldType, `${id} ${computed.label}`).toBe("rollup");
          }
        }
      },
    );
  });

  describe("how long the trash keeps things", () => {
    it("follows the days an administrator chose", async () => {
      const baseId = (await insertBase(db, owner, { name: "Kept days" })).id;
      const tableId = (
        await insertTable(db, owner, {
          baseId,
          name: "Items",
          columns: [{ name: "title", label: "Title", fieldType: "text" }],
        })
      ).id;
      const { engine } = await loadEngine(db, tableId, () => true);
      const view = await createView(db, engine, owner, {
        tableId,
        name: "Old",
        viewType: "grid",
        ownerId: null,
      });
      await trashView(db, owner, await loadView(db, view.id));
      // Deleted ten days ago.
      const deletedAt = new Date(Date.now() - 10 * 86_400_000);
      // A shared view's trash is on the change trail: the write names
      // its author.
      await withAudit(db, { userId: owner, tableId }, (tx) =>
        tx
          .updateTable("views")
          .set({ deletedAt })
          .where("id", "=", view.id)
          .execute(),
      );
      const due = async () =>
        (await dueTrashItems(db, new Date())).some(
          (item) => item.kind === "view" && item.id === view.id,
        );
      const purgeAt = async () =>
        (await listTrash(db, baseId, owner)).find((item) => item.id === view.id)
          ?.purgeAt;

      expect(await due()).toBe(false);
      expect(await purgeAt()).toBe(
        new Date(deletedAt.getTime() + 30 * 86_400_000).toISOString(),
      );
      await writeSettings(db, owner, { trashDays: 7 });
      try {
        expect(await due()).toBe(true);
        expect(await purgeAt()).toBe(
          new Date(deletedAt.getTime() + 7 * 86_400_000).toISOString(),
        );
      } finally {
        await writeSettings(db, owner, { trashDays: 30 });
      }
    });
  });

  describe("authorTable", () => {
    it("checks the author's current rights, account, and the table", async () => {
      const baseId = (await insertBase(db, owner, { name: "Authors" })).id;
      const table = await insertTable(db, owner, {
        baseId,
        name: "Clients",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      });
      await withAudit(db, { userId: owner, source: "web" }, (tx) =>
        tx
          .insertInto("attributions")
          .values({
            userId: viewer,
            role: "viewer",
            scope: "base",
            scopeId: baseId,
          })
          .execute(),
      );
      const access = await authorTable(
        db,
        { userId: owner, tokenId: null },
        table.id,
        "rows.write",
      );
      expect(access.table.id).toBe(table.id);
      // A viewer lost nothing, but never had the right to write.
      await expect(
        authorTable(
          db,
          { userId: viewer, tokenId: null },
          table.id,
          "rows.write",
        ),
      ).rejects.toThrow("Access denied");
      expect(
        (
          await authorTable(
            db,
            { userId: viewer, tokenId: null },
            table.id,
            "rows.read",
          )
        ).userId,
      ).toBe(viewer);
      await expect(
        authorTable(db, { userId: null, tokenId: null }, table.id, "rows.read"),
      ).rejects.toThrow("Access denied");
      await db
        .updateTable("users")
        .set({ disabledAt: new Date() })
        .where("id", "=", viewer)
        .execute();
      await expect(
        authorTable(
          db,
          { userId: viewer, tokenId: null },
          table.id,
          "rows.read",
        ),
      ).rejects.toThrow("Access denied");
      const full = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", table.id)
        .executeTakeFirstOrThrow();
      await trashTable(db, owner, full);
      await expect(
        authorTable(
          db,
          { userId: owner, tokenId: null },
          table.id,
          "rows.read",
        ),
      ).rejects.toThrow("Unknown table");
    });
  });
});
