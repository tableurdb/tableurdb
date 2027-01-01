/**
 * What a step of a table's circuit asks (ADR 0124, ADR 0130): someone who
 * takes steps and whom the step names, a role made to validate included;
 * a second person after the first (four eyes); a reason; the fields it
 * needs filled; a signature proved by password or second factor, which no
 * token gives. Each refusal says what is missing.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "@tableurdb/db";
import type { TaskList } from "graphile-worker";
import { sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiToken } from "../auth/tokens.js";
import { keyRing } from "../auth/key-ring.js";
import { createMadeRole } from "../data/made-roles.js";
import { readEnv, type Env } from "../env.js";
import { DiskStore } from "../files/index.js";
import { transitionRecord } from "../public-api/index.js";
import { runJobs } from "../queue/run-once.test-helpers.js";
import { taskGroups } from "../queue/tasks.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { requestActor } from "../auth/access.js";
import { applicationPool, createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  joinBase,
  nextTotp,
  signUpProved,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { definitionOf } from "@tableurdb/core";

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

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
const secret = randomBytes(32);

describe("the steps of a table's circuit", () => {
  let db: Database;
  /** The database's owner: the application only reads circuits. */
  let ownerDb: Database;
  let url = "";
  let close: (() => Promise<void>) | undefined;
  let pool: pg.Pool;
  let tasks: TaskList;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(secret),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const recorder = recordingBus();
  const browser = browserFactory({
    db: () => db,
    env,
    hub,
    bus: () => recorder.bus,
  });
  /** The rows a table's grid was told changed, in order. */
  const announced = (tableId: string) =>
    recorder.published
      .filter(({ channel }) => channel === `grid:${tableId}`)
      .map(({ message }) => message);
  const owner = browser();
  const second = browser();
  const editor = browser();
  const validator = browser();
  const writer = browser();
  const ids = { owner: "", second: "", editor: "", validator: "", writer: "" };
  let ownerTotp = "";
  let baseId = "";
  let validates = "";

  const newTable = async (name: string) =>
    (
      await owner.call().catalog.createTable({
        baseId,
        name,
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          { name: "note", label: "Note", fieldType: "text" },
        ],
      })
    ).id;
  const addRow = async (tableId: string, ref: string | null) =>
    (
      await owner
        .call()
        .rows.insert({ tableId, values: ref === null ? {} : { ref } })
    ).id;
  const step = (
    who: TestBrowser,
    tableId: string,
    rowId: string,
    transitionKey: string,
    extra: {
      reason?: string;
      meaning?: string;
      password?: string;
      factorCode?: string;
    } = {},
    headers: Record<string, string> = {},
  ) =>
    who
      .call(headers)
      .rows.transition({ tableId, rowId, transitionKey, ...extra });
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
  /**
   * Changes what a step of the table's circuit asks, as its manager does
   * in the table's settings.
   */
  const ask = (
    tableId: string,
    key: string,
    change: {
      requireReason?: boolean;
      requireFields?: string[];
      signature?: "none" | "password" | "step_up";
    },
  ) =>
    ownerDb
      .updateTable("statusTransitions")
      .set({
        ...change,
        ...(change.requireFields
          ? {
              requireFields: sql<string[]>`array[${sql.join(
                change.requireFields,
              )}]::text[]`,
            }
          : {}),
      })
      .where("key", "=", key)
      .where("circuitId", "in", (eb) =>
        eb
          .selectFrom("statusCircuits")
          .select("id")
          .where("tableId", "=", tableId),
      )
      .execute();
  /** Names a made role on a step, as the circuit's editor does. */
  const name = (tableId: string, key: string, madeRoleId: string) =>
    sql`
      insert into status_transition_grants (transition_id, made_role_id)
      select t.id, ${madeRoleId}::uuid from status_transitions t
        join status_circuits c on c.id = t.circuit_id
       where c.table_id = ${tableId}::uuid and t.key = ${key}
    `.execute(ownerDb);

  beforeAll(async () => {
    const created = await createTestDatabase("circuit_steps");
    db = created.db;
    ownerDb = created.owner.db;
    url = created.url;
    close = created.close;
    pool = applicationPool(url, 4);
    const groups = taskGroups({
      db,
      bus: recordingBus().bus,
      env: readEnv({
        DATABASE_URL: url,
        AUTH_ENCRYPTION_KEY: secret.toString("base64"),
      }),
      files: new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-"))),
      log: () => undefined,
    });
    tasks = Object.assign(
      {},
      ...groups.map((group) => group.tasks),
    ) as TaskList;

    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: PASSWORD,
    });
    ownerTotp = await enrollTotp(owner);
    ids.owner = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", `owner-${suffix}@example.org`)
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await owner.call().catalog.createBase({ name: "Reviews" })).id;
    for (const [who, key, role] of [
      [second, "second", "owner"],
      [editor, "editor", "editor"],
      [validator, "validator", "viewer"],
      [writer, "writer", "viewer"],
    ] as const) {
      ids[key] = await signUpProved(who, db, {
        email: `${key}-${suffix}@example.org`,
        displayName: key,
        password: PASSWORD,
      });
      await enrollTotp(who);
      await joinBase(db, { baseId, userId: ids[key], role });
    }
    validates = (
      await createMadeRole(db, ids.owner, {
        name: "Checker",
        permissions: ["rows.read", "rows.transition"],
      })
    ).id;
    const writes = await createMadeRole(db, ids.owner, {
      name: "Writer",
      permissions: ["rows.read", "rows.write"],
    });
    for (const [key, role] of [
      ["validator", validates],
      ["writer", writes.id],
    ] as const) {
      await owner.call().catalog.grant({
        baseId,
        email: `${key}-${suffix}@example.org`,
        role,
      });
    }
  }, 180_000);

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  it("lets a role made to validate take the step it is named on, and only that", async () => {
    const tableId = await newTable("Checks");
    await name(tableId, "lock", validates);
    const row = await addRow(tableId, "A");
    await step(editor, tableId, row, "submit");
    await step(validator, tableId, row, "lock");
    expect(await statusOf(tableId, row)).toBe("locked");
    // It writes no row, and takes no step it is not named on.
    const other = await addRow(tableId, "B");
    expect(await errorCode(step(validator, tableId, other, "submit"))).toBe(
      "invalid_status",
    );
    expect(
      await errorCode(
        validator.call().rows.updateMany({
          tableId,
          updates: [{ rowId: other, values: { ref: "C" } }],
        }),
      ),
    ).toBe("access_denied");
    // Writing rows without taking steps takes none.
    expect(await errorCode(step(writer, tableId, other, "submit"))).toBe(
      "access_denied",
    );
  });

  it("lets the shipped validator take the step it is named on, and write nothing", async () => {
    const tableId = await newTable("Reviews");
    await sql`
      insert into status_transition_grants (transition_id, role_key)
      select t.id, 'validator' from status_transitions t
        join status_circuits c on c.id = t.circuit_id
       where c.table_id = ${tableId}::uuid and t.key = 'lock'
    `.execute(ownerDb);
    const row = await addRow(tableId, "A");
    await step(editor, tableId, row, "submit");
    await owner.call().catalog.grant({
      baseId,
      email: `validator-${suffix}@example.org`,
      role: "validator",
    });
    try {
      await step(validator, tableId, row, "lock");
      expect(await statusOf(tableId, row)).toBe("locked");
      const other = await addRow(tableId, "B");
      expect(
        await errorCode(
          validator.call().rows.updateMany({
            tableId,
            updates: [{ rowId: other, values: { ref: "C" } }],
          }),
        ),
      ).toBe("access_denied");
    } finally {
      await owner.call().catalog.grant({
        baseId,
        email: `validator-${suffix}@example.org`,
        role: validates,
      });
    }
  });

  it("asks a second person after the first, with four eyes", async () => {
    const tableId = await newTable("Approvals");
    await applyTemplate(owner, { tableId, templateKey: "dual_approval" });
    const row = await addRow(tableId, "A");
    await step(editor, tableId, row, "submit");
    await step(owner, tableId, row, "approve_first");
    expect(await errorCode(step(owner, tableId, row, "approve_second"))).toBe(
      "four_eyes",
    );
    await step(second, tableId, row, "approve_second");
    expect(await statusOf(tableId, row)).toBe("approved");
  });

  it("keeps four eyes on the first approver after the circuit moved the row", async () => {
    const tableId = await newTable("Approvals moved");
    await applyTemplate(owner, { tableId, templateKey: "dual_approval" });
    const row = await addRow(tableId, "A");
    await step(editor, tableId, row, "submit");
    await step(owner, tableId, row, "approve_first");
    // Another manager renames the state the row waits in: it moves there.
    const template = (
      await second.call().catalog.listCircuitTemplates({})
    ).find((circuit) => circuit.key === "dual_approval");
    if (!template) throw new Error("no template dual_approval");
    const renamed = JSON.parse(
      JSON.stringify(definitionOf(template)).replaceAll(
        '"approved_once"',
        '"first_approval"',
      ),
    ) as ReturnType<typeof definitionOf>;
    await second.call().catalog.saveCircuit({
      tableId,
      circuit: renamed,
      remap: { approved_once: "first_approval" },
    });
    expect(await statusOf(tableId, row)).toBe("first_approval");
    expect(await errorCode(step(owner, tableId, row, "approve_second"))).toBe(
      "four_eyes",
    );
    await step(second, tableId, row, "approve_second");
    expect(await statusOf(tableId, row)).toBe("approved");
  });

  it("asks the reason a step names, and keeps it on the trail", async () => {
    const tableId = await newTable("Reasons");
    await ask(tableId, "submit", { requireReason: true });
    const row = await addRow(tableId, "A");
    expect(await errorCode(step(editor, tableId, row, "submit"))).toBe(
      "reason_required",
    );
    await step(editor, tableId, row, "submit", { reason: "Checked twice" });
    const event = await db
      .selectFrom("auditEvents")
      .select(["action", "reason"])
      .where("recordId", "=", row)
      .where("action", "=", "submit")
      .executeTakeFirstOrThrow();
    expect(event.reason).toBe("Checked twice");
  });

  it("asks the fields a step needs, as the row holds them", async () => {
    const tableId = await newTable("Fields");
    await ask(tableId, "submit", { requireFields: ["ref"] });
    const row = await addRow(tableId, null);
    const refused = editor
      .call()
      .rows.transition({ tableId, rowId: row, transitionKey: "submit" });
    await expect(refused).rejects.toMatchObject({
      cause: { code: "value_required", detail: "Ref" },
    });
    await owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId: row, values: { ref: "A" } }],
    });
    await step(editor, tableId, row, "submit");
    expect(await statusOf(tableId, row)).toBe("submitted");
  });

  it("names no field hidden from whoever takes the step", async () => {
    const manager = owner.call().catalog;
    const own = (await manager.createBase({ name: "Fields unseen" })).id;
    const tableId = (
      await manager.createTable({
        baseId: own,
        name: "Costs",
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          { name: "note", label: "Note", fieldType: "text" },
        ],
      })
    ).id;
    // A rule narrows a role held on the table itself.
    await joinBase(db, { baseId: own, userId: ids.editor, role: "editor" });
    await manager.splitBaseRole({ baseId: own, userId: ids.editor });
    const keeps = (
      ref: "hide" | "write",
      refRows: { column: string; op: "is"; value: string } | null = null,
    ) =>
      owner.call().catalog.setTableAcl({
        tableId,
        userId: ids.editor,
        rowFilter: null,
        columns: [
          {
            column: "ref",
            access: ref,
            ...(refRows && {
              rows: { conjunction: "and" as const, conditions: [refRows] },
            }),
          },
          { column: "note", access: "write" },
        ],
      });
    await ask(tableId, "submit", { requireFields: ["ref", "note"] });
    const row = await addRow(tableId, null);
    const refusal = async () => {
      const refused = editor
        .call()
        .rows.transition({ tableId, rowId: row, transitionKey: "submit" });
      const error: unknown = await refused.then(
        () => undefined,
        (caught: unknown) => (caught as Error).cause,
      );
      return error;
    };
    await keeps("hide");
    // One they see is named before one they do not.
    expect(await refusal()).toMatchObject({
      code: "value_required",
      detail: "Note",
    });
    await owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId: row, values: { note: "Seen" } }],
    });
    const unsaid = { code: "value_required", detail: undefined };
    expect(await refusal()).toMatchObject(unsaid);
    await expect(
      editor
        .call()
        .rows.setStatus({ tableId, rowId: row, status: "submitted" }),
    ).rejects.toMatchObject({ cause: unsaid });
    // Seen on some rows, it is not said to be empty on one that may hide it.
    await keeps("write", { column: "note", op: "is", value: "Other" });
    expect(await refusal()).toMatchObject(unsaid);

    await keeps("hide");
    const told = await editor.call().catalog.getCircuit({ tableId });
    const submit = told.transitions.find(({ key }) => key === "submit");
    expect(submit?.requireFields).toEqual(["note"]);
    const whole = await owner.call().catalog.getCircuit({ tableId });
    expect(
      whole.transitions.find(({ key }) => key === "submit")?.requireFields,
    ).toEqual(["ref", "note"]);

    // A new row that needs it is refused in the same words.
    await owner
      .call()
      .catalog.updateColumn({ tableId, name: "ref", required: true });
    const added = editor
      .call()
      .rows.insert({ tableId, values: { note: "New" } });
    await expect(added).rejects.toMatchObject({ cause: unsaid });
  });

  it("waits for no field in the trash until it is put back, whatever is saved meanwhile", async () => {
    const tableId = await newTable("Fields that went");
    await ask(tableId, "submit", { requireFields: ["ref"] });
    const catalog = () => owner.call().catalog;
    const saved = async (fields: string[]) => {
      const circuit = definitionOf(await catalog().getCircuit({ tableId }));
      for (const item of circuit.steps) {
        if (item.key === "submit") item.fields = fields;
      }
      return errorCode(catalog().saveCircuit({ tableId, circuit }));
    };
    expect(await saved(["ref"])).toBe("ok");
    const [first, second] = [
      await addRow(tableId, null),
      await addRow(tableId, null),
    ];
    await catalog().deleteColumn({ tableId, name: "ref" });
    await step(editor, tableId, first, "submit");
    expect(await statusOf(tableId, first)).toBe("submitted");

    expect(await saved(["ref"])).toBe("ok");
    expect(await saved(["ref", "nowhere"])).toBe("invalid_column");
    const { id } = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", "ref")
      .executeTakeFirstOrThrow();
    await catalog().restore({ kind: "column", id });
    expect(await errorCode(step(editor, tableId, second, "submit"))).toBe(
      "value_required",
    );
  });

  it("signs with its signer's password and meaning, or not at all", async () => {
    const tableId = await newTable("Signatures");
    const row = await addRow(tableId, "A");
    await step(editor, tableId, row, "submit");
    await step(owner, tableId, row, "lock");
    expect(
      await errorCode(
        step(owner, tableId, row, "sign", {
          meaning: "Approved",
          password: "not the password at all",
        }),
      ),
    ).toBe("invalid_credentials");
    expect(
      await errorCode(
        step(owner, tableId, row, "sign", { password: PASSWORD }),
      ),
    ).toBe("meaning_required");
    await step(owner, tableId, row, "sign", {
      meaning: "Approved",
      password: PASSWORD,
    });
    expect(await statusOf(tableId, row)).toBe("signed");
    const signed = await db
      .selectFrom("rowSignatures")
      .select(["userId", "meaning"])
      .where("recordId", "=", row)
      .execute();
    expect(signed).toEqual([{ userId: ids.owner, meaning: "Approved" }]);
  });

  it("takes no step, and signs no row, that a rule keeps from its taker", async () => {
    const tableId = await newTable("Narrowed");
    const mine = await addRow(tableId, "A");
    const next = await addRow(tableId, "A");
    const kept = await addRow(tableId, "B");
    const narrowed = browser();
    const userId = await signUpProved(narrowed, db, {
      email: `narrowed-${suffix}@example.org`,
      displayName: "narrowed",
      password: PASSWORD,
    });
    await enrollTotp(narrowed);
    await joinBase(db, { baseId, userId, role: "editor" });
    await owner.call().catalog.splitBaseRole({ baseId, userId });
    await owner.call().catalog.setTableAcl({
      tableId,
      userId,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "ref", op: "is", value: "A" }],
      },
      columns: [],
    });
    expect(
      await errorCode(
        narrowed
          .call()
          .rows.setStatus({ tableId, rowId: kept, status: "submitted" }),
      ),
    ).toBe("access_denied");
    expect(await errorCode(step(narrowed, tableId, kept, "submit"))).toBe(
      "access_denied",
    );
    await step(editor, tableId, kept, "submit");
    await step(owner, tableId, kept, "lock");
    expect(
      await errorCode(
        step(narrowed, tableId, kept, "sign", {
          meaning: "Approved",
          password: PASSWORD,
        }),
      ),
    ).toBe("access_denied");
    expect(await statusOf(tableId, kept)).toBe("locked");
    // An id that is no row's is said to be one, whoever asks.
    for (const who of [narrowed, owner]) {
      expect(
        await errorCode(
          who.call().rows.setStatus({
            tableId,
            rowId: "not-a-row",
            status: "submitted",
          }),
        ),
      ).toBe("invalid_row_id");
      expect(await errorCode(step(who, tableId, "not-a-row", "submit"))).toBe(
        "invalid_row_id",
      );
      expect(
        await errorCode(
          step(who, tableId, "not-a-row", "sign", {
            meaning: "Approved",
            password: PASSWORD,
          }),
        ),
      ).toBe("invalid_row_id");
    }
    // Within the rule, the steps are taken, and every grid on the table
    // is told of each.
    const before = announced(tableId).length;
    await narrowed
      .call()
      .rows.setStatus({ tableId, rowId: mine, status: "submitted" });
    await step(narrowed, tableId, next, "submit");
    await step(owner, tableId, kept, "sign", {
      meaning: "Approved",
      password: PASSWORD,
    });
    expect([
      await statusOf(tableId, mine),
      await statusOf(tableId, next),
      await statusOf(tableId, kept),
    ]).toEqual(["submitted", "submitted", "signed"]);
    expect(announced(tableId).slice(before)).toEqual(
      [mine, next, kept].map((rowId) => ({
        type: "rows",
        channel: tableId,
        op: "update",
        rowIds: [rowId],
      })),
    );
  });

  it("shows a signature in any state, and only on the values it signed", async () => {
    const shown = async (tableId: string, rowId: string) =>
      (await owner.call().rows.read({ tableId, limit: 10 })).rows.find(
        (item) => item.id === rowId,
      )?.tableurdb_signature?.meaning ?? null;
    const change = (tableId: string, rowId: string, note: string) =>
      owner.call().rows.updateMany({
        tableId,
        updates: [{ rowId, values: { note } }],
      });

    // A step that signs into a state of another name.
    const reviewed = await newTable("Reviewed");
    await applyTemplate(owner, {
      tableId: reviewed,
      templateKey: "simple_review",
    });
    await ask(reviewed, "approve", { signature: "password" });
    const first = await addRow(reviewed, "A");
    await step(editor, reviewed, first, "submit");
    await step(owner, reviewed, first, "approve", {
      meaning: "Reviewed",
      password: PASSWORD,
    });
    expect(await statusOf(reviewed, first)).toBe("approved");
    expect(await shown(reviewed, first)).toBe("Reviewed");

    // Signed, opened again: still the values it signed, until one changes.
    const tableId = await newTable("Signed again");
    const row = await addRow(tableId, "A");
    const other = await addRow(tableId, "B");
    for (const id of [row, other]) {
      await step(editor, tableId, id, "submit");
      await step(owner, tableId, id, "lock");
      await step(owner, tableId, id, "sign", {
        meaning: "Approved",
        password: PASSWORD,
      });
      await step(owner, tableId, id, "unlock");
    }
    expect(await shown(tableId, row)).toBe("Approved");
    await change(tableId, row, "changed");
    expect(await shown(tableId, row)).toBeNull();
    expect(await shown(tableId, other)).toBe("Approved");
    // An update written after the step that signed, by a transaction that
    // began before it: earlier in time, later in the trail.
    const { signedAt } = await db
      .selectFrom("rowSignatures")
      .select("signedAt")
      .where("recordId", "=", other)
      .executeTakeFirstOrThrow();
    await db
      .insertInto("auditEvents")
      .values({
        userId: ids.owner,
        action: "update",
        tableId,
        recordId: other,
        occurredAt: new Date(signedAt.getTime() - 1_000),
        oldValue: { note: null },
        newValue: { note: "late" },
        source: "web",
      })
      .execute();
    expect(await shown(tableId, other)).toBeNull();
    // Back in the state it was signed in by a step that signs nothing:
    // the signature of other values is not shown on these.
    await ask(tableId, "sign", { signature: "none" });
    await step(editor, tableId, row, "submit");
    await step(owner, tableId, row, "lock");
    await step(owner, tableId, row, "sign");
    expect(await statusOf(tableId, row)).toBe("signed");
    expect(await shown(tableId, row)).toBeNull();
    // A new signature, on the values as they are, is.
    await step(owner, tableId, row, "unlock");
    await ask(tableId, "sign", { signature: "password" });
    await step(editor, tableId, row, "submit");
    await step(owner, tableId, row, "lock");
    await step(owner, tableId, row, "sign", {
      meaning: "Approved again",
      password: PASSWORD,
    });
    expect(await shown(tableId, row)).toBe("Approved again");
  });

  it("signs with a second factor where the step asks it, never by a token", async () => {
    const tableId = await newTable("Second factors");
    await ask(tableId, "sign", { signature: "step_up" });
    const row = await addRow(tableId, "A");
    await step(editor, tableId, row, "submit");
    await step(owner, tableId, row, "lock");
    expect(
      await errorCode(
        step(owner, tableId, row, "sign", {
          meaning: "Verified",
          factorCode: "000000",
        }),
      ),
    ).toBe("invalid_credentials");
    const token = {
      authorization: `Bearer ${(await createApiToken(db, ids.owner, "Script", { days: 1 })).token}`,
    };
    expect(
      await errorCode(
        step(
          owner,
          tableId,
          row,
          "sign",
          { meaning: "Verified", password: PASSWORD },
          token,
        ),
      ),
    ).toBe("signature_in_app");
    await step(owner, tableId, row, "sign", {
      meaning: "Verified",
      factorCode: nextTotp(ownerTotp),
    });
    expect(await statusOf(tableId, row)).toBe("signed");
  });

  it("asks its code of an account with no password where the step asks a second factor", async () => {
    const tableId = await newTable("Signed by code");
    await ask(tableId, "sign", { signature: "step_up" });
    const row = await addRow(tableId, "A");
    const provided = browser();
    const userId = await signUpProved(provided, db, {
      email: `provided-${suffix}@example.org`,
      displayName: "provided",
      password: PASSWORD,
    });
    const code = await enrollTotp(provided);
    await joinBase(db, { baseId, userId, role: "owner" });
    // Signed in by its identity provider since: nothing to type but its
    // authenticator's code, and a sign-in of a moment ago.
    await ownerDb
      .deleteFrom("passwordHashes")
      .where("userId", "=", userId)
      .execute();
    await step(editor, tableId, row, "submit");
    await step(owner, tableId, row, "lock");
    // Its recent sign-in stands for nothing typed, and what it types is
    // not looked at: only the code signs.
    for (const proof of [{}, { password: "anything at all" }]) {
      expect(
        await errorCode(
          step(provided, tableId, row, "sign", {
            meaning: "Verified",
            ...proof,
          }),
        ),
      ).toBe("invalid_credentials");
    }
    expect(await statusOf(tableId, row)).toBe("locked");
    await step(provided, tableId, row, "sign", {
      meaning: "Verified",
      factorCode: nextTotp(code),
    });
    expect(await statusOf(tableId, row)).toBe("signed");
  });

  it("takes a step through the API with a token, as the panel does", async () => {
    const tableId = await newTable("Through the API");
    const row = await addRow(tableId, "A");
    const actor = await requestActor(
      db,
      {
        authorization: `Bearer ${(await createApiToken(db, ids.editor, "Script", { days: 1 })).token}`,
      },
      undefined,
    );
    if (!actor) throw new Error("the token names nobody");
    const deps = {
      db,
      bus: recordingBus().bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    };
    expect(
      await transitionRecord(deps, actor, tableId, row, {
        transition: "submit",
      }),
    ).toEqual({
      id: row,
      from: "draft",
      to: "submitted",
      transition: "submit",
    });
    expect(
      await errorCode(
        transitionRecord(deps, actor, tableId, row, { transition: "lock" }),
      ),
    ).toBe("invalid_status");
    // A step that asks its taker's password is the panel's alone.
    const signed = await addRow(tableId, "B");
    await ask(tableId, "submit", { signature: "password" });
    expect(
      await errorCode(
        transitionRecord(deps, actor, tableId, signed, {
          transition: "submit",
        }),
      ),
    ).toBe("signature_in_app");
    expect(await statusOf(tableId, signed)).toBe("draft");
  });

  it("starts an automation when a row takes the step it names", async () => {
    const tableId = await newTable("Automated");
    await owner.call().automations.create({
      tableId,
      name: "Noted",
      trigger: { type: "step_taken", transition: "submit" },
      actions: [{ type: "update_record", values: { note: "submitted" } }],
    });
    const row = await addRow(tableId, "A");
    await runJobs(pool, tasks);
    await step(editor, tableId, row, "submit");
    await runJobs(pool, tasks);
    const read = await owner.call().rows.get({ tableId, rowIds: [row] });
    expect(read.rows[0]?.note).toBe("submitted");
  });

  it("tells an automation's author that the step it waits for was taken out", async () => {
    const tableId = await newTable("Replaced");
    const waits = (name: string, transition?: string, enabled = true) =>
      owner.call().automations.create({
        tableId,
        name,
        enabled,
        trigger: { type: "step_taken", transition },
        actions: [{ type: "update_record", values: { note: "seen" } }],
      });
    await waits("Tell the committee", "submit");
    await waits("Any of them");
    await waits("Switched off", "submit", false);
    await waits("Of another step", "lock");
    const told = async () =>
      (
        await db
          .selectFrom("notifications")
          .select(["userId", "kind", "data"])
          .where("tableId", "=", tableId)
          .execute()
      ).map(({ userId, kind, data }) => [userId, kind, data?.name, data?.code]);
    const redraw = async (who: TestBrowser, from: string, to: string) => {
      const circuit = definitionOf(
        await who.call().catalog.getCircuit({ tableId }),
      );
      await who.call().catalog.saveCircuit({
        tableId,
        circuit: {
          ...circuit,
          steps: circuit.steps.map((item) =>
            item.key === from ? { ...item, key: to } : item,
          ),
        },
      });
    };
    // Another owner's save, and the author's own: it stops for both.
    const gone = [
      ids.owner,
      "automation_failed",
      "Tell the committee",
      "step_gone",
    ];
    await redraw(second, "submit", "send");
    expect(await told()).toEqual([gone]);
    // Saved again without it, it is no news; put back and taken out, it is.
    await redraw(second, "send", "dispatch");
    expect(await told()).toEqual([gone]);
    await redraw(second, "dispatch", "submit");
    await redraw(owner, "submit", "send");
    expect(await told()).toEqual([gone, gone]);
  });
});
