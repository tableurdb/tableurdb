/**
 * An action set aside: the runs pass over it, whoever saves it is asked for
 * the names in it alone, and for all of it by the save that puts it back.
 */
import { randomUUID } from "node:crypto";
import type {
  AutomationAction,
  AutomationTrigger,
  Permission,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { callWebhookAutomation } from "../automations.js";
import { setTableAcl } from "../data/acl.js";
import { withAudit } from "../data/audit-context.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

/** One address nobody may call; the others are taken. */
vi.mock("../outbound/index.js", async (original) => ({
  ...(await original<typeof import("../outbound/index.js")>()),
  assertOutboundTarget: (address: string) =>
    address.includes("inside")
      ? Promise.reject(new Error("private"))
      : Promise.resolve(new URL(address)),
}));

type Written = Extract<AutomationAction, { type: "update_record" }>;

describe("an action set aside", () => {
  let world: BaseWorld;
  let db: Database;
  let orders = "";

  const automations = () => world.owner.call().automations;
  const input = (
    actions: AutomationAction[],
    trigger: AutomationTrigger = { type: "row_created" },
  ) => ({ tableId: orders, name: "Aside", enabled: true, trigger, actions });
  const code = (actions: AutomationAction[]) =>
    errorCode(automations().create(input(actions)));
  const writes = (values: Record<string, string>): Written => ({
    type: "update_record",
    values,
  });
  const aside = <Action extends AutomationAction>(action: Action): Action => ({
    ...action,
    aside: true,
  });
  const always = {
    conjunction: "and" as const,
    conditions: [{ column: "title", op: "is" as const, value: "Order" }],
  };
  const add = async () =>
    (
      await world.owner
        .call()
        .rows.insert({ tableId: orders, values: { title: "Order" } })
    ).id;
  const rowOf = async (rowId: string) =>
    (await world.owner.call().rows.get({ tableId: orders, rowIds: [rowId] }))
      .rows[0];
  /** How a run about a new row went, by its steps, and that row after it. */
  const run = async (actions: AutomationAction[]) => {
    const { id: automationId } = await automations().create(input(actions));
    const rowId = await add();
    const { status } = await automations().runNow({ automationId, rowId });
    const { runs } = await automations().runs({ automationId });
    return {
      status,
      steps: runs[0]?.steps?.map(({ type }) => type),
      row: await rowOf(rowId),
    };
  };

  beforeAll(async () => {
    world = await baseWorld("automation_aside", "Orders");
    ({ db } = world);
    orders = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Orders",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "note", label: "Note", fieldType: "text" },
          { name: "gone", label: "Gone", fieldType: "text" },
        ],
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("is passed over wherever it stands, the others keeping their number", async () => {
    const went = await run([
      aside(writes({ note: "first" })),
      {
        type: "branch",
        when: always,
        then: [aside(writes({ note: "in" })), writes({ gone: "in" })],
      },
      aside({
        type: "branch",
        when: always,
        then: [writes({ note: "whole" })],
      }),
      {
        type: "for_each",
        tableId: orders,
        limit: 1,
        actions: [aside(writes({ note: "each" })), writes({ title: "Seen" })],
      },
    ]);
    expect(went).toMatchObject({
      status: "success",
      steps: [
        "2.branch:then",
        "2.2.update_record",
        "4.for_each:1",
        "4[1].2.update_record",
      ],
      row: { gone: "in" },
    });
    expect(went.row?.note ?? "").toBe("");
  });

  it("leaves no run waiting for what is set aside", async () => {
    const wait = {
      type: "wait",
      id: randomUUID(),
      amount: 1,
      unit: "days",
    } as const;
    expect(
      await run([writes({ note: "now" }), wait, aside(writes({ note: "x" }))]),
    ).toMatchObject({ status: "success", steps: ["1.update_record"] });
    // And the wait itself, set aside, holds nothing back.
    expect(await run([aside(wait), writes({ note: "at once" })])).toMatchObject(
      { status: "success", row: { note: "at once" } },
    );
    expect(await run([wait, writes({ note: "later" })])).toMatchObject({
      status: "waiting",
    });
    // Nor a condition or a loop that holds nothing else.
    const inside = [aside(writes({ note: "in" }))];
    for (const last of [
      { type: "branch", when: always, then: inside },
      { type: "for_each", tableId: orders, limit: 5, actions: inside },
    ] satisfies AutomationAction[]) {
      const went = await run([writes({ note: "now" }), wait, last]);
      expect(went.status, last.type).toBe("success");
      expect(went.steps).not.toContainEqual(expect.stringMatching(/wait/));
    }
  });

  it("is asked for its names alone until it is put back", async () => {
    const works = writes({ note: "kept" });
    const refused: Array<[AutomationAction, string]> = [
      [
        { type: "run_script", code: "return 1", removed: undefined },
        "scripts_disabled",
      ],
      [
        { type: "call_automation", automationId: randomUUID() },
        "automation_not_callable",
      ],
      [
        {
          type: "call_webhook",
          url: "https://hooks.example.org/in",
          headers: { "X-Key": "{{secret.NONE}}" },
        },
        "unknown_secret",
      ],
      [
        { type: "call_webhook", url: "https://inside.example.org/" },
        "call_address_refused",
      ],
    ];
    for (const [action, expected] of refused) {
      expect(await code([works, action]), action.type).toBe(expected);
      expect(await code([works, aside(action)]), action.type).toBe("ok");
    }
    const names: Array<[AutomationAction, string]> = [
      [writes({ nowhere: "x" }), "invalid_automation"],
      [writes({ note: "{{script_total}}" }), "unknown_text_key"],
      [
        { type: "create_record", tableId: randomUUID(), values: {} },
        "invalid_automation",
      ],
    ];
    for (const [action, expected] of names) {
      expect(await code([works, action]), expected).toBe(expected);
      expect(await code([works, aside(action)]), expected).toBe(expected);
    }
  });

  it("tells no field hidden from whoever saves it, nor one of a table they do not read", async () => {
    const { catalog } = world.owner.call();
    const { id: payroll } = await catalog.createTable({
      baseId: world.baseId,
      name: "Payroll",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "salary", label: "Salary", fieldType: "text" },
      ],
    });
    const { id: elsewhere } = await catalog.createTable({
      baseId: (await catalog.createBase({ name: "Private" })).id,
      name: "Bonuses",
      columns: [{ name: "bonus", label: "Bonus", fieldType: "text" }],
    });
    const keeps: Permission[] = [
      "rows.read",
      "rows.write",
      "data.export",
      "automations.manage",
    ];
    await withAudit(
      db,
      { userId: world.ownerId, source: "test" },
      async (tx) => {
        const { id: madeRoleId } = await tx
          .insertInto("madeRoles")
          .values({ name: "Keeper", permissions: keeps })
          .returning("id")
          .executeTakeFirstOrThrow();
        await tx
          .deleteFrom("attributions")
          .where("userId", "=", world.viewerId)
          .execute();
        await tx
          .insertInto("attributions")
          .values({
            userId: world.viewerId,
            madeRoleId,
            scope: "table",
            scopeId: payroll,
          })
          .execute();
      },
    );
    await setTableAcl(db, world.ownerId, {
      tableId: payroll,
      userId: world.viewerId,
      rowFilter: null,
      columns: [
        { column: "title", access: "write" },
        { column: "salary", access: "hide" },
      ],
    });
    const mine = () => world.viewer.call().automations;
    const kept = writes({ title: "kept" });
    const made = (action: AutomationAction) => ({
      ...input([kept, aside(action)]),
      tableId: payroll,
    });
    const into = (tableId: string, name: string): AutomationAction => ({
      type: "create_record",
      tableId,
      values: { [name]: "x" },
    });
    // One that is there is refused as one that is not.
    for (const [there, absent] of [
      [writes({ salary: "x" }), writes({ wages: "x" })],
      [writes({ title: "{{salary}}" }), writes({ title: "{{wages}}" })],
      [into(elsewhere, "bonus"), into(elsewhere, "malus")],
    ] as const) {
      const refused = await errorCode(mine().create(made(there)));
      expect(refused).not.toBe("ok");
      expect(await errorCode(mine().create(made(absent)))).toBe(refused);
      expect(await errorCode(mine().try(made(there)))).toBe(refused);
    }
    const { id: automationId } = await mine().create(made(kept));
    const { tableId: _, ...changed } = made(writes({ salary: "x" }));
    expect(
      await errorCode(mine().update({ automationId, ...changed })),
    ).not.toBe("ok");
    expect(await mine().list({ tableId: payroll })).toMatchObject({
      automations: [{ id: automationId }],
      withheld: 0,
    });
    // The words of a script are checked by no save, and tell nothing either.
    const script = (word: string): AutomationAction => ({
      type: "run_script",
      code: `return ${word}`,
    });
    const theirs: string[] = [automationId];
    for (const word of ["salary", "wages"]) {
      theirs.push((await mine().create(made(script(word)))).id);
    }
    const listed = await mine().list({ tableId: payroll });
    expect(listed.withheld).toBe(0);
    expect(listed.automations.map(({ id }) => id)).toEqual(theirs);
    for (const automation of listed.automations) {
      expect(automation).not.toHaveProperty("savedBy");
    }
    const [, named = ""] = theirs;
    expect(await errorCode(mine().runs({ automationId: named }))).toBe("ok");
    // Another's script is kept from them as long as it names it.
    const { id: owners } = await automations().create({
      ...input([kept, aside(script("salary"))]),
      tableId: payroll,
    });
    const after = await mine().list({ tableId: payroll });
    expect(after.withheld).toBe(1);
    expect(after.automations.map(({ id }) => id)).toEqual(theirs);
    expect(await errorCode(mine().runs({ automationId: owners }))).toBe(
      "no_row",
    );
    // And one of theirs that names it elsewhere than in a script is, too.
    await withAudit(db, { userId: world.ownerId, source: "test" }, (tx) =>
      tx
        .updateTable("automations")
        .set({ actions: [writes({ salary: "x" }), script("wages")] })
        .where("id", "=", named)
        .execute(),
    );
    expect((await mine().list({ tableId: payroll })).withheld).toBe(2);
  });

  it("gives nothing to the texts after it", async () => {
    const make = {
      type: "create_record",
      tableId: orders,
      values: { title: "Made" },
    } as const;
    const told = writes({ note: "{{created_record_id}}" });
    expect(await code([make, told])).toBe("ok");
    expect(await code([aside(make), told])).toBe("unknown_text_key");
    expect(await code([writes({ note: "x" }), aside(make), aside(told)])).toBe(
      "ok",
    );
  });

  it("no longer holds back an automation whose field has gone", async () => {
    const actions = [writes({ note: "ran" }), writes({ gone: "x" })];
    const { id: automationId } = await automations().create(input(actions));
    const { catalog } = world.owner.call();
    await catalog.deleteColumn({ tableId: orders, name: "gone" });
    const held = async () =>
      (await automations().list({ tableId: orders })).automations.find(
        ({ id }) => id === automationId,
      )?.fieldsGone;
    expect(await held()).toBe(true);
    const [first, second] = actions;
    if (!first || !second) throw new Error("no action");
    await automations().update({
      automationId,
      name: "Aside",
      enabled: true,
      trigger: { type: "row_created" },
      actions: [first, aside(second)],
    });
    expect(await held()).toBe(false);
    const rowId = await add();
    expect(await automations().runNow({ automationId, rowId })).toMatchObject({
      status: "success",
    });
    expect((await rowOf(rowId))?.note).toBe("ran");
  });

  it("answers no caller once its answer is set aside", async () => {
    const answer = { type: "answer", status: 200, body: "done" } as const;
    const make = {
      type: "create_record",
      tableId: orders,
      values: { title: "Called" },
    } as const;
    const kind = async (last: AutomationAction) => {
      const { webhookUrl } = await automations().create(
        input([make, last], { type: "webhook" }),
      );
      const token = webhookUrl?.split("/").at(-1) ?? "";
      return callWebhookAutomation(db, token, {}, () =>
        Promise.reject(new Error("answers its caller")),
      ).then(
        (answered) => answered.kind,
        (error: unknown) => (error as Error).message,
      );
    };
    expect(await kind(answer)).toBe("answers its caller");
    expect(await kind(aside(answer))).toBe("queued");
  });

  it("is not every action there is", async () => {
    const one = writes({ note: "x" });
    expect(await code([aside(one), aside(one)])).toBe("BAD_REQUEST");
    expect(await code([aside(one), one])).toBe("ok");
  });
});
