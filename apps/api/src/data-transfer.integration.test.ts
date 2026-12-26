/**
 * An export under a search, against a real database: the file holds the
 * rows the search finds, and the count it is checked by is the same. An
 * import's preview, from a file sent or from a link, a share link read as
 * its file's; a workbook for a new base from a link.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import ExcelJS from "exceljs";
import multipart from "@fastify/multipart";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "./auth/access.js";
import { createApiToken } from "./auth/tokens.js";
import { exportTable, registerDataTransferRoutes } from "./data-transfer.js";
import { DiskStore } from "./files/index.js";
import {
  closeLocalHttps,
  HOST,
  localHttps,
  pinAgent,
  publicLookup,
  resolvePublic,
} from "./outbound/local-https.test-helpers.js";
import { READ_PLACES } from "./import-isolated.js";
import { uploadSlots } from "./upload-slots.js";
import { withAudit } from "./data/audit-context.js";
import { insertComputed } from "./data/computed.js";
import { loadEngine } from "./data/engine.js";
import { insertRows } from "./data/rows.js";
import { addRelation, setLinks } from "./data/relations.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import { createView } from "./data/views.js";
import { readSettings, writeSettings } from "./settings.js";
import { createTestDatabase } from "./test-database.js";

const suffix = randomBytes(6).toString("hex");

describe("an export under a search", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let folder = "";
  let owner = "";
  let baseId = "";
  let clients = "";
  let flags = "";

  async function table(id: string) {
    return db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  }

  async function write(
    tableId: string,
    rows: Array<Record<string, string | number>>,
  ) {
    const { engine, rows: catalog } = await loadEngine(db, tableId, () => true);
    const physical = catalog.tables.find((item) => item.id === tableId);
    if (!physical) throw new Error("no table");
    return insertRows(
      db,
      engine,
      {
        userId: owner,
        tableId,
        physicalName: physical.physicalName,
        baseId,
        reason: null,
        source: "test",
      },
      rows,
    );
  }

  async function exported(
    tableId: string,
    search: string,
    maxRows = 100,
  ): Promise<{ rows: number; text: string }> {
    const path = join(folder, `${randomBytes(4).toString("hex")}.csv`);
    const { rows } = await exportTable(
      { db },
      { userId: owner, bindings: await loadBindings(db, owner) },
      await table(tableId),
      { format: "csv", search },
      { path, maxRows },
    );
    return { rows, text: await readFile(path, "utf8") };
  }

  beforeAll(async () => {
    const created = await createTestDatabase("export_search");
    db = created.db;
    close = created.close;
    folder = await mkdtemp(join(tmpdir(), "export-search-"));
    owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.org`, displayName: "Olive" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, owner, { name: "Sales" })).id;
    clients = (
      await insertTable(db, owner, {
        baseId,
        name: "Clients",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
    await write(clients, [
      { name: "Alpha invoice" },
      { name: "Beta note" },
      { name: "Gamma invoice" },
    ]);
    flags = (
      await insertTable(db, owner, {
        baseId,
        name: "Flags",
        columns: [{ name: "done", label: "Done", fieldType: "boolean" }],
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await close?.();
    await rm(folder, { recursive: true, force: true });
  });

  it("holds the rows the search finds, and no other", async () => {
    const { rows, text } = await exported(clients, "invoice");
    expect(rows).toBe(2);
    expect(text).toContain("Alpha invoice");
    expect(text).toContain("Gamma invoice");
    expect(text).not.toContain("Beta note");
  });

  it("holds what the page holds of its own, as a print does: its filter, order and fields", async () => {
    const orders = (
      await insertTable(db, owner, {
        baseId,
        name: "Orders",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "team", label: "Team", fieldType: "text" },
        ],
      })
    ).id;
    await write(orders, [
      { title: "Ann", team: "North" },
      { title: "Bo", team: "South" },
      { title: "Cy", team: "North" },
    ]);
    const path = join(folder, `${randomBytes(4).toString("hex")}.csv`);
    const { rows } = await exportTable(
      { db },
      { userId: owner, bindings: await loadBindings(db, owner) },
      await table(orders),
      {
        format: "csv",
        settings: {
          rows: {
            filter: {
              conjunction: "and",
              conditions: [{ column: "team", op: "is", value: "North" }],
            },
            sort: [{ column: "title", direction: "desc" }],
          },
          layout: {
            fieldOrder: ["title", "team"],
            hiddenFields: ["team", "notes", "status"],
          },
        },
      },
      { path, maxRows: 100 },
    );
    expect(rows).toBe(2);
    const lines = (await readFile(path, "utf8"))
      .replace(/^\uFEFF/, "")
      .trim()
      .split(/\r?\n/);
    // The team the page hides is not in the file, and its rows come in
    // the page's own order.
    expect(lines).toEqual(["Title", "Cy", "Ann"]);
  });

  it("holds a grouped view's rows in the order of its groups, then its sort", async () => {
    const visits = (
      await insertTable(db, owner, {
        baseId,
        name: "Visits 2025/2026",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "team", label: "Team", fieldType: "text" },
        ],
      })
    ).id;
    await write(visits, [
      { title: "Ann", team: "North" },
      { title: "Bo", team: "South" },
      { title: "Cy", team: "North" },
      { title: "Di", team: "South" },
    ]);
    const { engine } = await loadEngine(db, visits, () => true);
    const { id: viewId } = await createView(db, engine, owner, {
      tableId: visits,
      name: "By team",
      viewType: "grid",
      ownerId: null,
      config: {
        groupBy: [{ column: "team", direction: "desc" }],
        sort: [{ column: "title", direction: "desc" }],
        hiddenFields: ["team"],
      },
    });
    const path = join(folder, `${randomBytes(4).toString("hex")}.csv`);
    await exportTable(
      { db },
      { userId: owner, bindings: await loadBindings(db, owner) },
      await table(visits),
      { format: "csv", viewId },
      { path, maxRows: 100 },
    );
    const lines = (await readFile(path, "utf8")).replace(/^\uFEFF/, "").trim();
    expect(lines.split(/\r?\n/)).toEqual(["Title", "Di", "Bo", "Cy", "Ann"]);
  });

  it("writes a workbook's cells as the grid shows them, a rollup's durations too", async () => {
    const teams = (
      await insertTable(db, owner, {
        baseId,
        name: "Teams",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
    const shifts = (
      await insertTable(db, owner, {
        baseId,
        name: "Shifts",
        columns: [
          { name: "worked", label: "Worked", fieldType: "duration" },
          {
            name: "share",
            label: "Share",
            fieldType: "number",
            config: { number: { style: "percent", precision: 1 } },
          },
        ],
      })
    ).id;
    await addRelation(db, owner, {
      tableId: shifts,
      name: "team",
      label: "Team",
      kind: "one_to_many",
      targetTableId: teams,
      twoWay: true,
      inverseLabel: "Shifts",
      inverseName: "shifts",
    });
    await insertComputed(
      db,
      owner,
      {
        tableId: teams,
        name: "total",
        label: "Total",
        relation: "shifts",
        target: "worked",
        fn: "sum",
      },
      () => true,
    );
    const [north = ""] = await write(teams, [{ name: "North" }]);
    const made = await write(shifts, [
      { worked: 5400, share: "12.5" },
      { worked: 86_400, share: "7" },
    ]);
    const { engine } = await loadEngine(db, shifts, () => true);
    const team = engine.table.columns.find((field) => field.name === "team");
    if (!team) throw new Error("no link");
    for (const rowId of made) {
      await setLinks(db, engine, {
        userId: owner,
        tableId: shifts,
        physicalName: engine.table.physicalName,
        column: team,
        rowId,
        targetIds: [north],
        reason: null,
      });
    }

    /** A column's cells in the table's workbook: what each holds and shows. */
    async function cells(tableId: string, label: string) {
      const path = join(folder, `${randomBytes(4).toString("hex")}.xlsx`);
      await exportTable(
        { db },
        { userId: owner, bindings: await loadBindings(db, owner) },
        await table(tableId),
        { format: "xlsx" },
        { path, maxRows: 100 },
      );
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(path);
      const sheet = workbook.worksheets[0];
      const headers = sheet?.getRow(1).values as unknown[];
      const column = sheet?.getColumn(headers.indexOf(label));
      const found: Array<[unknown, string]> = [];
      column?.eachCell(({ value, numFmt }, line) => {
        if (line > 1) found.push([value, numFmt]);
      });
      return found;
    }
    const elapsed = (seconds: number) =>
      new Date(Date.UTC(1899, 11, 30) + seconds * 1000);
    expect(await cells(shifts, "Worked")).toEqual([
      [elapsed(5400), "[h]:mm"],
      [elapsed(86_400), "[h]:mm"],
    ]);
    expect(await cells(shifts, "Share")).toEqual([
      [0.125, "#,##0.0%"],
      [0.07, "#,##0.0%"],
    ]);
    expect(await cells(teams, "Total")).toEqual([[elapsed(91_800), "[h]:mm"]]);
  });

  it("makes a file of no row when nothing is found", async () => {
    expect((await exported(clients, "nowhere")).rows).toBe(0);
  });

  it("counts what the search finds against the ceiling, not the table", async () => {
    expect((await exported(clients, "Beta", 1)).rows).toBe(1);
    await expect(exported(clients, "invoice", 1)).rejects.toMatchObject({
      code: "export_too_large",
    });
  });

  it("refuses every format when the view leaves no field to read", async () => {
    const { id: viewId } = await db
      .insertInto("views")
      .values({
        tableId: clients,
        name: "Nothing",
        viewType: "grid",
        ownerId: owner,
        config: JSON.stringify({ hiddenFields: ["name"] }),
      } as never)
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const format of ["csv", "json", "xlsx"] as const) {
      const path = join(folder, `${randomBytes(4).toString("hex")}.${format}`);
      await expect(
        exportTable(
          { db },
          { userId: owner, bindings: await loadBindings(db, owner) },
          await table(clients),
          { format, viewId },
          { path, maxRows: 100 },
        ),
      ).rejects.toMatchObject({ code: "export_no_columns" });
      await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("answers a view it cannot read as the caller's refusal, not the server's fault", async () => {
    const app = Fastify();
    await app.register(cookie);
    registerDataTransferRoutes(app, {
      db,
      bus: { publish: async () => undefined } as never,
      files: new DiskStore(join(folder, "files")),
      uploads: uploadSlots(1),
    });
    const notes = (
      await insertTable(db, owner, {
        baseId,
        name: "Notes",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "kind", label: "Kind", fieldType: "text" },
        ],
      })
    ).id;
    const { engine } = await loadEngine(db, notes, () => true);
    const view = await createView(db, engine, owner, {
      tableId: notes,
      name: "Kind a",
      viewType: "grid",
      config: {
        filter: {
          conjunction: "and",
          conditions: [{ column: "kind", op: "is", value: "a" }],
        },
      },
      ownerId: null,
    });
    // Its filter's field in the trash: the filter no longer reads.
    await withAudit(db, { userId: owner, source: "test" }, (tx) =>
      tx
        .updateTable("dataColumns")
        .set({ deletedAt: new Date() })
        .where("tableId", "=", notes)
        .where("name", "=", "kind")
        .execute(),
    );
    // An editor: an owner would first have to enroll a second factor.
    const editor = (
      await db
        .insertInto("users")
        .values({
          email: `exporter-${suffix}@example.org`,
          displayName: "Exa",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: editor,
          role: "editor",
          scope: "base",
          scopeId: baseId,
        })
        .execute(),
    );
    const { token } = await createApiToken(db, editor, "export");
    const answer = async (viewId: string) => {
      const reply = await app.inject({
        method: "GET",
        url: `/api/export/${notes}?format=csv&viewId=${viewId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      return [reply.statusCode, reply.json<{ code?: string }>().code];
    };
    expect(await answer(view.id)).toEqual([400, "invalid_filter"]);
    expect(await answer("00000000-0000-4000-8000-000000000000")).toEqual([
      400,
      "unknown_view",
    ]);
    await app.close();
  });

  it("takes a search on a table with no field to search", async () => {
    expect((await exported(flags, "anything")).rows).toBe(0);
  });

  it("answers a preview past the files read at once to try again", async () => {
    const app = Fastify();
    await app.register(cookie);
    await app.register(multipart);
    registerDataTransferRoutes(app, {
      db,
      bus: { publish: async () => undefined } as never,
      files: new DiskStore(join(folder, "files")),
      uploads: uploadSlots(4),
    });
    // An editor: an owner would first have to enroll a second factor.
    const editor = (
      await db
        .insertInto("users")
        .values({ email: `editor-${suffix}@example.org`, displayName: "Eda" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: editor,
          role: "editor",
          scope: "base",
          scopeId: baseId,
        })
        .execute(),
    );
    const { token } = await createApiToken(db, editor, "import");
    const boundary = "----tableurdb-import";
    const preview = () =>
      app.inject({
        method: "POST",
        url: `/api/import/preview?tableId=${clients}`,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": `multipart/form-data; boundary=${boundary}`,
        },
        payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="clients.csv"\r\nContent-Type: text/csv\r\n\r\nName\nInitech\n\r\n--${boundary}--\r\n`,
      });
    const held: Array<() => void> = [];
    try {
      for (let place = READ_PLACES.tryTake(); place;) {
        held.push(place);
        place = READ_PLACES.tryTake();
      }
      const busy = await preview();
      expect(busy.statusCode).toBe(503);
      expect(busy.headers["retry-after"]).toBe("5");
      expect(busy.json()).toMatchObject({ code: "imports_busy" });
      held.pop()?.();
      const read = await preview();
      expect(read.statusCode).toBe(200);
      expect(read.json()).toMatchObject({ format: "csv" });
    } finally {
      for (const give of held) give();
      await app.close();
    }
  });
});

