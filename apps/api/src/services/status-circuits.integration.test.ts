/**
 * A table's status circuit (ADR 0124) through the API: a template applied,
 * rows moved along its transitions by the roles it names, rows of a state
 * it drops moved on the trail, and a sealed row that no change frees.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Database, Tx } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import { loadTableCircuit, saveTableCircuit } from "../data/status-circuits.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { type CircuitDefinition, definitionOf } from "@tableurdb/core";

/**
 * Saves a shipped template's circuit on a table, as the editor does when
 * it starts from one.
 */
async function applyTemplate(
  who: TestBrowser,
  input: {
    tableId: string;
    templateKey: string;
    remap?: Record<string, string>;
  },
) {
  const template = (await who.call().catalog.listCircuitTemplates({})).find(
    (circuit) => circuit.key === input.templateKey,
  );
  if (!template) throw new Error(`no template ${input.templateKey}`);
  return who.call().catalog.saveCircuit({
    tableId: input.tableId,
    circuit: definitionOf(template),
    remap: input.remap,
  });
}

/**
 * A transaction left open once `work` is done, as a step under way:
 * `release` lets it commit, and `done` ends with it.
 */
async function openStep(
  db: Database,
  context: Parameters<typeof withAudit>[1],
  work: (tx: Tx) => Promise<unknown>,
) {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let begun: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    begun = resolve;
  });
  const done = withAudit(db, context, async (tx) => {
    await work(tx);
    begun();
    await held;
  });
  await started;
  return { release, done };
}

/**
 * Waits until `answer` has come, or until a statement of this database
 * waits on a lock: a save that waits for a step, or one that answered
 * without waiting.
 */
async function settledOrWaiting(db: Database, answer: Promise<string>) {
  let settled = false;
  void answer.then(() => {
    settled = true;
  });
  await vi.waitFor(
    async () => {
      if (settled) return;
      const { rows } = await sql<{ n: number }>`
        select count(*)::int as n from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock'
      `.execute(db);
      expect(rows[0]?.n).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 50 },
  );
}

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

