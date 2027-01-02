import { type EngineTable, indexName } from "@tableurdb/core";
import { createDb, DatabaseUnreachable } from "@tableurdb/db";
import { sql } from "kysely";
import { describe, expect, it, vi } from "vitest";
import { loggedError } from "../logged-error.js";
import {
  databaseFailure,
  rethrowAuditError,
  uniqueViolation,
  valueTaken,
  violatedUnique,
} from "./pg-error.js";
import {
  onStandIn,
  postgresStandIn,
  type StandInAnswer,
} from "./postgres-stand-in.test-helpers.js";
import { isUniqueViolation } from "./schema-ops.js";

const unique = () =>
  Object.assign(new Error("duplicate key value"), {
    code: "23505",
    constraint: "users_email_unique",
    detail: "Key (email)=(ada@example.com) already exists.",
  });

/**
 * A row written in a transaction on a server whose answer to the insert is
 * `ending`: what the transaction threw, how many times the pool counted a
 * connection lost, and what the server was asked.
 */
function writeMeeting(ending: StandInAnswer) {
  return onStandIn(
    (statement) => (statement.startsWith("insert") ? ending : undefined),
    (db) =>
      db
        .transaction()
        .execute((tx) => sql`insert into notes default values`.execute(tx)),
  );
}

function thrownBy(error: unknown): unknown {
  try {
    rethrowAuditError(error);
  } catch (thrown) {
    return thrown;
  }
}

describe("PostgreSQL errors", () => {
  it("names the index a unique violation met, through what wraps it", () => {
    expect(violatedUnique(unique())).toBe("users_email_unique");
    expect(
      violatedUnique(new Error("transaction failed", { cause: unique() })),
    ).toBe("users_email_unique");
  });

  it("says a table is converting only when its guard refused", () => {
    expect(
      thrownBy(Object.assign(new Error("Table converting"), { code: "P0001" })),
    ).toMatchObject({ code: "table_converting" });
    // A type mismatch is a fault of the statement, and stays one.
    const mismatch = Object.assign(new Error("column is of type numeric"), {
      code: "42804",
    });
    expect(thrownBy(mismatch)).toBe(mismatch);
  });

  it("names no index for another failure", () => {
    expect(
      violatedUnique(
        Object.assign(new Error("violates foreign key"), {
          code: "23503",
          constraint: "orders_client_fk",
        }),
      ),
    ).toBeUndefined();
    expect(violatedUnique(new Error("boom"))).toBeUndefined();
  });

  it("lets a unique violation through, for the caller that names it", () => {
    const raised = unique();
    expect(thrownBy(raised)).toBe(raised);
    const wrapped = new Error("transaction failed", { cause: raised });
    expect(thrownBy(wrapped)).toBe(wrapped);
    expect(isUniqueViolation(thrownBy(wrapped))).toBe(true);
  });

  it("names what a trigger refused", () => {
    expect(thrownBy(new Error("Row locked"))).toMatchObject({
      code: "row_locked",
    });
    expect(thrownBy(new Error("State holds rows"))).toMatchObject({
      code: "state_holds_rows",
    });
    expect(thrownBy(new Error("Acting gives no role"))).toMatchObject({
      code: "acting_gives_no_role",
    });
  });

  it("makes a unique violation public by its constraint, never its value", () => {
    const duplicate = uniqueViolation(unique());
    expect(duplicate).toMatchObject({
      code: "duplicate_values",
      detail: "users_email_unique",
    });
    expect(uniqueViolation(new Error("other"))).toBeNull();
    // What the log keeps of it: the code and the constraint, no row value.
    expect(loggedError(unique())).toMatchObject({
      code: "23505",
      constraint: "users_email_unique",
    });
    expect(JSON.stringify(loggedError(unique()))).not.toContain("ada@");
  });
});