describe("an import from a link", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let folder = "";
  let clients = "";
  let origin = "";
  const tokens = { editor: "", viewer: "", kept: "" };
  let ownerId = "";
  // A Google Sheet shared with anyone who has its link, and one that is not.
  const SHEET = "1SalesSheetSharedByLink_abcdefghij";
  const PRIVATE = "1SalesSheetKeptToItsOwner_abcdefgh";
  const asked: string[] = [];
  let app: FastifyInstance;

  async function person(role: "editor" | "viewer", baseId: string) {
    const id = (
      await db
        .insertInto("users")
        .values({
          email: `${role}-link-${suffix}@example.org`,
          displayName: role,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await withAudit(db, { userId: id, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({ userId: id, role, scope: "base", scopeId: baseId })
        .execute(),
    );
    return (await createApiToken(db, id, "import")).token;
  }

  const link = (token: string, payload: unknown) =>
    app.inject({
      method: "POST",
      url: `/api/import/link?tableId=${clients}`,
      headers: { authorization: `Bearer ${token}` },
      payload: payload as Record<string, unknown>,
    });

  const workbookLink = (token: string, payload: unknown) =>
    app.inject({
      method: "POST",
      url: "/api/import/workbook/link",
      headers: { authorization: `Bearer ${token}` },
      payload: payload as Record<string, unknown>,
    });

  beforeAll(async () => {
    const created = await createTestDatabase("import_link");
    db = created.db;
    close = created.close;
    folder = await mkdtemp(join(tmpdir(), "import-link-"));
    const owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-link-${suffix}@example.org`, displayName: "O" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    ownerId = owner;
    const baseId = (await insertBase(db, owner, { name: "Sales" })).id;
    clients = (
      await insertTable(db, owner, {
        baseId,
        name: "Clients",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
    tokens.editor = await person("editor", baseId);
    tokens.viewer = await person("viewer", baseId);
    // The editor's token kept to this base: it makes no base.
    const editor = await db
      .selectFrom("users")
      .select("id")
      .where("email", "=", `editor-link-${suffix}@example.org`)
      .executeTakeFirstOrThrow();
    tokens.kept = (
      await createApiToken(db, editor.id, "kept", { baseIds: [baseId] })
    ).token;
    const workbook = new ExcelJS.Workbook();
    workbook
      .addWorksheet("Clients")
      .addRows([["Name"], ["Initech"], ["Globex"]]);
    workbook.addWorksheet("Orders").addRows([
      ["Ref", "Total"],
      ["A-1", 12],
    ]);
    const xlsx = Buffer.from(await workbook.xlsx.writeBuffer());
    // What the host answers, by path: a file, a share that leads to a
    // sign-in page, a redirect to a private address, and the files of
    // Google Sheets' exports, the workbook's from a host of its own.
    const pages = new Map<
      string,
      [number, Record<string, string>, string | Buffer]
    >([
      [
        "/clients.csv",
        [200, { "content-type": "text/plain" }, "Name\nInitech\nGlobex\n"],
      ],
      ["/empty.csv", [200, { "content-type": "text/csv" }, ""]],
      ["/long.csv", [200, { "content-type": "text/csv" }, "a,b\n1,2\n1,2,3\n"]],
      ["/empty.xlsx", [200, { "content-type": "text/csv" }, ""]],
      ["/share", [302, { location: "/sign-in" }, ""]],
      ["/sign-in", [200, { "content-type": "text/html" }, "<form></form>"]],
      ["/inside", [302, { location: "https://10.0.0.7/" }, ""]],
      [
        `/spreadsheets/d/${SHEET}/export?format=csv&gid=5`,
        [
          200,
          {
            "content-type": "text/csv",
            "content-disposition": `attachment; filename="Sales - Clients.csv"`,
          },
          "Name\nInitech\nGlobex\n",
        ],
      ],
      [
        `/spreadsheets/d/${SHEET}/pub?gid=5&single=true&output=csv`,
        [200, { "content-type": "text/csv" }, "Name\nInitech\nGlobex\n"],
      ],
      [
        `/spreadsheets/d/${SHEET}/export?format=xlsx`,
        [
          307,
          { location: "https://doc-sheets.googleusercontent.test/export/7" },
          "",
        ],
      ],
      [
        "/export/7",
        [
          200,
          {
            "content-type":
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "content-disposition": `attachment; filename="Sales.xlsx"`,
          },
          xlsx,
        ],
      ],
      [
        `/spreadsheets/d/${PRIVATE}/export?format=csv`,
        [302, { location: "https://accounts.google.com/sign-in" }, ""],
      ],
      [
        `/spreadsheets/d/${PRIVATE}/export?format=xlsx`,
        [302, { location: "https://accounts.google.com/sign-in" }, ""],
      ],
    ]);
    const served = await localHttps((request, response) => {
      asked.push(`${request.headers.host ?? ""} ${request.url ?? ""}`);
      const [status, headers, body] = pages.get(request.url ?? "") ?? [
        404,
        {},
        "",
      ];
      response.writeHead(status, headers);
      response.end(body);
    });
    origin = `https://${HOST}:${String(served.port)}`;
    app = Fastify();
    await app.register(cookie);
    registerDataTransferRoutes(app, {
      db,
      bus: { publish: async () => undefined } as never,
      files: new DiskStore(join(folder, "files")),
      uploads: uploadSlots(4),
      linkReach: {
        resolve: resolvePublic,
        lookup: publicLookup,
        agent: pinAgent(served.port, served.ca),
        ca: served.ca,
      },
    });
  }, 120_000);

  afterAll(async () => {
    await app.close();
    closeLocalHttps();
    await close?.();
    await rm(folder, { recursive: true, force: true });
  });

  it("reads the file at a link and answers its preview, as an upload's", async () => {
    const answer = await link(tokens.editor, { url: `${origin}/clients.csv` });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({
      filename: "clients.csv",
      format: "csv",
      total: 2,
    });
    expect(String(answer.json().importId)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reads a staged file again as a person says it is, for them alone", async () => {
    const staged = await link(tokens.editor, { url: `${origin}/clients.csv` });
    const { importId } = staged.json<{ importId: string }>();
    const again = (token: string, payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: `/api/import/again?tableId=${clients}`,
        headers: { authorization: `Bearer ${token}` },
        payload,
      });
    const read = await again(tokens.editor, { importId, noHeader: true });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({
      importId,
      filename: "clients.csv",
      total: 3,
    });
    const kept = await db
      .selectFrom("stagedUploads")
      .select("meta")
      .where("id", "=", importId)
      .executeTakeFirstOrThrow();
    expect(kept.meta).toMatchObject({ headerLine: 0, total: 3 });
    expect((await again(tokens.viewer, { importId })).statusCode).toBe(403);
    expect((await again(tokens.editor, { importId: "x" })).statusCode).toBe(
      400,
    );
    const other = await again(tokens.editor, {
      importId: "00000000-0000-4000-8000-000000000000",
    });
    expect([other.statusCode, other.json().code]).toEqual([
      404,
      "unknown_import",
    ]);
  });

  it("asks nothing of the address for someone who may not import", async () => {
    const before = asked.length;
    const answer = await link(tokens.viewer, { url: `${origin}/clients.csv` });
    expect(answer.statusCode).toBe(403);
    expect(asked.length).toBe(before);
  });

  it("says why no file came", async () => {
    const cases: Array<[string, string]> = [
      [`${origin}/share`, "download_is_a_page"],
      [`${origin}/missing`, "download_unreadable"],
      [`${origin}/inside`, "download_address_refused"],
      ["https://127.0.0.1/clients.csv", "download_address_refused"],
      [`http://${HOST}/clients.csv`, "download_address_refused"],
    ];
    for (const [url, code] of cases) {
      const answer = await link(tokens.editor, { url });
      expect([url, answer.statusCode, answer.json().code]).toEqual([
        url,
        400,
        code,
      ]);
    }
  });

  it("refuses a request it does not expect", async () => {
    for (const payload of [
      {},
      { url: "" },
      { url: `${origin}/clients.csv`, also: true },
      { url: `${origin}/${"a".repeat(2_000)}` },
    ]) {
      expect((await link(tokens.editor, payload)).statusCode).toBe(400);
      expect((await workbookLink(tokens.editor, payload)).statusCode).toBe(400);
    }
  });

  it("reads a Google Sheet's share link as the sheet it shows", async () => {
    const before = asked.length;
    const answer = await link(tokens.editor, {
      url: `https://docs.google.com/spreadsheets/d/${SHEET}/edit#gid=5`,
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({
      filename: "Sales - Clients.csv",
      format: "csv",
      total: 2,
    });
    expect(asked.slice(before)).toEqual([
      `docs.google.com /spreadsheets/d/${SHEET}/export?format=csv&gid=5`,
    ]);
  });

  it("says a sheet shared with nobody by link opens a page", async () => {
    const url = `https://docs.google.com/spreadsheets/d/${PRIVATE}/edit?usp=sharing`;
    for (const answer of [
      await link(tokens.editor, { url }),
      await workbookLink(tokens.editor, { url }),
    ]) {
      expect([answer.statusCode, answer.json().code]).toEqual([
        400,
        "download_is_a_page",
      ]);
    }
  });

  it("reads a workbook for a new base from a Google Sheet's share link", async () => {
    const before = asked.length;
    const answer = await workbookLink(tokens.editor, {
      url: `https://docs.google.com/spreadsheets/d/${SHEET}/edit?usp=sharing#gid=5`,
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({
      filename: "Sales.xlsx",
      sheets: [
        { name: "Clients", rows: 2, fields: 1 },
        { name: "Orders", rows: 1, fields: 2 },
      ],
    });
    expect(String(answer.json().importId)).toMatch(/^[0-9a-f-]{36}$/);
    expect(asked.slice(before)).toEqual([
      `docs.google.com /spreadsheets/d/${SHEET}/export?format=xlsx`,
      "doc-sheets.googleusercontent.test /export/7",
    ]);
  });

  it("takes only a workbook for a new base, and only from who may make one", async () => {
    const csv = await workbookLink(tokens.editor, {
      url: `${origin}/clients.csv`,
    });
    expect([csv.statusCode, csv.json().code]).toEqual([
      400,
      "import_format_unknown",
    ]);
    const before = asked.length;
    const kept = await workbookLink(tokens.kept, {
      url: `${origin}/clients.csv`,
    });
    expect([kept.statusCode, kept.json().code]).toEqual([403, "access_denied"]);
    const settings = await readSettings(db);
    await writeSettings(db, ownerId, { baseCreation: "admins" });
    try {
      const restricted = await workbookLink(tokens.editor, {
        url: `${origin}/clients.csv`,
      });
      expect([restricted.statusCode, restricted.json().code]).toEqual([
        403,
        "base_creation_restricted",
      ]);
    } finally {
      await writeSettings(db, ownerId, {
        baseCreation: settings.baseCreation,
      });
    }
    expect(asked.length).toBe(before);
  });

  it("says why no workbook came, as for a table", async () => {
    const cases: Array<[string, string]> = [
      [`${origin}/share`, "download_is_a_page"],
      [`${origin}/missing`, "download_unreadable"],
      [`${origin}/inside`, "download_address_refused"],
      ["https://127.0.0.1/sales.xlsx", "download_address_refused"],
      [`http://${HOST}/sales.xlsx`, "download_address_refused"],
    ];
    for (const [url, code] of cases) {
      const answer = await workbookLink(tokens.editor, { url });
      expect([url, answer.statusCode, answer.json().code]).toEqual([
        url,
        400,
        code,
      ]);
    }
  });

  it("says that an empty file holds nothing, not that it is too large", async () => {
    for (const answer of [
      await link(tokens.editor, { url: `${origin}/empty.csv` }),
      await workbookLink(tokens.editor, { url: `${origin}/empty.xlsx` }),
    ]) {
      expect([answer.statusCode, answer.json().code]).toEqual([
        400,
        "import_file_empty",
      ]);
    }
  });

  it("says which line of a file is at fault", async () => {
    const answer = await link(tokens.editor, { url: `${origin}/long.csv` });
    expect([answer.statusCode, answer.json()]).toEqual([
      400,
      {
        code: "import_line_too_long",
        detail: "3",
        error: "Line with more cells than columns: 3",
      },
    ]);
  });

  it("keeps a published sheet's older address, which needs no share by link", async () => {
    const before = asked.length;
    const answer = await link(tokens.editor, {
      url: `https://docs.google.com/spreadsheets/d/${SHEET}/pubhtml?gid=5`,
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ format: "csv", total: 2 });
    expect(asked.slice(before)).toEqual([
      `docs.google.com /spreadsheets/d/${SHEET}/pub?gid=5&single=true&output=csv`,
    ]);
  });
});