describe("a table's status circuit", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const owner = browser();
  const editor = browser();
  let baseId = "";

  const newTable = async (name: string) =>
    (
      await owner.call().catalog.createTable({
        baseId,
        name,
        columns: [{ name: "ref", label: "Ref", fieldType: "text" }],
      })
    ).id;
  const addRow = async (tableId: string, ref: string) =>
    (await owner.call().rows.insert({ tableId, values: { ref } })).id;
  const statusOf = async (tableId: string, rowId: string) => {
    const table = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const { rows } = await sql<{ status: string }>`
      select "tableurdb_status" as status from ${sql.table(table.physicalName)}
       where id = ${rowId}
    `.execute(db);
    return rows[0]?.status;
  };

  beforeAll(async () => {
    const created = await createTestDatabase("status_circuits");
    db = created.db;
    close = created.close;
    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: PASSWORD,
    });
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Reviews" })).id;
    const editorId = await signUpProved(editor, db, {
      email: `editor-${suffix}@example.org`,
      displayName: "Eddie Editor",
      password: PASSWORD,
    });
    await enrollTotp(editor);
    await joinBase(db, { baseId, userId: editorId, role: "editor" });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("starts on compliance and takes a shipped template", async () => {
    const tableId = await newTable("Letters");
    expect((await owner.call().catalog.getCircuit({ tableId })).key).toBe(
      "compliance",
    );
    const circuit = await applyTemplate(owner, {
      tableId,
      templateKey: "simple_review",
    });
    expect(circuit.states.map((state) => state.key)).toEqual([
      "draft",
      "in_review",
      "approved",
    ]);
    expect(circuit.name).toBe("Simple review");
    // An editor may not change it.
    expect(
      await errorCode(
        applyTemplate(editor, { tableId, templateKey: "compliance" }),
      ),
    ).toBe("access_denied");
  });

  it("moves a row along the circuit, each step by the roles it names", async () => {
    const tableId = await newTable("Reports");
    await applyTemplate(owner, { tableId, templateKey: "simple_review" });
    const rowId = await addRow(tableId, "R-1");

    await editor
      .call()
      .rows.transition({ tableId, rowId, transitionKey: "submit" });
    expect(await statusOf(tableId, rowId)).toBe("in_review");
    // In review: the row is no longer written, and only an owner approves.
    expect(
      await errorCode(
        editor.call().rows.updateMany({
          tableId,
          updates: [{ rowId, values: { ref: "R-1b" } }],
        }),
      ),
    ).toBe("row_locked");
    expect(
      await errorCode(
        editor
          .call()
          .rows.transition({ tableId, rowId, transitionKey: "approve" }),
      ),
    ).toBe("invalid_status");
    // A transition the circuit has not, from here.
    expect(
      await errorCode(
        owner.call().rows.transition({ tableId, rowId, transitionKey: "sign" }),
      ),
    ).toBe("invalid_status");
    await owner
      .call()
      .rows.transition({ tableId, rowId, transitionKey: "approve" });
    expect(await statusOf(tableId, rowId)).toBe("approved");
  });

  it("names contributors and validators on the shipped circuits' steps", async () => {
    const people = await Promise.all(
      (["contributor", "validator"] as const).map(async (role) => {
        const person = browser();
        const userId = await signUpProved(person, db, {
          email: `${role}-${suffix}@example.org`,
          displayName: role,
          password: PASSWORD,
        });
        await enrollTotp(person);
        await joinBase(db, { baseId, userId, role });
        return person;
      }),
    );
    const [contributor, validator] = people as [TestBrowser, TestBrowser];
    const take = (
      who: TestBrowser,
      tableId: string,
      rowId: string,
      transitionKey: string,
    ) =>
      errorCode(who.call().rows.transition({ tableId, rowId, transitionKey }));

    // The circuit every new table starts with: submitted by who writes,
    // locked by its owners alone.
    const plain = await newTable("Plain");
    const first = await addRow(plain, "P-1");
    expect(await take(validator, plain, first, "submit")).toBe(
      "invalid_status",
    );
    expect(await take(contributor, plain, first, "submit")).toBe("ok");
    for (const who of people) {
      expect(await take(who, plain, first, "lock")).toBe("invalid_status");
    }

    const reviewed = await newTable("Twice approved");
    await applyTemplate(owner, {
      tableId: reviewed,
      templateKey: "dual_approval",
    });
    const second = await addRow(reviewed, "V-1");
    expect(await take(contributor, reviewed, second, "submit")).toBe("ok");
    expect(await take(contributor, reviewed, second, "approve_first")).toBe(
      "invalid_status",
    );
    expect(await take(validator, reviewed, second, "approve_first")).toBe("ok");
    // Two approvals take two people, a validator included.
    expect(await take(validator, reviewed, second, "approve_second")).toBe(
      "four_eyes",
    );
    expect(await take(validator, reviewed, second, "reject")).toBe("ok");
    expect(await statusOf(reviewed, second)).toBe("draft");
  });

  it("moves the rows of a state it drops, each on the trail", async () => {
    const tableId = await newTable("Claims");
    const rowId = await addRow(tableId, "C-1");
    await owner.call().rows.setStatus({ tableId, rowId, status: "submitted" });

    // Submitted is not a state of simple review: it must be said where to.
    expect(
      await errorCode(
        applyTemplate(owner, {
          tableId,
          templateKey: "simple_review",
        }),
      ),
    ).toBe("invalid_status");
    await applyTemplate(owner, {
      tableId,
      templateKey: "simple_review",
      remap: { submitted: "in_review" },
    });
    expect(await statusOf(tableId, rowId)).toBe("in_review");
    const moved = await db
      .selectFrom("auditEvents")
      .select("action")
      .where("tableId", "=", tableId)
      .where("recordId", "=", rowId)
      .where("action", "=", "transition")
      .execute();
    expect(moved).toHaveLength(1);
  });

  it("frees no sealed row, whatever the circuit or the remap", async () => {
    const tableId = await newTable("Contracts");
    await applyTemplate(owner, { tableId, templateKey: "simple_review" });
    const rowId = await addRow(tableId, "K-1");
    await owner
      .call()
      .rows.transition({ tableId, rowId, transitionKey: "submit" });
    await owner
      .call()
      .rows.transition({ tableId, rowId, transitionKey: "approve" });

    for (const remap of [{ approved: "draft" }, { approved: "signed" }]) {
      expect(
        await errorCode(
          applyTemplate(owner, {
            tableId,
            templateKey: "compliance",
            remap,
          }),
        ),
      ).toBe("row_locked");
    }
    expect(await statusOf(tableId, rowId)).toBe("approved");
    // The circuit stayed as it was: its approved state, sealed.
    const kept = await owner.call().catalog.getCircuit({ tableId });
    expect(kept.name).toBe("Simple review");
    expect(kept.states.find((state) => state.key === "approved")?.seal).toBe(
      true,
    );
  });

  /** The owner's id, for what a test writes in their name. */
  const ownerId = async () =>
    (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", `owner-${suffix}@example.org`)
        .executeTakeFirstOrThrow()
    ).id;
  /** The simple review's circuit, and the same with approved unsealed. */
  const simpleReview = async () => {
    const template = (await owner.call().catalog.listCircuitTemplates({})).find(
      (circuit) => circuit.key === "simple_review",
    );
    if (!template) throw new Error("no simple review");
    const drawn = definitionOf(template);
    const loosened: CircuitDefinition = {
      ...drawn,
      states: drawn.states.map((state) =>
        state.key === "approved"
          ? { ...state, seal: false, writable: true }
          : state,
      ),
    };
    return { drawn, loosened };
  };

  it("keeps a state sealed while a step into it is under way", async () => {
    const tableId = await newTable("Raced");
    await applyTemplate(owner, { tableId, templateKey: "simple_review" });
    const rowId = await addRow(tableId, "R-1");
    await owner
      .call()
      .rows.transition({ tableId, rowId, transitionKey: "submit" });
    // The same circuit, its approved state no longer sealed: allowed while
    // no row is in it.
    const { loosened } = await simpleReview();
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();

    // A step into the sealed state, its row moved and not yet committed.
    const step = await openStep(
      db,
      { userId: await ownerId(), tableId, action: "approve" },
      (tx) =>
        sql`
        update ${sql.table(physicalName)} set "tableurdb_status" = 'approved'
         where id = ${rowId}
      `.execute(tx),
    );
    const saved = errorCode(
      owner.call().catalog.saveCircuit({ tableId, circuit: loosened }),
    );
    await settledOrWaiting(db, saved);
    step.release();
    await step.done;
    expect(await saved).toBe("row_locked");
    expect(await statusOf(tableId, rowId)).toBe("approved");
    expect(
      await errorCode(
        owner.call().rows.updateMany({
          tableId,
          updates: [{ rowId, values: { ref: "R-1, changed" } }],
        }),
      ),
    ).toBe("row_locked");
    // Its twin, with no step under way: the empty state is loosened.
    const other = await newTable("Calm");
    await applyTemplate(owner, {
      tableId: other,
      templateKey: "simple_review",
    });
    expect(
      await errorCode(
        owner.call().catalog.saveCircuit({ tableId: other, circuit: loosened }),
      ),
    ).toBe("ok");
  });

  /**
   * A client's table in the catalog, the circuit's save over it, and an
   * entry for a row: a save never reaches the client's source.
   */
  const clientTable = async (userId: string) => {
    const physicalName = `x_${randomBytes(12).toString("hex")}`;
    const tableId = await withAudit(
      db,
      { userId, source: "web" },
      async (tx) => {
        const { rows: sources } = await sql<{ id: string }>`
        insert into sources
          (name, engine, host, port, database, username,
           password_ciphertext, password_nonce)
        values
          (${`Shop ${physicalName}`}, 'postgres', 'db.example.org', 5432,
           'shop', 'reader',
           '\\x00', '\\x00')
        returning id
      `.execute(tx);
        const { rows: tables } = await sql<{ id: string }>`
        insert into data_tables
          (base_id, name, physical_name, storage, source_id,
           external_schema, external_name, external_key)
        values
          (${baseId}, ${`Orders ${physicalName}`}, ${physicalName}, 'external',
           ${sources[0]?.id}, 'public', 'orders', '["id"]'::jsonb)
        returning id
      `.execute(tx);
        return tables[0]?.id ?? "";
      },
    );
    const save = (circuit: CircuitDefinition) =>
      errorCode(
        saveTableCircuit(db, {
          userId,
          tableId,
          circuit,
          physicalName,
          storage: "external",
          keyed: true,
        }),
      );
    const enter = (rowId: string, status: string) =>
      withAudit(db, { userId, tableId }, (tx) =>
        tx
          .insertInto("externalStatuses")
          .values({ tableId, rowId, status, updatedBy: userId })
          .execute(),
      );
    return { tableId, save, enter };
  };

  it("keeps a client table's state sealed while a step into it is under way", async () => {
    const userId = await ownerId();
    const { tableId, save, enter } = await clientTable(userId);
    const { drawn, loosened } = await simpleReview();
    expect(await save(drawn)).toBe("ok");
    await enter("1", "in_review");

    // A step into the sealed state, its fence written as a step writes it
    // (the state, and the one it left) and not yet committed.
    const step = await openStep(db, { userId, tableId }, (tx) =>
      tx
        .updateTable("externalStatuses")
        .set({ status: "approved", fencedFrom: "in_review" })
        .where("tableId", "=", tableId)
        .where("rowId", "=", "1")
        .execute(),
    );
    const saved = save(loosened);
    await settledOrWaiting(db, saved);
    step.release();
    await step.done;
    expect(await saved).toBe("row_locked");
    const kept = await loadTableCircuit(db, tableId);
    expect(kept.states.find((state) => state.key === "approved")?.seal).toBe(
      true,
    );
  });

  it("keeps a client's row out of a state made to seal while a step into it is under way", async () => {
    const userId = await ownerId();
    const { tableId, save, enter } = await clientTable(userId);
    const template = (await owner.call().catalog.listCircuitTemplates({})).find(
      (circuit) => circuit.key === "dual_approval",
    );
    if (!template) throw new Error("no dual approval");
    const drawn = definitionOf(template);
    const tightened: CircuitDefinition = {
      ...drawn,
      states: drawn.states.map((state) =>
        state.key === "approved_once" ? { ...state, seal: true } : state,
      ),
    };
    expect(await save(drawn)).toBe("ok");
    await enter("1", "submitted");
    const moveTo = (status: string) => (tx: Tx) =>
      tx
        .updateTable("externalStatuses")
        .set({ status })
        .where("tableId", "=", tableId)
        .where("rowId", "=", "1")
        .execute();

    // A first approval under way, its entry moved and not yet committed:
    // with the state it enters made to seal, the row would be shown sealed
    // on values no step sealed.
    const step = await openStep(
      db,
      { userId, tableId },
      moveTo("approved_once"),
    );
    const saved = save(tightened);
    await settledOrWaiting(db, saved);
    step.release();
    await step.done;
    expect(await saved).toBe("state_holds_rows");
    const kept = await loadTableCircuit(db, tableId);
    expect(
      kept.states.find((state) => state.key === "approved_once")?.seal,
    ).toBe(false);
    // The same save once the row is back: nothing else refused it.
    await withAudit(db, { userId, tableId }, moveTo("submitted"));
    expect(await save(tightened)).toBe("ok");
  });

  it("saves a circuit its manager drew, checked against the table", async () => {
    const tableId = await newTable("Drawn");
    const drawn: CircuitDefinition = {
      name: "Checks",
      states: [
        {
          key: "draft",
          label: "Draft",
          initial: true,
          writable: true,
          writableFields: null,
          delete: true,
          seal: false,
        },
        {
          key: "checked",
          label: "Checked",
          initial: false,
          writable: false,
          writableFields: null,
          delete: false,
          seal: false,
        },
        {
          key: "done",
          label: "Done",
          initial: false,
          writable: false,
          writableFields: null,
          delete: false,
          seal: true,
        },
      ],
      steps: [
        {
          key: "check",
          label: "Check",
          from: "draft",
          to: "checked",
          reason: true,
          fields: ["ref"],
          signature: "none",
          fourEyes: false,
          roles: ["editor", "owner"],
          madeRoles: [],
        },
        {
          key: "close",
          label: "Close",
          from: "checked",
          to: "done",
          reason: false,
          fields: [],
          signature: "none",
          fourEyes: true,
          roles: ["owner"],
          madeRoles: [],
        },
      ],
    };
    const save = (
      who: TestBrowser,
      circuit: CircuitDefinition,
      remap?: Record<string, string>,
    ) => who.call().catalog.saveCircuit({ tableId, circuit, remap });
    expect(await errorCode(save(editor, drawn))).toBe("access_denied");
    const [check, close] = drawn.steps;
    if (!check || !close) throw new Error("two steps");
    expect(
      await errorCode(
        save(owner, {
          ...drawn,
          steps: [{ ...check, fields: ["nope"] }, close],
        }),
      ),
    ).toBe("invalid_column");
    expect(
      await errorCode(
        save(owner, {
          ...drawn,
          steps: [{ ...check, madeRoles: [randomUUID()] }, close],
        }),
      ),
    ).toBe("unknown_role");

    // A row in a state that goes: the editor is told how many, and where
    // they go is asked.
    const rowId = await addRow(tableId, "D-1");
    await owner.call().rows.setStatus({ tableId, rowId, status: "submitted" });
    expect(await owner.call().catalog.circuitCounts({ tableId })).toMatchObject(
      { submitted: 1 },
    );
    expect(await errorCode(save(owner, drawn))).toBe("invalid_status");
    const saved = await save(owner, drawn, { submitted: "draft" });
    expect(saved.name).toBe("Checks");
    expect(await statusOf(tableId, rowId)).toBe("draft");

    // Its steps ask what they were drawn to.
    expect(
      await errorCode(
        editor
          .call()
          .rows.transition({ tableId, rowId, transitionKey: "check" }),
      ),
    ).toBe("reason_required");
    await editor.call().rows.transition({
      tableId,
      rowId,
      transitionKey: "check",
      reason: "Seen",
    });
    expect(await statusOf(tableId, rowId)).toBe("checked");
  });
  it("starts a new row in the first state, whichever it is", async () => {
    const tableId = await newTable("Any first state");
    const states = (...keys: string[]): CircuitDefinition => ({
      name: "Any",
      states: keys.map((key, index) => ({
        key,
        label: key,
        initial: index === 0,
        writable: true,
        writableFields: null,
        delete: true,
        seal: false,
      })),
      steps: [],
    });
    const save = (circuit: CircuitDefinition) =>
      owner.call().catalog.saveCircuit({ tableId, circuit });
    await save(states("todo", "draft", "done"));
    expect(await statusOf(tableId, await addRow(tableId, "A-1"))).toBe("todo");
    // Another first state, then the shipped one again.
    await save(states("done", "todo", "draft"));
    expect(await statusOf(tableId, await addRow(tableId, "A-2"))).toBe("done");
    await save(states("draft", "todo", "done"));
    expect(await statusOf(tableId, await addRow(tableId, "A-3"))).toBe("draft");
  });
  it("holds a state's writable fields, and lets a field's conversion through", async () => {
    const { id: tableId } = await owner.call().catalog.createTable({
      baseId,
      name: "Reviewed",
      columns: ["ref", "note", "amount"].map((name) => ({
        name,
        label: name,
        fieldType: "text" as const,
      })),
    });
    const state = (
      key: string,
      writableFields: string[] | null,
      writable = true,
    ) => ({
      key,
      label: key,
      initial: key === "draft",
      writable,
      writableFields,
      delete: key === "draft",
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
      roles: ["editor" as const, "owner" as const],
      madeRoles: [],
    });
    await owner.call().catalog.saveCircuit({
      tableId,
      circuit: {
        name: "Notes in review",
        states: [
          state("draft", null),
          state("review", ["note"]),
          state("done", null, false),
        ],
        steps: [
          step("submit", "draft", "review"),
          step("finish", "review", "done"),
        ],
      },
    });
    const { id: rowId } = await owner.call().rows.insert({
      tableId,
      values: { ref: "R-1", note: "", amount: "5" },
    });
    await editor
      .call()
      .rows.transition({ tableId, rowId, transitionKey: "submit" });
    const write = (who: TestBrowser, values: Record<string, string>) =>
      errorCode(
        who.call().rows.updateMany({ tableId, updates: [{ rowId, values }] }),
      );
    // In review, only the note is written, by whoever writes the table.
    for (const who of [editor, owner]) {
      expect(await write(who, { ref: "R-1b" })).toBe("row_locked");
      expect(await write(who, { note: "seen", ref: "R-1b" })).toBe(
        "row_locked",
      );
    }
    expect(await write(editor, { note: "seen" })).toBe("ok");
    // A field's conversion is no write of its rows' values.
    await owner
      .call()
      .catalog.updateColumn({ tableId, name: "amount", fieldType: "number" });
    const { rows } = await owner.call().rows.read({ tableId, limit: 10 });
    expect(rows[0]).toMatchObject({ ref: "R-1", note: "seen", amount: "5" });
    expect(await statusOf(tableId, rowId)).toBe("review");
    await owner
      .call()
      .rows.transition({ tableId, rowId, transitionKey: "finish" });
    expect(await write(owner, { note: "late" })).toBe("row_locked");
  });
});
