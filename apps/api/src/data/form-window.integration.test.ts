/**
 * A form's public link takes answers within the time its maker set, and
 * no other: a link that has not opened or has closed says so, and refuses
 * an answer and a file from whoever calls, whatever page they kept open.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import type { CellValue, ViewConfig } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerAttachmentRoutes } from "../attachments.js";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { DiskStore } from "../files/index.js";
import { createTestDatabase } from "../test-database.js";
import { browserFactory, errorCode } from "../trpc/caller.test-helpers.js";
import { uploadSlots } from "../upload-slots.js";
import { loadEngine } from "./engine.js";
import { addColumn, insertBase, insertTable } from "./schema-ops.js";
import { writeSettings } from "../settings.js";
import { createShare } from "./sharing.js";
import { createView } from "./views.js";

const suffix = randomBytes(6).toString("hex");
const BOUNDARY = "----tableurdb-form";
const HOUR = 3_600_000;
const at = (offset: number) => new Date(Date.now() + offset).toISOString();

describe("the time a form's public link takes answers", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let tableId = "";
  const links: Record<string, string> = {};
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const anyone = browserFactory({ db: () => db, env, hub });

  const open = (name: string) =>
    anyone()
      .call()
      .share.open({ token: links[name] ?? "" });
  const answer = (name: string) =>
    anyone()
      .call()
      .share.submit({
        token: links[name] ?? "",
        values: { title: `Sent to ${name}` },
      });
  const file = (name: string) =>
    app.inject({
      method: "POST",
      url: `/api/shares/${links[name] ?? ""}/attachments?field=files`,
      headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
      payload: Buffer.concat([
        Buffer.from(
          `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="note.txt"\r\nContent-Type: text/plain\r\n\r\n`,
        ),
        Buffer.from("A note"),
        Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
      ]),
    });
  const sent = async () =>
    (
      await db
        .selectFrom("auditEvents")
        .select("id")
        .where("tableId", "=", tableId)
        .where("action", "=", "insert")
        .execute()
    ).length;

  beforeAll(async () => {
    const created = await createTestDatabase("form_window");
    db = created.db;
    close = created.close;
    const owner = await db
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.org`, displayName: "Owner" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const baseId = (await insertBase(db, owner.id, { name: "Survey" })).id;
    tableId = (
      await insertTable(db, owner.id, {
        baseId,
        name: "Answers",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "files", label: "Files", fieldType: "attachment" },
        ],
      })
    ).id;
    await addColumn(db, owner.id, tableId, {
      label: "Shout",
      fieldType: "formula",
      formulaSource: "UPPER({Title})",
    });
    const { engine } = await loadEngine(db, tableId, () => true);
    const windows: Record<string, ViewConfig["form"]> = {
      always: {},
      open: { openFrom: at(-HOUR), openUntil: at(HOUR) },
      from: { openFrom: at(-HOUR) },
      soon: { openFrom: at(HOUR) },
      over: { openFrom: at(-2 * HOUR), openUntil: at(-HOUR) },
      until: { openUntil: at(-1_000) },
      // Ends before it starts: never open, and nothing of the form lost.
      inverted: { openFrom: at(HOUR), openUntil: at(-HOUR), title: "Kept" },
      asked: { fields: [{ column: "title", required: true }] },
    };
    for (const [name, form] of Object.entries(windows)) {
      const view = await createView(db, engine, owner.id, {
        tableId,
        name,
        viewType: "form",
        config: { form },
        ownerId: null,
      });
      const share = await createShare(db, {
        viewId: view.id,
        createdBy: owner.id,
        allowCopy: false,
      });
      links[name] = share.token;
    }
    app = Fastify();
    await app.register(cookie);
    await registerAttachmentRoutes(app, {
      db,
      files: new DiskStore(
        await mkdtemp(join(tmpdir(), "tableurdb-form-window-")),
      ),
      encryptionKey: env.AUTH_ENCRYPTION_KEY,
      uploads: uploadSlots(4),
    });
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  it("leaves a person the table requires to the base's members", async () => {
    // A stranger is not shown the base's people: the answer is kept, its
    // person empty, as on a row made before the field was required.
    const owner = await db
      .selectFrom("users")
      .select("id")
      .where("email", "=", `owner-${suffix}@example.org`)
      .executeTakeFirstOrThrow();
    const answers = await db
      .selectFrom("dataTables")
      .select(["baseId"])
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const crew = await insertTable(db, owner.id, {
      baseId: answers.baseId,
      name: "Crew",
      columns: [
        { name: "title", label: "Title", fieldType: "text", required: true },
        { name: "lead", label: "Lead", fieldType: "user", required: true },
      ],
    });
    const { engine } = await loadEngine(db, crew.id, () => true);
    const view = await createView(db, engine, owner.id, {
      tableId: crew.id,
      name: "Join",
      viewType: "form",
      config: { form: {} },
      ownerId: null,
    });
    const share = await createShare(db, {
      viewId: view.id,
      createdBy: owner.id,
      allowCopy: false,
    });
    const submit = (values: Record<string, string | string[]>) =>
      anyone().call().share.submit({ token: share.token, values });
    // What the table requires of what a stranger can give is still asked.
    expect(await errorCode(submit({ lead: [owner.id] }))).toBe(
      "value_required",
    );
    await submit({ title: "Ready to help", lead: [owner.id] });
    const physical = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", crew.id)
      .executeTakeFirstOrThrow();
    const rows = await sql<{ title: string; lead: string[] | null }>`
      select title, lead from ${sql.table(physical.physicalName)}
    `.execute(db);
    expect(rows.rows).toEqual([{ title: "Ready to help", lead: null }]);
  });

  it("asks what an answer can give, and nothing TableurDB works out", async () => {
    // A form nobody chose the fields of: every field an answer fills, and
    // not the formula, which would be a label with nothing to type under.
    const opened = await open("always");
    expect(opened.columns.map((column) => column.name)).toEqual([
      "title",
      "files",
    ]);
  });

  it("says how much a file may weigh, where the form asks for one", async () => {
    expect((await open("always")).largestFile).toBe(20 * 1024 * 1024);
    // This one asks for its title alone.
    expect((await open("asked")).largestFile).toBeNull();
    const { id: owner } = await db
      .selectFrom("users")
      .select("id")
      .where("email", "=", `owner-${suffix}@example.org`)
      .executeTakeFirstOrThrow();
    await writeSettings(db, owner, { attachmentMaxBytes: 5 * 1024 * 1024 });
    expect((await open("always")).largestFile).toBe(5 * 1024 * 1024);
    await writeSettings(db, owner, { attachmentMaxBytes: null });
  });

  it("says where each link stands, by the server's clock", async () => {
    const standing: Record<string, string | undefined> = {};
    for (const name of Object.keys(links)) {
      standing[name] = (await open(name)).view?.window;
    }
    expect(standing).toEqual({
      always: "open",
      open: "open",
      from: "open",
      soon: "not_yet",
      over: "ended",
      until: "ended",
      inverted: "ended",
      asked: "open",
    });
    // The page is told the times, to say them to its reader.
    const soon = await open("soon");
    expect(
      (soon.view?.config as { form?: { openFrom?: string } }).form?.openFrom,
    ).toMatch(/^\d{4}-/);
    const inverted = await open("inverted");
    expect(
      (inverted.view?.config as { form?: { title?: string } }).form?.title,
    ).toBe("Kept");
  });

  it("takes an answer and a file within the time, and writes the row", async () => {
    const before = await sent();
    for (const name of ["always", "open", "from"]) {
      await expect(answer(name)).resolves.toBeDefined();
      expect([name, (await file(name)).statusCode]).toEqual([name, 200]);
    }
    expect(await sent()).toBe(before + 3);
  });

  it("takes spaces for no answer to a field it requires", async () => {
    const before = await sent();
    const submit = (title: string) =>
      errorCode(
        anyone()
          .call()
          .share.submit({ token: links.asked ?? "", values: { title } }),
      );
    for (const blank of ["", "   ", "\u00A0\n"]) {
      expect(await submit(blank), JSON.stringify(blank)).toBe("value_required");
    }
    expect(await sent()).toBe(before);
    expect(await submit(" Ada ")).toBe("ok");
    expect(await sent()).toBe(before + 1);
  });

  it("refuses an answer and a file before and after it, and writes nothing", async () => {
    const before = await sent();
    for (const name of ["soon", "over", "until", "inverted"]) {
      expect([name, await errorCode(answer(name))]).toEqual([
        name,
        "form_closed",
      ]);
      expect([name, (await file(name)).statusCode]).toEqual([name, 404]);
    }
    expect(await sent()).toBe(before);
  });

  it("refuses an answer to a field its condition has hidden since, and drops none", async () => {
    // The page read the conditions a moment ago, by the visitor's clock.
    const owner = await db
      .selectFrom("users")
      .select("id")
      .where("email", "=", `owner-${suffix}@example.org`)
      .executeTakeFirstOrThrow();
    const { baseId } = await db
      .selectFrom("dataTables")
      .select("baseId")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const incidents = await insertTable(db, owner.id, {
      baseId,
      name: "Incidents",
      columns: [
        { name: "seen", label: "Seen", fieldType: "datetime" },
        { name: "detail", label: "Detail", fieldType: "text" },
        { name: "urgent", label: "Urgent", fieldType: "boolean" },
        { name: "internal", label: "Internal note", fieldType: "text" },
      ],
    });
    const lately = {
      conjunction: "and" as const,
      conditions: [
        {
          column: "seen",
          op: "is_within" as const,
          value: { mode: "past_minutes" as const, minutes: 30 },
        },
      ],
    };
    const { engine } = await loadEngine(db, incidents.id, () => true);
    const view = await createView(db, engine, owner.id, {
      tableId: incidents.id,
      name: "Report",
      viewType: "form",
      config: {
        form: {
          fields: [
            { column: "seen" },
            { column: "detail", label: "What you saw", showIf: lately },
            { column: "urgent", showIf: lately },
            { column: "internal", hidden: true },
          ],
        },
      },
      ownerId: null,
    });
    const { token } = await createShare(db, {
      viewId: view.id,
      createdBy: owner.id,
      allowCopy: false,
    });
    const submit = (minutes: number, values: Record<string, CellValue>) =>
      anyone()
        .call()
        .share.submit({
          token,
          values: { seen: at(-minutes * 60_000), ...values },
        });
    const written = async () => {
      const { physicalName } = await db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", incidents.id)
        .executeTakeFirstOrThrow();
      const { rows } = await sql<{ detail: string | null }>`
        select detail, urgent, internal from ${sql.table(physicalName)} order by id
      `.execute(db);
      return rows;
    };

    // Just past the half-hour: said with the field, as the form names it.
    await expect(submit(31, { detail: "Smoke" })).rejects.toMatchObject({
      cause: {
        code: "form_field_hidden",
        field: "detail",
        detail: "What you saw",
      },
    });
    await expect(submit(31, { urgent: true })).rejects.toMatchObject({
      cause: { code: "form_field_hidden", field: "urgent", detail: "Urgent" },
    });
    expect(await written()).toEqual([]);

    // Sent with nothing in it, as a page or a script may, it loses nothing.
    await submit(31, { detail: " ", urgent: false });
    await submit(31, {});
    // Nor is an answer to a field taken off the form one it asked for.
    await submit(29, { detail: "Smoke", urgent: true, internal: "Mine" });
    expect(await written()).toEqual([
      { detail: null, urgent: null, internal: null },
      { detail: null, urgent: null, internal: null },
      { detail: "Smoke", urgent: true, internal: null },
    ]);
  });

  it("describes to the public what a form asks and no more, and every field the table requires", async () => {
    const owner = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", `owner-${suffix}@example.org`)
        .executeTakeFirstOrThrow()
    ).id;
    const { baseId } = await db
      .selectFrom("dataTables")
      .select("baseId")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const asked = (
      await insertTable(db, owner, {
        baseId,
        name: "Requests",
        columns: [
          { name: "subject", label: "Subject", fieldType: "text" },
          { name: "internal", label: "Internal note", fieldType: "text" },
          {
            name: "contact",
            label: "Contact",
            fieldType: "text",
            required: true,
          },
        ],
      })
    ).id;
    const { engine } = await loadEngine(db, asked, () => true);
    const view = await createView(db, engine, owner, {
      tableId: asked,
      name: "Ask",
      viewType: "form",
      config: {
        form: {
          fields: [{ column: "subject" }, { column: "internal", hidden: true }],
        },
      },
      ownerId: null,
    });
    const { token } = await createShare(db, {
      viewId: view.id,
      createdBy: owner,
      allowCopy: false,
    });
    const opened = await anyone().call().share.open({ token });
    expect(opened.columns.map((column) => column.name).sort()).toEqual([
      "contact",
      "subject",
    ]);
  });
});
