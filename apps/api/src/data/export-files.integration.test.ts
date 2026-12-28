/**
 * The files of a view in one archive, asked through the router
 * and packed by the job, on a migrated database with a real store: those
 * its reader reads there, under names that say their row, and no other.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import type { ViewConfig } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeAttachment } from "../attachments.js";
import { DiskStore } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import { runQueuedJob } from "../jobs.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  errorCode,
  joinBase,
  makeTokenHolders,
  plainBrowsers,
} from "../trpc/caller.test-helpers.js";
import { withAudit } from "./audit-context.js";
import { narrowOn } from "./rules.test-helpers.js";
import { insertBase, insertTable } from "./schema-ops.js";
import { ZipReader } from "./zip.js";

const suffix = randomBytes(6).toString("hex");

describe("the files of a view, in one archive", () => {
  let db: Database;
  let files: DiskStore;
  let close: (() => Promise<void>) | undefined;
  const { bus } = recordingBus();
  const page = plainBrowsers(() => db)();
  // Nina reads the paid invoices, and no proof; Vera is no one's guest.
  const ids = { owner: "", nina: "", vera: "" };
  const tokens = { owner: "", nina: "", vera: "" };
  let tableId = "";
  let otherTable = "";
  const views = { all: "", scans: "", names: "", none: "" };
  const keys: Record<string, string> = {};

  const as = (who: keyof typeof tokens) =>
    page.call({ authorization: `Bearer ${tokens[who]}` });
  const stored = async (filename: string, inTable = tableId) => {
    const { key } = await storeAttachment(db, files, {
      tableId: inTable,
      userId: ids.owner,
      filename,
      bytes: Buffer.from(`${filename} in ${inTable}`),
    });
    keys[filename] = key;
    return key;
  };

  /** Asks for a view's files and runs the job: the job, as its author sees it. */
  async function taken(
    who: keyof typeof tokens,
    asked: Record<string, unknown> = {},
  ) {
    const { jobId } = await as(who).jobs.startExport({
      tableId,
      format: "zip",
      ...asked,
    });
    const deps = { db, bus, files, log: () => undefined };
    await runQueuedJob(
      deps,
      jobId,
      jobRunners(deps),
      new AbortController().signal,
    );
    return db
      .selectFrom("jobs")
      .select(["status", "errorCode", "result", "fileKey"])
      .where("id", "=", jobId)
      .executeTakeFirstOrThrow();
  }

  /** What an archive holds: each name with its bytes, as a text. */
  async function held(fileKey: string | null): Promise<Record<string, string>> {
    const file = await files.open(fileKey ?? "");
    if (!file) throw new Error("no file");
    const path = join(await mkdtemp(join(tmpdir(), "files-")), "a.zip");
    await writeFile(path, await buffer(file.body));
    const archive = await ZipReader.open(path, { maxEntries: 100 });
    const read: Record<string, string> = {};
    for (const name of archive.entries.keys()) {
      read[name] = (await archive.read(name, 10_000))?.toString() ?? "";
    }
    return read;
  }
  const names = async (who: keyof typeof tokens, asked = {}) =>
    Object.keys(await held((await taken(who, asked)).fileKey)).sort();

  beforeAll(async () => {
    const created = await createTestDatabase("export_files");
    db = created.db;
    close = created.close;
    files = new DiskStore(await mkdtemp(join(tmpdir(), "store-")));
    await makeTokenHolders(db, ids, tokens, suffix);
    await writeSettings(db, ids.owner, { mfaScope: "admins" });
    const baseId = (await insertBase(db, ids.owner, { name: "Accounts" })).id;
    const table = async (name: string) =>
      (
        await insertTable(db, ids.owner, {
          baseId,
          name,
          columns: [
            { name: "invoice", label: "Invoice", fieldType: "text" },
            { name: "paid", label: "Paid", fieldType: "boolean" },
            { name: "scan", label: "Scan", fieldType: "attachment" },
            { name: "proof", label: "Proof", fieldType: "attachment" },
          ],
        })
      ).id;
    tableId = await table("Invoices");
    otherTable = await table("Orders");
    await joinBase(db, { baseId, userId: ids.nina, role: "editor" });
    const view = async (name: string, config: ViewConfig) =>
      (
        await as("owner").catalog.createView({
          tableId,
          name,
          viewType: "grid",
          config,
        })
      ).id;
    views.all = await view("All", {});
    views.scans = await view("Scans", { hiddenFields: ["proof"] });
    views.names = await view("Names", { hiddenFields: ["proof", "scan"] });
    views.none = await view("None", {
      filter: {
        conjunction: "and",
        conditions: [{ column: "invoice", op: "is", value: "nothing" }],
      },
    });
    await as("owner").rows.insertMany({
      tableId,
      rows: [
        {
          invoice: "2026/01",
          paid: true,
          scan: [await stored("front.pdf"), await stored("back.pdf")],
          proof: [await stored("transfer.txt")],
        },
        { invoice: "2026/02", paid: false, scan: [await stored("scan.pdf")] },
        { invoice: "2026/03", paid: true },
      ],
    });
    await narrowOn(db, ids.owner, {
      tableId,
      userId: ids.nina,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "paid", op: "is", value: true }],
      },
      columns: [
        { column: "invoice", access: "read" },
        { column: "paid", access: "read" },
        { column: "scan", access: "read" },
        { column: "proof", access: "hide" },
      ],
    });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("names each after its row, in its field's folder when several are shown", async () => {
    const job = await taken("owner", { viewId: views.all });
    expect(job).toMatchObject({
      status: "done",
      result: {
        files: 4,
        rows: 2,
        missing: 0,
        format: "zip",
        filename: "Invoices.zip",
      },
    });
    expect(await held(job.fileKey)).toEqual({
      "Scan/2026-01 - front.pdf": `front.pdf in ${tableId}`,
      "Scan/2026-01 - back.pdf": `back.pdf in ${tableId}`,
      "Scan/2026-02 - scan.pdf": `scan.pdf in ${tableId}`,
      "Proof/2026-01 - transfer.txt": `transfer.txt in ${tableId}`,
    });
    // One field shown: no folder, and nothing of the field the view hides.
    expect(await names("owner", { viewId: views.scans })).toEqual([
      "2026-01 - back.pdf",
      "2026-01 - front.pdf",
      "2026-02 - scan.pdf",
    ]);
  });

  it("holds the rows the page shows: its search, and settings not stored", async () => {
    expect(
      await names("owner", { viewId: views.scans, search: "2026/02" }),
    ).toEqual(["2026-02 - scan.pdf"]);
    expect(
      await names("owner", {
        viewId: views.all,
        settings: {
          layout: { hiddenFields: ["scan", "invoice"] },
          rows: {
            filter: {
              conjunction: "and",
              conditions: [{ column: "paid", op: "is", value: true }],
            },
          },
        },
      }),
      // The field that names the rows is hidden too: it does not leave.
    ).toEqual(["transfer.txt"]);
  });

  it("holds what its reader reads, and says on the trail that it left", async () => {
    expect(await names("nina", { viewId: views.all })).toEqual([
      "2026-01 - back.pdf",
      "2026-01 - front.pdf",
    ]);
    const event = await db
      .selectFrom("auditEvents")
      .select(["newValue", "tableId"])
      .where("userId", "=", ids.nina)
      .where("action", "=", "export")
      .executeTakeFirstOrThrow();
    expect(event).toEqual({
      tableId,
      newValue: { kind: "files", format: "zip", rows: 1, viewId: views.all },
    });
    expect(
      await errorCode(as("vera").jobs.startExport({ tableId, format: "zip" })),
    ).toBe("access_denied");
  });

  it("leaves out a file the store lost, and one of another table", async () => {
    await files.delete(keys["scan.pdf"] ?? "");
    const elsewhere = await stored("elsewhere.pdf", otherTable);
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    // By hand: no write of the application names another table's file.
    await withAudit(db, { userId: ids.owner, tableId, source: "web" }, (tx) =>
      sql`update ${sql.table(physicalName)}
             set proof = array[${elsewhere}]
           where invoice = '2026/03'`.execute(tx),
    );
    const job = await taken("owner", { viewId: views.all });
    expect(job.result).toMatchObject({ files: 3, missing: 1 });
    expect(Object.keys(await held(job.fileKey)).sort()).toEqual([
      "Proof/2026-01 - transfer.txt",
      "Scan/2026-01 - back.pdf",
      "Scan/2026-01 - front.pdf",
    ]);
  });

  it("is refused where the view shows no file, or none is left to give", async () => {
    for (const viewId of [views.names, views.none]) {
      expect(await taken("owner", { viewId })).toMatchObject({
        status: "failed",
        errorCode: "export_no_files",
        fileKey: null,
      });
    }
  });
});
