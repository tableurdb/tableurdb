/**
 * A creation sent again under the key it named makes nothing twice, in
 * TableurDB's own tables and in a client's (ADR 0247).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { AppError, ceilingOf } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { sqlArray } from "../auth/delegated.js";
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { keyRing } from "../auth/key-ring.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { trashColumn } from "../data/trash.js";
import { exposeTables, setTableWrites } from "../sources/expose.js";
import { setSourcePools, SourcePools } from "../sources/pools.js";
import { createSource } from "../sources/sources.js";
import { createTestDatabase } from "../test-database.js";
import { accountActor, quietDeps } from "./callers.test-helpers.js";
import {
  onceByKey,
  purgeCreationKeys,
  readCreationKey,
} from "./creation-key.js";
import { createRecords, updateRecords } from "./operations.js";
import type { Actor, PublicApiDeps } from "./types.js";

const settings = { allows: () => true, allowedHosts: [], allowPlaintext: true };

describe("a creation sent again under its key", () => {
  const key = keyRing(randomBytes(32));
  const suffix = randomBytes(4).toString("hex");
  const name = `keyed_${suffix}`;
  const role = `keyed_writer_${suffix}`;
  const url = new URL(inject("adminUrl"));
  const admin = new pg.Client({ connectionString: url.href });
  const client = new pg.Client({
    connectionString: Object.assign(new URL(url), { pathname: `/${name}` })
      .href,
  });
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let pools: SourcePools | undefined;
  let deps: PublicApiDeps;
  let owner: Actor;
  let other: Actor;
  let own = "";
  let theirs = "";

  type Fields = Record<string, unknown>;
  const create = (
    tableId: string,
    named: string | undefined,
    fields: Fields,
    actor = owner,
  ) =>
    createRecords(
      deps,
      actor,
      tableId,
      { records: [{ fields }] },
      undefined,
      undefined,
      named,
    );
  const code = async (work: Promise<unknown>) => {
    try {
      await work;
      return "ok";
    } catch (error) {
      return error instanceof AppError ? error.code : String(error);
    }
  };
  /** How many rows of TableurDB's own table hold this name. */
  const ownRows = async (value: string) => {
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", own)
      .executeTakeFirstOrThrow();
    const rows = await db
      .withoutPlugins()
      .selectFrom(physicalName as never)
      .select("id" as never)
      .where("code" as never, "=", value as never)
      .execute();
    return rows.length;
  };
  const theirRows = async (note: string) =>
    (await client.query("select id from orders where note = $1", [note]))
      .rowCount;

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`create database ${name}`);
    await admin.query(`create role ${role} login password 'writerpass'`);
    await client.connect();
    await client.query(
      [
        "create table orders (id int generated always as identity primary key, note text)",
        // Refused by the client's database as it commits, and not before.
        "create function late() returns trigger language plpgsql as $$ begin if exists (select 1 from closed) then raise exception 'closed'; end if; return null; end $$",
        "create table closed (id int)",
        "create constraint trigger late after insert on orders deferrable initially deferred for each row execute function late()",
        `grant select, insert, update on orders to ${role}`,
        `grant select on closed to ${role}`,
      ].join("; "),
    );
    const control = await createTestDatabase("creation_key");
    db = control.db;
    close = control.close;
    deps = quietDeps(db);
    owner = await accountActor(db, "Olive", suffix);
    other = await accountActor(db, "Otto", suffix);
    await giveInstanceRole(db, owner.user.id, "administrator");
    const base = await insertBase(db, owner.user.id, { name: "Shop" });
    own = (
      await insertTable(db, owner.user.id, {
        baseId: base.id,
        name: "Parts",
        columns: [
          { name: "code", label: "Code", fieldType: "text", unique: true },
          { name: "note", label: "Note", fieldType: "text" },
        ],
      })
    ).id;
    const sources = { db, key, settings };
    const source = await createSource(sources, owner.user.id, {
      name: "Shop",
      engine: "postgres",
      host: url.hostname,
      port: Number(url.port),
      database: name,
      username: role,
      password: "writerpass",
      tlsCa: null,
      allowPlaintext: true,
      connectionLimit: 5,
      queryTimeoutMs: 15_000,
      timeZone: "UTC",
    });
    pools = new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const { tableIds } = await exposeTables(sources, owner.user.id, {
      sourceId: source.id,
      baseId: base.id,
      tables: [{ schema: "public", name: "orders" }],
    });
    theirs = tableIds[0] ?? "";
    await setTableWrites(sources, owner.user.id, {
      tableId: theirs,
      update: true,
      insert: true,
      delete: false,
    });
    owner = { ...owner, bindings: await loadBindings(db, owner.user.id) };
  }, 120_000);

  afterAll(async () => {
    setSourcePools(undefined);
    await pools?.close();
    await close?.();
    await client.end();
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.query(`drop role if exists ${role}`);
    await admin.end();
  });

  it("answers the rows it made the first time, and makes none", async () => {
    const first = await create(own, "part-1", { code: "A", note: "one" });
    expect(first.replayed).toBeUndefined();
    // The same request, whatever the order its fields are written in.
    const again = await create(own, "part-1", { note: "one", code: "A" });
    // The number the first answer gave, which may be the one that was lost.
    expect(first.change).toMatch(/^\d+$/);
    expect(again).toEqual({ ...first, replayed: true });
    expect(await ownRows("A")).toBe(1);
  });

  it("answers the change that made the row, whatever changed it since", async () => {
    const asked = { code: "told", note: "one" };
    const first = await create(own, "told-again", asked);
    // Written again by the same account, through the API as well.
    await updateRecords(deps, owner, own, {
      records: [{ id: first.records[0]?.id, fields: { note: "two" } }],
    });
    expect(await create(own, "told-again", asked)).toEqual({
      ...first,
      replayed: true,
    });
  });

  it("makes one row of a request sent five times at once", async () => {
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => create(own, "part-2", { code: "B" })),
    );
    const ids = new Set(answers.map(({ records }) => records[0]?.id));
    expect(ids.size).toBe(1);
    expect(answers.filter(({ replayed }) => !replayed)).toHaveLength(1);
    expect(await ownRows("B")).toBe(1);
  });

  it("refuses the key for another request, and leaves it to another person", async () => {
    await create(own, "part-3", { code: "C" });
    expect(await code(create(own, "part-3", { code: "D" }))).toBe(
      "idempotency_key_reused",
    );
    expect(await code(create(theirs, "part-3", { note: "C" }))).toBe(
      "idempotency_key_reused",
    );
    expect(await ownRows("D")).toBe(0);
    // Someone without the table is refused it, whatever key they name.
    expect(await code(create(own, "part-3", { code: "C" }, other))).not.toBe(
      "ok",
    );
  });

  it("lets a refused creation be corrected under its key", async () => {
    await create(own, undefined, { code: "taken" });
    expect(await code(create(own, "part-4", { code: "taken" }))).toBe(
      "value_duplicate",
    );
    expect(await code(create(own, "part-4", { code: "free" }))).toBe("ok");
    expect(await ownRows("free")).toBe(1);
  });

  it("creates as many times as it is asked without a key", async () => {
    const made = [
      await create(theirs, undefined, { note: "plain" }),
      await create(theirs, undefined, { note: "plain" }),
    ];
    expect(made[0]?.records).not.toEqual(made[1]?.records);
    expect(await theirRows("plain")).toBe(2);
  });

  it("answers the row it made in a client's table", async () => {
    const first = await create(theirs, "order-1", { note: "one" });
    const again = await create(theirs, "order-1", { note: "one" });
    expect(again).toEqual({ records: first.records, replayed: true });
    expect(await theirRows("one")).toBe(1);
  });

  it("makes one row in a client's table of a request sent twice at once", async () => {
    const answers = await Promise.all(
      Array.from({ length: 4 }, () =>
        code(create(theirs, "order-2", { note: "two" })),
      ),
    );
    expect(answers).toContain("ok");
    expect(
      answers.filter((said) => said !== "ok" && said !== "creation_unsettled"),
    ).toEqual([]);
    expect(await theirRows("two")).toBe(1);
  });

  it("writes again what the client's database took back as it committed", async () => {
    await client.query("insert into closed values (1)");
    expect(await code(create(theirs, "order-3", { note: "three" }))).not.toBe(
      "ok",
    );
    expect(await theirRows("three")).toBe(0);
    await client.query("delete from closed");
    const made = await create(theirs, "order-3", { note: "three" });
    expect(made.replayed).toBeUndefined();
    expect(await theirRows("three")).toBe(1);
  });

  it("writes nothing while nothing tells whether the client's database kept it", async () => {
    await create(theirs, "order-4", { note: "four" });
    // As an instance that stopped while the client's database committed.
    await db
      .updateTable("apiCreations")
      .set({ writeIds: sqlArray([randomUUID()], "uuid") })
      .where("userId", "=", owner.user.id)
      .where("rowIds", "=", sqlArray([String(await lastOrder())], "text"))
      .execute();
    expect(await code(create(theirs, "order-4", { note: "four" }))).toBe(
      "creation_unsettled",
    );
    expect(await theirRows("four")).toBe(1);
  });

  it("says the first is unsettled, whatever stopped the one sent meanwhile", async () => {
    const asked = { userId: owner.user.id, key: "order-5", request: "five" };
    // The first ends while the second writes: nothing tells yet whether the
    // client's database kept it, and the second meets the row it left.
    const second = (request: string) =>
      onceByKey(db, { ...asked, request }, async () => {
        await onceByKey(db, asked, async (made) => {
          await made(db, { rowIds: ["5"], writeIds: [randomUUID()] });
          return ["5"];
        });
        throw new AppError("source_value_duplicate");
      });
    expect(await code(second("five"))).toBe("creation_unsettled");
    // Another request, stopped by a fault of its own, is told that fault.
    await db.deleteFrom("apiCreations").execute();
    expect(await code(second("six"))).toBe("source_value_duplicate");
  });

  const lastOrder = async () =>
    (await client.query<{ id: number }>("select max(id) as id from orders"))
      .rows[0]?.id;

  it("remembers a key as long as a form's draft, then keeps the row alone", async () => {
    await create(own, "part-5", { code: "E" });
    // A visitor who comes back to an answer that got no reply sends it again.
    expect(ceilingOf("retention.creation_key_days")).toBeGreaterThanOrEqual(
      ceilingOf("retention.form_draft_days"),
    );
    const kept = 7 * 86_400_000;
    expect(
      await purgeCreationKeys(db, new Date(Date.now() + kept - 60_000)),
    ).toBe(0);
    expect(
      await purgeCreationKeys(db, new Date(Date.now() + kept + 60_000)),
    ).toBeGreaterThan(0);
    expect(await ownRows("E")).toBe(1);
    expect(await code(create(own, "part-5", { code: "E" }))).toBe(
      "value_duplicate",
    );
  });

  it("reads a key of 1 to 255 visible characters, and refuses any other", () => {
    expect(readCreationKey(undefined)).toBeUndefined();
    for (const good of ["1", '"8e03978e-40d5"', "a b", "k".repeat(255)]) {
      expect(readCreationKey(good)).toBe(good);
    }
    for (const bad of ["", " a", "a ", "clé", "a\tb", "k".repeat(256)]) {
      expect(() => readCreationKey(bad)).toThrow(AppError);
    }
    expect(() => readCreationKey(["a", "b"])).toThrow(AppError);
  });

  it("keeps neither the key nor the request in clear", async () => {
    await create(own, "secret-looking-key", { code: "F", note: "private" });
    const kept = JSON.stringify(
      await db.selectFrom("apiCreations").selectAll().execute(),
    );
    expect(kept).not.toContain("secret-looking-key");
    expect(kept).not.toContain("private");
  });

  it("answers the first rows once a field it named is gone", async () => {
    const first = await create(own, "part-6", { code: "G", note: "kept" });
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", own)
      .executeTakeFirstOrThrow();
    await trashColumn(db, owner.user.id, table, "note");
    const again = await create(own, "part-6", { code: "G", note: "kept" });
    expect(again.records).toEqual(first.records);
  });
});