describe("a text too long for a field of unique values", () => {
  const table = {
    physicalName: "t_1",
    columns: [{ name: "ref", label: "Reference" }],
  } as unknown as EngineTable;
  const refused = (message: string, constraint?: string) =>
    new Error("transaction failed", {
      cause: Object.assign(new Error(message), { code: "54000", constraint }),
    });
  const long = refused(
    "index row size 3016 exceeds btree version 4 maximum 2704",
    indexName("t_1", "ref", "uq"),
  );

  it("names the field its caller knows, and the rule where none does", () => {
    expect(valueTaken(table, long)).toMatchObject({
      code: "unique_value_too_long",
      detail: "Reference",
      field: "ref",
    });
    expect(databaseFailure(long)).toMatchObject({
      code: "unique_value_too_long",
      detail: undefined,
    });
    // Far past the limit, PostgreSQL names no index.
    const far = refused("index row requires 12016 bytes, maximum size is 8191");
    expect(valueTaken(table, far)).toMatchObject({
      code: "unique_value_too_long",
      detail: undefined,
    });
    // Whoever knows what was written says which it is.
    expect(valueTaken(table, far, table.columns[0])).toMatchObject({
      code: "unique_value_too_long",
      detail: "Reference",
      field: "ref",
    });
  });

  it("says nothing of another limit of PostgreSQL, or of another index", () => {
    for (const other of [
      refused("row is too big: size 8200, maximum size 8160"),
      refused("index row size 3016 exceeds btree version 4 maximum", "sa_t_1"),
    ]) {
      expect(valueTaken(table, other)).toBe(other);
      expect(databaseFailure(other)).toBeNull();
    }
  });
});

