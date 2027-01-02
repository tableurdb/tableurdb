/**
 * Records changed or deleted by the filter that matches them, their number
 * given (ADR 0277), in TableurDB's own tables and in a client's.
 */
import { randomBytes } from "node:crypto";
import { AppError, type FilterGroup, type Permission } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from "vitest";
import { loadBindings } from "../auth/access.js";
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import { addRelation } from "../data/relations.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { exposeTables, setTableWrites } from "../sources/expose.js";
import { setSourcePools, SourcePools } from "../sources/pools.js";
import { createSource } from "../sources/sources.js";
import { createTestDatabase } from "../test-database.js";
import { accountActor, quietDeps } from "./callers.test-helpers.js";
import { deleteMatching, updateMatching } from "./matching.js";
import {
  createRecords,
  deleteRecords,
  listRecords,
  transitionRecord,
  undoChange,
  updateRecords,
} from "./operations.js";
import type { Actor, PublicApiDeps } from "./types.js";

const settings = { allows: () => true, allowedHosts: [], allowPlaintext: true };
const is = (column: string, value: string): FilterGroup => ({
  conjunction: "and",
  conditions: [{ column, op: "is", value }],
});
const text = (filter: FilterGroup) => JSON.stringify(filter);
const LATE = text(is("state", "late"));

