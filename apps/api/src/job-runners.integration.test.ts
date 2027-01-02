import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeAttachment } from "./attachments.js";
import { loadBindings } from "./auth/access.js";
import { setTableAcl } from "./data/acl.js";
import { createApiToken, revokeApiToken } from "./auth/tokens.js";
import { narrowOn } from "./data/rules.test-helpers.js";
import { withAudit } from "./data/audit-context.js";
import {
  createDashboard,
  getDashboard,
  listDashboards,
  upsertWidget,
} from "./data/dashboards.js";
import { snapshotOf } from "./data/snapshot.test-helpers.js";
import { loadEngine } from "./data/engine.js";
import { insertNativeBatch } from "./services/rows.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import { DiskStore, readFile } from "./files/index.js";
import { makeRestorePoint } from "./data/restore-points.js";
import { jobRunners } from "./job-runners.js";
import { jobFileReadableBy, presentJob, type JobRow } from "./jobs.js";
import { unnoted } from "./jobs.test-helpers.js";
import { createTestDatabase } from "./test-database.js";

const suffix = randomBytes(6).toString("hex");

describe("duplicating a base", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let viewer = "";
  let baseId = "";
  let runners: ReturnType<typeof jobRunners>;
  let files: DiskStore;
  let noteKey = "";

  beforeAll(async () => {
    const created = await createTestDatabase("duplicate_base");
    db = created.db;
    close = created.close;
    const people = await db
      .insertInto("users")
      .values([
        { email: `dup-${suffix}@example.com`, displayName: "Owner" },
        { email: `dup-viewer-${suffix}@example.com`, displayName: "Viewer" },
      ])
      .returning("id")
      .execute();
    owner = people[0]?.id ?? "";
    viewer = people[1]?.id ?? "";
    baseId = (await insertBase(db, owner, { name: "Ventes" })).id;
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
    const table = await insertTable(db, owner, {
      baseId,
      name: "Clients",
      columns: [
        { name: "name", label: "Nom", fieldType: "text" },
        { name: "files", label: "Pièces", fieldType: "attachment" },
        {
          name: "owner",
          label: "Suivi par",
          fieldType: "user",
          config: { multiple: true },
        },
      ],
    });
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-dup-")));
    const note = await storeAttachment(db, files, {
      tableId: table.id,
      userId: owner,
      filename: "contrat.txt",
      bytes: Buffer.from("Contrat signé\n", "utf8"),
    });
    noteKey = note.key;
    const { engine } = await loadEngine(db, table.id, () => true);
    const row = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", table.id)
      .executeTakeFirstOrThrow();
    await insertNativeBatch(
      db,
      engine,
      {
        userId: owner,
        tableId: table.id,
        physicalName: row.physicalName,
        baseId,
        reason: null,
        source: "web",
      },
      [
        { name: "Acme", files: [note.key], owner: [owner, viewer] },
        { name: "Globex" },
      ],
    );
    // A dashboard that counts the clients.
    const board = await createDashboard(db, owner, { baseId, name: "Suivi" });
    await upsertWidget(db, owner, baseId, {
      dashboardId: board.id,
      title: "Clients",
      kind: "metric",
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      config: { tableId: table.id, column: "name", fn: "count_all" },
    });
    runners = jobRunners({
      db,
      bus: { publish: async () => undefined } as never,
      files,
      log: () => undefined,
    });
  });

  afterAll(async () => {
    await close?.();
  });

  function job(userId: string): JobRow {
    return {
      id: "00000000-0000-4000-8000-000000000001",
      userId,
      input: { baseId, name: "Ventes (copie)", withData: true },
    } as never;
  }

  it("copies the base, its tables, and their rows into a new base", async () => {
    const steps: Array<[number, number | null]> = [];
    const outcome = await runners.duplicate_base({
      job: job(owner),
      making: unnoted,
      progress: async (done, total) => {
        steps.push([done, total ?? null]);
      },
    });
    const copyId = outcome.result?.baseId as string;
    expect(copyId).toBeTruthy();
    expect(copyId).not.toBe(baseId);
    const copy = await db
      .selectFrom("bases")
      .select("name")
      .where("id", "=", copyId)
      .executeTakeFirstOrThrow();
    expect(copy.name).toBe("Ventes (copie)");
    const tables = await db
      .selectFrom("dataTables")
      .select(["id", "name"])
      .where("baseId", "=", copyId)
      .execute();
    expect(tables.map((table) => table.name)).toEqual(["Clients"]);
    // Its dashboard came with it, and counts the copy's clients.
    const [board] = await listDashboards(db, copyId);
    expect(board?.name).toBe("Suivi");
    const { widgets } = await getDashboard(db, board?.id ?? "");
    expect(widgets.map((widget) => [widget.title, widget.config])).toEqual([
      ["Clients", { tableId: tables[0]?.id, column: "name", fn: "count_all" }],
    ]);
    // Its rows came with it.
    const copied = await snapshotOf(db, files, copyId, {
      withData: true,
      embedFiles: false,
    });
    const lines = await copied.linesOf(copied.snapshot.tables[0]?.key ?? "");
    await copied.close();
    expect(lines.map((row) => row.name).sort()).toEqual(["Acme", "Globex"]);
    // Its files were stored again, under new keys, and the people who
    // are not members of the copy left its user cells.
    const acme = lines.find((item) => item.name === "Acme");
    const stored = acme?.files as Array<{ file: string; name: string }>;
    expect(stored).toEqual([{ file: expect.any(String), name: "contrat.txt" }]);
    expect(stored[0]?.file).not.toBe(noteKey);
    const bytes = await readFile(files, stored[0]?.file ?? "", 1_000);
    expect(bytes?.bytes.toString("utf8")).toBe("Contrat signé\n");
    expect(acme?.owner).toEqual([`dup-${suffix}@example.com`]);
    expect(outcome.result?.report).toMatchObject({
      files: 1,
      filesMissing: 0,
      people: 1,
      peopleDropped: 1,
    });
    // Progress only moves forward, over reading and then writing.
    expect(steps.at(-1)).toEqual([1_000, 1_000]);
    for (let index = 1; index < steps.length; index += 1) {
      expect(steps[index]?.[0] ?? 0).toBeGreaterThanOrEqual(
        steps[index - 1]?.[0] ?? 0,
      );
    }
  });

  it("leaves a line on the trail for each way its rows leave, with their number", async () => {
    const point = await makeRestorePoint(
      { db, files, maxRows: 1_000 },
      { userId: owner, baseId },
    );
    const trail = async () =>
      (
        await db
          .selectFrom("auditEvents")
          .select("newValue")
          .where("action", "=", "export")
          .orderBy("id")
          .execute()
      ).map(({ newValue }) => newValue);
    const before = (await trail()).length;
    const run = async (
      kind: "duplicate_base" | "export_snapshot" | "restore_base",
      input: object,
    ) =>
      runners[kind]({
        job: { ...job(owner), input },
        making: unnoted,
        progress: async () => {},
      });
    // Its tables alone are not its rows.
    await run("duplicate_base", { baseId, name: "Vide", withData: false });
    expect(await trail()).toHaveLength(before);

    await run("duplicate_base", { baseId, name: "Pleine", withData: true });
    await run("restore_base", { restorePointId: point.id });
    await run("export_snapshot", { baseId, withData: true });
    expect((await trail()).slice(before)).toEqual([
      { kind: "base", format: "copy", rows: 2, baseId },
      { kind: "restore_point", format: "copy", rows: 2, baseId },
      { kind: "base", format: "zip", rows: 2, baseId },
    ]);
  });

  it("gives a base's file the base's name, whatever its script", async () => {
    const { id } = await insertBase(db, owner, { name: "Склад / 库存 été" });
    await insertTable(db, owner, {
      baseId: id,
      name: "مخزون",
      columns: [{ name: "name", label: "Nom", fieldType: "text" }],
    });
    const named = async (withData: boolean) =>
      (
        await runners.export_snapshot({
          job: { ...job(owner), input: { baseId: id, withData } },
          making: unnoted,
          progress: async () => {},
        })
      ).result?.filename;
    expect(await named(true)).toBe("Склад - 库存 été.tableurdb.zip");
    expect(await named(false)).toBe("Склад - 库存 été.tableurdb.json");
  });

  it("refuses an author who does not manage the base", async () => {
    await expect(
      runners.duplicate_base({
        job: job(viewer),
        making: unnoted,
        progress: async () => {},
      }),
    ).rejects.toThrow();
  });
});

