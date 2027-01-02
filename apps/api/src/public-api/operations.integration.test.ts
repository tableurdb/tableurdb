/**
 * What the public API says of a base's tables (the REST list and the
 * OpenAPI document), against a real database: each table reads as a read
 * of that table alone would describe it, for an owner and for a member
 * under field rules, and the catalog is read once, however many tables
 * the base has.
 */
import { randomBytes } from "node:crypto";
import { keyRing } from "../auth/key-ring.js";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { statementsOf } from "../sent-statements.test-helpers.js";
import { loadBindings } from "../auth/access.js";
import { readerEngine } from "../data/acl.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { withAudit } from "../data/audit-context.js";
import { insertComputed } from "../data/computed.js";
import { addRelation } from "../data/relations.js";
import { createView } from "../data/views.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { saveTableCircuit } from "../data/status-circuits.js";
import { createTestDatabase } from "../test-database.js";
import { publicColumns } from "../trpc/catalog-shared.js";
import { listRecords, listTables, openApiDocument } from "./operations.js";
import type { Actor, PublicApiDeps } from "./types.js";

const suffix = randomBytes(6).toString("hex");
const always = () => true;

describe("a base's tables, as the public API describes them", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let deps: PublicApiDeps;
  let owner = "";
  let editor = "";
  let baseId = "";
  const tables: Record<string, string> = {};

  async function actor(userId: string): Promise<Actor> {
    return {
      user: {
        id: userId,
        email: `${userId}@example.org`,
        displayName: "Someone",
        isAdmin: false,
        isSupport: false,
        isAuditor: false,
        instanceRoles: [],
      },
      bindings: await loadBindings(db, userId),
    };
  }

  /** What a read of each table alone says of its fields. */
  async function oneByOne(who: Actor) {
    const out: Record<string, unknown> = {};
    for (const [name, tableId] of Object.entries(tables)) {
      const { engine, rows } = await readerEngine(db, tableId, {
        userId: who.user.id,
        bindings: who.bindings,
      });
      out[name] = publicColumns(engine, rows).map((column) => ({
        name: column.name,
        type: column.fieldType,
        kind: column.kind,
        config: column.config,
      }));
    }
    return out;
  }

  /** The same, from the list of the base's tables. */
  async function listed(who: Actor) {
    const { tables: list } = await listTables(deps, who, baseId);
    return Object.fromEntries(
      list.map((table) => [
        table.name,
        table.fields.map((field) => ({
          name: field.name,
          type: field.type,
          kind: field.kind,
          config: field.config,
        })),
      ]),
    );
  }

  /**
   * How many statements a call sends, but for the instance's settings: they
   * are kept a few seconds, and whichever call comes after reads them again.
   */
  async function statements(call: () => Promise<unknown>): Promise<number> {
    const sent = await statementsOf(call);
    return sent.filter((text) => !text.includes('"instance_settings"')).length;
  }

  async function table(name: string): Promise<string> {
    const id = (
      await insertTable(db, owner, {
        baseId,
        name,
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
    tables[name] = id;
    return id;
  }

  beforeAll(async () => {
    const created = await createTestDatabase("public_api");
    db = created.db;
    close = created.close;
    deps = {
      db,
      bus: { publish: () => Promise.resolve() } as never,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    };
    const people = await db
      .insertInto("users")
      .values([
        { email: `owner-${suffix}@example.org`, displayName: "Owner" },
        { email: `editor-${suffix}@example.org`, displayName: "Editor" },
      ])
      .returning("id")
      .execute();
    owner = people[0]?.id ?? "";
    editor = people[1]?.id ?? "";
    baseId = (await insertBase(db, owner, { name: "Atlas" })).id;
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

    // Three tables in a chain: a person's city, a city's country. A
    // person reads the country through the city: a lookup of a lookup.
    const countries = await table("Countries");
    const cities = await table("Cities");
    const people2 = await table("People");
    await addRelation(db, owner, {
      tableId: cities,
      name: "country",
      label: "Country",
      kind: "one_to_many",
      targetTableId: countries,
      twoWay: true,
      inverseLabel: "Cities",
    });
    await insertComputed(
      db,
      owner,
      {
        tableId: cities,
        name: "country_name",
        label: "Country name",
        relation: "country",
        target: "name",
      },
      always,
    );
    await addRelation(db, owner, {
      tableId: people2,
      name: "city",
      label: "City",
      kind: "one_to_many",
      targetTableId: cities,
    });
    await insertComputed(
      db,
      owner,
      {
        tableId: people2,
        name: "city_country",
        label: "City's country",
        relation: "city",
        target: "country_name",
      },
      always,
    );
    await addRelation(db, owner, {
      tableId: people2,
      name: "visited",
      label: "Visited",
      kind: "many_to_many",
      targetTableId: countries,
    });
    await insertComputed(
      db,
      owner,
      {
        tableId: people2,
        name: "visits",
        label: "Visits",
        relation: "visited",
        target: "name",
        fn: "count",
      },
      always,
    );
    // The editor does not see a city's country.
    await narrowOn(db, owner, {
      tableId: cities,
      userId: editor,
      rowFilter: null,
      columns: [
        { column: "name", access: "write" },
        { column: "country", access: "hide" },
        { column: "country_name", access: "hide" },
      ],
    });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("describes each table as a read of that table alone does", async () => {
    const who = await actor(owner);
    const fields = await listed(who);
    expect(fields).toEqual(await oneByOne(who));
    expect(
      (fields.People as Array<{ name: string }>).map((field) => field.name),
    ).toEqual(
      expect.arrayContaining(["name", "city", "city_country", "visits"]),
    );
  });

  it("leaves out, for a member under field rules, what those rules hide", async () => {
    const who = await actor(editor);
    const fields = await listed(who);
    expect(fields).toEqual(await oneByOne(who));
    expect(
      (fields.Cities as Array<{ name: string }>).map((field) => field.name),
    ).toEqual(["name"]);
    // Nor is one read as empty in a filter: it would keep every record.
    for (const key of ["country", "country_name"])
      await expect(
        listRecords(deps, who, tables.Cities ?? "", {
          filter: JSON.stringify({
            conjunction: "and",
            conditions: [{ column: key, op: "is_empty" }],
          }),
        }),
      ).rejects.toMatchObject({ code: "unknown_column", detail: key });
  });

  it("names nothing to whoever it does not reach, and keeps a person's view to them", async () => {
    const someone = async (name: string) =>
      (
        await db
          .insertInto("users")
          .values({ email: `${name}-${suffix}@example.org`, displayName: name })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const refusal = (call: Promise<unknown>) =>
      call.then(
        () => "ok",
        (error: unknown) => (error as { code?: string }).code,
      );
    const people = tables.People ?? "";
    const stranger = await actor(await someone("stranger"));
    expect([
      await refusal(openApiDocument(deps, stranger, baseId)),
      await refusal(listRecords(deps, stranger, people, {})),
    ]).toEqual(["not_found", "not_found"]);

    const own = await actor(owner);
    const { engine } = await readerEngine(db, people, {
      userId: owner,
      bindings: own.bindings,
    });
    const mine = await createView(db, engine, owner, {
      tableId: people,
      name: "Mine",
      viewType: "grid",
      ownerId: owner,
    });
    expect([
      await refusal(listRecords(deps, own, people, { view: mine.id })),
      await refusal(
        listRecords(deps, await actor(editor), people, { view: mine.id }),
      ),
    ]).toEqual(["ok", "invalid_view"]);

    // A reader reads with their session; a script would take it out.
    const readerId = await someone("reader");
    await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: readerId,
          role: "reader",
          scope: "base",
          scopeId: baseId,
        })
        .execute(),
    );
    const reader = await actor(readerId);
    expect([
      await refusal(listRecords(deps, reader, people, {})),
      await refusal(
        listRecords(deps, { ...reader, takesOut: true }, people, {}),
      ),
    ]).toEqual(["ok", "access_denied"]);
  });

  it("reads the catalog once, however many tables the base has", async () => {
    const who = await actor(owner);
    const list = await statements(() => listTables(deps, who, baseId));
    const document = await statements(() => openApiDocument(deps, who, baseId));
    for (const name of ["Rivers", "Lakes", "Peaks", "Roads"]) {
      await table(name);
    }
    const again = await actor(owner);
    expect(await statements(() => listTables(deps, again, baseId))).toBe(list);
    expect(await statements(() => openApiDocument(deps, again, baseId))).toBe(
      document,
    );
  });

  it("names each table's own states and steps, and compliance's for a table without", async () => {
    const countries = tables.Countries ?? "";
    const state = (key: string, initial = false) => ({
      key,
      label: key,
      initial,
      writable: true,
      writableFields: null,
      delete: true,
      seal: false,
    });
    const step = (key: string, from: string, to: string) => ({
      key,
      label: key,
      from,
      to,
      reason: false,
      fields: [],
      signature: "none" as const,
      fourEyes: false,
      roles: ["owner" as const],
      madeRoles: [],
    });
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", countries)
      .executeTakeFirstOrThrow();
    await saveTableCircuit(db, {
      userId: owner,
      tableId: countries,
      physicalName,
      storage: "native",
      keyed: true,
      circuit: {
        name: "Borders",
        states: [state("open", true), state("closed"), state("watched")],
        // One step from two states: named once.
        steps: [
          step("close", "open", "closed"),
          step("close", "watched", "closed"),
          step("watch", "open", "watched"),
        ],
      },
    });
    const { schemas } = (
      await openApiDocument(deps, await actor(owner), baseId)
    ).components;
    type Told = {
      properties: Record<string, { description?: string; enum?: string[] }>;
    };
    const told = (name: string, property: string) =>
      (schemas[name] as Told | undefined)?.properties[property];
    expect(told("CountriesRecord", "status")?.description).toMatch(
      /: open, closed, watched$/,
    );
    expect(told("CountriesTransition", "transition")?.enum).toEqual([
      "close",
      "watch",
    ]);
    const compliance = await db
      .selectFrom("statusCircuits as c")
      .innerJoin("statusStates as s", "s.circuitId", "c.id")
      .select("s.key")
      .where("c.tableId", "is", null)
      .where("c.key", "=", "compliance")
      .orderBy("s.position")
      .orderBy("s.key")
      .execute();
    const keys = compliance.map((row) => row.key);
    expect(keys).toContain("draft");
    expect(told("CitiesRecord", "status")?.description).toMatch(
      new RegExp(`: ${keys.join(", ")}$`),
    );
  });
});
