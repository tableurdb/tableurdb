/**
 * The trash through the real router on a migrated database, its purge run
 * as the worker runs it: what a base's trash shows each member, the bases
 * in the trash their managers may bring back, and items deleted for good.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homeSchemaName } from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { DiskStore } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import { claimJob, runJob } from "../jobs.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";

describe("the trash", () => {
  let world: BaseWorld;
  let files: DiskStore;
  let editor: TestBrowser;
  let manager: TestBrowser;
  let stranger: TestBrowser;
  let editorId = "";
  let made = 0;
  const suffix = randomBytes(6).toString("hex");

  /** Runs a queued job to its end, as the worker does. */
  async function run(jobId: string) {
    const job = await claimJob(world.db, jobId);
    if (!job) throw new Error("the job is not queued");
    const deps = {
      db: world.db,
      bus: recordingBus().bus,
      files,
      log: () => undefined,
    };
    return runJob(
      deps,
      job,
      jobRunners(deps)[job.kind],
      new AbortController().signal,
    );
  }

  /** A table of the base, with a second field and a shared view. */
  async function table() {
    made += 1;
    const { id } = await world.owner.call().catalog.createTable({
      baseId: world.baseId,
      name: `Records ${String(made)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "extra", label: "Extra", fieldType: "text" },
      ],
    });
    const view = await world.owner
      .call()
      .catalog.createView({ tableId: id, name: "Old", viewType: "grid" });
    return { id, viewId: view.id };
  }

  const listed = async (who: TestBrowser) =>
    who.call().catalog.trash({ baseId: world.baseId });

  beforeAll(async () => {
    world = await baseWorld("catalog_trash", "Archive");
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-")));
    const browsers = plainBrowsers(() => world.db);
    const person = async (name: string, displayName: string) => {
      const browser = browsers();
      const id = await signUpProved(browser, world.db, {
        email: `${name}-${suffix}@example.org`,
        displayName,
        password: PASSWORD,
      });
      return { browser, id };
    };
    ({ browser: editor, id: editorId } = await person("editor", "Eddie"));
    await joinBase(world.db, {
      baseId: world.baseId,
      userId: editorId,
      role: "editor",
    });
    // An owner of the base who is no administrator.
    const mona = await person("manager", "Mona Manager");
    manager = mona.browser;
    await enrollTotp(manager);
    await joinBase(world.db, {
      baseId: world.baseId,
      userId: mona.id,
      role: "owner",
    });
    ({ browser: stranger } = await person("stranger", "Sam Stranger"));
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  describe("a base's trash", () => {
    it("shows each member what they may restore, and whether they may purge it", async () => {
      const kept = await table();
      const gone = await table();
      await world.owner
        .call()
        .catalog.deleteColumn({ tableId: kept.id, name: "extra" });
      await world.owner.call().catalog.deleteView({ viewId: kept.viewId });
      await world.owner.call().catalog.deleteTable({ tableId: gone.id });

      const ownerSees = await listed(world.owner);
      expect(ownerSees.canPurge).toBe(true);
      expect(
        ownerSees.items.map((item) => [item.kind, item.name]).sort(),
      ).toEqual(
        [
          ["column", "Extra"],
          ["table", `Records ${String(made)}`],
          ["view", "Old"],
        ].sort(),
      );
      for (const item of ownerSees.items) {
        expect(item.deletedBy).toBe("Olive Owner");
        expect(Date.parse(item.purgeAt)).toBeGreaterThan(
          Date.parse(item.deletedAt),
        );
      }
      // An editor arranges views, not fields or tables.
      const editorSees = await listed(editor);
      expect(editorSees.canPurge).toBe(false);
      expect(editorSees.items.map((item) => item.kind)).toEqual(["view"]);
      expect(await listed(world.viewer)).toEqual({
        items: [],
        canPurge: false,
      });
      const { jobId } = await world.owner
        .call()
        .catalog.purgeTrash({ baseId: world.baseId });
      if (jobId) await run(jobId);
    });

    it("is not shown to someone the base does not reach", async () => {
      expect(await errorCode(listed(stranger))).toBe("access_denied");
    });
  });

  describe("bases in the trash", () => {
    it("are listed to who managed them, and to no one else of theirs", async () => {
      const { id } = await world.owner
        .call()
        .catalog.createBase({ name: "Spare" });
      await joinBase(world.db, {
        baseId: id,
        userId: editorId,
        role: "editor",
      });
      await world.owner.call().catalog.deleteBase({ baseId: id });
      const { items } = await world.owner.call().catalog.trashedBases();
      expect(items).toEqual([
        expect.objectContaining({
          kind: "base",
          id,
          name: "Spare",
          deletedBy: "Olive Owner",
          homeSchema: null,
        }),
      ]);
      expect((await editor.call().catalog.trashedBases()).items).toEqual([]);
      await world.owner.call().catalog.restore({ kind: "base", id });
      expect((await world.owner.call().catalog.trashedBases()).items).toEqual(
        [],
      );
    });

    it("are told to no one signed out", async () => {
      const signedOut = plainBrowsers(() => world.db)();
      expect(await errorCode(signedOut.call().catalog.trashedBases())).toBe(
        "UNAUTHORIZED",
      );
    });
  });

  describe("a purge", () => {
    it("deletes the chosen items for good, in the background, and leaves the rest", async () => {
      const first = await table();
      const second = await table();
      await world.owner.call().catalog.deleteTable({ tableId: first.id });
      await world.owner.call().catalog.deleteTable({ tableId: second.id });
      const { jobId } = await world.owner.call().catalog.purgeTrash({
        baseId: world.baseId,
        items: [{ kind: "table", id: first.id }],
      });
      if (!jobId) throw new Error("no job");
      const finished = await run(jobId);
      expect(finished?.status).toBe("done");
      expect(finished?.result).toEqual({ purged: 1 });
      const left = await world.db
        .selectFrom("dataTables")
        .select("id")
        .where("id", "in", [first.id, second.id])
        .execute();
      expect(left.map((row) => row.id)).toEqual([second.id]);
      expect((await listed(world.owner)).items.map((item) => item.id)).toEqual([
        second.id,
      ]);
    });

    it("empties the whole trash when no item is named, and has nothing to do once it is empty", async () => {
      const { id, viewId } = await table();
      await world.owner
        .call()
        .catalog.deleteColumn({ tableId: id, name: "extra" });
      await world.owner.call().catalog.deleteView({ viewId });
      const { jobId } = await world.owner
        .call()
        .catalog.purgeTrash({ baseId: world.baseId });
      if (!jobId) throw new Error("no job");
      expect((await run(jobId))?.status).toBe("done");
      expect((await listed(world.owner)).items).toEqual([]);
      expect(
        await world.owner.call().catalog.purgeTrash({ baseId: world.baseId }),
      ).toEqual({ jobId: null });
    });

    it("is refused to a member who does not manage the base", async () => {
      const { id } = await table();
      await world.owner.call().catalog.deleteTable({ tableId: id });
      for (const who of [world.viewer, editor, stranger]) {
        expect(
          await errorCode(
            who.call().catalog.purgeTrash({ baseId: world.baseId }),
          ),
        ).toBe("access_denied");
      }
      expect((await listed(world.owner)).items.map((item) => item.id)).toEqual([
        id,
      ]);
    });

    it("refuses an item of another base", async () => {
      const { id: other } = await world.owner
        .call()
        .catalog.createBase({ name: "Other" });
      const { id: elsewhere } = await world.owner.call().catalog.createTable({
        baseId: other,
        name: "Elsewhere",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      await world.owner.call().catalog.deleteTable({ tableId: elsewhere });
      expect(
        await errorCode(
          world.owner.call().catalog.purgeTrash({
            baseId: world.baseId,
            items: [{ kind: "table", id: elsewhere }],
          }),
        ),
      ).toBe("invalid_restore");
    });

    it("drops a schema in a source only for an administrator, and only the base's own", async () => {
      const item = { kind: "base" as const, id: world.baseId };
      const dropSchema = homeSchemaName(world.baseId);
      expect(
        await errorCode(
          manager.call().catalog.purgeTrash({
            baseId: world.baseId,
            items: [item],
            dropSchema,
          }),
        ),
      ).toBe("access_denied");
      // A base kept in TableurDB's own database owns no schema elsewhere.
      expect(
        await errorCode(
          world.owner.call().catalog.purgeTrash({
            baseId: world.baseId,
            items: [item],
            dropSchema,
          }),
        ),
      ).toBe("invalid_arguments");
      expect(
        (await world.owner.call().catalog.list()).map((base) => base.id),
      ).toContain(world.baseId);
    });
  });

  describe("a field to the trash", () => {
    const fieldsOf = async (tableId: string) =>
      world.db
        .selectFrom("dataColumns")
        .select(["id", "name", "isPrimary", "deletedAt", "config"])
        .where("tableId", "=", tableId)
        .execute();
    const live = async (tableId: string, name: string) =>
      (await fieldsOf(tableId)).some(
        (field) => field.name === name && field.deletedAt === null,
      );

    it("is refused while a formula, a lookup or a link's other side reads it, and goes once nothing does", async () => {
      const call = () => world.owner.call().catalog;
      const prices = await table();
      await call().addColumn({
        tableId: prices.id,
        name: "price",
        label: "Price",
        fieldType: "number",
      });
      await call().addColumn({
        tableId: prices.id,
        name: "twice",
        label: "Twice",
        fieldType: "formula",
        formulaSource: "{price} * 2",
      });
      // A formula of its own table.
      expect(
        await errorCode(
          call().deleteColumn({ tableId: prices.id, name: "price" }),
        ),
      ).toBe("column_in_use");
      expect(await live(prices.id, "price")).toBe(true);

      // A lookup of another table, through a link, and the link it reads.
      const orders = await table();
      await call().addRelation({
        tableId: orders.id,
        name: "item",
        kind: "many_to_many",
        targetTableId: prices.id,
      });
      await call().addLookup({
        tableId: orders.id,
        name: "item_extra",
        label: "Item extra",
        relation: "item",
        target: "extra",
      });
      expect(
        await errorCode(
          call().deleteColumn({ tableId: prices.id, name: "extra" }),
        ),
      ).toBe("column_in_use");
      expect(
        await errorCode(
          call().deleteColumn({ tableId: orders.id, name: "item" }),
        ),
      ).toBe("column_in_use");
      expect(await live(prices.id, "extra")).toBe(true);
      expect(await live(orders.id, "item")).toBe(true);

      // The same name in a table neither the link nor the formula reads:
      // every table has its own "extra", and Orders' formula reads its own.
      await call().addColumn({
        tableId: orders.id,
        name: "extra_twice",
        label: "Extra twice",
        fieldType: "formula",
        formulaSource: "{extra} * 2",
      });
      const unread = await table();
      await call().deleteColumn({ tableId: unread.id, name: "extra" });
      expect(await live(unread.id, "extra")).toBe(false);

      // A two-way link whose other side a lookup reads: the link takes its
      // other side with it, so the lookup refuses both.
      await call().addRelation({
        tableId: orders.id,
        name: "both",
        kind: "many_to_many",
        targetTableId: prices.id,
        twoWay: true,
      });
      const inverse = (await fieldsOf(prices.id)).find(
        (field) =>
          field.deletedAt === null &&
          (field.config as { inverseOf?: unknown } | null)?.inverseOf !==
            undefined,
      );
      if (!inverse) throw new Error("no other side");
      await call().addLookup({
        tableId: prices.id,
        name: "order_title",
        label: "Order title",
        relation: inverse.name,
        target: "title",
      });
      expect(
        await errorCode(
          call().deleteColumn({ tableId: orders.id, name: "both" }),
        ),
      ).toBe("column_in_use");
      expect(await live(orders.id, "both")).toBe(true);
      expect(await live(prices.id, inverse.name)).toBe(true);

      // Once nothing reads them, each goes.
      await call().deleteColumn({ tableId: prices.id, name: "twice" });
      await call().deleteColumn({ tableId: prices.id, name: "price" });
      expect(await live(prices.id, "price")).toBe(false);
      await call().deleteColumn({ tableId: orders.id, name: "item_extra" });
      await call().deleteColumn({ tableId: orders.id, name: "item" });
      await call().deleteColumn({ tableId: prices.id, name: "extra" });
      await call().deleteColumn({ tableId: prices.id, name: "order_title" });
      await call().deleteColumn({ tableId: orders.id, name: "both" });
      expect(await live(orders.id, "both")).toBe(false);
      expect(await live(prices.id, inverse.name)).toBe(false);
    });

    it("hands the primary field's place to the next field that may hold it, and only the primary's", async () => {
      const { id } = await table();
      const catalog = () => world.owner.call().catalog;
      await catalog().addColumn({
        tableId: id,
        name: "note",
        label: "Note",
        fieldType: "text",
      });
      const primary = async () =>
        (await fieldsOf(id))
          .filter((field) => field.isPrimary && field.deletedAt === null)
          .map((field) => field.name);
      // A field that is not the primary one leaves it where it is, though
      // a field before it could hold it.
      await catalog().setPrimaryColumn({ tableId: id, name: "note" });
      await catalog().deleteColumn({ tableId: id, name: "extra" });
      expect(await primary()).toEqual(["note"]);
      // The primary one hands it on.
      await catalog().deleteColumn({ tableId: id, name: "note" });
      expect(await primary()).toEqual(["title"]);
      expect(
        (await fieldsOf(id)).find((field) => field.name === "note")?.isPrimary,
      ).toBe(false);
    });

    it("keeps the last field that can name the rows", async () => {
      const catalog = () => world.owner.call().catalog;
      const { id } = await catalog().createTable({
        baseId: world.baseId,
        name: `Named ${suffix}`,
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          { name: "data", label: "Data", fieldType: "json" },
        ],
      });
      expect(
        await errorCode(catalog().deleteColumn({ tableId: id, name: "ref" })),
      ).toBe("primary_field_needed");
      const ref = (await fieldsOf(id)).find((field) => field.name === "ref");
      expect(ref?.deletedAt).toBeNull();
      expect(ref?.isPrimary).toBe(true);
      // One that names nothing goes, and the last then follows another.
      await catalog().deleteColumn({ tableId: id, name: "data" });
      await catalog().addColumn({
        tableId: id,
        name: "day",
        label: "Day",
        fieldType: "date",
      });
      await catalog().deleteColumn({ tableId: id, name: "ref" });
      expect(
        (await fieldsOf(id)).find((field) => field.name === "day")?.isPrimary,
      ).toBe(true);
    });

    it("names the rows again by a field that comes back to a table with none", async () => {
      const { id } = await table();
      const catalog = () => world.owner.call().catalog;
      const ids = new Map(
        (await fieldsOf(id)).map((field) => [field.name, field.id]),
      );
      const back = async (name: string) => {
        await catalog().restore({ kind: "column", id: ids.get(name) ?? "" });
        return (await fieldsOf(id))
          .filter((field) => field.isPrimary && field.deletedAt === null)
          .map((field) => field.name);
      };
      await catalog().deleteColumn({ tableId: id, name: "title" });
      // As a table was left before the last such field was kept.
      await withAudit(
        world.db,
        { userId: world.ownerId, tableId: id, source: "web" },
        (tx) =>
          tx
            .updateTable("dataColumns")
            .set({ isPrimary: false })
            .where("tableId", "=", id)
            .execute(),
      );
      expect(await back("title")).toEqual(["title"]);
      // A field that comes back takes nobody's place.
      await catalog().deleteColumn({ tableId: id, name: "extra" });
      expect(await back("extra")).toEqual(["title"]);
    });
  });

  describe("a field from the trash", () => {
    const catalog = () => world.owner.call().catalog;
    const idOf = async (tableId: string, name: string) =>
      (
        await world.db
          .selectFrom("dataColumns")
          .select("id")
          .where("tableId", "=", tableId)
          .where("name", "=", name)
          .executeTakeFirstOrThrow()
      ).id;
    const restore = async (tableId: string, name: string) =>
      catalog().restore({ kind: "column", id: await idOf(tableId, name) });

    it("comes back only while what it reads is there", async () => {
      const prices = await table();
      await catalog().addColumn({
        tableId: prices.id,
        name: "price",
        label: "Price",
        fieldType: "number",
      });
      await catalog().addColumn({
        tableId: prices.id,
        name: "twice",
        label: "Twice",
        fieldType: "formula",
        formulaSource: "{price} * 2",
      });
      const orders = await table();
      await catalog().addRelation({
        tableId: orders.id,
        name: "item",
        kind: "many_to_many",
        targetTableId: prices.id,
      });
      await catalog().addLookup({
        tableId: orders.id,
        name: "item_extra",
        label: "Item extra",
        relation: "item",
        target: "extra",
      });

      const live = async (tableId: string, name: string) =>
        (
          await world.db
            .selectFrom("dataColumns")
            .select("deletedAt")
            .where("id", "=", await idOf(tableId, name))
            .executeTakeFirstOrThrow()
        ).deletedAt === null;

      // A formula whose field went after it: refused, named, and not a
      // server error; back once its field is.
      await catalog().deleteColumn({ tableId: prices.id, name: "twice" });
      await catalog().deleteColumn({ tableId: prices.id, name: "price" });
      expect(await errorCode(restore(prices.id, "twice"))).toBe(
        "unknown_column",
      );
      expect(await live(prices.id, "twice")).toBe(false);
      await restore(prices.id, "price");
      await restore(prices.id, "twice");
      expect(await live(prices.id, "twice")).toBe(true);

      // A lookup whose link went after it, then whose field did.
      await catalog().deleteColumn({ tableId: orders.id, name: "item_extra" });
      await catalog().deleteColumn({ tableId: orders.id, name: "item" });
      expect(await errorCode(restore(orders.id, "item_extra"))).toBe(
        "unknown_column",
      );
      await restore(orders.id, "item");
      await catalog().deleteColumn({ tableId: prices.id, name: "extra" });
      expect(await errorCode(restore(orders.id, "item_extra"))).toBe(
        "unknown_column",
      );
      expect(await live(orders.id, "item_extra")).toBe(false);
      await restore(prices.id, "extra");
      await restore(orders.id, "item_extra");
      expect(await live(orders.id, "item_extra")).toBe(true);

      // A link whose table is in the trash: back with its table.
      await catalog().deleteColumn({ tableId: orders.id, name: "item_extra" });
      await catalog().deleteColumn({ tableId: orders.id, name: "item" });
      await catalog().deleteTable({ tableId: prices.id });
      expect(await errorCode(restore(orders.id, "item"))).toBe(
        "invalid_restore",
      );
      await catalog().restore({ kind: "table", id: prices.id });
      await restore(orders.id, "item");
      expect(await live(orders.id, "item")).toBe(true);
    });
  });
});
