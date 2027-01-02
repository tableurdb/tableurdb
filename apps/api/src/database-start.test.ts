import { createDb } from "@tableurdb/db";
import { readFile } from "node:fs/promises";
import { type AddressInfo, createServer, type Socket } from "node:net";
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

describe("the wait, through the pool the start really has", () => {
  const PASSWORD_REFUSED = Buffer.from("SFATAL\0C28P01\0Mrefused\0\0");

  // Neither comes with a code: only the pool's and the driver's own words.
  it.each([
    ["answers nothing", "ETIMEDOUT", 500, () => undefined],
    [
      "closes the connection",
      "ECONNRESET",
      10_000,
      (socket: Socket) => {
        socket.end();
      },
    ],
  ])(
    "asks again of a machine that %s",
    async (_what, code, waitMs, first) => {
      const sockets: Socket[] = [];
      const server = createServer((socket) => {
        sockets.push(socket);
        socket.on("error", () => undefined);
        // Read, as what it holds must be for its end to be seen.
        socket.resume();
        if (sockets.length === 1) {
          first(socket);
          return;
        }
        // PostgreSQL is there the next time, and refuses the sign-in.
        const length = Buffer.alloc(4);
        length.writeInt32BE(4 + PASSWORD_REFUSED.length);
        socket.end(Buffer.concat([Buffer.from("E"), length, PASSWORD_REFUSED]));
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      const { port } = server.address() as AddressInfo;
      const { pool, close } = createDb(
        `postgres://grid@127.0.0.1:${String(port)}/grid`,
        { max: 1, waitMs },
      );
      const told: string[] = [];
      try {
        await expect(
          awaitSessionConnection(pool, 60_000, (said) => {
            told.push(said);
          }),
        ).rejects.toThrow("got no connection to its database (28P01)");
        expect(told).toEqual([code]);
      } finally {
        await close();
        for (const socket of sockets) socket.destroy();
        server.close();
      }
    },
    30_000,
  );
});

describe("the mark that a database is served", () => {
  // `scripts/restore-switch.sh` goes by it: written after, or not at all, a
  // restore that people have used would be undone.
  it("is written by the process before it listens", async () => {
    const start = await readFile(new URL("index.ts", import.meta.url), "utf8");
    const marked = start.indexOf("\nawait markServed(db, new Date());\n");
    expect(marked).toBeGreaterThan(0);
    expect(start.indexOf("app.listen(")).toBeGreaterThan(marked);
    expect(start.match(/\.listen\(/g)).toHaveLength(1);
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
