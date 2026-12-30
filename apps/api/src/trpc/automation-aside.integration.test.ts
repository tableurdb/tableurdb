/**
 * An action set aside: the runs pass over it, nothing is asked of whoever
 * saves it, and all of it is asked again by the save that puts it back.
 */
import { randomUUID } from "node:crypto";
import type { AutomationAction, AutomationTrigger } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { callWebhookAutomation } from "../automations.js";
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
    const always = {
      conjunction: "and" as const,
      conditions: [{ column: "title", op: "is" as const, value: "Order" }],
    };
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
  });

  it("is asked for nothing until it is put back", async () => {
    const works = writes({ note: "kept" });
    const refused: Array<[AutomationAction, string]> = [
      [writes({ nowhere: "x" }), "invalid_automation"],
      [
        { type: "run_script", code: "return 1", removed: undefined },
        "scripts_disabled",
      ],
      [
        { type: "call_automation", automationId: randomUUID() },
        "automation_not_callable",
      ],
      [writes({ note: "{{script_total}}" }), "unknown_text_key"],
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
      [
        { type: "create_record", tableId: randomUUID(), values: {} },
        "invalid_automation",
      ],
    ];
    for (const [action, expected] of refused) {
      expect(await code([works, action]), action.type).toBe(expected);
      expect(await code([works, aside(action)]), action.type).toBe("ok");
    }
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
