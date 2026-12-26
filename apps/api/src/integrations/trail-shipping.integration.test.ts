/**
 * The change trail's copy at the collectors (ADR 0120), on a real
 * database: what is sent, when, and what the copy shows once the trail was
 * rewritten by the role that owns it.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { Database } from "@tableurdb/db";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { createTestDatabase } from "../test-database.js";
import {
  BATCH_EVENTS,
  shipTrail,
  trailShippingStatus,
  WAITING_COUNTED,
  type TrailBatch,
} from "./trail-shipping.js";
import { linesOf, verifyTrail } from "./trail-verify.js";

/** An instance whose environment names no collector. */
const ENV = { PUBLIC_URL: "https://grid.example.org" };

describe("the change trail's copy at the collectors", () => {
  const ring = keyRing(randomBytes(32), "test");
  const sent: TrailBatch[] = [];
  let db: Database;
  let pool: pg.Pool;
  let ownerPool: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  let alice = "";
  let bob = "";
  /** Events from before the write order, oldest first (migration 0128). */
  const early: string[] = [];

  const account = async (name: string) =>
    (
      await db
        .insertInto("users")
        .values({
          email: `${name}-${randomBytes(4).toString("hex")}@example.org`,
          displayName: name,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  const write = async (
    userId: string,
    client: pg.Pool | pg.PoolClient = pool,
  ) => {
    const { rows } = await client.query<{ id: string }>(
      `insert into audit_events (user_id, action, reason)
       values ($1, 'update', $2) returning id::text as id`,
      [userId, randomUUID()],
    );
    const id = rows[0]?.id;
    if (!id) throw new Error("no event");
    return id;
  };
  const ship = () =>
    shipTrail({
      db,
      key: ring,
      env: ENV,
      send: async (batch) => {
        sent.push(batch);
      },
      runMs: 10_000,
    });
  const sentIds = () =>
    sent.flatMap((batch) => batch.events.map((event) => event.id));
  /** A first run notes how far it may go; once no transaction of the
   * cluster open then is still open, a later one goes. */
  const shipUntil = async (sentAll: readonly string[]) => {
    const done = () => sentAll.every((id) => sentIds().includes(id));
    for (let tries = 0; tries < 100 && !done(); tries += 1) {
      await ship();
      if (!done()) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(sentIds()).toEqual(expect.arrayContaining([...sentAll]));
  };
  const file = (batches: readonly TrailBatch[] = sent) =>
    batches.map((batch) => JSON.stringify(batch)).join("\n");

  beforeAll(async () => {
    const created = await createTestDatabase("trail_copy");
    db = created.db;
    pool = created.pool;
    ownerPool = created.owner.pool;
    close = created.close;
    alice = await account("Alice");
    bob = await account("Bob");
    // Only the trail's owner can still write an event without an order.
    for (const daysAgo of [3, 2, 1]) {
      const { rows } = await ownerPool.query<{ id: string }>(
        `insert into audit_events
           (user_id, action, reason, occurred_at, write_order, xact_id)
         values ($1, 'update', $2, now() - make_interval(days => $3), null, null)
         returning id::text as id`,
        [alice, randomUUID(), daysAgo],
      );
      early.push(rows[0]?.id ?? "");
    }
    await pool.query(
      `insert into instance_settings (key, value, updated_by)
       values ('trailToCollector', 'true', $1)`,
      [alice],
    );
  });

  afterAll(async () => {
    await close?.();
  });

  it("sends the whole trail: the events from before the write order by date, then the others in order", async () => {
    const before = await write(alice);
    // Turned on with no collector named yet: it begins from the start all the same.
    expect(
      await shipTrail({
        db,
        key: ring,
        env: ENV,
      }),
    ).toBe(0);
    const after = await write(bob);
    await shipUntil([...early, before, after]);
    expect(sentIds().slice(0, early.length)).toEqual(early);
    expect(sent[0]?.events.every((event) => event.order === null)).toBe(true);
    const ordered = sentIds().slice(early.length);
    expect(ordered.indexOf(before)).toBeGreaterThanOrEqual(0);
    expect(ordered.indexOf(before)).toBeLessThan(ordered.indexOf(after));
    expect(sent.map((batch) => batch.batch)).toEqual(
      sent.map((_, index) => index + 1),
    );
  });

  it("sends every event, in the order written, in chained batches", async () => {
    const from = sent.length;
    const before = sent[from - 1];
    if (!before) throw new Error("a batch before");
    const written: string[] = [];
    for (let index = 0; index < BATCH_EVENTS + 5; index += 1) {
      written.push(await write(index % 2 === 0 ? alice : bob));
    }
    await shipUntil(written);
    const batches = sent.slice(from);
    expect(
      batches.flatMap((batch) => batch.events.map((event) => event.id)),
    ).toEqual(written);
    expect(batches.map((batch) => batch.batch)).toEqual([
      before.batch + 1,
      before.batch + 2,
    ]);
    expect(batches[0]?.previous).toBe(before.digest);
    expect(batches[1]?.previous).toBe(batches[0]?.digest);
    expect(batches[0]?.key).toBe("test");
    expect((await ship()) + (await ship())).toBe(0);
  });

  it("waits for a transaction still open below what it would send", async () => {
    const open = await pool.connect();
    try {
      await open.query("begin");
      const late = await write(alice, open);
      const early = await write(bob);
      await ship();
      await ship();
      expect(sentIds()).not.toContain(early);
      await open.query("commit");
      await shipUntil([late, early]);
      expect(sentIds().slice(-2)).toEqual([late, early]);
    } finally {
      open.release();
    }
  });

  it("finds a copy that matches, and takes an erasure for one", async () => {
    const carol = await account("Carol");
    await shipUntil([await write(carol)]);
    await pool.query("select tableurdb_erase_account($1)", [carol]);
    const report = await verifyTrail(db, ring, file());
    expect(report.findings).toEqual([]);
    expect(report.erased).toBe(1);
    expect(report.matched).toBe(sentIds().length - 1);
  });

  it("reads a collector's file as a stream, its batches in any order", async () => {
    const text = file([...sent].reverse());
    const pieces = Array.from({ length: Math.ceil(text.length / 7) }, (_, at) =>
      text.slice(at * 7, at * 7 + 7),
    );
    const report = await verifyTrail(db, ring, linesOf(Readable.from(pieces)));
    expect(report.findings).toEqual([]);
    expect(report.batches).toBe(sent.length);
    expect(report.matched + report.erased).toBe(sentIds().length);
  });

  it("finds fault with a file that holds no batch", async () => {
    for (const [text, unreadable] of [
      ["", 0],
      ["2026-12-26 collector started\n{}\n", 2],
    ] as const) {
      const report = await verifyTrail(db, ring, text);
      expect(report.findings).toEqual([{ kind: "no_batch" }]);
      expect(report).toMatchObject({ batches: 0, unreadable });
    }
  });

  it("says which of the batches sent a file holds, and checks those", async () => {
    expect(sent.length).toBeGreaterThanOrEqual(3);
    const report = await verifyTrail(db, ring, file(sent.slice(1, -1)));
    expect(report).toMatchObject({
      first: sent[1]?.batch,
      last: sent.at(-2)?.batch,
      sent: sent.at(-1)?.batch,
      findings: [],
    });
    expect((await verifyTrail(db, ring, file())).last).toBe(sent.at(-1)?.batch);
  });

  it("names what the owner of the trail rewrote, and the batches lost", async () => {
    const full = sent.find((batch) => batch.events.length === BATCH_EVENTS);
    const [altered, deleted, reassigned] = full?.events ?? [];
    if (!full || !altered || !deleted || !reassigned) {
      throw new Error("a full batch");
    }
    const owner = await ownerPool.connect();
    try {
      await owner.query("begin");
      await owner.query("alter table audit_events disable trigger user");
      await owner.query(
        "update audit_events set reason = 'nothing happened' where id = any($1::uuid[])",
        [[early[0], altered.id]],
      );
      await owner.query("delete from audit_events where id = $1", [deleted.id]);
      await owner.query("update audit_events set user_id = $1 where id = $2", [
        reassigned.userId === alice ? bob : alice,
        reassigned.id,
      ]);
      await owner.query("alter table audit_events enable trigger user");
      await owner.query("commit");
    } finally {
      owner.release();
    }
    const report = await verifyTrail(db, ring, file());
    expect(report.findings).toEqual([
      { kind: "event_altered", batch: 1, id: early[0] },
      { kind: "event_altered", batch: full.batch, id: altered.id },
      { kind: "event_deleted", batch: full.batch, id: deleted.id },
      { kind: "author_changed", batch: full.batch, id: reassigned.id },
    ]);
    const lost = sent.find((batch) => batch.batch === full.batch + 1);
    const kept = sent.filter((batch) => batch !== lost);
    const gaps = await verifyTrail(db, ring, file(kept));
    expect(gaps.findings).toContainEqual({
      kind: "batch_missing",
      batch: full.batch + 1,
    });
    expect(
      gaps.findings.filter((finding) => finding.kind === "event_not_sent"),
    ).toEqual(
      lost?.events.map((event) => ({ kind: "event_not_sent", id: event.id })),
    );
  });

  it("names an early event no batch carried", async () => {
    const [first, ...rest] = sent;
    if (!first) throw new Error("the first batch");
    const thinned = {
      ...first,
      events: first.events.filter((event) => event.id !== early[1]),
    };
    const report = await verifyTrail(db, ring, file([thinned, ...rest]));
    expect(report.findings).toContainEqual({ kind: "batch_altered", batch: 1 });
    expect(report.findings).toContainEqual({
      kind: "event_not_sent",
      id: early[1],
    });
  });

  it("says how far it went, and what waits", async () => {
    expect(await trailShippingStatus(db, ENV)).toMatchObject({
      on: true,
      collector: false,
      indexed: true,
      batch: sent.at(-1)?.batch,
      waiting: 0,
      waitingMore: false,
    });
    await write(alice);
    expect((await trailShippingStatus(db, ENV)).waiting).toBe(1);
  });

  it("counts what waits up to a bound, and says there is more", async () => {
    await ownerPool.query(
      `insert into audit_events (user_id, action)
       select $1, 'update' from generate_series(1, $2::int)`,
      [alice, WAITING_COUNTED],
    );
    expect(await trailShippingStatus(db, ENV)).toMatchObject({
      waiting: WAITING_COUNTED,
      waitingMore: true,
    });
  });
});

describe("the other trails' copy at the collectors", () => {
  const ring = keyRing(randomBytes(32), "test");
  const sent: TrailBatch[] = [];
  let db: Database;
  let pool: pg.Pool;
  let ownerPool: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  let alice = "";
  let carol = "";
  /** The id of each row written, by what it is. */
  const ids: Record<string, string> = {};

  const ship = () =>
    shipTrail({
      db,
      key: ring,
      env: ENV,
      send: async (batch) => {
        sent.push(batch);
      },
      runMs: 10_000,
    });
  const sentIds = () =>
    sent.flatMap((batch) => batch.events.map((event) => event.id));
  const file = () => sent.map((batch) => JSON.stringify(batch)).join("\n");
  /** Writes one row of each trail beside the change trail. */
  const writeTrails = async (
    client: pg.Pool,
    userId: string,
    name: string,
    unordered: boolean,
  ) => {
    // The owner of the trails writes what a version before wrote: no order.
    const none = unordered ? ", null, null" : "";
    const columns = unordered ? ", write_order, xact_id" : "";
    const one = async (key: string, text: string, values: unknown[]) => {
      const { rows } = await client.query<{ id: string }>(text, values);
      ids[`${name}:${key}`] = rows[0]?.id ?? "";
      return rows[0]?.id ?? "";
    };
    await one(
      "signature",
      `insert into row_signatures
         (user_id, table_id, record_id, display_name, meaning${columns})
       values ($1, gen_random_uuid(), gen_random_uuid(), $2, 'Approved'${none})
       returning id::text as id`,
      [userId, name],
    );
    const write = await one(
      "write",
      `insert into external_writes
         (user_id, table_id, source_id, row_id, action, new_value${columns})
       values ($1, gen_random_uuid(), gen_random_uuid(), '7', 'update',
         '{"amount": 1}'${none})
       returning id::text as id`,
      [userId],
    );
    await one(
      "step",
      `insert into external_write_steps (write_id, step${columns})
       values ($1, 'applied'${none}) returning id::text as id`,
      [write],
    );
    await one(
      "status",
      `insert into external_status_events
         (user_id, table_id, row_id, action, fingerprint${columns})
       values ($1, gen_random_uuid(), '7', 'sign', repeat('f', 64)${none})
       returning id::text as id`,
      [userId],
    );
  };

  beforeAll(async () => {
    const created = await createTestDatabase("trail_others");
    db = created.db;
    pool = created.pool;
    ownerPool = created.owner.pool;
    close = created.close;
    const account = async (name: string) =>
      (
        await db
          .insertInto("users")
          .values({ email: `${name}@example.org`, displayName: name })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    alice = await account("Alice");
    carol = await account("Carol");
    await writeTrails(ownerPool, alice, "early", true);
    await writeTrails(pool, alice, "alice", false);
    await writeTrails(pool, carol, "carol", false);
    await pool.query(
      `insert into instance_settings (key, value, updated_by)
       values ('trailToCollector', 'true', $1)`,
      [alice],
    );
  });

  afterAll(async () => {
    await close?.();
  });

  it("gives each row the database's order, whatever the application's insert said", async () => {
    const { rows } = await pool.query<{ ordered: boolean }>(
      `insert into row_signatures
         (user_id, table_id, record_id, display_name, meaning, write_order, xact_id)
       values ($1, gen_random_uuid(), gen_random_uuid(), 'Alice', 'Seen', 1, null)
       returning write_order > 1 and xact_id is not null as ordered`,
      [alice],
    );
    expect(rows[0]?.ordered).toBe(true);
  });

  it("sends every trail, the rows from before first, and finds the copy whole", async () => {
    const all = Object.values(ids);
    for (let tries = 0; tries < 100; tries += 1) {
      await ship();
      if (all.every((id) => sentIds().includes(id))) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(sentIds()).toEqual(expect.arrayContaining(all));
    const events = sent.flatMap((batch) => batch.events);
    const early = events.filter((event) => event.order === null);
    expect(early.map((event) => event.id).sort()).toEqual(
      ["signature", "write", "step", "status"]
        .map((key) => ids[`early:${key}`])
        .sort(),
    );
    expect(
      events.find((event) => event.id === ids["alice:signature"]),
    ).toMatchObject({
      trail: "signature",
      action: "sign",
      userId: alice,
    });
    expect(
      events.find((event) => event.id === ids["alice:step"]),
    ).toMatchObject({
      trail: "client_write_step",
      action: "applied",
      userId: null,
    });
    const report = await verifyTrail(db, ring, file());
    expect(report.findings).toEqual([]);
    expect(report.matched).toBe(events.length);
  });

  it("takes an erasure of a signer for one", async () => {
    await pool.query("select tableurdb_erase_account($1)", [carol]);
    const report = await verifyTrail(db, ring, file());
    expect(report.findings).toEqual([]);
    // Carol's signature, client write and client row's step.
    expect(report.erased).toBe(3);
  });

  it("names what the owner rewrote in each trail", async () => {
    const owner = await ownerPool.connect();
    const tables = [
      "row_signatures",
      "external_writes",
      "external_write_steps",
      "external_status_events",
    ];
    try {
      await owner.query("begin");
      for (const table of tables) {
        await owner.query(`alter table ${table} disable trigger user`);
      }
      await owner.query(
        "update row_signatures set meaning = 'Rejected' where id = $1",
        [ids["alice:signature"]],
      );
      await owner.query(
        "update row_signatures set display_name = 'Mallory' where id = $1",
        [ids["early:signature"]],
      );
      await owner.query(
        `update external_writes set new_value = '{"amount": 2}' where id = $1`,
        [ids["alice:write"]],
      );
      await owner.query("delete from external_write_steps where id = $1", [
        ids["alice:step"],
      ]);
      await owner.query(
        "update external_status_events set user_id = null where id = $1",
        [ids["alice:status"]],
      );
      for (const table of tables) {
        await owner.query(`alter table ${table} enable trigger user`);
      }
      await owner.query("commit");
    } finally {
      owner.release();
    }
    const report = await verifyTrail(db, ring, file());
    const found = (kind: string) =>
      report.findings
        .filter((finding) => finding.kind === kind)
        .map((finding) => finding.id)
        .sort();
    expect(found("event_altered")).toEqual(
      [ids["alice:signature"], ids["alice:write"]].sort(),
    );
    expect(found("author_changed")).toEqual(
      [ids["early:signature"], ids["alice:status"]].sort(),
    );
    expect(found("event_deleted")).toEqual([ids["alice:step"]]);
    expect(report.findings).toHaveLength(5);
  });
});