describe("records written by the filter that matches them", () => {
  const key = keyRing(randomBytes(32));
  const suffix = randomBytes(4).toString("hex");
  const name = `matching_${suffix}`;
  const role = `matching_writer_${suffix}`;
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
  let baseId = "";
  let theirs = "";
  let own = "";
  let ids: Record<string, string> = {};

  /** What refuses a call, and what it names. */
  const refusal = async (work: Promise<unknown>) => {
    try {
      await work;
      return "ok";
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return [error.code, error.detail].filter(Boolean).join(" ");
    }
  };
  /** Each invoice's code and state, as its owner reads them. */
  const states = async (tableId = own) => {
    const { records } = await listRecords(deps, owner, tableId, {});
    return Object.fromEntries(
      records.map(({ fields }) => [fields["code"], fields["state"]]),
    );
  };
  const ALL = { a: "late", b: "late", c: "paid", d: "late" };

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`create database ${name}`);
    await admin.query(`create role ${role} login password 'writerpass'`);
    await client.connect();
    await client.query(
      [
        "create table customers (id int primary key, name text)",
        "create table invoices (id int primary key, code text, state text, customer int references customers (id))",
        "insert into customers values (1, 'Ada'), (2, 'Bo'), (3, 'Cy')",
        `grant select, insert, update, delete on invoices, customers to ${role}`,
      ].join("; "),
    );
    const control = await createTestDatabase("matching");
    db = control.db;
    close = control.close;
    deps = quietDeps(db);
    owner = await accountActor(db, "Olive", suffix);
    await giveInstanceRole(db, owner.user.id, "administrator");
    baseId = (await insertBase(db, owner.user.id, { name: "Accounts" })).id;
    const sources = { db, key, settings };
    const source = await createSource(sources, owner.user.id, {
      name: "Accounts",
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
      baseId,
      tables: [
        { schema: "public", name: "invoices" },
        { schema: "public", name: "customers" },
      ],
    });
    theirs = tableIds[0] ?? "";
    await setTableWrites(sources, owner.user.id, {
      tableId: theirs,
      update: true,
      insert: true,
      delete: true,
    });
  }, 120_000);

  beforeEach(async () => {
    own = (
      await insertTable(db, owner.user.id, {
        baseId,
        name: `Invoices ${randomBytes(4).toString("hex")}`,
        columns: [
          { name: "code", label: "Code", fieldType: "text", unique: true },
          { name: "state", label: "State", fieldType: "text" },
        ],
      })
    ).id;
    owner = { ...owner, bindings: await loadBindings(db, owner.user.id) };
    const made = await createRecords(deps, owner, own, {
      records: Object.entries(ALL).map(([code, state]) => ({
        fields: { code, state },
      })),
    });
    ids = Object.fromEntries(
      Object.keys(ALL).map((code, index) => [
        code,
        made.records[index]?.id ?? "",
      ]),
    );
  });

  afterAll(async () => {
    setSourcePools(undefined);
    await pools?.close();
    await close?.();
    await client.end();
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.query(`drop role if exists ${role}`);
    await admin.end();
  });

  it("changes every record that matches and no other, and takes it back in one call", async () => {
    const written = await updateMatching(deps, owner, own, {
      filter: LATE,
      expected: 3,
      fields: { state: "sent" },
    });
    expect(written.records.map(({ id }) => id).sort()).toEqual(
      [ids["a"], ids["b"], ids["d"]].sort(),
    );
    expect(await states()).toEqual({
      a: "sent",
      b: "sent",
      c: "paid",
      d: "sent",
    });
    await undoChange(deps, owner, own, written.change ?? "");
    expect(await states()).toEqual(ALL);
  });

  it("deletes every record that matches, and brings them back in one call", async () => {
    const deleted = await deleteMatching(deps, owner, own, {
      filter: LATE,
      search: "late",
      expected: 3,
    });
    expect(deleted.records).toHaveLength(3);
    expect(await states()).toEqual({ c: "paid" });
    await undoChange(deps, owner, own, deleted.change ?? "");
    expect(await states()).toEqual(ALL);
  });

  it("counts as a list does, whichever fields that list gives back", async () => {
    const query = { search: "late", fields: "code" };
    const { total } = await listRecords(deps, owner, own, query);
    expect(total).toBe(3);
    const { search } = query;
    expect(
      (await deleteMatching(deps, owner, own, { search, expected: total }))
        .records,
    ).toHaveLength(total);
  });

  it("writes nothing when another number matches, and says how many do", async () => {
    for (const expected of [0, 2, 4]) {
      expect(
        await refusal(
          updateMatching(deps, owner, own, {
            filter: LATE,
            expected,
            fields: { state: "sent" },
          }),
        ),
      ).toBe("matches_differ 3");
      expect(
        await refusal(
          deleteMatching(deps, owner, own, { filter: LATE, expected }),
        ),
      ).toBe("matches_differ 3");
    }
    expect(await states()).toEqual(ALL);
    // None matches, and none was counted: a job that runs each night.
    expect(
      await updateMatching(deps, owner, own, {
        filter: text(is("state", "lost")),
        expected: 0,
        fields: { state: "sent" },
      }),
    ).toEqual({ records: [] });
  });

  it("refuses a call without its filter, its count or its fields, and one past what a call writes", async () => {
    const fields = { state: "sent" };
    for (const [body, told] of [
      [{ expected: 4, fields }, "invalid_body one of filter, view and search"],
      [{ filter: LATE, expected: 3, fields: {} }, "invalid_body fields"],
      [{ filter: LATE, expected: 1_001, fields }, "invalid_body expected"],
      [{ filter: LATE, fields }, "invalid_body expected"],
      [{ filter: LATE, expected: 3, fields, id: 1 }, "invalid_body"],
      [{ filter: LATE, expected: 3, fields: { due: 1 } }, "unknown_column due"],
    ] as const) {
      expect(await refusal(updateMatching(deps, owner, own, body))).toContain(
        told,
      );
    }
    expect(
      await refusal(deleteMatching(deps, owner, own, { expected: 4 })),
    ).toBe("invalid_body one of filter, view and search");
    expect(await states()).toEqual(ALL);
  });

  it("writes none when a record changed on the way no longer matches", async () => {
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", own)
      .executeTakeFirstOrThrow();
    const writes = [
      () =>
        updateMatching(deps, owner, own, {
          filter: LATE,
          expected: 3,
          fields: { code: null },
        }),
      () => deleteMatching(deps, owner, own, { filter: LATE, expected: 2 }),
    ];
    for (const [index, write] of writes.entries()) {
      const code = ["a", "b"][index] ?? "";
      let asked: Promise<string> = Promise.resolve("");
      await withAudit(
        db,
        { userId: owner.user.id, tableId: own },
        async (tx) => {
          await sql`update ${sql.table(physicalName)} set state = 'paid' where id = ${ids[code]}`.execute(
            tx,
          );
          // It read the record as it was, and waits for this one to end.
          asked = refusal(write());
          await vi.waitFor(
            async () => {
              const { rows } = await sql<{ n: number }>`
              select count(*)::int as n from pg_stat_activity
               where datname = current_database() and wait_event_type = 'Lock'
            `.execute(db);
              expect(rows[0]?.n).toBe(1);
            },
            { timeout: 10_000, interval: 50 },
          );
        },
      );
      expect(await asked).toBe(`matches_differ ${String(2 - index)}`);
    }
    expect(await states()).toEqual({ ...ALL, a: "paid", b: "paid" });
  });

  it("names the record that refuses the whole", async () => {
    for (const transition of ["submit", "lock"]) {
      await transitionRecord(deps, owner, own, ids["b"] ?? "", { transition });
    }
    const asked = { filter: LATE, expected: 3 };
    expect(
      await refusal(
        updateMatching(deps, owner, own, {
          ...asked,
          fields: { state: "sent" },
        }),
      ),
    ).toBe(`row_locked record ${ids["b"] ?? ""}`);
    expect(await refusal(deleteMatching(deps, owner, own, asked))).toBe(
      `row_locked record ${ids["b"] ?? ""}`,
    );
    expect(await states()).toEqual(ALL);
  });

  it("reaches what the caller reads, asked as a list is", async () => {
    const editor = await accountActor(db, `Ed-${own.slice(-6)}`, suffix);
    await withAudit(db, { userId: owner.user.id }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: editor.user.id,
          role: "editor",
          scope: "table",
          scopeId: own,
        })
        .execute(),
    );
    await narrowOn(db, owner.user.id, {
      tableId: own,
      userId: editor.user.id,
      columns: [],
      rowFilter: {
        conjunction: "or",
        conditions: [
          { column: "code", op: "is", value: "a" },
          { column: "code", op: "is", value: "c" },
        ],
      },
    });
    const bindings = await loadBindings(db, editor.user.id);
    const body = { filter: LATE, fields: { state: "sent" } };
    // The others that match are not theirs to know of.
    expect(
      await refusal(
        updateMatching(deps, { ...editor, bindings }, own, {
          ...body,
          expected: 3,
        }),
      ),
    ).toBe("matches_differ 1");
    await updateMatching(deps, { ...editor, bindings }, own, {
      ...body,
      expected: 1,
    });
    expect(await states()).toEqual({ ...ALL, a: "sent" });
    const scope = { baseIds: null, readOnly: false, allowDelete: false };
    expect(
      await refusal(
        deleteMatching(deps, { ...owner, scope } as Actor, own, {
          filter: LATE,
          // Another number than there are, which it is not told.
          expected: 9,
        }),
      ),
    ).toBe("token_cannot_delete");
  });

  it("refuses a program whose role takes no rows out, and one that may only read", async () => {
    const fields = { state: "sent" };
    const asked = async (permissions: Permission[]) => {
      const role = { id: "made", name: "Made", permissions };
      const program: Actor = {
        ...owner,
        bindings: [{ role, scope: "table", scopeId: own }],
        takesOut: true,
      };
      const body = { filter: LATE, expected: 2 };
      return [
        await refusal(updateMatching(deps, program, own, { ...body, fields })),
        await refusal(deleteMatching(deps, program, own, body)),
      ];
    };
    const writes: Permission[] = ["rows.read", "rows.write", "rows.delete"];
    expect(await asked(writes)).toEqual(["access_denied", "access_denied"]);
    expect(await asked(["rows.read", "data.export"])).toEqual([
      "access_denied",
      "access_denied",
    ]);
    expect(await asked([...writes, "data.export"])).toEqual([
      "matches_differ 3",
      "matches_differ 3",
    ]);
  });

  it("writes a thousand in a call and takes them back, and no more", async () => {
    const all = text({
      conjunction: "and",
      conditions: [{ column: "state", op: "is", value: "many" }],
    });
    for (let page = 0; page < 10; page += 1) {
      await createRecords(deps, owner, own, {
        records: Array.from({ length: 100 }, (_, index) => ({
          fields: { code: `m${String(page * 100 + index)}`, state: "many" },
        })),
      });
    }
    const many = { filter: all, expected: 1_000 };
    const written = await updateMatching(deps, owner, own, {
      ...many,
      fields: { state: "done" },
    });
    expect(written.records).toHaveLength(1_000);
    await undoChange(deps, owner, own, written.change ?? "");
    const deleted = await deleteMatching(deps, owner, own, many);
    expect(deleted.records).toHaveLength(1_000);
    expect(await states()).toEqual(ALL);
    await undoChange(deps, owner, own, deleted.change ?? "");
    await createRecords(deps, owner, own, {
      records: [{ fields: { code: "over", state: "many" } }],
    });
    expect(await refusal(deleteMatching(deps, owner, own, many))).toBe(
      "matches_differ 1001",
    );
    // Nor when counting them takes too long: a thousand read are not all.
    type Query = (this: pg.Client, ...sent: unknown[]) => unknown;
    const query = Object.getOwnPropertyDescriptor(pg.Client.prototype, "query")
      ?.value as Query;
    const slow = vi
      .spyOn(pg.Client.prototype, "query")
      .mockImplementation(function (this: pg.Client, ...sent: unknown[]) {
        const [first] = sent as [string | { text?: string }];
        const said = typeof first === "string" ? first : (first.text ?? "");
        if (!said.includes("count(*)")) return query.apply(this, sent) as never;
        const stopped = new Error("canceling statement due to timeout");
        return Promise.reject(
          Object.assign(stopped, { code: "57014" }),
        ) as never;
      });
    try {
      expect(await refusal(deleteMatching(deps, owner, own, many))).toBe(
        "read_timeout",
      );
      expect(slow).toHaveBeenCalled();
    } finally {
      slow.mockRestore();
    }
  }, 60_000);

  it("writes a client's records the same way", async () => {
    await client.query(
      "insert into invoices values (1, 'a', 'late'), (2, 'b', 'late'), (3, 'c', 'paid')",
    );
    expect(
      await refusal(
        updateMatching(deps, owner, theirs, {
          filter: LATE,
          expected: 3,
          fields: { state: "sent" },
        }),
      ),
    ).toBe("matches_differ 2");
    await updateMatching(deps, owner, theirs, {
      filter: LATE,
      expected: 2,
      fields: { state: "sent" },
    });
    expect(await states(theirs)).toEqual({ a: "sent", b: "sent", c: "paid" });
    const gone = await deleteMatching(deps, owner, theirs, {
      filter: text(is("state", "sent")),
      expected: 2,
    });
    expect(gone.records.map(({ id }) => id).sort()).toEqual(["1", "2"]);
    expect((await client.query("select code from invoices")).rows).toEqual([
      { code: "c" },
    ]);
  });

  it("says which of a client's records refuses a change, or a deletion", async () => {
    await client.query(
      "truncate invoices; insert into invoices values (81, 'a', 'late'), (82, 'b', 'late')",
    );
    const place = async (work: Promise<unknown>) =>
      work.then(
        () => "ok",
        (error: unknown) =>
          error instanceof AppError ? [error.code, error.record] : error,
      );
    const change = (...given: Array<[string, Record<string, unknown>]>) =>
      place(
        updateRecords(deps, owner, theirs, {
          records: given.map(([id, fields]) => ({ id, fields })),
        }),
      );
    const sent = { state: "sent" };
    // One with nothing to write keeps its place among those sent.
    expect(await change(["81", {}], ["81", sent], ["83", sent])).toEqual([
      "source_row_missing",
      2,
    ]);
    // A program that sends a record whole gives its key with the rest.
    const whole = { ...sent, f_id: 81 };
    expect(
      await change(["81", whole], ["82", sent], ["83", { ...sent, f_id: 83 }]),
    ).toEqual(["source_row_missing", 2]);
    expect(await change(["81", whole], ["83", sent])).toEqual([
      "source_row_missing",
      1,
    ]);
    expect(
      await change(["81", {}], ["81", whole], ["82", { ...sent, f_id: 99 }]),
    ).toEqual(["column_is_read_only", 2]);
    // The one that gives another key, not the last to name the row.
    expect(
      await change(["81", whole], ["82", { f_id: 99 }], ["82", sent]),
    ).toEqual(["column_is_read_only", 1]);
    expect(
      await place(deleteRecords(deps, owner, theirs, ["81", "83"])),
    ).toEqual(["source_row_missing", 1]);
    for (const transition of ["submit", "lock"]) {
      await transitionRecord(deps, owner, theirs, "82", { transition });
    }
    expect(await change(["81", {}], ["81", sent], ["82", sent])).toEqual([
      "row_locked",
      2,
    ]);
    expect(
      await place(deleteRecords(deps, owner, theirs, ["81", "82"])),
    ).toEqual(["row_locked", 1]);
    expect(
      await refusal(
        deleteMatching(deps, owner, theirs, { filter: LATE, expected: 2 }),
      ),
    ).toBe("row_locked record 82");
    expect(await states(theirs)).toEqual({ a: "late", b: "late" });
  });

  it.each([
    ["a value", { state: "sent" }, "state = 'paid'", "state"],
    ["a link", { customer: ["2"] }, "customer = 3", "customer"],
  ])(
    "writes none of a client's records when %s changed on the way",
    async (_what, given, meanwhile, named) => {
      await client.query(
        "truncate invoices; insert into invoices values (1, 'a', 'late', 1), (2, 'b', 'late', 1)",
      );
      const other = new pg.Client({
        connectionString: Object.assign(new URL(url), { pathname: `/${name}` })
          .href,
      });
      await other.connect();
      try {
        await other.query("begin");
        await other.query(`update invoices set ${meanwhile} where id = 2`);
        const asked = refusal(
          updateMatching(deps, owner, theirs, {
            filter: LATE,
            expected: 2,
            fields: given,
          }),
        );
        await vi.waitFor(
          async () => {
            const { rows } = await client.query<{ n: number }>(
              "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
            );
            expect(rows[0]?.n).toBe(1);
          },
          { timeout: 10_000, interval: 50 },
        );
        await other.query("commit");
        expect((await asked).toLowerCase()).toBe(
          `source_conflict ${named}, record 2`,
        );
      } finally {
        await other.end();
      }
      const { rows } = await client.query(
        "select id, state, customer from invoices order by id",
      );
      expect(rows).toEqual([
        { id: 1, state: "late", customer: 1 },
        {
          id: 2,
          ...("customer" in given
            ? { state: "late", customer: 3 }
            : { state: "paid", customer: 1 }),
        },
      ]);
    },
  );

  it("gives no record one alone may hold to several", async () => {
    const holders = (
      await insertTable(db, owner.user.id, {
        baseId,
        name: `Customers ${randomBytes(4).toString("hex")}`,
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
    const { inverseId } = await addRelation(db, owner.user.id, {
      tableId: own,
      label: "Customer",
      targetTableId: holders,
      kind: "one_to_many",
      twoWay: true,
      inverseLabel: "Bills",
      inverseName: "bills",
    });
    expect(inverseId).not.toBeNull();
    owner = { ...owner, bindings: await loadBindings(db, owner.user.id) };
    await createRecords(deps, owner, holders, {
      records: ["Ada", "Bo"].map((name) => ({ fields: { name } })),
    });
    const give = (who: string[], codes: string[]) =>
      refusal(
        updateMatching(deps, owner, holders, {
          filter: text({
            conjunction: "or",
            conditions: who.map((value) => ({
              column: "name",
              op: "is",
              value,
            })),
          }),
          expected: who.length,
          fields: { bills: codes.map((code) => ids[code] ?? "") },
        }),
      );
    const held = async () => {
      const { records } = await listRecords(deps, owner, holders, {});
      return records.map(
        ({ fields }) => ((fields["bills"] ?? []) as unknown[]).length,
      );
    };
    expect(await give(["Ada", "Bo"], ["a"])).toBe("invalid_link_count Bills");
    expect(await held()).toEqual([0, 0]);
    // To one it is given, and from several it is taken away.
    expect(await give(["Bo"], ["a", "b"])).toBe("ok");
    expect(await held()).toEqual([0, 2]);
    expect(await give(["Ada", "Bo"], [])).toBe("ok");
    expect(await held()).toEqual([0, 0]);
  });
});