describe("a database that gives no connection", () => {
  it("is told apart from a statement that failed, through what wraps it", () => {
    const refused = new DatabaseUnreachable(new Error("connect ECONNREFUSED"));
    expect(databaseFailure(refused)?.code).toBe("database_unreachable");
    expect(
      databaseFailure(new Error("transaction failed", { cause: refused }))
        ?.code,
    ).toBe("database_unreachable");
    expect(databaseFailure(unique())).toBeNull();
    expect(
      databaseFailure(
        Object.assign(new Error("terminating connection"), { code: "57P01" }),
      ),
    ).toBeNull();
    expect(databaseFailure(new Error("boom"))).toBeNull();
  });

  it("says a database with no room left on its disk, through what wraps it", () => {
    const full = Object.assign(
      new Error('could not extend file "base/16384/16397"'),
      { code: "53100" },
    );
    const failure = databaseFailure(
      new Error("transaction failed", { cause: full }),
    );
    expect(failure?.code).toBe("database_full");
    expect(failure?.status).toBe(507);
    // What PostgreSQL said stays in the log, as the cause.
    expect(failure?.cause).toBe(full);
    // Out of memory or of connections is another matter.
    expect(
      databaseFailure(
        Object.assign(new Error("out of memory"), { code: "53200" }),
      ),
    ).toBeNull();
  });

  it("says a database that another change kept waiting, through what wraps it", () => {
    // A lock waited for too long, a deadlock, two changes that crossed.
    for (const code of ["55P03", "40P01", "40001"]) {
      const held = Object.assign(new Error("canceling statement"), { code });
      const failure = databaseFailure(
        new Error("transaction failed", { cause: held }),
      );
      expect(failure?.code, code).toBe("database_busy");
      expect(failure?.status, code).toBe(503);
      expect(failure?.cause, code).toBe(held);
    }
    // What ran too long by itself was held up by nobody.
    const long = Object.assign(new Error("statement timeout"), {
      code: "57014",
    });
    expect(databaseFailure(long)).toBeNull();
  });

  it("is what a statement meets when its connection ends under it", async () => {
    const endings: Array<[string, StandInAnswer]> = [
      ["closed", { end: "closed" }],
      ["reset", { end: "reset" }],
      ["told to stop", { error: "57P01", severity: "FATAL" }],
      ["after another process crashed", { error: "57P02", severity: "FATAL" }],
      ["starting up", { error: "57P03", severity: "FATAL" }],
      ["broken", { error: "08006", severity: "FATAL" }],
    ];
    for (const [how, ending] of endings) {
      const { failure, counted, statements } = await writeMeeting(ending);
      expect(failure, how).toBeInstanceOf(DatabaseUnreachable);
      expect(databaseFailure(failure)?.code, how).toBe("database_unreachable");
      // The rollback on the ended connection fails too: counted once.
      expect(counted, how).toBe(1);
      expect(statements, how).toEqual([
        "begin",
        "insert into notes default values",
      ]);
    }
  });

  it("is what a statement alone, or a read a few rows at a time, meets", async () => {
    const server = await postgresStandIn(() => ({ end: "reset" }));
    const onUnreachable = vi.fn();
    const { db, close } = createDb(server.url, { onUnreachable });
    const thrown = (work: Promise<unknown>) =>
      work.then(
        () => null,
        (error: unknown) => error,
      );
    try {
      expect(await thrown(sql`select 1`.execute(db))).toBeInstanceOf(
        DatabaseUnreachable,
      );
      const streamed = thrown(
        (async () => {
          for await (const chunk of db
            .selectFrom("users")
            .select("id")
            .stream(10)) {
            return chunk;
          }
          return null;
        })(),
      );
      expect(await streamed).toBeInstanceOf(DatabaseUnreachable);
      // Two connections lost, one each.
      expect(onUnreachable).toHaveBeenCalledTimes(2);
    } finally {
      await close();
      await server.close();
    }
  });

  it("is not what a statement the server refused meets", async () => {
    const refusals: Array<[string, string]> = [
      ["a table that is not there", "42P01"],
      ["the pool's time limit", "57014"],
      ["a lock waited for too long", "55P03"],
      ["a duplicate", "23505"],
    ];
    for (const [how, code] of refusals) {
      const { failure, counted } = await writeMeeting({ error: code });
      expect(failure, how).not.toBeInstanceOf(DatabaseUnreachable);
      expect(failure, how).toMatchObject({ code });
      expect(databaseFailure(failure)?.code, how).not.toBe(
        "database_unreachable",
      );
      expect(counted, how).toBe(0);
    }
  });

  it("says a full disk the server told as it stopped, past the rollback that failed", async () => {
    // PostgreSQL that cannot write its log stops: the statement that asked
    // is told why, then its connection ends with every other.
    const { failure, counted, full } = await writeMeeting({
      error: "53100",
      severity: "PANIC",
    });
    expect(failure).toMatchObject({ code: "53100" });
    expect(databaseFailure(failure)?.code).toBe("database_full");
    expect(databaseFailure(failure)?.status).toBe(507);
    expect(full).toBe(1);
    // The connection did end: counted as one lost.
    expect(counted).toBe(1);
  });

  it("says a full disk the server told and lived through, and counts it", async () => {
    // A table's file that could not grow: the session goes on.
    const { failure, counted, full } = await writeMeeting({ error: "53100" });
    expect(databaseFailure(failure)?.code).toBe("database_full");
    expect(full).toBe(1);
    expect(counted).toBe(0);
    // Out of memory is another matter, neither counted nor said so.
    const memory = await writeMeeting({ error: "53200" });
    expect(databaseFailure(memory.failure)).toBeNull();
    expect(memory.full).toBe(0);
  });

  it("is what a query meets when nothing listens, and is counted once", async () => {
    const onUnreachable = vi.fn();
    // Port 9 takes no connection here: refused at once.
    const { db, close } = createDb("postgres://nobody:none@127.0.0.1:9/none", {
      waitMs: 2_000,
      onUnreachable,
    });
    try {
      const failure: unknown = await sql`select 1`.execute(db).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(DatabaseUnreachable);
      expect(onUnreachable).toHaveBeenCalledOnce();
      expect(JSON.stringify(loggedError(failure))).toContain("ECONNREFUSED");
    } finally {
      await close();
    }
  });
});
