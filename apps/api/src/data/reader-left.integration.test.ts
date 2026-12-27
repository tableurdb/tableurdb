/**
 * A read whose reader has left, on PostgreSQL itself: the server stops it,
 * and its connection serves the next one.
 */
import {
  type Database,
  ReaderLeft,
  readingUntil,
  readWithin,
  runStatement,
} from "@tableurdb/db";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { settledWithin } from "../sources/relay.test-helpers.js";
import { createTestDatabase } from "../test-database.js";

const busy = { text: "select pg_sleep(20)", values: [] };
const one = { text: "select 1 as one", values: [] };

describe("a read whose reader has left", () => {
  let db: Database;
  let pool: pg.Pool;
  let owner: pg.Pool;
  let close: (() => Promise<void>) | undefined;

  /** What this database's server is busy with, by the text it was sent. */
  const running = async () => {
    const { rows } = await owner.query<{ pid: number }>(
      `select pid from pg_stat_activity
        where datname = current_database() and state = 'active' and query = $1`,
      [busy.text],
    );
    return rows.map((row) => row.pid);
  };
  const begun = async (count: number) => {
    await expect.poll(running, { timeout: 5_000 }).toHaveLength(count);
  };
  const failure = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => error,
    );

  beforeAll(async () => {
    const created = await createTestDatabase("reader_left");
    db = created.db;
    pool = created.pool;
    owner = created.owner.pool;
    close = created.close;
  });

  afterAll(async () => {
    // A failed case leaves nothing asleep behind it.
    for (const pid of await running()) {
      await owner.query("select pg_terminate_backend($1, 5000)", [pid]);
    }
    await close?.();
  });

  it("is stopped on the server, and its connection goes back to the pool", async () => {
    const page = new AbortController();
    const started = Date.now();
    const read = failure(
      readingUntil(page.signal, () =>
        readWithin(db, "15s", (run) => run(busy)),
      ),
    );
    await begun(1);
    page.abort();
    expect(await read).toBeInstanceOf(ReaderLeft);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await running()).toEqual([]);
    expect(pool.totalCount).toBe(pool.idleCount);
    // The next reader has it, and is not told to stop in its place.
    for (let index = 0; index < 20; index += 1) {
      expect(await readWithin(db, "15s", (run) => run(one))).toEqual([
        { one: 1 },
      ]);
    }
  });

  it("is stopped too when it is read a few rows at a time, and closed", async () => {
    const page = new AbortController();
    const read = failure(
      readingUntil(page.signal, () =>
        readWithin(db, "15s", async (_run, stream) => {
          for await (const rows of stream(busy, 4)) expect(rows).toEqual([]);
        }),
      ),
    );
    await begun(1);
    page.abort();
    expect(await settledWithin(read, 5_000)).toBeInstanceOf(ReaderLeft);
    expect(await running()).toEqual([]);
    expect(pool.totalCount).toBe(pool.idleCount);
    expect(await readWithin(db, "15s", (run) => run(one))).toEqual([
      { one: 1 },
    ]);
  });

  it("stops none but its own", async () => {
    const [stays, leaves] = [new AbortController(), new AbortController()];
    const reads = [stays, leaves].map((page) =>
      failure(
        readingUntil(page.signal, () =>
          readWithin(db, "15s", (run) => run(busy)),
        ),
      ),
    );
    await begun(2);
    leaves.abort();
    expect(await reads[1]).toBeInstanceOf(ReaderLeft);
    expect(await running()).toHaveLength(1);
    stays.abort();
    expect(await reads[0]).toBeInstanceOf(ReaderLeft);
  });

  it("begins nothing once its reader has left, between two statements either", async () => {
    const gone = AbortSignal.abort();
    let asked = 0;
    const never = () =>
      readWithin(db, "15s", (run) => {
        asked += 1;
        return run(one);
      });
    expect(await failure(readingUntil(gone, never))).toBeInstanceOf(ReaderLeft);
    expect(asked).toBe(0);
    const page = new AbortController();
    const between = readWithin.bind(null, db, "15s", async (run) => {
      await run(one);
      page.abort();
      return run(busy);
    });
    expect(await failure(readingUntil(page.signal, between))).toBeInstanceOf(
      ReaderLeft,
    );
    expect(await running()).toEqual([]);
  });

  it("lets a transaction it is given go on: what is written ends", async () => {
    const kept = await readingUntil(AbortSignal.abort(), () =>
      db
        .transaction()
        .execute((tx) => readWithin(tx, "15s", (run) => run(one))),
    );
    expect(kept).toEqual([{ one: 1 }]);
    expect(await runStatement(db, one)).toEqual([{ one: 1 }]);
  });
});
