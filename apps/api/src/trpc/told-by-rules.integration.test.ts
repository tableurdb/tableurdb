/**
 * What leaves the application under a rule, on a migrated database: a
 * webhook made by someone whose rule keeps rows or fields from them, and a
 * notice to them, say nothing of either.
 */
import { randomBytes } from "node:crypto";
import type { RowEvent } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiToken } from "../auth/tokens.js";
import { keyRing } from "../auth/key-ring.js";
import { setTableAcl } from "../data/acl.js";
import { withAudit } from "../data/audit-context.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import {
  handleAssignments,
  notify,
  type NotifyDeps,
} from "../notifications.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { createWebhook, handleWebhookEvent, testWebhook } from "../webhooks.js";
import { plainBrowsers } from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

describe("someone whose rule keeps rows and fields from them", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const page = plainBrowsers(() => db)();
  const key = keyRing(randomBytes(32));
  const ids = { owner: "", nina: "" };
  let ownerToken = "";
  let ninaToken = "";
  let tableId = "";
  let north = "";
  let south = "";
  let webhookId = "";

  const owner = () => page.call({ authorization: `Bearer ${ownerToken}` });
  const notifyDeps = (): NotifyDeps => ({
    db,
    bus: { publish: () => Promise.resolve() },
    smtp: {},
    webOrigin: "https://grid.example.org",
    log: () => undefined,
  });

  /** Nina's rule: the north ward, `note` and `suspect` as given. */
  const rule = (input: {
    northOnly?: boolean;
    name?: "north";
    note?: "north" | "hide";
    suspect?: "hide";
  }) => {
    const inNorth = {
      conjunction: "and" as const,
      conditions: [{ column: "ward", op: "is" as const, value: "north" }],
    };
    return setTableAcl(db, ids.owner, {
      tableId,
      userId: ids.nina,
      rowFilter: input.northOnly ? inNorth : null,
      columns: [
        {
          column: "name",
          access: "read",
          ...(input.name === "north" ? { rows: inNorth } : {}),
        },
        { column: "ward", access: "read" },
        input.note === "north"
          ? { column: "note", access: "read", rows: inNorth }
          : { column: "note", access: input.note ?? "read" },
        { column: "suspect", access: input.suspect ?? "read" },
        { column: "care", access: "read" },
      ],
    });
  };

  /** What her webhook sends for an event. */
  const sent = async (event: Partial<RowEvent>) => {
    await db.deleteFrom("deliveries").execute();
    await handleWebhookEvent(
      { db, key, smtp: {}, log: () => undefined },
      {
        tableId,
        event: "update",
        rowId: north,
        ...event,
      },
    );
    return (await db.selectFrom("deliveries").select("payload").execute()).map(
      (delivery) =>
        delivery.payload as {
          changed: string[] | null;
          rowId: string;
          row: { fields: Record<string, unknown> } | null;
        },
    );
  };

  /** What her bell holds. */
  const bell = () =>
    db
      .selectFrom("notifications")
      .select(["kind", "rowId", "data"])
      .where("userId", "=", ids.nina)
      .execute();

  beforeAll(async () => {
    const created = await createTestDatabase("told_by_rules");
    db = created.db;
    close = created.close;
    for (const name of Object.keys(ids) as Array<keyof typeof ids>) {
      ids[name] = (
        await db
          .insertInto("users")
          .values({ email: `${name}-${suffix}@example.org`, displayName: name })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    }
    ownerToken = (await createApiToken(db, ids.owner, "owner", { days: 1 }))
      .token;
    ninaToken = (await createApiToken(db, ids.nina, "nina", { days: 1 })).token;
    await writeSettings(db, ids.owner, { mfaScope: "admins" });
    const baseId = (await insertBase(db, ids.owner, { name: "Hospital" })).id;
    tableId = (
      await insertTable(db, ids.owner, {
        baseId,
        name: "Patients",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "ward", label: "Ward", fieldType: "text" },
          { name: "note", label: "Note", fieldType: "text" },
          {
            name: "suspect",
            label: "Suspected of leaking",
            fieldType: "user",
            config: { multiple: true },
          },
          {
            name: "care",
            label: "In the care of",
            fieldType: "user",
            config: { multiple: true },
          },
        ],
      })
    ).id;
    await withAudit(db, { userId: ids.owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: ids.nina,
          role: "editor",
          scope: "table",
          scopeId: tableId,
        })
        .execute(),
    );
    await owner().rows.insertMany({
      tableId,
      rows: [
        { name: "Alba", ward: "north" },
        { name: "Boris", ward: "south" },
      ],
    });
    const { rows } = await owner().rows.read({ tableId, limit: 10 });
    north = rows.find((row) => row.name === "Alba")?.id ?? "";
    south = rows.find((row) => row.name === "Boris")?.id ?? "";
    ({ id: webhookId } = await createWebhook(db, key, {
      tableId,
      createdBy: ids.nina,
      kind: "smtp",
      target: "desk@example.org",
      events: ["insert", "update", "delete"],
      includeValues: true,
    }));
  }, 120_000);

  beforeEach(async () => {
    await db.deleteFrom("notifications").execute();
  });

  afterAll(async () => {
    await close?.();
  });

  it("is sent no name of a field hidden from them, nor a change of nothing else", async () => {
    await rule({ note: "hide" });
    const [both] = await sent({ columns: ["name", "note"] });
    expect(both?.changed).toEqual(["name"]);
    expect(await sent({ columns: ["note"] })).toEqual([]);
    // Shown on some rows only: named there, and not on the others.
    await rule({ note: "north" });
    const [shown] = await sent({ columns: ["name", "note"] });
    expect(shown?.changed).toEqual(["name", "note"]);
    const [other] = await sent({ rowId: south, columns: ["name", "note"] });
    expect(other?.changed).toEqual(["name"]);
  });

  it("is sent the values of the fields they see alone: one kept from them is not there, one that is empty is", async () => {
    const fields = async (rowId: string) =>
      (await sent({ rowId, columns: ["name"] }))[0]?.row?.fields;
    await rule({ note: "hide", suspect: "hide" });
    expect(await fields(north)).toEqual({
      name: "Alba",
      ward: "north",
      care: null,
    });
    // Shown on some rows only: there on those, and not on the others.
    await rule({ note: "north" });
    expect(Object.keys((await fields(north)) ?? {})).toContain("note");
    expect(Object.keys((await fields(south)) ?? {})).not.toContain("note");
  });

  it("is sent, by a test, a row and the fields they see alone", async () => {
    /** What her webhook, watching the note, sends when it is tried. */
    const tried = async () => {
      await db.deleteFrom("deliveries").execute();
      await testWebhook({ db, key, smtp: {}, log: () => undefined }, webhookId);
      const { payload } = await db
        .selectFrom("deliveries")
        .select("payload")
        .executeTakeFirstOrThrow();
      return payload as Awaited<ReturnType<typeof sent>>[number];
    };
    const watching = (names: string[] | null) =>
      withAudit(db, { userId: ids.owner, source: "web" }, (tx) =>
        tx
          .updateTable("webhooks")
          .set({ watchColumns: names })
          .where("id", "=", webhookId)
          .execute(),
      );
    await rule({ note: "north" });
    await watching(["note"]);
    expect(await tried()).toMatchObject({ rowId: north, changed: ["note"] });
    // The first row is now one whose note is kept from her.
    await owner().rows.updateMany({
      tableId,
      updates: [{ rowId: north, values: { ward: "south" } }],
    });
    const first = await tried();
    expect(first.changed).toEqual(["name"]);
    expect(Object.keys(first.row?.fields ?? {})).not.toContain("note");
    // Then one her rule keeps from her whole, and the other hers.
    await owner().rows.updateMany({
      tableId,
      updates: [{ rowId: south, values: { ward: "north" } }],
    });
    await rule({ northOnly: true });
    expect((await tried()).rowId).toBe(south);
    await watching(null);
    await owner().rows.updateMany({
      tableId,
      updates: [
        { rowId: north, values: { ward: "north" } },
        { rowId: south, values: { ward: "south" } },
      ],
    });
  });

  it("is sent no row deleted while their rule keeps some from them", async () => {
    await rule({});
    expect(await sent({ event: "delete", rowId: south })).toHaveLength(1);
    await rule({ northOnly: true });
    expect(await sent({ event: "delete", rowId: south })).toEqual([]);
    expect(await sent({ columns: ["name"] })).toHaveLength(1);
    expect(await sent({ rowId: south, columns: ["name"] })).toEqual([]);
  });

  it("is told of no field hidden from them that names them", async () => {
    await rule({ suspect: "hide" });
    const assign = async (values: Record<string, string[]>) => {
      await owner().rows.updateMany({
        tableId,
        updates: [{ rowId: north, values }],
      });
      await handleAssignments(notifyDeps(), [
        {
          tableId,
          event: "update",
          rowId: north,
          actorId: ids.owner,
          columns: Object.keys(values),
        },
      ]);
    };
    await assign({ suspect: [ids.nina] });
    expect(await bell()).toEqual([]);
    // Named in both at once: told of the one they see.
    await assign({ suspect: [], care: [] });
    await assign({ suspect: [ids.nina], care: [ids.nina] });
    expect(await bell()).toEqual([
      {
        kind: "assigned",
        rowId: north,
        data: expect.objectContaining({ column: "In the care of" }) as unknown,
      },
    ]);
  });

  it("is told once of the rows one write put them on, and of those they read alone", async () => {
    const name = `Many ${randomBytes(3).toString("hex")}`;
    await owner().rows.insertMany({
      tableId,
      rows: [
        { name, ward: "north" },
        { name, ward: "north" },
        { name, ward: "south" },
      ],
    });
    const { rows } = await owner().rows.read({ tableId, limit: 50 });
    const made = rows.filter((row) => row.name === name).map((row) => row.id);
    const give = async (care: string[]) => {
      await owner().rows.updateMany({
        tableId,
        updates: made.map((rowId) => ({ rowId, values: { care } })),
      });
      await handleAssignments(
        notifyDeps(),
        made.map((rowId) => ({
          tableId,
          event: "update",
          rowId,
          actorId: ids.owner,
          columns: ["care"],
        })),
      );
    };
    const about = (count: string) => [
      {
        kind: "assigned",
        rowId: null,
        data: expect.objectContaining({
          column: "In the care of",
          count,
        }) as unknown,
      },
    ];
    await rule({});
    await give([ids.nina]);
    expect(await bell()).toEqual(about("3"));
    await give([]);
    await db.deleteFrom("notifications").execute();
    await rule({ northOnly: true });
    await give([ids.nina]);
    expect(await bell()).toEqual(about("2"));
    await owner().rows.deleteMany({ tableId, rowIds: made });
  });

  it("is not told again of a row they were given, once it is put back", async () => {
    await rule({});
    const { id } = await owner().rows.insert({
      tableId,
      values: { name: "Back", ward: "north", care: [ids.nina] },
    });
    const added = (source: string) =>
      handleAssignments(notifyDeps(), [
        { tableId, event: "insert", rowId: id, actorId: ids.owner, source },
      ]);
    await added("web");
    expect(await bell()).toHaveLength(1);
    await owner().rows.deleteMany({ tableId, rowIds: [id] });
    await owner().rows.restore({ tableId, rowIds: [id] });
    await added("restore");
    expect(await bell()).toHaveLength(1);
    await owner().rows.deleteMany({ tableId, rowIds: [id] });
  });

  it("finds in the bell the names of the rows they read, and no other", async () => {
    const tell = () =>
      notify(notifyDeps(), [
        {
          userId: ids.nina,
          kind: "mention",
          actorId: ids.owner,
          tableId,
          rowId: north,
        },
        {
          userId: ids.nina,
          kind: "automation",
          actorId: ids.owner,
          tableId,
          rowId: south,
        },
      ]);
    const named = async () => {
      const nina = page.call({ authorization: `Bearer ${ninaToken}` });
      const { notifications } = await nina.notifications.list({});
      return new Map(notifications.map((item) => [item.rowId, item.rowTitle]));
    };
    await rule({});
    await tell();
    expect(await named()).toEqual(
      new Map([
        [north, "Alba"],
        [south, "Boris"],
      ]),
    );
    await rule({ northOnly: true });
    expect(await named()).toEqual(
      new Map([
        [north, "Alba"],
        [south, null],
      ]),
    );
  });

  it("is told of no row their rule keeps from them, but of what someone chose to tell them", async () => {
    await rule({ northOnly: true });
    const tell = (rowId: string, kind: "mention" | "automation") =>
      notify(notifyDeps(), [
        { userId: ids.nina, kind, actorId: ids.owner, tableId, rowId },
      ]);
    await tell(south, "mention");
    expect(await bell()).toEqual([]);
    await tell(north, "mention");
    await tell(south, "automation");
    expect((await bell()).map((item) => [item.kind, item.rowId])).toEqual([
      ["mention", north],
      ["automation", south],
    ]);
  });

  it("finds in the trash no name their rule kept from them on that row", async () => {
    const nina = () => page.call({ authorization: `Bearer ${ninaToken}` });
    const gone = async (name: string) => {
      await owner().rows.insertMany({
        tableId,
        rows: [{ name, ward: "south" }],
      });
      const { rows } = await owner().rows.read({ tableId, limit: 10 });
      const id = rows.find((row) => row.name === name)?.id ?? "";
      await nina().rows.deleteMany({ tableId, rowIds: [id] });
      const trash = await nina().rows.trash({ tableId, limit: 10 });
      return { id, label: trash.rows.find((row) => row.rowId === id)?.label };
    };
    await rule({});
    expect((await gone("Carla")).label).toBe("Carla");
    await rule({ name: "north" });
    const hidden = await gone("Dora");
    expect(hidden.label).toBe(hidden.id);
  });
});
