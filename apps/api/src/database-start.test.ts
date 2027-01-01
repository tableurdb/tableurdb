import type pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertSessionConnection,
  awaitSessionConnection,
  NoDatabaseConnection,
} from "./database-start.js";
import { databasePasswordHint } from "./env.js";

/** A pool whose first connection fails as `failure` says. */
const refusing = (failure: Error) => ({
  connect: () => Promise.reject(failure),
});

/** What the start's check threw, or null. */
async function thrownBy(pool: { connect(): Promise<pg.PoolClient> }) {
  return assertSessionConnection(pool, 50).then(
    () => null,
    (error: unknown) => error,
  );
}

describe("the wait for a database that is not up yet", () => {
  const refusal = (code: string) =>
    Object.assign(new Error("made up"), { code });
  /** A pool that answers each connection asked for as the list says. */
  const answering = (...answers: (Error | pg.PoolClient)[]) => {
    const connect = vi.fn(() => {
      const answer = answers.shift() ?? refusal("XX000");
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer);
    });
    return { connect };
  };
  /** One whose session stands: it was let in, and refused a statement. */
  const denied = Object.assign(new Error("permission denied"), {
    code: "42501",
  });
  const connected = {
    on: () => connected,
    off: () => connected,
    query: () => Promise.reject(denied),
    release: () => undefined,
  } as unknown as pg.PoolClient;

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** What it ended on, the clock turned past any wait. */
  async function ended(
    pool: { connect(): Promise<pg.PoolClient> },
    withinMs: number,
  ) {
    const told: string[] = [];
    const end = awaitSessionConnection(pool, withinMs, (code) => {
      told.push(code);
    }).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(withinMs + 10_000);
    return { told, failure: await end };
  }

  it("asks again while nothing listens, then while it recovers, and says so once", async () => {
    const pool = answering(
      refusal("ENOENT"),
      refusal("ECONNREFUSED"),
      refusal("57P03"),
      connected,
    );
    const { told, failure } = await ended(pool, 300_000);
    // Let in at the fourth, whose first statement is not asked again.
    expect(failure).toBe(denied);
    expect(pool.connect).toHaveBeenCalledTimes(4);
    expect(told).toEqual(["ENOENT"]);
  });

  it("gives up once its time has passed", async () => {
    const pool = {
      connect: vi.fn(() => Promise.reject(refusal("ECONNREFUSED"))),
    };
    const { failure } = await ended(pool, 5_000);
    expect(failure).toBeInstanceOf(NoDatabaseConnection);
    expect((failure as Error).message).toContain("(ECONNREFUSED)");
    expect(pool.connect.mock.calls.length).toBeGreaterThan(4);
  });

  it.each(["28P01", "3D000", "ENOTFOUND"])(
    "does not ask again after %s, which time does not change",
    async (code) => {
      const pool = answering(refusal(code), connected);
      const { told, failure } = await ended(pool, 300_000);
      expect(failure).toBeInstanceOf(NoDatabaseConnection);
      expect(pool.connect).toHaveBeenCalledOnce();
      expect(told).toEqual([]);
    },
  );

  it("waits for nobody unless it is asked to", async () => {
    const pool = answering(refusal("ECONNREFUSED"), connected);
    const { told, failure } = await ended(pool, 0);
    expect(failure).toBeInstanceOf(NoDatabaseConnection);
    expect(pool.connect).toHaveBeenCalledOnce();
    expect(told).toEqual([]);
  });
});

describe("the start's first connection to its database", () => {
  it("is said apart when refused, by its code and never its words", async () => {
    const refused = Object.assign(
      new Error('password authentication failed for user "grid_owner"'),
      { code: "28P01" },
    );
    const failure = await thrownBy(refusing(refused));
    expect(failure).toBeInstanceOf(NoDatabaseConnection);
    const said = (failure as Error).message;
    expect(said).toContain("(28P01)");
    expect(said).toContain("DATABASE_URL");
    expect(said).not.toContain("grid_owner");
    expect((failure as Error).cause).toBe(refused);
  });

  it("leads to the hint when the server asked for a password none gave", async () => {
    const asked = new Error(
      "SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string",
    );
    const failure = await thrownBy(refusing(asked));
    expect(failure).toBeInstanceOf(NoDatabaseConnection);
    expect((failure as Error).message).not.toContain("SASL");
    const hint = databasePasswordHint(
      { DATABASE_URL: "postgres://grid@db.example.org/grid" },
      (failure as Error).cause,
    );
    expect(hint).toContain(
      "PostgreSQL asked for a password, and none was given",
    );
  });

  it("is not what a connection made, then refused a statement, meets", async () => {
    const denied = Object.assign(new Error("permission denied"), {
      code: "42501",
    });
    const client = {
      on: () => client,
      off: () => client,
      query: () => Promise.reject(denied),
      release: () => undefined,
    } as unknown as pg.PoolClient;
    const failure = await thrownBy({ connect: () => Promise.resolve(client) });
    expect(failure).toBe(denied);
  });
});
