/**
 * What a table's copies keep of its status circuit (ADR 0167), against a
 * real database: a restore point, a copy of the base and a copy of the
 * table have the circuit their rows followed, and each row in its state,
 * as closed as it was. They keep its opens on the trail too (ADR 0093).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CircuitDefinition,
  definitionOf,
  madeNames,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DiskStore } from "../files/index.js";
import { localFolder } from "../files/local-folder.js";
import { jobRunners } from "../job-runners.js";
import type { JobRow } from "../jobs.js";
import { unnoted } from "../jobs.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import { writeBaseSnapshot } from "./base-snapshot.js";
import { duplicateTable } from "./data-ops.js";
import { loadEngine } from "./engine.js";
import { createMadeRole, deleteMadeRole } from "./made-roles.js";
import { makeRestorePoint, restoreFromPoint } from "./restore-points.js";
import { insertRows, transitionRow, updateRows } from "./rows.js";
import { insertBase, insertTable, updateTable } from "./schema-ops.js";
import { emptyStore } from "../files/store.test-helpers.js";
import {
  listCircuitTemplates,
  loadTableCircuit,
  saveTableCircuit,
} from "./status-circuits.js";

const suffix = randomBytes(6).toString("hex");

type State = CircuitDefinition["states"][number];
type Step = CircuitDefinition["steps"][number];

const state = (key: string, more: Partial<State> = {}): State => ({
  key,
  label: key,
  initial: false,
  writable: true,
  writableFields: null,
  delete: true,
  seal: false,
  ...more,
});
const SEALED = { writable: false, delete: false, seal: true };
const step = (
  key: string,
  from: string,
  to: string,
  more: Partial<Step> = {},
): Step => ({
  key,
  label: key,
  from,
  to,
  reason: false,
  fields: [],
  signature: "none",
  fourEyes: false,
  roles: ["owner"],
  madeRoles: [],
  ...more,
});

describe("what a table's copies keep of its status circuit", () => {
  let db: Database;
  /** The tables' owner's, whom no trigger of theirs need stop. */
  let asOwner: Database;
  let close: (() => Promise<void>) | undefined;
  let files: DiskStore;
  let folder = "";
  let owner = "";
  let second = "";

  const physicalOf = async (tableId: string) =>
    (
      await db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow()
    ).physicalName;

  const saveCircuit = async (
    tableId: string,
    circuit: CircuitDefinition,
    remap: Record<string, string> = {},
  ) =>
    saveTableCircuit(db, {
      userId: owner,
      tableId,
      circuit,
      remap,
      physicalName: await physicalOf(tableId),
      storage: "native",
      keyed: true,
    });

  /** A base with one table, whose rows took the steps each is given. */
  async function tableWith(
    name: string,
    circuit: CircuitDefinition,
    rows: Record<string, string[]>,
  ): Promise<{ baseId: string; tableId: string }> {
    const baseId = (await insertBase(db, owner, { name })).id;
    const tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Letters",
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          { name: "note", label: "Note", fieldType: "text" },
        ],
      })
    ).id;
    await saveCircuit(tableId, circuit);
    const physicalName = await physicalOf(tableId);
    const { engine } = await loadEngine(db, tableId, () => true);
    const refs = Object.keys(rows);
    const ids = await insertRows(
      db,
      engine,
      {
        userId: owner,
        tableId,
        physicalName,
        baseId,
        reason: null,
        source: "test",
      },
      refs.map((ref) => ({ ref, note: "kept" })),
    );
    for (const [index, ref] of refs.entries()) {
      for (const transitionKey of rows[ref] ?? []) {
        await transitionRow(db, {
          userId: owner,
          role: "owner",
          table: { id: tableId, physicalName },
          rowId: ids[index] ?? "",
          transitionKey,
          meaning: "Reviewed",
          proved: circuit.steps.find(({ key }) => key === transitionKey)
            ?.signature,
        });
      }
    }
    return { baseId, tableId };
  }

  /** Each row's state, by its reference. */
  async function statesOf(tableId: string): Promise<Record<string, string>> {
    const { rows } = await sql<{ ref: string; status: string }>`
      select ref, "tableurdb_status" as status
        from ${sql.table(await physicalOf(tableId))} order by "tableurdb_seq"
    `.execute(db);
    return Object.fromEntries(rows.map((row) => [row.ref, row.status]));
  }

  const rowOf = async (tableId: string, ref: string) => {
    const { rows } = await sql<{ id: string }>`
      select id from ${sql.table(await physicalOf(tableId))} where ref = ${ref}
    `.execute(db);
    return rows[0]?.id ?? "";
  };

  async function write(tableId: string, baseId: string, ref: string) {
    const { engine } = await loadEngine(db, tableId, () => true);
    return updateRows(
      db,
      engine,
      {
        userId: owner,
        tableId,
        physicalName: await physicalOf(tableId),
        baseId,
        reason: null,
        source: "test",
      },
      [
        {
          rowId: await rowOf(tableId, ref),
          values: { note: "Written in the copy" },
        },
      ],
    );
  }

  const tableIn = async (baseId: string) =>
    (
      await db
        .selectFrom("dataTables")
        .select("id")
        .where("baseId", "=", baseId)
        .executeTakeFirstOrThrow()
    ).id;

  const copies = {
    "a restore point": async (baseId: string) => {
      const deps = { db, files, maxRows: 1_000_000 };
      const point = await makeRestorePoint(deps, { userId: owner, baseId });
      const restored = await restoreFromPoint(
        { ...deps, maxFileBytes: 1024, names: madeNames() },
        { userId: owner, restorePointId: point.id, name: "Restored" },
      );
      return {
        baseId: restored.baseId,
        tableId: await tableIn(restored.baseId),
        signaturesLeft: restored.report.signaturesLeft,
      };
    },
    "a copy of the base": async (baseId: string) => copyBase(baseId, true),
    "a copy of the table": async (baseId: string) =>
      copyTable(baseId, await tableIn(baseId), true),
  };

  async function copyBase(baseId: string, withData: boolean) {
    const runners = jobRunners({
      db,
      bus: { publish: async () => undefined } as never,
      files,
      log: () => undefined,
    });
    const { result } = await runners.duplicate_base({
      job: {
        id: randomUUID(),
        userId: owner,
        input: { baseId, name: "Copied", withData },
      } as unknown as JobRow,
      making: unnoted,
      progress: async () => undefined,
    });
    const copied = result as {
      baseId: string;
      report: { signaturesLeft?: number };
    };
    return {
      baseId: copied.baseId,
      tableId: await tableIn(copied.baseId),
      signaturesLeft: copied.report.signaturesLeft,
    };
  }

  async function copyTable(baseId: string, from: string, withData: boolean) {
    const source = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", from)
      .executeTakeFirstOrThrow();
    const copied = await duplicateTable(db, owner, source, {
      files: emptyStore,
      name: `Letters ${randomBytes(3).toString("hex")}`,
      withData,
    });
    return {
      baseId,
      tableId: copied.id,
      signaturesLeft: copied.signaturesLeft,
    };
  }

  /** A circuit without what each table gives it: its ids. */
  const drawn = async (tableId: string) =>
    definitionOf(await loadTableCircuit(db, tableId));

  beforeAll(async () => {
    const created = await createTestDatabase("circuit_copies");
    db = created.db;
    asOwner = created.owner.db;
    close = created.close;
    folder = await mkdtemp(join(tmpdir(), "tableurdb-circuits-"));
    files = new DiskStore(folder);
    [owner, second] = (
      await db
        .insertInto("users")
        .values([
          { email: `owner-${suffix}@example.com`, displayName: "Owner" },
          { email: `second-${suffix}@example.com`, displayName: "Second" },
        ])
        .returning("id")
        .execute()
    ).map((row) => row.id) as [string, string];
  }, 120_000);

  afterAll(async () => {
    await close?.();
    await rm(folder, { recursive: true, force: true });
  });

  /** A role an administrator made, which takes steps. */
  const newRole = async () =>
    (
      await createMadeRole(db, owner, {
        name: `Reviewer ${randomBytes(3).toString("hex")}`,
        permissions: ["rows.read", "rows.transition"],
      })
    ).id;
  /** A circuit whose one step names these made roles. */
  const naming = (...madeRoles: string[]): CircuitDefinition => ({
    name: "Made",
    states: [state("draft", { initial: true }), state("approved", SEALED)],
    steps: [step("approve", "draft", "approved", { madeRoles })],
  });

  const template = async (key: string) => {
    const found = (await listCircuitTemplates(db)).find(
      (circuit) => circuit.key === key,
    );
    if (!found) throw new Error(`no template ${key}`);
    return definitionOf(found);
  };

  describe.each(Object.entries(copies))("%s", (_name, copy) => {
    it("keeps the circuit, and each row in its state, as closed", async () => {
      const { baseId, tableId } = await tableWith(
        "Reviews",
        await template("simple_review"),
        { new: [], read: ["submit"], done: ["submit", "approve"] },
      );
      const copied = await copy(baseId);
      expect(await drawn(copied.tableId)).toEqual(await drawn(tableId));
      expect(await statesOf(copied.tableId)).toEqual({
        new: "draft",
        read: "in_review",
        done: "approved",
      });
      await expect(
        write(copied.tableId, copied.baseId, "done"),
      ).rejects.toMatchObject({ code: "row_locked" });
      await expect(
        write(copied.tableId, copied.baseId, "new"),
      ).resolves.toBeDefined();
      // One event says where the row was put: no step is said taken.
      const trail = await db
        .selectFrom("auditEvents")
        .select(["action", "userId"])
        .where("tableId", "=", copied.tableId)
        .where("recordId", "=", await rowOf(copied.tableId, "done"))
        .orderBy("id")
        .execute();
      expect(trail).toEqual([
        { action: "insert", userId: owner },
        { action: "transition", userId: owner },
      ]);
    }, 60_000);

    it("keeps a first state of its own, and a state no step leads to", async () => {
      const held = state("archived", SEALED);
      const states = [
        state("received", {
          initial: true,
          writableFields: ["note"],
        }),
        held,
      ];
      const { baseId, tableId } = await tableWith(
        "Register",
        {
          name: "Register",
          states,
          steps: [step("archive", "received", "archived")],
        },
        { new: [], old: ["archive"] },
      );
      await saveCircuit(tableId, { name: "Register", states, steps: [] });
      const copied = await copy(baseId);
      expect(await drawn(copied.tableId)).toEqual(await drawn(tableId));
      expect(await statesOf(copied.tableId)).toEqual({
        new: "received",
        old: "archived",
      });
      await expect(
        write(copied.tableId, copied.baseId, "old"),
      ).rejects.toMatchObject({ code: "row_locked" });
    }, 60_000);

    it("carries no signature, and opens no row for want of one", async () => {
      const { baseId } = await tableWith(
        "Signed",
        {
          name: "Signed",
          states: [
            state("draft", { initial: true }),
            state("checked", SEALED),
            state("released", SEALED),
            state("approved", SEALED),
          ],
          steps: [
            step("check", "draft", "checked"),
            step("release", "checked", "released", { signature: "password" }),
            step("approve", "draft", "approved", { signature: "password" }),
          ],
        },
        { checked: ["check"], released: ["check", "release"], ok: ["approve"] },
      );
      const copied = await copy(baseId);
      // A released row goes back to the sealed state its signature left
      // from. Nothing as closed comes before an approved one: it stays.
      expect(await statesOf(copied.tableId)).toEqual({
        checked: "checked",
        released: "checked",
        ok: "approved",
      });
      expect(copied.signaturesLeft).toBe(2);
      expect(
        await db
          .selectFrom("rowSignatures")
          .select("id")
          .where("tableId", "=", copied.tableId)
          .execute(),
      ).toEqual([]);
    }, 60_000);

    it("does not let a first approver give the second in it", async () => {
      const { baseId } = await tableWith(
        "Approvals",
        await template("dual_approval"),
        { once: ["submit", "approve_first"] },
      );
      const copied = await copy(baseId);
      expect(await statesOf(copied.tableId)).toEqual({ once: "approved_once" });
      const table = {
        id: copied.tableId,
        physicalName: await physicalOf(copied.tableId),
      };
      const rowId = await rowOf(copied.tableId, "once");
      const take = (userId: string, transitionKey: string) =>
        transitionRow(db, {
          userId,
          role: "owner",
          table,
          rowId,
          transitionKey,
        });
      // Whoever took the step before is not known in the copy: nobody
      // passes for someone else.
      for (const userId of [owner, second]) {
        await expect(take(userId, "approve_second")).rejects.toMatchObject({
          code: "four_eyes_copied",
        });
      }
      // Taken again there, the steps are held to two people as ever.
      await take(owner, "reject");
      await take(owner, "submit");
      await take(owner, "approve_first");
      await expect(take(owner, "approve_second")).rejects.toMatchObject({
        code: "four_eyes",
      });
      await expect(take(second, "approve_second")).resolves.toMatchObject({
        to: "approved",
      });
    }, 60_000);

    it("names the table whose row is in a state that is gone, until its circuit says where it goes", async () => {
      const { baseId, tableId } = await tableWith(
        "Left so",
        await template("simple_review"),
        { new: [], read: ["submit"] },
      );
      const physical = sql.table(await physicalOf(tableId));
      // As a version before left it, past the trigger that holds the states.
      await asOwner.transaction().execute(async (tx) => {
        await sql`alter table ${physical} disable trigger user`.execute(tx);
        await sql`
          update ${physical} set "tableurdb_status" = 'gone' where ref = 'read'
        `.execute(tx);
        await sql`alter table ${physical} enable trigger user`.execute(tx);
      });
      await expect(copy(baseId)).rejects.toMatchObject({
        code: "state_gone",
        detail: "Letters",
      });
      await saveCircuit(tableId, await drawn(tableId), { gone: "draft" });
      const copied = await copy(baseId);
      expect(await statesOf(copied.tableId)).toEqual({
        new: "draft",
        read: "draft",
      });
    });

    it("keeps the made roles its steps name", async () => {
      const role = await newRole();
      const { baseId } = await tableWith("Made", naming(role), {
        done: ["approve"],
      });
      const copied = await copy(baseId);
      expect((await drawn(copied.tableId)).steps[0]?.madeRoles).toEqual([role]);
      expect(await statesOf(copied.tableId)).toEqual({ done: "approved" });
    }, 60_000);
  });

  it("writes no circuit for tables that have the shipped one", async () => {
    const circuitsOf = async (baseId: string) => {
      const folder = await localFolder("snapshot");
      try {
        const { snapshot } = await writeBaseSnapshot(db, files, baseId, {
          withData: true,
          folder: folder.path,
          maxRows: 1_000,
          keepRowState: true,
        });
        return snapshot.tables.map((table) => table.circuit?.name);
      } finally {
        await folder.remove();
      }
    };
    const { baseId, tableId } = await tableWith(
      "Shipped",
      await template("compliance"),
      { done: ["submit", "lock"] },
    );
    expect(await circuitsOf(baseId)).toEqual([undefined]);
    // Nor for a copy of one, whose circuit was saved again.
    const copied = await copyBase(baseId, true);
    expect(await statesOf(copied.tableId)).toEqual({ done: "locked" });
    expect(await circuitsOf(copied.baseId)).toEqual([undefined]);
    await saveCircuit(tableId, {
      ...(await template("compliance")),
      name: "Ours",
    });
    expect(await circuitsOf(baseId)).toEqual(["Ours"]);
  }, 60_000);

  it("restores a point whose circuit names a role deleted since", async () => {
    const role = await newRole();
    const kept = await newRole();
    const { baseId } = await tableWith("Made", naming(role, kept), {
      done: ["approve"],
    });
    const point = await makeRestorePoint(
      { db, files, maxRows: 1_000 },
      { userId: owner, baseId },
    );
    await deleteMadeRole(db, owner, role);
    const restored = await restoreFromPoint(
      { db, files, maxRows: 1_000, maxFileBytes: 1024, names: madeNames() },
      { userId: owner, restorePointId: point.id, name: "Restored" },
    );
    const tableId = await tableIn(restored.baseId);
    expect((await drawn(tableId)).steps[0]?.madeRoles).toEqual([kept]);
    expect(await statesOf(tableId)).toEqual({ done: "approved" });
  }, 60_000);

  it("leaves a row written in the source since it was copied in its first state", async () => {
    const { baseId, tableId } = await tableWith(
      "Moving",
      await template("simple_review"),
      { still: ["submit", "approve"], moved: [] },
    );
    const source = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    let written = false;
    const copied = await duplicateTable(db, owner, source, {
      files: emptyStore,
      name: "Moving (copy)",
      withData: true,
      onProgress: async (done) => {
        // Its rows are copied, and not yet in their states.
        if (done === 0 || written) return;
        written = true;
        await write(tableId, baseId, "moved");
        for (const transitionKey of ["submit", "approve"]) {
          await transitionRow(db, {
            userId: owner,
            role: "owner",
            table: { id: tableId, physicalName: source.physicalName },
            rowId: await rowOf(tableId, "moved"),
            transitionKey,
          });
        }
      },
    });
    expect(written).toBe(true);
    // Approved there with other values than the copy has.
    expect(await statesOf(copied.id)).toEqual({
      still: "approved",
      moved: "draft",
    });
  }, 60_000);

  it("keeps the circuit of a table or a base copied without its rows", async () => {
    const { baseId, tableId } = await tableWith(
      "Structure",
      await template("simple_review"),
      { done: ["submit", "approve"] },
    );
    for (const copied of [
      await copyTable(baseId, tableId, false),
      await copyBase(baseId, false),
    ]) {
      expect(await drawn(copied.tableId)).toEqual(await drawn(tableId));
      expect(await statesOf(copied.tableId)).toEqual({});
    }
  }, 60_000);

  it("keeps a table's opens on the trail in every copy", async () => {
    const traced = async (traceOpens: boolean) => {
      const baseId = (await insertBase(db, owner, { name: "Traced" })).id;
      const tableId = (
        await insertTable(db, owner, {
          baseId,
          name: "Records",
          columns: [{ name: "name", label: "Name", fieldType: "text" }],
        })
      ).id;
      await updateTable(db, owner, { tableId, trailReads: traceOpens });
      return { baseId, tableId };
    };
    const opensOf = async (tableId: string) =>
      (
        await db
          .selectFrom("dataTables")
          .select("trailReads")
          .where("id", "=", tableId)
          .executeTakeFirstOrThrow()
      ).trailReads;
    const kept: Record<string, boolean[]> = {};
    for (const traceOpens of [true, false]) {
      for (const [name, copy] of Object.entries(copies)) {
        const { baseId } = await traced(traceOpens);
        (kept[name] ??= []).push(await opensOf((await copy(baseId)).tableId));
      }
      const { baseId, tableId } = await traced(traceOpens);
      (kept["without its rows"] ??= []).push(
        await opensOf((await copyTable(baseId, tableId, false)).tableId),
        await opensOf((await copyBase(baseId, false)).tableId),
      );
    }
    expect(kept).toEqual({
      "a restore point": [true, false],
      "a copy of the base": [true, false],
      "a copy of the table": [true, false],
      "without its rows": [true, true, false, false],
    });
  }, 60_000);
});
