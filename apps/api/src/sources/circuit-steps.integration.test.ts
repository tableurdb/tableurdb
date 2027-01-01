/**
 * A client's row takes a step while its table's circuit is saved, or after:
 * no row is left in a state taken away, and one an earlier version left so is
 * moved by the save that says where. Each step asks its own signature.
 */
import type { CircuitDefinition, Role } from "@tableurdb/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import type { GivenProof } from "../auth/proofs.js";
import { withAudit } from "../data/audit-context.js";
import { openStep, settledOrWaiting } from "../data/races.test-helpers.js";
import { circuitCounts, saveTableCircuit } from "../data/status-circuits.js";
import { transitionRowAs } from "../services/rows.js";
import { errorCode } from "../trpc/caller.test-helpers.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";

type Step = CircuitDefinition["steps"][number];

describe("the steps of a client's rows while their circuit is saved", () => {
  let source: ClientSource;
  let physicalName = "";

  const state = (
    key: string,
    more: Partial<CircuitDefinition["states"][number]> = {},
  ) => ({
    key,
    label: key,
    initial: false,
    writable: true,
    writableFields: null,
    delete: true,
    seal: false,
    ...more,
  });
  const step = (
    key: string,
    from: string,
    to: string,
    signature: Step["signature"] = "none",
  ): Step => ({
    key,
    label: key,
    from,
    to,
    reason: false,
    fields: [],
    signature,
    fourEyes: false,
    roles: ["owner" satisfies Role],
    madeRoles: [],
  });
  const sealed = { seal: true, writable: false, delete: false };
  const WHOLE: CircuitDefinition = {
    name: "Orders",
    states: [
      state("draft", { initial: true }),
      state("waiting"),
      state("done"),
      state("closed", sealed),
    ],
    steps: [
      step("wait", "draft", "waiting"),
      step("finish", "draft", "done"),
      step("close", "draft", "closed"),
      step("close", "waiting", "closed"),
      step("reject", "waiting", "draft"),
      step("reject", "done", "draft", "password"),
    ],
  };
  const without = (...keys: string[]): CircuitDefinition => ({
    ...WHOLE,
    states: WHOLE.states.filter(({ key }) => !keys.includes(key)),
    steps: WHOLE.steps.filter(
      ({ from, to }) => !keys.includes(from) && !keys.includes(to),
    ),
  });
  const save = (circuit: CircuitDefinition, remap?: Record<string, string>) =>
    errorCode(
      saveTableCircuit(source.db, {
        userId: source.actor,
        tableId: source.tableId,
        circuit,
        remap,
        physicalName,
        storage: "external",
        keyed: true,
      }),
    );
  const take = (
    rowId: string,
    transitionKey: string,
    given: GivenProof & { meaning?: string } = {},
    proved: string[] = [],
  ) =>
    errorCode(
      transitionRowAs(
        {
          ...source.services(),
          proveSigner: (_user, signature) => {
            proved.push(signature);
            return Promise.resolve();
          },
        },
        { ...source.scope, role: "owner" },
        { rowId, transitionKey, ...given },
        { source: "web" },
      ),
    );
  const held = async () =>
    Object.fromEntries(
      (
        await source.db
          .selectFrom("externalStatuses")
          .select(["rowId", "status"])
          .where("tableId", "=", source.tableId)
          .execute()
      ).map(({ rowId, status }) => [rowId, status]),
    );
  const enter = (rowId: string, status: string, fencedFrom?: string) =>
    withAudit(
      source.db,
      { userId: source.actor, tableId: source.tableId },
      (tx) =>
        tx
          .insertInto("externalStatuses")
          .values({
            tableId: source.tableId,
            rowId,
            status,
            updatedBy: source.actor,
            ...(fencedFrom ? { fencedFrom } : {}),
          })
          .execute(),
    );

  beforeAll(async () => {
    source = await clientSource({
      name: "circuit_steps",
      table: "orders",
      tables: (role) => [
        "create table orders (id int primary key, code text)",
        "insert into orders values (1, 'a'), (2, 'b')",
        `grant select, insert, update, delete on orders to ${role}`,
      ],
      writes: { update: true, insert: true, delete: true },
    });
    physicalName = source.scope.table.physicalName;
  });
  afterAll(async () => {
    await source.close();
  });
  beforeEach(async () => {
    await source.db
      .deleteFrom("externalStatuses")
      .where("tableId", "=", source.tableId)
      .execute();
    expect(await save(WHOLE)).toBe("ok");
  });

  it("moves with the others the row of a step under way", async () => {
    await enter("2", "waiting");
    const under = await openStep(
      source.db,
      { userId: source.actor, tableId: source.tableId },
      (tx) =>
        tx
          .insertInto("externalStatuses")
          .values({
            tableId: source.tableId,
            rowId: "1",
            status: "waiting",
            updatedBy: source.actor,
          })
          .execute(),
    );
    const saved = save(without("waiting"), { waiting: "done" });
    await settledOrWaiting(source.db, saved);
    under.release();
    await under.done;
    expect(await saved).toBe("ok");
    expect(await held()).toEqual({ "1": "done", "2": "done" });
  });

  it.each(["wait", "close"])(
    "refuses a step read before its state went: %s",
    async (key) => {
      const gone = key === "wait" ? "waiting" : "closed";
      // The save is made, and not kept yet, when the step is asked.
      const saving = await openStep(
        source.db,
        { userId: source.actor, tableId: source.tableId },
        (tx) =>
          sql`
            select tableurdb_save_status_circuit(
              ${source.tableId}::uuid,
              ${JSON.stringify(without(gone))}::jsonb, '{}'::jsonb
            )
          `.execute(tx),
      );
      const taken = take("1", key);
      await settledOrWaiting(source.db, taken);
      saving.release();
      await saving.done;
      expect(await taken).toBe("invalid_status");
      expect(await held()).toEqual({});
    },
  );

  it("waits for a row being sealed to leave the state that goes", async () => {
    await enter("1", "closed", "waiting");
    expect(await save(without("waiting"))).toBe("row_locked");
    expect(await save(without("done"))).toBe("ok");
  });

  it("moves the rows an earlier version left in no state, once told where", async () => {
    expect(await save(without("waiting"))).toBe("ok");
    await enter("1", "waiting");
    expect(
      await circuitCounts(source.db, {
        tableId: source.tableId,
        physicalName,
        storage: "external",
      }),
    ).toEqual({ waiting: 1 });
    expect(await save(without("waiting"))).toBe("invalid_status");
    expect(await save(without("waiting"), { waiting: "done" })).toBe("ok");
    expect(await held()).toEqual({ "1": "done" });
    const trail = await source.db
      .selectFrom("externalStatusEvents")
      .select(["action", "detail"])
      .where("tableId", "=", source.tableId)
      .where("rowId", "=", "1")
      .where("action", "=", "remapped")
      .orderBy("at", "desc")
      .executeTakeFirst();
    expect(trail?.detail).toEqual({ from: "waiting", to: "done" });
  });

  it("asks the signature of the step that leaves the row's state", async () => {
    await enter("1", "waiting");
    await enter("2", "done");
    const proved: string[] = [];
    expect(await take("1", "reject", {}, proved)).toBe("ok");
    expect(proved).toEqual([]);
    expect(await take("2", "reject", { meaning: "Sent back" }, proved)).toBe(
      "ok",
    );
    expect(proved).toEqual(["password"]);
    expect(await held()).toEqual({});
  });
});
