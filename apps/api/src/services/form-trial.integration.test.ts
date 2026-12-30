/**
 * A form tried by whoever sets it, through the real router on a migrated
 * database: refused where a real answer would be, and nothing left of it.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { CellValue, Permission, ViewConfig } from "@tableurdb/core";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { createMadeRole } from "../data/made-roles.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { type BaseWorld, baseWorld } from "../trpc/base-world.test-helpers.js";
import { errorCode, plainBrowsers } from "../trpc/caller.test-helpers.js";

type Form = NonNullable<ViewConfig["form"]>;
type Answer = Record<string, CellValue>;

describe("a form tried before it is sent", () => {
  let world: BaseWorld;
  let tableId = "";
  let viewId = "";
  let physicalName = "";
  const tried = (form: Form, values: Answer, who = world.owner) =>
    who.call().catalog.tryAnswer({ viewId, form, values });

  const fileKey = () => `att${randomBytes(15).toString("hex")}`;
  /** A file sent to a table by someone, which no row holds. */
  async function fileOf(table: string, createdBy: string) {
    const key = fileKey();
    await withAudit(
      world.db,
      { userId: createdBy, source: "web" },
      async (tx) => {
        await tx
          .insertInto("attachments")
          .values({
            key,
            tableId: table,
            filename: "note.txt",
            mime: "text/plain",
            size: 7,
            createdBy,
          })
          .execute();
      },
    );
    return key;
  }

  /** All that an answer to the form leaves behind it. */
  async function left() {
    const count = async (from: string, where = sql<boolean>`true`) => {
      const { rows } = await sql<{ n: string }>`
        select count(*) as n from ${sql.raw(from)} where ${where}
      `.execute(world.db);
      return Number(rows[0]?.n);
    };
    const { rows } = await sql<{ last: string }>`
      select coalesce(pg_sequence_last_value(
        pg_get_serial_sequence(${physicalName}, 'tableurdb_seq')::regclass
      ), 0)::text as last
    `.execute(world.db);
    return {
      rows: await count(`"${physicalName}"`),
      number: Number(rows[0]?.last),
      trail: await count("audit_events", sql`table_id = ${tableId}`),
      places: await count("form_answers"),
      jobs: await count("graphile_worker.jobs"),
    };
  }

  beforeAll(async () => {
    world = await baseWorld("form_trial", "Registrations", {
      SMTP_HOST: "127.0.0.1",
      SMTP_FROM: "grid@example.org",
    });
    tableId = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "People",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "badge", label: "Badge", fieldType: "text", unique: true },
          { name: "comes", label: "Comes", fieldType: "boolean" },
          { name: "host", label: "Host", fieldType: "user" },
          { name: "number", label: "Number", fieldType: "autonumber" },
        ],
      })
    ).id;
    physicalName = (
      await world.db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow()
    ).physicalName;
    // What a real answer sets off, so that a trial is seen to set off none.
    await world.owner.call().catalog.createWebhook({
      tableId,
      kind: "smtp",
      target: "people@example.org",
      events: ["insert"],
    });
    viewId = (
      await world.owner.call().catalog.createView({
        tableId,
        name: "Registration",
        viewType: "form",
        config: { form: { successMessage: "Thank you" } },
      })
    ).id;
  }, 120_000);
  afterAll(async () => {
    await world.close();
  });

  it("leaves nothing, where the same answer sent leaves all of it", async () => {
    const before = await left();
    await tried({}, { name: "Ada", badge: "A-1", comes: true });
    expect(await left()).toEqual(before);
    const { token } = await world.owner.call().catalog.createShare({ viewId });
    await plainBrowsers(() => world.db)()
      .call()
      .share.submit({ token, values: { name: "Ada", badge: "A-1" } });
    const after = await left();
    for (const key of Object.keys(before) as Array<keyof typeof before>) {
      expect(after[key], key).toBeGreaterThan(before[key]);
    }
  });

  it("is refused as the answer would be, on the field it would name", async () => {
    const fields: Form["fields"] = [
      { column: "name", required: true },
      { column: "badge" },
    ];
    await expect(tried({ fields }, { badge: "A-9" })).rejects.toMatchObject({
      cause: { code: "value_required", detail: "Name", field: "name" },
    });
    // Another row holds it: only the database says so.
    await expect(
      tried({ fields }, { name: "Bea", badge: "A-1" }),
    ).rejects.toMatchObject({
      cause: { code: "value_duplicate", detail: "Badge", field: "badge" },
    });
    await tried({ fields }, { name: "Bea", badge: "A-2" });
    // Nothing of the trial holds the value: it can be sent, and tried again.
    await tried({ fields }, { name: "Bea", badge: "A-2" });
  });

  it("says the ending its answers meet, and by their key what a row alone has", async () => {
    const form: Form = {
      successMessage: "Your number is {{number}}, {{name}}",
      endings: [
        {
          ending: "a1",
          showIf: {
            conjunction: "and",
            conditions: [{ column: "comes", op: "is", value: true }],
          },
          redirectUrl: "https://example.org/map?ref={{record_id}}",
        },
      ],
    };
    expect(await tried(form, { name: "Cleo" })).toEqual({
      given: { number: "{{number}}" },
      ending: null,
    });
    expect(await tried(form, { name: "Cleo", comes: true })).toMatchObject({
      given: { record_id: "{{record_id}}" },
      ending: { redirectUrl: "https://example.org/map?ref={{record_id}}" },
    });
  });

  it("is the form of the screen, as its link would open it", async () => {
    const form: Form = {
      title: "Not kept yet",
      openUntil: new Date(Date.now() - 60_000).toISOString(),
      fields: [
        { column: "name", required: true },
        { column: "badge", hidden: true },
        { column: "host" },
      ],
    };
    const opened = await world.owner.call().catalog.formToTry({ viewId, form });
    // Nobody of the base is shown to a visitor, nor asked of them.
    expect(opened.columns.map(({ name }) => name)).toEqual(["name"]);
    expect(opened.form).toMatchObject({ title: "Not kept yet" });
    expect(opened.name).toBe("Registration");
    expect(opened.window).toBe("ended");
    // Closed, it is tried all the same.
    await tried(form, { name: "Dora" });
  });

  it("takes a row to link and a file, and leaves both as they were", async () => {
    const { id: placesId } = await world.owner.call().catalog.createTable({
      baseId: world.baseId,
      name: "Places",
      columns: [
        { name: "town", label: "Town", fieldType: "text" },
        { name: "about", label: "About", fieldType: "text" },
      ],
    });
    const place = await world.owner.call().rows.insert({
      tableId: placesId,
      values: { town: "Lyon", about: "By the river" },
    });
    await world.owner.call().catalog.addRelation({
      tableId,
      name: "places",
      label: "Places",
      kind: "many_to_many",
      targetTableId: placesId,
      twoWay: true,
    });
    await world.owner.call().catalog.addColumn({
      tableId,
      name: "papers",
      label: "Papers",
      fieldType: "attachment",
    });
    const file = await fileOf(tableId, world.ownerId);
    const form: Form = {
      fields: [{ column: "name" }, { column: "places" }, { column: "papers" }],
    };
    const answer = { name: "Fay", places: [place.id], papers: [file] };
    const before = await left();
    await tried(form, answer);
    await tried(form, answer);
    expect(await left()).toEqual(before);
    // Its rows are looked for by their names alone, as a visitor's are.
    const offered = async (search: string, column = "places") =>
      (
        await world.owner
          .call()
          .catalog.tryLinkRows({ viewId, form, column, search })
      ).rows;
    expect(await offered("lyo")).toEqual([{ id: place.id, label: "Lyon" }]);
    expect(await offered("by the river")).toEqual([]);
    expect(await errorCode(offered("lyo", "badge"))).toBe("unknown_column");
    // A locked place shows this row among its own: the link would change it.
    for (const status of ["submitted", "locked"] as const) {
      await world.owner
        .call()
        .rows.setStatus({ tableId: placesId, rowId: place.id, status });
    }
    expect(await errorCode(tried(form, answer))).toBe("row_locked");
    // One it does not offer is refused, as a visitor's would be.
    expect(
      await errorCode(tried(form, { ...answer, places: [randomUUID()] })),
    ).toBe("link_outside_selection");
    expect(
      await errorCode(tried(form, { ...answer, papers: [fileKey()] })),
    ).toBe("invalid_attachment");
  });

  it("is for whoever may set the form and add its rows", async () => {
    const ask = {
      viewId,
      form: { fields: [{ column: "name" }, { column: "places" }] },
    };
    const codes = async (who: BaseWorld["owner"], id = viewId) => [
      await errorCode(who.call().catalog.formToTry({ ...ask, viewId: id })),
      await errorCode(
        who
          .call()
          .catalog.tryAnswer({ ...ask, viewId: id, values: { name: "Eva" } }),
      ),
      await errorCode(
        who
          .call()
          .catalog.tryLinkRows({ ...ask, viewId: id, column: "places" }),
      ),
    ];
    expect(await codes(world.owner)).toEqual(["ok", "ok", "ok"]);
    const refused = ["access_denied", "access_denied", "access_denied"];
    expect(await codes(world.viewer)).toEqual(refused);
    /** The viewer, given these rights and no other. */
    const given = async (...permissions: Permission[]) => {
      const role = await createMadeRole(world.db, world.ownerId, {
        name: permissions.join(" "),
        permissions: ["rows.read", ...permissions],
      });
      await withAudit(
        world.db,
        { userId: world.ownerId, source: "web" },
        async (tx) => {
          await tx
            .updateTable("attributions")
            .set({ role: null, madeRoleId: role.id })
            .where("userId", "=", world.viewerId)
            .where("scopeId", "=", world.baseId)
            .execute();
        },
      );
      return codes(world.viewer);
    };
    expect(await given("rows.write")).toEqual(refused);
    expect(await given("views.manage")).toEqual(refused);
    // Names of another table leave the base: their link would not offer them.
    expect(await given("rows.write", "views.manage")).toEqual([
      "ok",
      "ok",
      "unknown_column",
    ]);
    const grid = await world.owner.call().catalog.createView({
      tableId,
      name: "Grid",
      viewType: "grid",
    });
    expect(await codes(world.owner, grid.id)).toEqual([
      "unknown_view",
      "unknown_view",
      "unknown_view",
    ]);
    expect(await codes(world.owner, randomUUID())).toEqual([
      "unknown_view",
      "unknown_view",
      "unknown_view",
    ]);
  });

  it("takes the number the next row would, or the one after when it is taken", async () => {
    const { id } = await world.owner.call().catalog.createTable({
      baseId: world.baseId,
      name: "Seats",
      columns: [{ name: "name", label: "Name", fieldType: "text" }],
    });
    await world.owner.call().catalog.addColumn({
      tableId: id,
      name: "two_seats",
      label: "Two seats",
      fieldType: "formula",
      formula: {
        op: "lte",
        left: { op: "call", fn: "autonumber", args: [] },
        right: { op: "num", value: 2 },
      },
      config: { check: true },
    });
    const seats = await world.owner
      .call()
      .catalog.createView({ tableId: id, name: "Seats", viewType: "form" });
    const sit = (name: string) =>
      errorCode(
        world.owner.call().catalog.tryAnswer({
          viewId: seats.id,
          form: {},
          values: { name },
        }),
      );
    const add = (name: string) =>
      world.owner.call().rows.insert({ tableId: id, values: { name } });
    expect(await sit("Ada")).toBe("ok");
    await add("Ada");
    // The second seat is taken once the trial has read that it was next.
    const { physicalName: seatsTable } = await world.db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    let waited: Promise<string> | undefined;
    await withAudit(
      world.db,
      { userId: world.ownerId, tableId: id, source: "web" },
      async (tx) => {
        await sql`
          insert into ${sql.table(seatsTable)} (name, tableurdb_seq)
          values ('Bea', 2)
        `.execute(tx);
        waited = sit("Cleo");
        await vi.waitFor(async () => {
          const { rows } = await sql<{ n: number }>`
            select count(*)::int as n from pg_stat_activity
             where datname = current_database() and wait_event_type = 'Lock'
          `.execute(world.db);
          expect(rows[0]?.n).toBe(1);
        }, 10_000);
        await sql`select nextval(
          pg_get_serial_sequence(${seatsTable}, 'tableurdb_seq')
        )`.execute(tx);
      },
    );
    expect(await waited).toBe("row_check_failed");
  });

  it("is refused where its maker's rows are their own, as its visitors are", async () => {
    const { id } = await world.owner.call().catalog.createTable({
      baseId: world.baseId,
      name: "Requests",
      columns: [
        { name: "name", label: "Name", fieldType: "text" },
        { name: "maker", label: "Maker", fieldType: "created_by" },
        { name: "papers", label: "Papers", fieldType: "attachment" },
      ],
    });
    const role = await createMadeRole(world.db, world.ownerId, {
      name: "Own requests",
      permissions: ["rows.read", "rows.write", "views.manage", "publish"],
    });
    await withAudit(
      world.db,
      { userId: world.ownerId, source: "web" },
      async (tx) => {
        await tx
          .updateTable("attributions")
          .set({ role: null, madeRoleId: role.id })
          .where("userId", "=", world.viewerId)
          .where("scopeId", "=", world.baseId)
          .execute();
      },
    );
    await narrowOn(world.db, world.ownerId, {
      tableId: id,
      userId: world.viewerId,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "maker", op: "is", value: "me" }],
      },
      columns: [],
    });
    const maker = world.viewer.call().catalog;
    const made = await maker.createView({
      tableId: id,
      name: "Request",
      viewType: "form",
      config: { form: { fields: [{ column: "name" }] } },
    });
    const tries = (form: Form, values: Answer) =>
      errorCode(
        world.viewer
          .call()
          .catalog.tryAnswer({ viewId: made.id, form, values }),
      );
    const fields: Form["fields"] = [{ column: "name" }, { column: "papers" }];
    // Anyone's answer is written in its maker's name, and is among their rows.
    expect(await tries({ fields }, { name: "Gil" })).toBe("ok");
    // One from each person is written in the name of who answers.
    const once: Form = { fields, oncePerPerson: true };
    const papers = [await fileOf(id, world.viewerId)];
    expect(await tries(once, { name: "Gil", papers })).toBe("row_outside_rule");
    await maker.updateView({ viewId: made.id, patch: { form: once } });
    const { token } = await maker.createShare({ viewId: made.id });
    expect(
      await errorCode(
        world.owner.call().share.submit({ token, values: { name: "Gil" } }),
      ),
    ).toBe("row_outside_rule");
    const opened = async (form: Form) =>
      (await world.viewer.call().catalog.formToTry({ viewId: made.id, form }))
        .visitor;
    expect(await opened(once)).toEqual(expect.any(String));
    expect(await opened({ fields })).toBeNull();
  });
});
