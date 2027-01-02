/**
 * What the role the application signs in as cannot do to what it keeps
 * (ADR 0119), whatever a statement reaching the database asks: the attacks
 * on the trail, played as that role, on a real database.
 */
import { randomBytes, randomUUID } from "node:crypto";
import {
  buildCreateTable,
  buildInsert,
  type CircuitDefinition,
  definitionOf,
} from "@tableurdb/core";
import { grantRuntimeRole, type Database } from "@tableurdb/db";
import { sql } from "kysely";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, RUNTIME_ROLE } from "../test-database.js";
import { runRows, withAudit } from "./audit-context.js";
import { listCircuitTemplates } from "./status-circuits.js";

const table = `t_${randomBytes(16).toString("hex")}`;
const columns = [{ name: "amount", fieldType: "number" as const, config: {} }];
const TRAILS = [
  ["audit_events", "id"],
  ["row_signatures", "id"],
  ["external_writes", "id"],
  ["external_write_steps", "write_id"],
  ["external_status_events", "id"],
] as const;

describe("the role the application signs in as", () => {
  let db: Database;
  let pool: pg.Pool;
  let ownerPool: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  let userId = "";
  let rowId = "";
  const tableId = randomUUID();

  const inTransaction = async (...statements: string[]) => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      for (const statement of statements) await client.query(statement);
    } finally {
      await client.query("rollback").catch(() => undefined);
      client.release();
    }
  };
  const held = async () => {
    const { rows } = await ownerPool.query<{ amount: string; status: string }>(
      `select amount::text as amount, tableurdb_status as status from "${table}" where id = $1`,
      [rowId],
    );
    return rows[0];
  };

  beforeAll(async () => {
    const created = await createTestDatabase("runtime_role");
    db = created.db;
    pool = created.pool;
    ownerPool = created.owner.pool;
    close = created.close;
    for (const statement of buildCreateTable({ table, columns })) {
      await pool.query(statement.text, [...statement.values]);
    }
    userId = (
      await db
        .insertInto("users")
        .values({
          email: `runtime-${randomBytes(4).toString("hex")}@example.org`,
          displayName: "Rae Runtime",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const inserted = await withAudit(db, { userId, tableId }, (tx) =>
      runRows(tx, buildInsert({ table, columns, values: { amount: "10" } })),
    );
    rowId = String(inserted[0]?.id);
    for (const action of ["submit", "lock", "sign"] as const) {
      const status = { submit: "submitted", lock: "locked", sign: "signed" };
      await withAudit(db, { userId, tableId, action }, (tx) =>
        tx.executeQuery({
          sql: `update "${table}" set tableurdb_status = $1 where id = $2`,
          parameters: [status[action], rowId],
          query: { kind: "RawNode" } as never,
          queryId: { queryId: randomUUID() },
        }),
      );
    }
  });

  afterAll(async () => {
    await close?.();
  });

  it("owns nothing it keeps", async () => {
    const { rows } = await pool.query<{ owned: number }>(
      `select count(*)::int as owned from pg_class c
        where pg_has_role(current_user, c.relowner, 'MEMBER')
          and c.relnamespace = 'public'::regnamespace`,
    );
    expect(rows[0]?.owned).toBe(0);
  });

  it.each(TRAILS)("cannot rewrite or empty %s", async (trail, column) => {
    for (const statement of [
      `update ${trail} set ${column} = ${column}`,
      `delete from ${trail}`,
      `truncate ${trail}`,
    ]) {
      await expect(pool.query(statement)).rejects.toThrow(/permission denied/);
    }
    await expect(
      pool.query(`alter table ${trail} disable trigger user`),
    ).rejects.toThrow(/must be owner/);
  });

  it("cannot choose an event's place in the trail, or leave it without one", async () => {
    // Placed below what the collectors already have, or with no order at
    // all, an event would never leave for them (ADR 0121).
    const { rows: before } = await ownerPool.query<{ top: string }>(
      "select coalesce(max(write_order), 0)::text as top from audit_events",
    );
    const { rows } = await pool.query<{
      order: string | null;
      xact: string;
      own: string;
    }>(
      `insert into audit_events (user_id, action, write_order, xact_id)
       values ($1, 'update', 1, '1'::xid8), ($1, 'update', null, null)
       returning write_order::text as "order", xact_id::text as xact,
                 pg_current_xact_id()::text as own`,
      [userId],
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(BigInt(row.order ?? "0")).toBeGreaterThan(
        BigInt(before[0]?.top ?? "0"),
      );
      expect(row.xact).toBe(row.own);
    }
  });

  it("does not get past the trail with the flags that open it", async () => {
    await expect(
      inTransaction(
        "select set_config('tableurdb.purge_audit', 'on', true)",
        "delete from audit_events",
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      inTransaction(
        "select set_config('tableurdb.anonymize', 'on', true)",
        "update audit_events set user_id = user_id",
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      inTransaction(
        "select set_config('tableurdb.rename_rows', 'on', true)",
        "update external_writes set row_id = row_id",
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      inTransaction(
        "select set_config('tableurdb.migrate', 'on', true)",
        "insert into workspaces (name) values ('Hidden')",
      ),
    ).rejects.toThrow(/Audit context required/);
  });

  it("renames a client's row in its trail only as entries of its own tell", async () => {
    const rekeyed = (from: string, to: string) =>
      `insert into external_status_events (user_id, table_id, row_id, action, detail)
       values ('${userId}', '${tableId}', '${to}', 'rekeyed', '{"from": "${from}"}')`;
    const signed = (row: string) =>
      `insert into row_signatures (user_id, table_id, record_id, display_name, meaning)
       values ('${userId}', '${tableId}', '${row}', 'Ann', 'Approved')`;
    const rename = `select tableurdb_rename_client_rows('${tableId}')`;
    const names = async () =>
      (
        await pool.query<{ name: string }>(
          `select record_id as name from row_signatures
            where table_id = $1 order by name`,
          [tableId],
        )
      ).rows.map(({ name }) => name);
    await pool.query(signed("one"));
    await pool.query(signed("two"));
    // What an earlier transaction told opens nothing.
    await pool.query(rekeyed("one", "three"));
    await pool.query(rename);
    expect(await names()).toEqual(["one", "two"]);
    // Nor do two rows become one.
    await expect(inTransaction(rekeyed("one", "two"), rename)).rejects.toThrow(
      /Audit immutable/,
    );
    // Nor one the name of another that stays as it was.
    await expect(
      inTransaction(rekeyed("one", "three"), rename),
    ).rejects.toThrow(/Audit immutable/);
    await inTransaction(rekeyed("one", "four"), rename, "commit");
    expect(await names()).toEqual(["four", "two"]);
    const { rows } = await pool.query<{ row: string }>(
      `select row_id as row from external_status_events
        where table_id = $1 and detail ->> 'from' = 'one' order by at, row`,
      [tableId],
    );
    expect(rows.map(({ row }) => row)).toEqual(["three", "four"]);
  });

  // The trigger takes its rules from the table's status circuit (ADR
  // 0124): rules the role could rewrite would let it unseal a signed row.
  describe("its table's status circuit", () => {
    const context = (action = "") =>
      `select set_config('tableurdb.user_id', '${userId}', true),
              set_config('tableurdb.table_id', '${tableId}', true),
              set_config('tableurdb.action', '${action}', true)`;
    /**
     * Saves a template's circuit on the table, as its editor does, changed
     * first if asked: the one way the role has to change a circuit.
     */
    const replace = async (
      template: string,
      remap: Record<string, string>,
      change: (circuit: CircuitDefinition) => void = () => undefined,
    ) => {
      const shipped = (await listCircuitTemplates(db)).find(
        (circuit) => circuit.key === template,
      );
      if (!shipped) throw new Error(`no template ${template}`);
      const circuit = definitionOf(shipped);
      change(circuit);
      return withAudit(db, { userId, tableId }, (tx) =>
        sql`select tableurdb_save_status_circuit(
              ${tableId}::uuid,
              ${JSON.stringify(circuit)}::jsonb,
              ${JSON.stringify(remap)}::jsonb
            )`.execute(tx),
      );
    };
    const circuitEvents = async () =>
      (
        await ownerPool.query<{ n: number }>(
          `select count(*)::int as n from audit_events
            where catalog_table = 'status_circuits' and table_id = $1`,
          [tableId],
        )
      ).rows[0]?.n;

    beforeAll(async () => {
      await withAudit(db, { userId }, async (tx) => {
        const space = await tx
          .insertInto("workspaces")
          .values({ name: "Circuits", createdBy: userId })
          .returning("id")
          .executeTakeFirstOrThrow();
        const base = await tx
          .insertInto("bases")
          .values({ name: "Circuits", workspaceId: space.id })
          .returning("id")
          .executeTakeFirstOrThrow();
        await tx
          .insertInto("dataTables")
          .values({
            id: tableId,
            baseId: base.id,
            name: "Ledger",
            physicalName: table,
          })
          .execute();
      });
    });

    it.each([
      "update status_states set row_writable = true, seal = false",
      "delete from status_transitions",
      "delete from status_circuits",
      `insert into status_transition_grants (transition_id, role_key)
         select id, 'viewer' from status_transitions`,
      "truncate status_states cascade",
    ])("cannot rewrite them: %s", async (statement) => {
      await expect(pool.query(statement)).rejects.toThrow(/permission denied/);
      expect(await held()).toEqual({ amount: "10", status: "signed" });
    });

    it("cannot move a signed row by calling it a circuit's remap", async () => {
      await expect(
        inTransaction(
          context("remap"),
          `update "${table}" set tableurdb_status = 'draft' where id = '${rowId}'`,
        ),
      ).rejects.toThrow(/Invalid status|Row locked/);
      expect(await held()).toEqual({ amount: "10", status: "signed" });
    });

    it("cannot free a signed row with a circuit whose signed state writes", async () => {
      const before = await circuitEvents();
      await expect(
        replace("compliance", {}, (circuit) => {
          for (const state of circuit.states) {
            if (state.key === "signed") {
              state.seal = false;
              state.writable = true;
              state.delete = true;
            }
          }
        }),
      ).rejects.toThrow(/Row locked/);
      expect(await held()).toEqual({ amount: "10", status: "signed" });
      expect(await circuitEvents()).toBe(before);
    });

    it.each([
      ["a circuit with no sealed state of that name", "simple_review", {}],
      ["a remap away from it", "compliance", { signed: "draft" }],
      [
        "a remap to a sealed state elsewhere",
        "simple_review",
        { signed: "approved" },
      ],
    ])(
      "cannot free a signed row with %s",
      async (_what, template, remap: Record<string, string>) => {
        const before = await circuitEvents();
        await expect(replace(template, remap)).rejects.toThrow(/Row locked/);
        expect(await held()).toEqual({ amount: "10", status: "signed" });
        expect(await circuitEvents()).toBe(before);
      },
    );

    it("changes it through the owner only, and the change is on the trail", async () => {
      const before = await circuitEvents();
      await replace("compliance", {});
      expect(await circuitEvents()).toBe((before ?? 0) + 1);
      expect(await held()).toEqual({ amount: "10", status: "signed" });
    });

    it("has it forget a field its catalog no longer holds, and no other", async () => {
      await withAudit(db, { userId, tableId }, (tx) =>
        tx
          .insertInto("dataColumns")
          .values({
            tableId,
            name: "kept",
            physicalName: "kept",
            label: "Kept",
            fieldType: "text",
            position: 0,
          })
          .execute(),
      );
      await replace("compliance", {}, (circuit) => {
        for (const state of circuit.states) {
          if (!state.seal) state.writableFields = ["kept", "gone"];
        }
        for (const step of circuit.steps) step.fields = ["gone", "kept"];
      });
      const named = async () => {
        const { rows } = await ownerPool.query<{ fields: string }>(
          `select distinct array_to_string(s.writable_fields, ' ') as fields
             from status_states s join status_circuits c on c.id = s.circuit_id
            where c.table_id = $1 and not s.seal
            union all
           select distinct array_to_string(t.require_fields, ' ')
             from status_transitions t
             join status_circuits c on c.id = t.circuit_id
            where c.table_id = $1`,
          [tableId],
        );
        return rows.map((row) => row.fields);
      };
      const forget = (field: string) =>
        withAudit(db, { userId, tableId }, (tx) =>
          sql`select tableurdb_forget_status_field(${tableId}::uuid, ${field})`.execute(
            tx,
          ),
        );
      expect(await named()).toEqual(["kept gone", "gone kept"]);
      const before = (await circuitEvents()) ?? 0;

      await expect(forget("kept")).rejects.toThrow();
      await expect(
        pool.query("select tableurdb_forget_status_field($1, 'gone')", [
          tableId,
        ]),
      ).rejects.toThrow(/Audit context required/);
      expect(await named()).toEqual(["kept gone", "gone kept"]);
      expect(await circuitEvents()).toBe(before);

      await forget("gone");
      expect(await named()).toEqual(["kept", "kept"]);
      expect(await circuitEvents()).toBe(before + 1);
      // Nothing named it any more: nothing changed, and nothing is said.
      await forget("gone");
      expect(await circuitEvents()).toBe(before + 1);
    });
  });

  // A name a function leaves unqualified is looked up among the session's
  // temporary tables first, even before PostgreSQL's own, unless its path
  // names them: every function of the instance looks there last.
  describe("with temporary tables named as the instance's", () => {
    /** Runs as the role, in one transaction that is then undone. */
    const undone = async <T>(run: (client: pg.PoolClient) => Promise<T>) => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query(
          `select set_config('tableurdb.user_id', $1, true),
                  set_config('tableurdb.table_id', $2, true)`,
          [userId, tableId],
        );
        return await run(client);
      } finally {
        await client.query("rollback").catch(() => undefined);
        client.release();
      }
    };

    it("cannot change a signed row under rules of its own", async () => {
      await expect(
        undone(async (client) => {
          for (const name of ["status_circuits", "status_states"]) {
            await client.query(
              `create temp table ${name} as select * from public.${name}`,
            );
          }
          await client.query(
            `update pg_temp.status_states
                set row_writable = true, seal = false, allow_delete = true`,
          );
          await client.query(
            `update public."${table}" set amount = 31337 where id = $1`,
            [rowId],
          );
        }),
      ).rejects.toThrow(/Row locked/);
      expect(await held()).toEqual({ amount: "10", status: "signed" });
    });

    it("cannot keep a row's event from the trail", async () => {
      const events = await undone(async (client) => {
        await client.query(
          "create temp table audit_events (like public.audit_events including defaults)",
        );
        const added = await client.query<{ id: string }>(
          `insert into public."${table}" (amount) values (5) returning id`,
        );
        const { rows } = await client.query<{ n: number }>(
          "select count(*)::int as n from public.audit_events where record_id = $1",
          [added.rows[0]?.id],
        );
        return rows[0]?.n;
      });
      expect(events).toBe(1);
    });

    it("cannot pass for the owner of the trail", async () => {
      await expect(
        undone(async (client) => {
          await client.query(
            `create temp table pg_class as
               select 'public.audit_events'::regclass::oid as oid,
                      (select r.oid from pg_catalog.pg_roles r
                        where r.rolname = current_user) as relowner`,
          );
          await client.query(
            `select set_config('tableurdb.migrate', 'on', true),
                    set_config('tableurdb.user_id', '', true)`,
          );
          await client.query(
            "insert into public.workspaces (name) values ('Hidden')",
          );
        }),
      ).rejects.toThrow(/Audit context required/);
    });

    // What a foreign key deletes goes as the owner of the table, and so do
    // the triggers of the rows deleted.
    it("cannot have a trigger of its own run as the owner", async () => {
      await undone(async (client) => {
        await client.query(
          "create temp table audit_events (like public.audit_events including defaults)",
        );
        await client.query(
          `create function pg_temp.ran() returns trigger language plpgsql as $$
             begin
               if current_user <> session_user then
                 raise exception 'ran as another role';
               end if;
               return new;
             end $$`,
        );
        await client.query(
          `create trigger ran before insert on pg_temp.audit_events
             for each row execute function pg_temp.ran()`,
        );
        const space = await client.query<{ id: string }>(
          "insert into public.workspaces (name, created_by) values ('Cascade', $1) returning id",
          [userId],
        );
        const base = await client.query<{ id: string }>(
          "insert into public.bases (name, workspace_id) values ('Cascade', $1) returning id",
          [space.rows[0]?.id],
        );
        await client.query(
          `insert into public.data_tables (base_id, name, physical_name)
             values ($1, 'Cascade', $2)`,
          [base.rows[0]?.id, `t_${randomBytes(16).toString("hex")}`],
        );
        await client.query("delete from public.bases where id = $1", [
          base.rows[0]?.id,
        ]);
        const { rows } = await client.query<{ n: number }>(
          "select count(*)::int as n from pg_temp.audit_events",
        );
        expect(rows[0]?.n).toBe(0);
      });
    });

    it("has no function that looks there before the end of its path", async () => {
      const { rows } = await ownerPool.query<{ name: string }>(
        `select p.oid::regprocedure::text as name
           from pg_proc p
          where p.pronamespace = 'public'::regnamespace
            and not exists (
              select 1 from unnest(p.proconfig) as setting
               where setting ~ '^search_path=.+, pg_temp$')
          order by 1`,
      );
      expect(rows.map((row) => row.name)).toEqual([]);
    });
  });

  // The row trigger's rules and its event are the written table's own
  // (ADR 0166), whatever table the session names.
  describe("which table is written", () => {
    const loose = `t_${randomBytes(16).toString("hex")}`;
    const looseId = randomUUID();
    const contextOf = (named: string, action = "") =>
      `select set_config('tableurdb.user_id', '${userId}', true),
              set_config('tableurdb.table_id', '${named}', true),
              set_config('tableurdb.action', '${action}', true)`;

    beforeAll(async () => {
      // A table of the role's own making, whose signed state is writable:
      // it may, as no row of it is signed.
      const shipped = (await listCircuitTemplates(db)).find(
        (circuit) => circuit.key === "compliance",
      );
      if (!shipped) throw new Error("no compliance template");
      const circuit = definitionOf(shipped);
      for (const state of circuit.states) {
        if (state.key === "signed") {
          state.seal = false;
          state.writable = true;
          state.delete = true;
        }
      }
      for (const statement of buildCreateTable({ table: loose, columns })) {
        await pool.query(statement.text, [...statement.values]);
      }
      await withAudit(db, { userId, tableId: looseId }, async (tx) => {
        const space = await tx
          .insertInto("workspaces")
          .values({ name: "Loose", createdBy: userId })
          .returning("id")
          .executeTakeFirstOrThrow();
        const base = await tx
          .insertInto("bases")
          .values({ name: "Loose", workspaceId: space.id })
          .returning("id")
          .executeTakeFirstOrThrow();
        await tx
          .insertInto("dataTables")
          .values({
            id: looseId,
            baseId: base.id,
            name: "Loose",
            physicalName: loose,
          })
          .execute();
        await sql`select tableurdb_save_status_circuit(
          ${looseId}::uuid, ${JSON.stringify(circuit)}::jsonb, '{}'::jsonb
        )`.execute(tx);
      });
    });

    it.each([
      ["change", `update "${table}" set amount = 31337`],
      ["delete", `delete from "${table}"`],
    ])(
      "cannot %s a signed row under another table's rules",
      async (_what, statement) => {
        for (const named of [looseId, randomUUID()]) {
          await expect(
            inTransaction(
              contextOf(named),
              `${statement} where id = '${rowId}'`,
            ),
          ).rejects.toThrow(/Row locked/);
        }
        expect(await held()).toEqual({ amount: "10", status: "signed" });
      },
    );

    it("files a row's event under the table written, whatever is named", async () => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query(contextOf(looseId));
        const added = await client.query<{ id: string }>(
          `insert into "${table}" (amount) values (5) returning id`,
        );
        const { rows } = await client.query(
          "select table_id from audit_events where record_id = $1",
          [added.rows[0]?.id],
        );
        expect(rows).toEqual([{ table_id: tableId }]);
      } finally {
        await client.query("rollback").catch(() => undefined);
        client.release();
      }
    });

    it.each([
      [
        "rename it",
        `update data_tables set physical_name = 't_${"0".repeat(32)}'`,
      ],
      ["give it another id", "update data_tables set id = gen_random_uuid()"],
      ["say it is a client's", "update data_tables set storage = 'external'"],
      ["forget it", "delete from data_tables"],
    ])("cannot %s in the catalog while it exists", async (_what, statement) => {
      await expect(
        inTransaction(
          contextOf(tableId),
          `${statement} where id = '${tableId}'`,
        ),
      ).rejects.toThrow(/Table identity/);
    });

    it("cannot forget it with its base", async () => {
      await expect(
        inTransaction(
          contextOf(tableId),
          `delete from bases where id =
             (select base_id from data_tables where id = '${tableId}')`,
        ),
      ).rejects.toThrow(/Table identity/);
    });

    it("cannot give its name to another table's line", async () => {
      await expect(
        inTransaction(
          contextOf(looseId),
          `insert into data_tables (base_id, name, physical_name)
             select base_id, 'Twin', '${table}' from data_tables
              where id = '${looseId}'`,
        ),
      ).rejects.toThrow(/duplicate key/);
    });
  });

  it.each([
    ["disable its triggers", `alter table "${table}" disable trigger user`],
    [
      "rewrite it with no trigger",
      `alter table "${table}" alter column amount type numeric using 31337`,
    ],
    ["drop its trail's trigger", `drop trigger audit_record on "${table}"`],
    ["empty it", `truncate "${table}"`],
    ["drop it", `drop table "${table}"`],
  ])("cannot %s, and a signed row stays as it is", async (_what, statement) => {
    await expect(pool.query(statement)).rejects.toThrow(
      /must be owner|permission denied/,
    );
    expect(await held()).toEqual({ amount: "10", status: "signed" });
  });

  it("keeps the copies of clients' tables in their own schema", async () => {
    const ownerOf = async (name: string) =>
      (
        await ownerPool.query<{ owner: string }>(
          `select tableowner as owner from pg_tables
            where schemaname = 'tableurdb_sync' and tablename = $1`,
          [name],
        )
      ).rows[0]?.owner;
    const made = `c_${randomBytes(8).toString("hex")}`;
    await pool.query(`create table tableurdb_sync."${made}" (id int)`);
    expect(await ownerOf(made)).toBe(RUNTIME_ROLE);
    await pool.query(`drop table tableurdb_sync."${made}"`);
    expect(await ownerOf(made)).toBeUndefined();

    // A copy made while the application signed in as the owner comes to it.
    const earlier = `c_${randomBytes(8).toString("hex")}`;
    await ownerPool.query(`create table tableurdb_sync."${earlier}" (id int)`);
    expect(await ownerOf(earlier)).not.toBe(RUNTIME_ROLE);
    await grantRuntimeRole(ownerPool, RUNTIME_ROLE);
    expect(await ownerOf(earlier)).toBe(RUNTIME_ROLE);
    await pool.query(`drop table tableurdb_sync."${earlier}"`);
    expect(await ownerOf(earlier)).toBeUndefined();
  });

  it("cannot change a signed row by writing to it", async () => {
    await expect(
      inTransaction(
        `select set_config('tableurdb.user_id', '${userId}', true)`,
        `select set_config('tableurdb.table_id', '${tableId}', true)`,
        `update "${table}" set amount = 31337 where id = '${rowId}'`,
      ),
    ).rejects.toThrow(/Row locked/);
    expect(await held()).toEqual({ amount: "10", status: "signed" });
  });

  it.each([
    [
      "move the trail's order",
      "select setval('audit_events_write_order_seq', 1)",
    ],
    ["move a table's places", "select setval('tableurdb_row_position', 1)"],
    ["forge the migrations' record", "delete from schema_migrations"],
    ["make a table of its own", "create table planted (id int)"],
    [
      "replace a function",
      "create or replace function tableurdb_stamp() returns trigger language plpgsql as $$ begin return new; end $$",
    ],
  ])("cannot %s", async (_what, statement) => {
    await expect(pool.query(statement)).rejects.toThrow(
      /permission denied|must be owner/,
    );
  });

  describe("through the functions of the tables' owner", () => {
    const within = async <T>(work: (client: pg.PoolClient) => Promise<T>) => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        return await work(client);
      } finally {
        await client.query("rollback").catch(() => undefined);
        client.release();
      }
    };
    const oldEvent = (client: pg.PoolClient) =>
      client.query(
        `insert into audit_events (user_id, action, occurred_at)
         values ($1, 'update', now() - interval '800 days')`,
        [userId],
      );

    it("cannot empty a signed value by converting its field", async () => {
      await expect(
        inTransaction(
          `select tableurdb_conversion_add_column('${table}', 'amount', 'number')`,
          `select tableurdb_conversion_switch('${table}', 'amount')`,
        ),
      ).rejects.toThrow(/Row locked/);
      expect(await held()).toEqual({ amount: "10", status: "signed" });
    });

    it("cannot drop a field a signed row holds a value in", async () => {
      await expect(
        inTransaction(`select tableurdb_drop_column('${table}', 'amount')`),
      ).rejects.toThrow(/Row locked/);
      expect(await held()).toEqual({ amount: "10", status: "signed" });
    });

    it("drops a field no signed row holds a value in", async () => {
      await within(async (client) => {
        const later = async () => {
          const { rows } = await client.query(
            `select 1 from pg_attribute
              where attrelid = $1::text::regclass
                and attname = 'later' and not attisdropped`,
            [table],
          );
          return rows.length;
        };
        await client.query(
          `select tableurdb_add_column('${table}', 'later', 'text', null)`,
        );
        expect(await later()).toBe(1);
        await client.query(`select tableurdb_drop_column('${table}', 'later')`);
        expect(await later()).toBe(0);
      });
    });

    it("builds a sort index on a field of rows, and on nothing else", async () => {
      await within(async (client) => {
        const sortIndexes = async () => {
          const { rows } = await client.query<{ name: string }>(
            `select c.relname as name from pg_index x
               join pg_class c on c.oid = x.indexrelid
              where x.indrelid = $1::text::regclass and c.relname ~ '^s[ad]_'`,
            [table],
          );
          return rows.map((row) => row.name);
        };
        await client.query(
          `select tableurdb_create_sort_index('${table}', 'amount', 'desc')`,
        );
        const built = await sortIndexes();
        // A link's table holds no field of rows, whatever columns it has.
        const junction = `j_${randomBytes(16).toString("hex")}`;
        await client.query(
          `select tableurdb_create_table('${junction}', '[{"name":"amount","fieldType":"number"}]')`,
        );
        expect(built).toHaveLength(1);
        for (const call of [
          `tableurdb_create_sort_index('${table}', 'tableurdb_status', 'asc')`,
          `tableurdb_create_sort_index('${table}', 'id', 'asc')`,
          `tableurdb_create_sort_index('${table}', 'amount', 'asc; drop table users')`,
          `tableurdb_create_sort_index('audit_events', 'action', 'asc')`,
          `tableurdb_create_sort_index('${junction}', 'amount', 'asc')`,
          `tableurdb_sort_index_target('${table}', 'gone', 'asc')`,
        ]) {
          await client.query("savepoint attempt");
          await expect(client.query(`select ${call}`)).rejects.toThrow(
            /Invalid (column|table name|index)/,
          );
          await client.query("rollback to savepoint attempt");
        }
        expect(await sortIndexes()).toEqual(built);
      });
    });

    it("drops a sort index of a table of rows, and no other index", async () => {
      await within(async (client) => {
        await client.query(
          `select tableurdb_create_sort_index('${table}', 'amount', 'asc')`,
        );
        const { rows } = await client.query<{ name: string; kind: string }>(
          `select c.relname as name,
                  case when c.relname ~ '^s[ad]_' then 'sort'
                       when x.indisprimary then 'key' else 'other' end as kind
             from pg_index x join pg_class c on c.oid = x.indexrelid
            where x.indrelid = $1::text::regclass`,
          [table],
        );
        const others = rows.filter((row) => row.kind !== "sort");
        expect(others.length).toBeGreaterThanOrEqual(3);
        const sort = rows.find((row) => row.kind === "sort")?.name ?? "";
        // Another table's sort index, named as if it were this table's.
        const other = `t_${randomBytes(16).toString("hex")}`;
        await client.query(
          `select tableurdb_create_table('${other}', '[{"name":"amount","fieldType":"number"}]')`,
        );
        await client.query(
          `select tableurdb_create_sort_index('${other}', 'amount', 'asc')`,
        );
        const elsewhere = await client.query<{ name: string }>(
          `select c.relname as name from pg_index x
             join pg_class c on c.oid = x.indexrelid
            where x.indrelid = $1::text::regclass and c.relname ~ '^sa_'`,
          [other],
        );
        expect(elsewhere.rows).toHaveLength(1);
        for (const call of [
          ...others.map(
            (row) => `tableurdb_drop_sort_index('${table}', '${row.name}')`,
          ),
          `tableurdb_drop_sort_index('${table}', '${elsewhere.rows[0]?.name ?? ""}')`,
          `tableurdb_drop_sort_index('audit_events', '${sort}')`,
          `tableurdb_drop_sort_index('${table}', 'sa_0000000000000000_00000000')`,
        ]) {
          await client.query("savepoint attempt");
          await expect(client.query(`select ${call}`)).rejects.toThrow(
            /Invalid (index|table name)/,
          );
          await client.query("rollback to savepoint attempt");
        }
        await client.query(
          `select tableurdb_drop_sort_index('${table}', '${sort}')`,
        );
        const { rows: left } = await client.query<{ name: string }>(
          `select c.relname as name from pg_index x
             join pg_class c on c.oid = x.indexrelid
            where x.indrelid = $1::text::regclass`,
          [table],
        );
        expect(left.map((row) => row.name).sort()).toEqual(
          others.map((row) => row.name).sort(),
        );
      });
    });

    it("leaves an event when a table holding a signed row is dropped", async () => {
      await within(async (client) => {
        await client.query(`select tableurdb_drop_table('${table}')`);
        const { rows } = await client.query<{ rows: string }>(
          `select new_value #>> '{dropped,lockedOrSignedRows}' as rows
             from audit_events
            where action = 'catalog' and catalog_table = 'structure'
              and new_value #>> '{dropped,table}' = $1`,
          [table],
        );
        expect(rows).toEqual([{ rows: "1" }]);
      });
    });

    it("purges nothing of a trail the instance keeps for ever", async () => {
      await within(async (client) => {
        await oldEvent(client);
        const { rows } = await client.query<{ gone: number }>(
          "select tableurdb_purge_audit_events(365, now(), 10) as gone",
        );
        expect(rows[0]?.gone).toBe(0);
      });
    });

    it("says what a purge took, called by whoever", async () => {
      await within(async (client) => {
        await client.query(
          `insert into instance_settings (key, value, updated_by)
           values ('auditRetentionDays', '365', $1)
           on conflict (key) do update set value = excluded.value`,
          [userId],
        );
        await oldEvent(client);
        const { rows } = await client.query<{ gone: number }>(
          "select tableurdb_purge_audit_events(365, now(), 10) as gone",
        );
        expect(rows[0]?.gone).toBeGreaterThan(0);
        const said = await client.query<{ events: number }>(
          `select (new_value ->> 'events')::int as events
             from audit_events where action = 'purge' and source = 'retention'`,
        );
        expect(said.rows).toEqual([{ events: rows[0]?.gone }]);
      });
    });

    it("deletes nothing of the sign-in trail but through its purge, which says so", async () => {
      await expect(pool.query("delete from auth_events")).rejects.toThrow(
        /permission denied/,
      );
      await expect(
        inTransaction(
          "select gone from tableurdb_purge_auth_events(30, now())",
        ),
      ).rejects.toThrow(/Invalid purge/);
      await within(async (client) => {
        await client.query(
          `insert into auth_events (action, occurred_at)
           values ('login_success', now() - interval '400 days')`,
        );
        // Asked to take more than the instance keeps (a year, when
        // nobody chose), or past what a trail may be kept: nothing goes.
        const short = await client.query<{ gone: number }>(
          "select gone from tableurdb_purge_auth_events(200, now())",
        );
        expect(short.rows).toEqual([{ gone: 0 }]);
        const { rows } = await client.query<{ gone: number }>(
          "select gone from tableurdb_purge_auth_events(365, now())",
        );
        expect(rows[0]?.gone).toBeGreaterThan(0);
        const said = await client.query<{ detail: string }>(
          "select detail from auth_events where action = 'trail_purged'",
        );
        expect(said.rows).toEqual([{ detail: String(rows[0]?.gone) }]);
      });
    });

    it.each(["tableurdb_rights_changed", "tableurdb_view_rule_changed"])(
      "cannot call %s, the trigger that tells sockets of a change of rights",
      async (name) => {
        // It runs only as a trigger, so it sends nothing the role could not
        // send itself; and it does not take what it is given.
        await expect(inTransaction(`select ${name}()`)).rejects.toThrow(
          /trigger functions can only be called as triggers/,
        );
      },
    );

    it.each(["tableurdb_hold_links", "tableurdb_hold_seals"])(
      "cannot call %s, which holds what a sealed row shows outside it",
      async (name) => {
        await expect(inTransaction(`select ${name}()`)).rejects.toThrow(
          /trigger functions can only be called as triggers/,
        );
      },
    );

    it("cannot take a junction's hold away, or make one of its own", async () => {
      await within(async (client) => {
        const junction = `j_${randomBytes(16).toString("hex")}`;
        await client.query("select tableurdb_create_junction($1, $2, $2)", [
          junction,
          table,
        ]);
        for (const statement of [
          `drop trigger tableurdb_hold_links_delete on "${junction}"`,
          `alter table "${junction}" disable trigger tableurdb_hold_links_delete`,
          `select tableurdb_hold_junction('"${junction}"'::regclass)`,
        ]) {
          await client.query("savepoint attempt");
          await expect(client.query(statement)).rejects.toThrow(
            /must be owner|permission denied/,
          );
          await client.query("rollback to savepoint attempt");
        }
        const { rows } = await client.query<{ n: number }>(
          `select count(*)::int as n from pg_trigger
            where tgrelid = $1::regclass and tgenabled = 'O'
              and tgname like 'tableurdb_hold_links_%'`,
          [junction],
        );
        expect(rows[0]?.n).toBe(3);
      });
    });

    it("leaves an event when it erases an account", async () => {
      await within(async (client) => {
        const made = await client.query<{ id: string }>(
          `insert into users (email, display_name)
           values ($1, 'Erin Erased') returning id`,
          [`erased-${randomBytes(4).toString("hex")}@example.org`],
        );
        const count = async () =>
          (
            await client.query<{ events: number }>(
              `select count(*)::int as events from auth_events
                where action = 'account_erased'`,
            )
          ).rows[0]?.events;
        const before = await count();
        await client.query("select tableurdb_erase_account($1::uuid)", [
          made.rows[0]?.id,
        ]);
        expect(await count()).toBe((before ?? 0) + 1);
      });
    });
  });
});