describe("an export job", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let baseId = "";
  let tableId = "";
  let files: DiskStore;

  beforeAll(async () => {
    const created = await createTestDatabase("export_job");
    db = created.db;
    close = created.close;
    owner = (
      await db
        .insertInto("users")
        .values({ email: `export-${suffix}@example.com`, displayName: "Owner" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, owner, { name: "Ventes" })).id;
    const table = await insertTable(db, owner, {
      baseId,
      name: "Clients",
      columns: [{ name: "name", label: "Nom", fieldType: "text" }],
    });
    tableId = table.id;
    const { engine } = await loadEngine(db, table.id, () => true);
    const physical = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", table.id)
      .executeTakeFirstOrThrow();
    // Three pages of rows: the file is written page after page.
    for (let start = 0; start < 2_500; start += 500) {
      await insertNativeBatch(
        db,
        engine,
        {
          userId: owner,
          tableId: table.id,
          physicalName: physical.physicalName,
          baseId,
          reason: null,
          source: "web",
        },
        Array.from({ length: 500 }, (_, index) => ({
          name: `c${String(start + index + 1).padStart(4, "0")}`,
        })),
      );
    }
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-export-")));
  });

  afterAll(async () => {
    await close?.();
  });

  const exportJob = (format: string, of = tableId): JobRow =>
    ({
      id: "00000000-0000-4000-8000-000000000002",
      userId: owner,
      input: { tableId: of, format },
    }) as never;

  it("writes every row to its file, page after page, then stores it", async () => {
    const runners = jobRunners({
      db,
      bus: { publish: async () => undefined } as never,
      files,
      log: () => undefined,
    });
    const seen: Array<[number, number | null | undefined]> = [];
    const done = await runners.export({
      job: exportJob("csv"),
      making: unnoted,
      progress: async (count, total) => {
        seen.push([count, total]);
      },
    });
    expect(done.result).toMatchObject({ rows: 2_500, format: "csv" });
    const stored = await readFile(files, done.fileKey ?? "", 1_000_000);
    const lines = stored?.bytes.toString("utf8").split("\n") ?? [];
    expect(lines).toHaveLength(2_501);
    expect(lines[0]).toBe("\ufeffNom");
    expect(lines.at(-1)).toBe("c2500");
    expect(stored?.bytes.length).toBe((done.result as { size: number }).size);
    expect(seen.at(-1)).toEqual([2_500, 2_500]);
    const trail = await db
      .selectFrom("auditEvents")
      .select(["action", "tableId", "userId", "newValue"])
      .where("action", "=", "export")
      .where("tableId", "=", tableId)
      .execute();
    expect(trail).toHaveLength(1);
    expect(trail[0]).toMatchObject({
      userId: owner,
      tableId,
      newValue: { kind: "view", format: "csv", rows: 2_500 },
    });
  });

  it("says how many texts a workbook's cells had no room for", async () => {
    const { id } = await insertTable(db, owner, {
      baseId,
      name: "Long",
      columns: [
        { name: "word", label: "Word", fieldType: "text" },
        {
          name: "many",
          label: "Many",
          fieldType: "formula",
          formulaSource: Array.from(
            { length: 4 },
            () => "REPT({Word}, 2000)",
          ).join(" & "),
        },
      ],
    });
    const { engine } = await loadEngine(db, id, () => true);
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    await insertNativeBatch(
      db,
      engine,
      {
        userId: owner,
        tableId: id,
        physicalName,
        baseId,
        reason: null,
        source: "web",
      },
      [{ word: "x" }, { word: "xxxxx" }],
    );
    const runners = jobRunners({
      db,
      bus: { publish: async () => undefined } as never,
      files,
      log: () => undefined,
    });
    const exported = async (format: string) =>
      (
        await runners.export({
          job: exportJob(format, id),
          making: unnoted,
          progress: async () => undefined,
        })
      ).result;
    expect(await exported("xlsx")).toMatchObject({ rows: 2, cut: 1 });
    expect(await exported("csv")).not.toHaveProperty("cut");
  });

  it("refuses a view past the instance's ceiling before writing anything", async () => {
    const runners = jobRunners({
      db,
      bus: { publish: async () => undefined } as never,
      files,
      log: () => undefined,
      rowsFixed: { EXPORT_MAX_ROWS: 2_000 },
    });
    await expect(
      runners.export({
        job: exportJob("json"),
        making: unnoted,
        progress: async () => {},
      }),
    ).rejects.toMatchObject({ code: "export_too_large" });
  });
});

