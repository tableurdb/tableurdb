/**
 * What someone who manages a table's automations and webhooks is shown of
 * those others made: one that names, in any place, a field their rules
 * hide, or a field of a table they do not read, is kept from them whole,
 * counted and no more, and answered as one that is not there when they
 * name it. An earlier version of one is for those who see every field it
 * may name, as a view's is.
 */
import type {
  AutomationAction,
  AutomationTrigger,
  Permission,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const TARGET = "https://1.1.1.1/hook";

const where = (column: string, value: string) => ({
  conjunction: "and" as const,
  conditions: [{ column, op: "is" as const, value }],
});

describe("the automations and webhooks someone is shown", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const { browser, account, start } = adminBench("lists_seen", PASSWORD);
  let owner: TestBrowser;
  /** Rules hide the salary and the amount from them. */
  let planner: TestBrowser;
  /** No rule; a role on the people alone. */
  let keeper: TestBrowser;
  /** No rule; a role on both tables. */
  let deputy: TestBrowser;
  let ownerId = "";
  let people = "";
  let payroll = "";
  const automations: Record<string, string> = {};
  const webhooks: Record<string, string> = {};

  /** A made role given on one table alone. */
  async function madeOn(
    userId: string,
    tableId: string,
    permissions: Permission[],
    admin: TestBrowser,
  ): Promise<void> {
    const role = await admin
      .call()
      .admin.roles.create({ name: `Manager ${randomUUID()}`, permissions });
    await withAudit(db, { userId: ownerId, tableId, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId,
          madeRoleId: role.id,
          scope: "table",
          scopeId: tableId,
          givenBy: ownerId,
        })
        .execute(),
    );
  }

  const listed = async (who: TestBrowser) => {
    const { automations: items, withheld } = await who
      .call()
      .automations.list({ tableId: people });
    return { names: items.map((item) => item.name), withheld };
  };

  /** Whether each list says its earlier versions are theirs. */
  const offered = async (who: TestBrowser) => ({
    automations: (await who.call().automations.list({ tableId: people }))
      .earlier,
    webhooks: (await who.call().catalog.webhooks({ tableId: people })).earlier,
  });

  const hooksListed = async (who: TestBrowser) => {
    const { webhooks: items, withheld } = await who
      .call()
      .catalog.webhooks({ tableId: people });
    return { names: items.map((item) => item.name), withheld };
  };

  beforeAll(async () => {
    const bench = await start();
    ({ db, close } = bench);
    owner = browser();
    ownerId = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    const baseId = (await owner.call().catalog.createBase({ name: "Staff" }))
      .id;
    const table = async (name: string, columns: string[]) =>
      (
        await owner.call().catalog.createTable({
          baseId,
          name,
          columns: columns.map((column) => ({
            name: column,
            label: column,
            fieldType: "text" as const,
          })),
        })
      ).id;
    people = await table("People", ["title", "team", "salary"]);
    payroll = await table("Payroll", ["title", "amount"]);

    const made: Array<{
      name: string;
      trigger: AutomationTrigger;
      actions: AutomationAction[];
    }> = [
      {
        name: "Tidy",
        trigger: { type: "row_updated", columns: ["team"] },
        actions: [{ type: "update_record", values: { team: "seen" } }],
      },
      {
        name: "Watch pay",
        trigger: { type: "row_updated", columns: ["salary"] },
        actions: [{ type: "update_record", values: { team: "seen" } }],
      },
      {
        name: "Mail pay",
        trigger: { type: "row_created" },
        actions: [
          {
            type: "send_email",
            to: "pay@example.org",
            subject: "New",
            body: "Paid {{salary}}",
          },
        ],
      },
      {
        name: "Filter pay",
        trigger: { type: "enters_filter", filter: where("salary", "high") },
        actions: [{ type: "update_record", values: { team: "seen" } }],
      },
      {
        name: "Count pay",
        trigger: {
          type: "figure_passes",
          fn: "count_filled",
          column: "salary",
          is: "gte",
          value: "5",
        },
        actions: [
          { type: "create_record", tableId: people, values: { team: "seen" } },
        ],
      },
      {
        name: "Book",
        trigger: { type: "row_created" },
        actions: [
          {
            type: "create_record",
            tableId: payroll,
            values: { title: "{{title}}" },
          },
        ],
      },
      {
        name: "Book amount",
        trigger: { type: "row_created" },
        actions: [
          {
            type: "create_record",
            tableId: payroll,
            values: { amount: "{{team}}" },
          },
        ],
      },
    ];
    for (const item of made) {
      const { id } = await owner.call().automations.create({
        tableId: people,
        enabled: false,
        ...item,
      });
      automations[item.name] = id;
    }
    const hooks: Array<{
      name: string;
      watchColumns?: string[];
      filter?: ReturnType<typeof where>;
    }> = [
      { name: "Feed" },
      { name: "Pay feed", watchColumns: ["salary"] },
      { name: "Pay filter", filter: where("salary", "high") },
    ];
    for (const { name, ...options } of hooks) {
      const { id } = await owner.call().catalog.createWebhook({
        tableId: people,
        kind: "http",
        target: TARGET,
        events: ["update"],
        name,
        ...options,
      });
      webhooks[name] = id;
    }

    const asks: Permission[] = [
      "rows.read",
      "rows.write",
      "data.export",
      "automations.manage",
      "webhooks.manage",
      "base.manage",
    ];
    const member = async (
      label: string,
      tables: ReadonlyArray<readonly [string, readonly string[]]>,
    ) => {
      const who = browser();
      const userId = await signUpProved(who, db, account(label));
      await enrollTotp(who);
      for (const [tableId, hide] of tables) {
        await madeOn(userId, tableId, asks, bench.admin);
        if (hide.length === 0) continue;
        const columns = await db
          .selectFrom("dataColumns")
          .select("name")
          .where("tableId", "=", tableId)
          .where("deletedAt", "is", null)
          .execute();
        await owner.call().catalog.setTableAcl({
          tableId,
          userId,
          rowFilter: null,
          columns: columns.map(({ name }) => ({
            column: name,
            access: hide.includes(name)
              ? ("hide" as const)
              : ("write" as const),
          })),
        });
      }
      return who;
    };
    planner = await member("planner", [
      [people, ["salary"]],
      [payroll, ["amount"]],
    ]);
    keeper = await member("keeper", [[people, []]]);
    deputy = await member("deputy", [
      [people, []],
      [payroll, []],
    ]);
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  it("lists to each what they see every name of", async () => {
    const all = [
      "Tidy",
      "Watch pay",
      "Mail pay",
      "Filter pay",
      "Count pay",
      "Book",
      "Book amount",
    ];
    expect(await listed(owner)).toEqual({ names: all, withheld: 0 });
    expect(await listed(deputy)).toEqual({ names: all, withheld: 0 });
    // The salary and the amount, wherever an automation names them.
    expect(await listed(planner)).toEqual({
      names: ["Tidy", "Book"],
      withheld: 5,
    });
    // The payroll's fields, as they do not read its rows.
    expect(await listed(keeper)).toEqual({
      names: ["Tidy", "Watch pay", "Mail pay", "Filter pay", "Count pay"],
      withheld: 2,
    });

    const hooks = ["Feed", "Pay feed", "Pay filter"];
    expect(await hooksListed(owner)).toEqual({ names: hooks, withheld: 0 });
    expect(await hooksListed(keeper)).toEqual({ names: hooks, withheld: 0 });
    // A watched field and a filter's.
    expect(await hooksListed(planner)).toEqual({
      names: ["Feed"],
      withheld: 2,
    });
  });

  it("answers for one they are not shown as for one that is not there", async () => {
    const asks = {
      update: (id: string) =>
        planner.call().automations.update({
          automationId: id,
          name: "Renamed",
          enabled: false,
          trigger: { type: "row_updated", columns: ["team"] },
          actions: [{ type: "update_record", values: { team: "seen" } }],
        }),
      setEnabled: (id: string) =>
        planner
          .call()
          .automations.setEnabled({ automationId: id, enabled: false }),
      runs: (id: string) =>
        planner.call().automations.runs({ automationId: id }),
      runNow: (id: string) =>
        planner.call().automations.runNow({ automationId: id }),
      renewWebhook: (id: string) =>
        planner.call().automations.renewWebhook({ automationId: id }),
      delete: (id: string) =>
        planner.call().automations.delete({ automationId: id }),
    };
    const hidden = automations["Watch pay"] ?? "";
    for (const [name, ask] of Object.entries(asks)) {
      expect([name, await errorCode(ask(hidden))]).toEqual([name, "no_row"]);
      expect([name, await errorCode(ask(randomUUID()))]).toEqual([
        name,
        "no_row",
      ]);
    }
    // The same asks on one they are shown.
    const shown = automations.Tidy ?? "";
    expect(await errorCode(asks.setEnabled(shown))).toBe("ok");
    expect(await errorCode(asks.runs(shown))).toBe("ok");
    expect(await errorCode(asks.update(shown))).toBe("ok");
    // What the owner made stays as it was.
    expect((await listed(owner)).names).toContain("Watch pay");
    const spare = await owner.call().automations.create({
      tableId: people,
      name: "Spare",
      enabled: false,
      trigger: { type: "row_created" },
      actions: [{ type: "update_record", values: { team: "seen" } }],
    });
    expect(await errorCode(asks.delete(spare.id))).toBe("ok");
  });

  it("answers for a webhook they are not shown as for one that is not there", async () => {
    const deliveryOf = async (webhookId: string) =>
      (
        await db
          .insertInto("deliveries")
          .values({
            webhookId,
            event: "update",
            status: "failed",
            payload: {},
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const hidden = webhooks["Pay feed"] ?? "";
    const shown = webhooks.Feed ?? "";
    const asks = {
      updateWebhook: (id: string) =>
        planner.call().catalog.updateWebhook({ webhookId: id, name: "Moved" }),
      testWebhook: (id: string) =>
        planner.call().catalog.testWebhook({ webhookId: id }),
      renewWebhookSecret: (id: string) =>
        planner.call().catalog.renewWebhookSecret({ webhookId: id }),
      stopFormerSecrets: (id: string) =>
        planner.call().catalog.stopFormerSecrets({ webhookId: id }),
      webhookDeliveries: (id: string) =>
        planner.call().catalog.webhookDeliveries({ webhookId: id }),
      retryDeliveries: (id: string) =>
        planner.call().catalog.retryDeliveries({ webhookId: id, days: 7 }),
      retryDelivery: async (id: string) =>
        planner
          .call()
          .catalog.retryDelivery({ deliveryId: await deliveryOf(id) }),
      deleteWebhook: (id: string) =>
        planner.call().catalog.deleteWebhook({ webhookId: id }),
    };
    for (const [name, ask] of Object.entries(asks)) {
      expect([name, await errorCode(ask(hidden))]).toEqual([
        name,
        "unknown_webhook",
      ]);
    }
    expect(
      await errorCode(
        planner.call().catalog.webhookDeliveries({ webhookId: randomUUID() }),
      ),
    ).toBe("unknown_webhook");
    expect(await errorCode(asks.webhookDeliveries(shown))).toBe("ok");
    expect(await errorCode(asks.retryDelivery(shown))).toBe("ok");
    expect(await errorCode(asks.retryDeliveries(shown))).toBe("ok");
    expect(await errorCode(asks.updateWebhook(shown))).toBe("ok");
    expect(await errorCode(asks.renewWebhookSecret(shown))).toBe("ok");
    expect(await errorCode(asks.stopFormerSecrets(shown))).toBe("ok");
    expect((await hooksListed(owner)).names).toContain("Pay feed");
    const spare = await owner.call().catalog.createWebhook({
      tableId: people,
      kind: "http",
      target: TARGET,
      events: ["update"],
      name: "Spare",
    });
    expect(await errorCode(asks.deleteWebhook(spare.id))).toBe("ok");
  });

  it("shows earlier versions to those who see every field they may name", async () => {
    const earlier = (
      who: TestBrowser,
      kind: "automation" | "webhook",
      id: string,
    ) => errorCode(who.call().catalog.earlier({ kind, id }));
    // The screens offer them to those alone.
    expect(await offered(planner)).toEqual({
      automations: false,
      webhooks: false,
    });
    expect(await offered(keeper)).toEqual({
      automations: false,
      webhooks: true,
    });
    expect(await offered(deputy)).toEqual({
      automations: true,
      webhooks: true,
    });
    const book = automations.Book ?? "";
    const watch = automations["Watch pay"] ?? "";
    // One they are not shown is not there, its earlier versions included.
    expect(await earlier(planner, "automation", watch)).toBe("no_row");
    // The automation they are shown may have named the amount before.
    expect(await earlier(planner, "automation", book)).toBe("access_denied");
    // An automation may name any table of its base: the keeper, shown this
    // one, does not read the payroll.
    expect(await earlier(keeper, "automation", watch)).toBe("access_denied");
    expect(await earlier(deputy, "automation", book)).toBe("ok");
    expect(await earlier(owner, "automation", book)).toBe("ok");
    // A webhook names its own table's fields alone.
    expect(
      await earlier(planner, "webhook", webhooks["Pay filter"] ?? ""),
    ).toBe("unknown_webhook");
    expect(await earlier(planner, "webhook", webhooks.Feed ?? "")).toBe(
      "access_denied",
    );
    expect(await earlier(keeper, "webhook", webhooks["Pay filter"] ?? "")).toBe(
      "ok",
    );

    // Putting one back is refused them alike.
    await owner.call().automations.update({
      automationId: book,
      name: "Book again",
      enabled: false,
      trigger: { type: "row_created" },
      actions: [
        {
          type: "create_record",
          tableId: payroll,
          values: { title: "{{title}}" },
        },
      ],
    });
    const { events } = await owner
      .call()
      .catalog.earlier({ kind: "automation", id: book });
    const event = events.find((item) =>
      item.changes.some((change) => change.field === "name"),
    );
    const putBack = (who: TestBrowser) =>
      errorCode(
        who.call().catalog.revert({
          kind: "automation",
          id: book,
          eventId: event?.id ?? "",
          field: "name",
          seen: { name: "Book again" },
        }),
      );
    expect(await putBack(planner)).toBe("access_denied");
    expect(await putBack(deputy)).toBe("ok");
  });
});
