/**
 * An Airtable base imported for real, against a stand-in for Airtable's
 * Web API: the job unseals its token, reads every page, builds the base
 * through the snapshot import, and drops the token from its input.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type AirtableRecord,
  airtableToSnapshot,
  AppError,
  readLongList,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { encryptSecret } from "../auth/crypto.js";
import { DiskStore, readFile } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import { unnoted } from "../jobs.test-helpers.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { importBaseSnapshot } from "./base-snapshot.js";
import { loadEngine } from "./engine.js";
import { readPage } from "./rows.js";

const meta = {
  tables: [
    {
      id: "tblClients",
      name: "Clients",
      primaryFieldId: "fld1",
      fields: [
        { id: "fld1", name: "Name", type: "singleLineText" },
        {
          id: "fld2",
          name: "Tier",
          type: "singleSelect",
          options: { choices: [{ name: "Gold", color: "yellowLight2" }] },
        },
        {
          id: "fld3",
          name: "Orders",
          type: "multipleRecordLinks",
          options: { linkedTableId: "tblOrders", inverseLinkFieldId: "fld12" },
        },
        {
          id: "fld4",
          name: "Order count",
          type: "count",
          options: { recordLinkFieldId: "fld3" },
        },
      ],
      views: [{ id: "viw1", name: "Grid view", type: "grid" }],
    },
    {
      id: "tblOrders",
      name: "Orders",
      primaryFieldId: "fld10",
      fields: [
        { id: "fld10", name: "Ref", type: "singleLineText" },
        {
          id: "fld11",
          name: "Amount",
          type: "currency",
          options: { symbol: "€", precision: 2 },
        },
        {
          id: "fld12",
          name: "Client",
          type: "multipleRecordLinks",
          options: {
            linkedTableId: "tblClients",
            inverseLinkFieldId: "fld3",
            prefersSingleRecordLink: true,
          },
        },
        {
          id: "fld13",
          name: "Client tier",
          type: "multipleLookupValues",
          options: { recordLinkFieldId: "fld12", fieldIdInLinkedTable: "fld2" },
        },
        {
          id: "fld14",
          name: "With tax",
          type: "formula",
          options: { formula: "{fld11} * 1.2" },
        },
      ],
      views: [{ id: "viw2", name: "All orders", type: "grid" }],
    },
  ],
};

const pages: Record<string, unknown[]> = {
  tblClients: [
    {
      records: [
        {
          id: "recC1",
          fields: { fld1: "Acme", fld2: "Gold", fld3: ["recO1", "recO2"] },
        },
      ],
      offset: "next",
    },
    { records: [{ id: "recC2", fields: { fld1: "Beta" } }] },
  ],
  tblOrders: [
    {
      records: [
        { id: "recO1", fields: { fld10: "O-1", fld11: 100, fld12: ["recC1"] } },
        {
          id: "recO2",
          fields: { fld10: "O-2", fld11: 20.5, fld12: ["recC1"] },
        },
      ],
    },
  ],
};

const fakeAirtable = (seen: string[]) =>
  ((url: string, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get("authorization") ?? "");
    const path = new URL(url).pathname;
    if (path.endsWith("/tables")) {
      return Promise.resolve(Response.json(meta));
    }
    const table = path.split("/").at(-1) ?? "";
    const page = new URL(url).searchParams.get("offset") ? 1 : 0;
    return Promise.resolve(
      Response.json(pages[table]?.[page] ?? { records: [] }),
    );
  }) as typeof fetch;

describe("an Airtable base imported", () => {
  let db: Database;
  let close: () => Promise<void>;
  let userId = "";
  const key = keyRing(randomBytes(32));

  beforeAll(async () => {
    const created = await createTestDatabase("airtable");
    db = created.db;
    close = created.close;
    userId = (
      await db
        .insertInto("users")
        .values({
          email: `at-${randomBytes(4).toString("hex")}@example.com`,
          displayName: "Importer",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  });

  afterAll(async () => {
    await close();
  });

  it("builds tables, links, lookups, formulas, and rows, then forgets the token", async () => {
    const token = "pat" + "test".repeat(8);
    const sealed = encryptSecret(token, key, "job-token");
    const job = await db
      .insertInto("jobs")
      .values({
        kind: "import_airtable",
        userId,
        status: "running",
        input: JSON.stringify({
          airtableBaseId: "app" + "A".repeat(14),
          name: "Ventes",
          token: {
            ciphertext: sealed.ciphertext.toString("base64"),
            nonce: sealed.nonce.toString("base64"),
          },
        }),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const seen: string[] = [];
    const progress: Array<[number, number | null]> = [];
    const files = new DiskStore(await mkdtemp(join(tmpdir(), "airtable-")));
    const runners = jobRunners({
      db,
      bus: { publish: () => Promise.resolve() } as never,
      files,
      log: () => undefined,
      key,
      airtableFetch: fakeAirtable(seen),
    });
    const outcome = await runners.import_airtable({
      job,
      making: unnoted,
      progress: (done, total) => {
        progress.push([done, total ?? null]);
        return Promise.resolve();
      },
    });
    // The bar only moves forward, on one scale for both phases.
    for (const [index, [done, total]] of progress.entries()) {
      expect(total).toBe(1_000);
      expect(done).toBeGreaterThanOrEqual(progress[index - 1]?.[0] ?? 0);
    }
    expect(progress.at(-1)?.[0]).toBe(1_000);
    expect(seen.length).toBe(4);
    expect(seen.every((header) => header === `Bearer ${token}`)).toBe(true);
    const result = outcome.result as {
      baseId: string;
      tables: number;
      rows: number;
      report: unknown[];
    };
    expect(result).toMatchObject({ tables: 2, rows: 4 });

    const tables = await db
      .selectFrom("dataTables")
      .select(["id", "name"])
      .where("baseId", "=", result.baseId)
      .orderBy("position")
      .execute();
    expect(tables.map((table) => table.name)).toEqual(["Clients", "Orders"]);
    const clients = tables[0]?.id ?? "";
    const orders = tables[1]?.id ?? "";
    const read = async (tableId: string) => {
      const { engine } = await loadEngine(db, tableId, () => true);
      const page = await readPage(
        db,
        engine,
        { limit: 10, timeZone: "UTC" },
        { total: false },
      );
      const label = new Map(
        engine.table.columns.map((column) => [column.name, column.label]),
      );
      return page.rows.map((row) =>
        Object.fromEntries(
          Object.entries(row)
            .filter(([name]) => label.has(name))
            .map(([name, value]) => [label.get(name), value]),
        ),
      );
    };
    const clientRows = await read(clients);
    expect(clientRows[0]).toMatchObject({
      Name: "Acme",
      Tier: "Gold",
      "Order count": "2",
    });
    expect(
      (clientRows[0]?.Orders as Array<{ label: string }>).map(
        (link) => link.label,
      ),
    ).toEqual(["O-1", "O-2"]);
    const orderRows = await read(orders);
    expect(orderRows[0]).toMatchObject({
      Ref: "O-1",
      Amount: "100",
      "Client tier": ["Gold"],
      "With tax": "120",
    });
    expect(orderRows[1]).toMatchObject({ Ref: "O-2", "With tax": "24.6" });

    // The token went with the job's work.
    const stored = await db
      .selectFrom("jobs")
      .select("input")
      .where("id", "=", job.id)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(stored.input)).not.toContain("ciphertext");
    expect(stored.input).toMatchObject({
      airtableBaseId: "app" + "A".repeat(14),
    });
  });

  describe("with files", () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );
    const held = (id: string, filename: string, size: number, at = id) => ({
      id,
      filename,
      size,
      url: `https://files.example.org/${at}`,
    });
    const photos = {
      tables: [
        {
          id: "tblPlaces",
          name: "Places",
          primaryFieldId: "fldName",
          fields: [
            { id: "fldName", name: "Name", type: "singleLineText" },
            { id: "fldPhotos", name: "Photos", type: "multipleAttachments" },
          ],
        },
        {
          id: "tblVisits",
          name: "Visits",
          primaryFieldId: "fldRef",
          fields: [
            { id: "fldRef", name: "Ref", type: "singleLineText" },
            {
              id: "fldPlace",
              name: "Place",
              type: "multipleRecordLinks",
              options: { linkedTableId: "tblPlaces" },
            },
            {
              id: "fldSeen",
              name: "Seen",
              type: "multipleLookupValues",
              options: {
                recordLinkFieldId: "fldPlace",
                fieldIdInLinkedTable: "fldPhotos",
              },
            },
            { id: "fldScan", name: "Scan", type: "multipleAttachments" },
          ],
        },
      ],
    };
    const hall = (again: string) => ({
      id: "recHall",
      fields: {
        fldName: "Hall",
        fldPhotos: [
          held("attFront", "front.png", png.length),
          held("attPlan", "plan.txt", 4, `attPlan${again}`),
          held("attSetup", "setup.exe", 4),
          held("attFilm", "film.mov", 900_000_000),
          held("attLost", "lost.txt", 4),
        ],
      },
    });
    const served: Record<string, Buffer> = {
      "/attFront": png,
      // The first address of the plan has ended: the record gives another.
      "/attPlanNew": Buffer.from("plan"),
      "/attSetup": Buffer.from("MZ\0\0"),
    };

    /** What the last run used, whether it ended well or not. */
    let used: {
      store: DiskStore;
      folders: Set<string>;
      most: number;
      /** What the bar said as the base was read, then made. */
      reached: number[];
    };
    const logged: unknown[] = [];

    const run = async (
      files: boolean,
      progress: () => Promise<void> = () => Promise.resolve(),
      unserved = 0,
    ) => {
      const sealed = encryptSecret("pat" + "test".repeat(8), key, "job-token");
      const job = await db
        .insertInto("jobs")
        .values({
          kind: "import_airtable",
          userId,
          status: "running",
          input: JSON.stringify({
            airtableBaseId: "app" + "B".repeat(14),
            name: "Places",
            files,
            token: {
              ciphertext: sealed.ciphertext.toString("base64"),
              nonce: sealed.nonce.toString("base64"),
            },
          }),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const store = new DiskStore(await mkdtemp(join(tmpdir(), "airtable-")));
      const putFile = store.putFile.bind(store);
      store.putFile = async (...sent) => {
        unserved -= 1;
        if (unserved >= 0) throw new AppError("storage_unavailable");
        await putFile(...sent);
      };
      used = { store, folders: new Set(), most: 0, reached: [] };
      let open = 0;
      let writing = false;
      const outcome = await jobRunners({
        db,
        bus: { publish: () => Promise.resolve() } as never,
        files: store,
        log: (error) => logged.push(error),
        key,
        airtableFetch: ((url: string) => {
          const { pathname } = new URL(url);
          const answer = pathname.endsWith("/tables")
            ? photos
            : pathname.endsWith("/recHall")
              ? hall("New")
              : pathname.endsWith("/tblPlaces")
                ? { records: [hall("")] }
                : {
                    records: [
                      {
                        id: "recV",
                        fields: {
                          fldRef: "V-1",
                          fldPlace: ["recHall"],
                          // Of both tables, so stored for each.
                          fldScan: [held("attFront", "front.png", png.length)],
                        },
                      },
                    ],
                  };
          return Promise.resolve(Response.json(answer));
        }) as typeof fetch,
        airtableDownload: async ({ url, path }) => {
          writing = true;
          used.folders.add(dirname(path));
          open += 1;
          used.most = Math.max(used.most, open);
          await sleep(20);
          open -= 1;
          const body = served[new URL(url).pathname];
          if (!body) throw new AppError("download_unreadable");
          await writeFile(path, body);
          return {
            url,
            size: body.length,
            contentType: undefined,
            filename: undefined,
          };
        },
      }).import_airtable({
        job,
        making: unnoted,
        progress: (done) => {
          used.reached.push(done);
          return writing ? progress() : Promise.resolve();
        },
      });
      return { result: outcome.result as Record<string, unknown>, store };
    };
    const tablesOf = (baseId: unknown) =>
      db
        .selectFrom("dataTables")
        .select(["id", "name"])
        .where("baseId", "=", String(baseId))
        .orderBy("position")
        .execute();
    const firstRow = async (tableId: string) => {
      const { engine } = await loadEngine(db, tableId, () => true);
      const { rows } = await readPage(
        db,
        engine,
        { limit: 10, timeZone: "UTC" },
        { total: false },
      );
      return rows[0];
    };

    beforeAll(() =>
      writeSettings(db, userId, { attachmentRefusedExtensions: ["exe"] }),
    );

    it("copies them into the store, and names those that stayed", async () => {
      const { result, store } = await run(true);
      expect(result).toMatchObject({ tables: 2, rows: 2, files: 3 });
      expect(used.most).toBe(4);
      // The bar goes up with each file, and is full at the last step alone.
      expect(used.reached).toEqual([...used.reached].sort((a, b) => a - b));
      expect(used.reached.indexOf(1_000)).toBe(used.reached.length - 1);
      expect([...used.folders].map((folder) => existsSync(folder))).toEqual([
        false,
      ]);
      expect(logged).toMatchObject([{ code: "download_unreadable" }]);
      const stayed = (note: string, name: string) => ({
        table: "Places",
        field: "Photos",
        note,
        count: 1,
        files: [name],
      });
      expect(result.report).toEqual(
        expect.arrayContaining([
          stayed("files_refused", "setup.exe"),
          stayed("files_too_large", "film.mov"),
          stayed("files_unread", "lost.txt"),
        ]),
      );
      const [places, visits] = await tablesOf(result.baseId);
      const kept = await db
        .selectFrom("attachments")
        .select(["key", "filename", "mime", "size", "thumbKey"])
        .where("tableId", "=", places?.id ?? "")
        .orderBy("filename")
        .execute();
      expect(kept.map((file) => [file.filename, file.mime])).toEqual([
        ["front.png", "image/png"],
        ["plan.txt", "text/plain"],
      ]);
      expect(kept[0]?.thumbKey).not.toBeNull();
      expect(
        (await readFile(store, kept[1]?.key ?? "", 100))?.bytes.toString(),
      ).toBe("plan");
      expect((await firstRow(places?.id ?? ""))?.photos).toEqual(
        kept.map((file) => file.key),
      );
      // A lookup of an attachment field still reads the files of its rows.
      expect((await firstRow(visits?.id ?? ""))?.seen).toEqual(
        kept.map((file) => file.key),
      );
    });

    it("leaves their names alone when it is asked to", async () => {
      const { result } = await run(false);
      expect(result).toMatchObject({ files: 0 });
      const [places] = await tablesOf(result.baseId);
      expect((await firstRow(places?.id ?? ""))?.photos).toBe(
        "front.png\nplan.txt\nsetup.exe\nfilm.mov\nlost.txt",
      );
    });

    it("keeps the base when a quota has no room for them", async () => {
      await writeSettings(db, userId, { limits: { "storage.account_mib": 1 } });
      const plan = served["/attPlanNew"] ?? Buffer.alloc(0);
      served["/attPlanNew"] = Buffer.alloc(2 * 1024 * 1024, "a");
      try {
        const { result } = await run(true);
        expect(result).toMatchObject({ rows: 2, files: 2 });
        expect(result.report).toEqual(
          expect.arrayContaining([
            {
              table: "Places",
              field: "Photos",
              note: "files_no_room",
              count: 1,
              files: ["plan.txt"],
            },
          ]),
        );
      } finally {
        served["/attPlanNew"] = plan;
        await writeSettings(db, userId, {
          limits: { "storage.account_mib": 0 },
        });
      }
    });

    it("sends a file again that the store did not take", async () => {
      const { result } = await run(true, undefined, 1);
      expect(result).toMatchObject({ rows: 2, files: 3 });
    });

    it("removes the base it began when it is stopped among them", async () => {
      const before = await db.selectFrom("bases").select("id").execute();
      const kept = await db.selectFrom("attachments").select("key").execute();
      await expect(
        run(true, () => Promise.reject(new Error("stopped"))),
      ).rejects.toThrow("stopped");
      expect(await db.selectFrom("bases").select("id").execute()).toHaveLength(
        before.length,
      );
      // Nor does a file of it stay, in the store or on the way to it.
      expect(
        await db.selectFrom("attachments").select("key").execute(),
      ).toHaveLength(kept.length);
      const inStore = await readdir(used.store.root, {
        recursive: true,
        withFileTypes: true,
      });
      expect(inStore.filter((entry) => entry.isFile())).toEqual([]);
      expect([...used.folders].map((folder) => existsSync(folder))).toEqual([
        false,
      ]);
    });
  });

  it("brings what Airtable keeps and a type here refuses, and every link of a record", async () => {
    const linked = Array.from({ length: 501 }, (_, n) => `recO${String(n)}`);
    const { snapshot, report } = airtableToSnapshot({
      name: "Loose values",
      tables: [
        {
          id: "tblA",
          name: "Places",
          primaryFieldId: "fldName",
          views: [],
          fields: [
            { id: "fldName", name: "Name", type: "singleLineText" },
            { id: "fldSite", name: "Site", type: "url" },
            { id: "fldMail", name: "Mail", type: "email" },
            { id: "fldDelay", name: "Delay", type: "duration" },
            {
              id: "fldTier",
              name: "Tier",
              type: "singleSelect",
              options: { choices: [] },
            },
            {
              id: "fldFull",
              name: "Full",
              type: "formula",
              options: { formula: '{fldSite} & "!"' },
            },
            {
              id: "fldVisits",
              name: "Visits",
              type: "multipleRecordLinks",
              options: { linkedTableId: "tblO", prefersSingleRecordLink: true },
            },
          ],
        },
        {
          id: "tblO",
          name: "Visits",
          primaryFieldId: "fldRef",
          views: [],
          fields: [{ id: "fldRef", name: "Ref", type: "singleLineText" }],
        },
      ],
      records: new Map<string, AirtableRecord[]>([
        [
          "tblA",
          [
            {
              id: "recA",
              fields: {
                fldName: "Hall",
                fldSite: "www.example.org",
                fldMail: "ask Ada",
                fldDelay: -60,
                fldVisits: linked,
              },
            },
          ],
        ],
        ["tblO", linked.map((id) => ({ id, fields: { fldRef: id } }))],
      ]),
    });
    expect(report.map((item) => [item.field, item.note])).toEqual([
      ["Tier", "select_as_text"],
      ["Site", "values_as_text"],
      ["Mail", "values_as_text"],
      ["Delay", "values_as_numbers"],
    ]);
    const files = new DiskStore(await mkdtemp(join(tmpdir(), "airtable-")));
    const made = await importBaseSnapshot(db, files, userId, snapshot, {
      maxRows: 10_000,
    });
    const places = await db
      .selectFrom("dataTables")
      .select("id")
      .where("baseId", "=", made.baseId)
      .where("name", "=", "Places")
      .executeTakeFirstOrThrow();
    const { engine } = await loadEngine(db, places.id, () => true);
    const { rows } = await readPage(
      db,
      engine,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Hall",
      site: "www.example.org",
      mail: "ask Ada",
      delay: "-60",
      full: "www.example.org!",
    });
    const [link] = await db
      .selectFrom("auditEvents")
      .select("newValue")
      .where("tableId", "=", places.id)
      .where("action", "=", "update")
      .where("recordId", "=", String(rows[0]?.id))
      .execute();
    const visits = readLongList((link?.newValue as { visits: unknown }).visits);
    expect(visits?.count).toBe(501);
    expect(new Set(visits?.added).size).toBe(501);
  });
});