describe("the file of an export, against the rules of today", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let member = "";
  let baseId = "";
  let tableId = "";
  let runners: ReturnType<typeof jobRunners>;

  const noRule = () =>
    narrowOn(db, owner, {
      tableId,
      userId: member,
      rowFilter: null,
      columns: [],
    });
  const hideAmount = () =>
    narrowOn(db, owner, {
      tableId,
      userId: member,
      rowFilter: null,
      columns: [{ column: "title", access: "write" }],
    });
  const hideTitle = () =>
    narrowOn(db, owner, {
      tableId,
      userId: member,
      rowFilter: null,
      columns: [{ column: "amount", access: "write" }],
    });
  const showAmount = (where?: "open") =>
    narrowOn(db, owner, {
      tableId,
      userId: member,
      rowFilter: null,
      columns: [
        { column: "title", access: "write" },
        {
          column: "amount",
          access: "write",
          ...(where
            ? {
                rows: {
                  conjunction: "and" as const,
                  conditions: [{ column: "title", op: "is", value: where }],
                },
              }
            : {}),
        },
      ],
    });
  const onlyOpen = () =>
    narrowOn(db, owner, {
      tableId,
      userId: member,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is", value: "open" }],
      },
      columns: [],
    });

  async function exported(
    userId = member,
    tokenId: string | null = null,
  ): Promise<JobRow> {
    const job = {
      id: randomUUID(),
      kind: "export",
      userId,
      tokenId,
      baseId,
      tableId,
      status: "done",
      input: { tableId, format: "csv" },
    } as unknown as JobRow;
    const done = await runners.export({
      job,
      making: unnoted,
      progress: async () => {},
    });
    return { ...job, result: done.result ?? null };
  }

  const readable = async (job: JobRow, userId = member) =>
    jobFileReadableBy(db, job, {
      user: { id: userId, isAdmin: false },
      bindings: await loadBindings(db, userId),
    });

  beforeAll(async () => {
    const created = await createTestDatabase("job_file_rules");
    db = created.db;
    close = created.close;
    const people = await db
      .insertInto("users")
      .values([
        { email: `file-owner-${suffix}@example.com`, displayName: "Owner" },
        { email: `file-member-${suffix}@example.com`, displayName: "Member" },
      ])
      .returning("id")
      .execute();
    owner = people[0]?.id ?? "";
    member = people[1]?.id ?? "";
    baseId = (await insertBase(db, owner, { name: "Sales" })).id;
    await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: member,
          role: "editor",
          scope: "base",
          scopeId: baseId,
        })
        .execute(),
    );
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Deals",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "amount", label: "Amount", fieldType: "number" },
        ],
      })
    ).id;
    runners = jobRunners({
      db,
      bus: { publish: async () => undefined } as never,
      files: new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-file-"))),
      log: () => undefined,
    });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("is served while the member's rules stay as they were", async () => {
    await noRule();
    expect(await readable(await exported())).toBe(true);
    await hideAmount();
    expect(await readable(await exported())).toBe(true);
    await noRule();
  });

  it("is refused once a field is hidden from the member", async () => {
    await noRule();
    const job = await exported();
    await hideAmount();
    expect(await readable(job)).toBe(false);
    await noRule();
    expect(await readable(job)).toBe(true);
  });

  it("hides Download in the tasks list once the file is refused", async () => {
    await noRule();
    const written = await exported();
    const job = {
      ...written,
      fileKey: "exports/deals.csv",
      fileExpiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date("2026-11-24T12:00:00Z"),
      finishedAt: new Date("2026-11-24T12:00:01Z"),
    };
    const reader = {
      user: { id: member, isAdmin: false },
      bindings: await loadBindings(db, member),
    };
    expect((await presentJob(db, job, reader)).download).toBe(true);
    await hideAmount();
    expect(
      (
        await presentJob(db, job, {
          ...reader,
          bindings: await loadBindings(db, member),
        })
      ).download,
    ).toBe(false);
    await noRule();
  });

  it("is refused when the field hidden is another than the one it hid", async () => {
    await hideAmount();
    const job = await exported();
    await hideTitle();
    expect(await readable(job)).toBe(false);
    await hideAmount();
    expect(await readable(job)).toBe(true);
    await noRule();
  });

  it("is refused once a field it showed on every row is shown on some only", async () => {
    await showAmount();
    const everywhere = await exported();
    expect(await readable(everywhere)).toBe(true);
    await showAmount("open");
    expect(await readable(everywhere)).toBe(false);
    const some = await exported();
    expect(await readable(some)).toBe(true);
    await showAmount();
    expect(await readable(some)).toBe(false);
    await noRule();
  });

  it("is refused once a row rule is set on the member", async () => {
    await noRule();
    const job = await exported();
    await onlyOpen();
    expect(await readable(job)).toBe(false);
    await noRule();
  });

  it("is refused when the rule it was written under is replaced", async () => {
    await hideAmount();
    const job = await exported();
    await onlyOpen();
    expect(await readable(job)).toBe(false);
    await noRule();
  });

  it("takes a file from before the print only from someone under no rule", async () => {
    await noRule();
    const job = await exported();
    const older = {
      ...job,
      result: { format: "csv", filename: "d.csv", size: 1 },
    };
    expect(await readable(older)).toBe(true);
    await hideAmount();
    expect(await readable(older)).toBe(false);
    await noRule();
  });

  it("is refused when a rule is set on a table in the trash", async () => {
    await noRule();
    const job = await exported();
    await withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
      tx
        .updateTable("dataTables")
        .set({ deletedAt: new Date() })
        .where("id", "=", tableId)
        .execute(),
    );
    try {
      expect(await readable(job)).toBe(true);
      await hideAmount();
      expect(await readable(job)).toBe(false);
    } finally {
      await noRule();
      await withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
        tx
          .updateTable("dataTables")
          .set({ deletedAt: null })
          .where("id", "=", tableId)
          .execute(),
      );
    }
  });

  it("runs a job a token started by that token, and not once it is revoked", async () => {
    const reaching = await createApiToken(db, member, "Exports", {
      baseIds: [baseId],
    });
    expect((await exported(member, reaching.id)).result).toBeTruthy();
    // A token kept to another base gives the job nothing here.
    const elsewhere = await createApiToken(db, member, "Elsewhere", {
      baseIds: [randomUUID()],
    });
    await expect(exported(member, elsewhere.id)).rejects.toThrow(
      "Access denied",
    );
    await revokeApiToken(db, member, reaching.id);
    await expect(exported(member, reaching.id)).rejects.toThrow(
      "Access denied",
    );
    // Started in a session, it acts by its author's roles as before.
    expect((await exported(member)).result).toBeTruthy();
  });

  it("never holds an owner of the table to a rule: none can be set on them", async () => {
    // Their role on the base gives the table whole (ADR 0131).
    await expect(
      setTableAcl(db, owner, {
        tableId,
        userId: owner,
        rowFilter: null,
        columns: [{ column: "title", access: "read" }],
      }),
    ).rejects.toThrow("A rule needs a role on its table");
    expect(await readable(await exported(owner), owner)).toBe(true);
  });
});
