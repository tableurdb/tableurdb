/**
 * What someone saves of an automation or a webhook names the table as
 * they see it: a field their rule hides from them is refused wherever a
 * name goes, by the error a name the table does not have gets, so that a
 * refusal never tells them the field exists. Whoever sees it saves the
 * same thing.
 */
import type {
  AutomationAction,
  AutomationTrigger,
  Permission,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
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
/** A name no field of either table bears. */
const NONE = "nowhere";

/** An automation that names a field where the test puts `name`. */
type Names = { hidden: string; shown: string };

type Make = (name: string) => {
  trigger: AutomationTrigger;
  actions?: AutomationAction[];
};

const where = (column: string, value?: string) => ({
  conjunction: "and" as const,
  conditions: [
    value === undefined
      ? { column, op: "is" as const }
      : { column, op: "is" as const, value },
  ],
});

describe("the names someone saves", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const { browser, account, start } = adminBench("automation_names", PASSWORD);
  let owner: TestBrowser;
  let planner: TestBrowser;
  let ownerId = "";
  let people = "";
  let payroll = "";
  let shownButton = "";
  let hiddenButton = "";

  /** A made role given on one table alone, where a rule then narrows it. */
  async function madeOn(
    userId: string,
    tableId: string,
    permissions: Permission[],
    admin: TestBrowser,
  ): Promise<void> {
    const role = await admin
      .call()
      .admin.roles.create({ name: `Planner ${tableId}`, permissions });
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

  const save = (
    who: TestBrowser,
    trigger: AutomationTrigger,
    actions: AutomationAction[] = [
      { type: "update_record", values: { team: "seen" } },
    ],
  ) =>
    errorCode(
      who.call().automations.create({
        tableId: people,
        name: "Plan",
        enabled: false,
        trigger,
        actions,
      }),
    );

  /**
   * What the planner is answered for an automation naming the hidden
   * field, then a name nothing bears, then a field they see; and what the
   * owner, who sees the hidden field, is answered.
   */
  async function answers(make: Make, names: Names) {
    const as = async (who: TestBrowser, name: string) => {
      const { trigger, actions } = make(name);
      return save(who, trigger, actions);
    };
    return {
      hidden: await as(planner, names.hidden),
      unknown: await as(planner, NONE),
      shown: await as(planner, names.shown),
      owner: await as(owner, names.hidden),
    };
  }

  beforeAll(async () => {
    const bench = await start();
    ({ db, close } = bench);
    owner = browser();
    ownerId = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    const baseId = (await owner.call().catalog.createBase({ name: "Staff" }))
      .id;
    const table = async (
      name: string,
      columns: Array<{ name: string; label: string }>,
    ) =>
      (
        await owner.call().catalog.createTable({
          baseId,
          name,
          columns: columns.map((column) => ({
            ...column,
            fieldType: "text" as const,
          })),
        })
      ).id;
    people = await table("People", [
      { name: "title", label: "Title" },
      { name: "team", label: "Team" },
      { name: "salary", label: "Salary" },
    ]);
    payroll = await table("Payroll", [
      { name: "title", label: "Title" },
      { name: "period", label: "Period" },
      { name: "amount", label: "Amount" },
    ]);
    const button = async (label: string) =>
      (
        await owner.call().catalog.addColumn({
          tableId: people,
          label,
          fieldType: "button",
          config: { button: { label, action: "run_automation" } },
        })
      ).name;
    shownButton = await button("Review");
    hiddenButton = await button("Raise");

    // A planner who manages the automations, webhooks and fields of both
    // tables, writes their rows, and sees neither the salary, the raise,
    // nor the amount.
    planner = browser();
    const plannerId = await signUpProved(planner, db, account("planner"));
    await enrollTotp(planner);
    const asks: Permission[] = [
      "rows.read",
      "rows.write",
      "data.export",
      "automations.manage",
      "webhooks.manage",
      "schema.manage",
    ];
    // A rule hides every field it does not name: the others are written.
    const fields = async (tableId: string, hide: readonly string[]) =>
      (
        await db
          .selectFrom("dataColumns")
          .select("name")
          .where("tableId", "=", tableId)
          .where("deletedAt", "is", null)
          .execute()
      ).map(({ name }) => ({
        column: name,
        access: hide.includes(name) ? ("hide" as const) : ("write" as const),
      }));
    for (const [tableId, hide] of [
      [people, ["salary", hiddenButton]],
      [payroll, ["amount"]],
    ] as const) {
      await madeOn(plannerId, tableId, asks, bench.admin);
      await owner.call().catalog.setTableAcl({
        tableId,
        userId: plannerId,
        rowFilter: null,
        columns: await fields(tableId, hide),
      });
    }
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  /** What an automation about no row may do. */
  const noted = (): AutomationAction[] => [
    { type: "create_record", tableId: people, values: { team: "b" } },
  ];

  it.each<{ place: string; make: Make }>([
    {
      place: "a watched field",
      make: (name: string) => ({
        trigger: { type: "row_updated" as const, columns: [name] },
      }),
    },
    {
      place: "a condition the row enters",
      make: (name: string) => ({
        trigger: { type: "enters_filter" as const, filter: where(name, "a") },
      }),
    },
    {
      place: "the field of a figure",
      make: (name: string) => ({
        actions: noted(),
        trigger: {
          type: "figure_passes" as const,
          fn: "count_filled" as const,
          column: name,
          is: "gte" as const,
          value: "5",
        },
      }),
    },
    {
      place: "a condition of a figure's rows",
      make: (name: string) => ({
        actions: noted(),
        trigger: {
          type: "figure_passes" as const,
          fn: "count_all" as const,
          filter: where(name, "a"),
          is: "gte" as const,
          value: "5",
        },
      }),
    },
    {
      place: "a branch's condition",
      make: (name: string) => ({
        trigger: { type: "row_created" as const },
        actions: [
          {
            type: "branch" as const,
            when: where(name, "a"),
            then: [{ type: "update_record" as const, values: { team: "b" } }],
          },
        ],
      }),
    },
    {
      place: "a field written",
      make: (name: string) => ({
        trigger: { type: "row_created" as const },
        actions: [{ type: "update_record" as const, values: { [name]: "a" } }],
      }),
    },
    {
      place: "a field a text puts in",
      make: (name: string) => ({
        trigger: { type: "row_created" as const },
        actions: [
          {
            type: "update_record" as const,
            values: { title: `{{${name}}}` },
          },
        ],
      }),
    },
  ])("refuses a hidden field as a missing one: $place", async ({ make }) => {
    const got = await answers(make, { hidden: "salary", shown: "team" });
    expect(got.unknown).not.toBe("ok");
    expect(got).toEqual({
      hidden: got.unknown,
      unknown: got.unknown,
      shown: "ok",
      owner: "ok",
    });
  });

  it("refuses a hidden field as a missing one before it reads the condition's value", async () => {
    const make = (name: string) => ({
      trigger: { type: "enters_filter" as const, filter: where(name) },
    });
    expect(await answers(make, { hidden: "salary", shown: "team" })).toEqual({
      hidden: "invalid_automation",
      unknown: "invalid_automation",
      shown: "invalid_filter",
      owner: "invalid_filter",
    });
  });

  /** A branch after the place named, whose condition waits for its value. */
  const waiting = {
    type: "branch" as const,
    when: where("team"),
    then: [{ type: "update_record" as const, values: { team: "b" } }],
  };

  it.each<{ place: string; names: () => Names; make: Make }>([
    {
      place: "a watched field",
      names: () => ({ hidden: "salary", shown: "team" }),
      make: (name: string) => ({
        trigger: { type: "row_updated" as const, columns: [name] },
        actions: [waiting],
      }),
    },
    {
      place: "a button",
      names: () => ({ hidden: hiddenButton, shown: shownButton }),
      make: (name: string) => ({
        trigger: { type: "button" as const, column: name },
        actions: [waiting],
      }),
    },
    {
      place: "a field written",
      names: () => ({ hidden: "salary", shown: "team" }),
      make: (name: string) => ({
        trigger: { type: "row_created" as const },
        actions: [
          { type: "update_record" as const, values: { [name]: "a" } },
          waiting,
        ],
      }),
    },
    {
      place: "a new record's field",
      names: () => ({ hidden: "amount", shown: "period" }),
      make: (name: string) => ({
        trigger: { type: "row_created" as const },
        actions: [
          {
            type: "create_record" as const,
            tableId: payroll,
            values: { [name]: "1" },
          },
          waiting,
        ],
      }),
    },
  ])(
    "refuses a hidden field as a missing one before what follows it: $place",
    async ({ names, make }) => {
      expect(await answers(make, names())).toEqual({
        hidden: "invalid_automation",
        unknown: "invalid_automation",
        shown: "invalid_filter",
        owner: "invalid_filter",
      });
    },
  );

  it("refuses a hidden button as a missing one", async () => {
    const make = (name: string) => ({
      trigger: { type: "button" as const, column: name },
    });
    const got = await answers(make, {
      hidden: hiddenButton,
      shown: shownButton,
    });
    expect(got).toEqual({
      hidden: "invalid_automation",
      unknown: "invalid_automation",
      shown: "ok",
      owner: "ok",
    });
  });

  it.each<{ place: string; make: Make }>([
    {
      place: "a new record's field",
      make: (name: string) => ({
        trigger: { type: "row_created" as const },
        actions: [
          {
            type: "create_record" as const,
            tableId: payroll,
            values: { [name]: "1" },
          },
        ],
      }),
    },
    {
      place: "a loop's condition",
      make: (name: string) => ({
        trigger: { type: "row_created" as const },
        actions: [
          {
            type: "for_each" as const,
            tableId: payroll,
            limit: 10,
            filter: where(name, "1"),
            actions: [
              { type: "update_record" as const, values: { title: "paid" } },
            ],
          },
        ],
      }),
    },
    {
      place: "a field a loop's text puts in",
      make: (name: string) => ({
        trigger: { type: "row_created" as const },
        actions: [
          {
            type: "for_each" as const,
            tableId: payroll,
            limit: 10,
            actions: [
              {
                type: "update_record" as const,
                values: { title: `{{${name}}}` },
              },
            ],
          },
        ],
      }),
    },
  ])(
    "refuses a field of another table hidden as a missing one: $place",
    async ({ make }) => {
      const got = await answers(make, { hidden: "amount", shown: "period" });
      expect(got.unknown).not.toBe("ok");
      expect(got).toEqual({
        hidden: got.unknown,
        unknown: got.unknown,
        shown: "ok",
        owner: "ok",
      });
    },
  );

  it("takes back no earlier name of an automation that names a field hidden from whoever takes it back", async () => {
    const actions = [
      { type: "update_record" as const, values: { title: "{{salary}}" } },
    ];
    const trigger = { type: "row_created" as const };
    const { id } = await owner.call().automations.create({
      tableId: people,
      name: "Pay",
      enabled: false,
      trigger,
      actions,
    });
    await owner.call().automations.update({
      automationId: id,
      name: "Pay 2",
      enabled: false,
      trigger,
      actions,
    });
    const { events } = await owner
      .call()
      .catalog.earlier({ kind: "automation", id });
    const event = events.find((item) =>
      item.changes.some((change) => change.field === "name"),
    );
    const revert = (who: TestBrowser) =>
      errorCode(
        who.call().catalog.revert({
          kind: "automation",
          id,
          eventId: event?.id ?? "",
          field: "name",
          seen: { name: "Pay 2", enabled: false, trigger, actions },
        }),
      );
    // An automation that names a field hidden from them is not there.
    expect(await revert(planner)).toBe("no_row");
    expect(await revert(owner)).toBe("ok");
  });

  describe("of a webhook", () => {
    const hook = (
      who: TestBrowser,
      said: { watchColumns?: string[]; filter?: ReturnType<typeof where> },
    ) =>
      errorCode(
        who.call().catalog.createWebhook({
          tableId: people,
          kind: "http",
          target: "https://1.1.1.1/hook",
          events: ["update"],
          name: "Payroll feed",
          ...said,
        }),
      );

    it.each([
      {
        place: "a watched field",
        said: (name: string) => ({ watchColumns: [name] }),
      },
      {
        place: "a condition",
        said: (name: string) => ({ filter: where(name, "a") }),
      },
    ])("refuses a hidden field as a missing one: $place", async ({ said }) => {
      const got = {
        hidden: await hook(planner, said("salary")),
        unknown: await hook(planner, said(NONE)),
        shown: await hook(planner, said("team")),
        owner: await hook(owner, said("salary")),
      };
      expect(got).toEqual({
        hidden: "invalid_webhook",
        unknown: "invalid_webhook",
        shown: "ok",
        owner: "ok",
      });
    });

    it("refuses a hidden field as a missing one in a webhook changed", async () => {
      const { id } = await owner.call().catalog.createWebhook({
        tableId: people,
        kind: "http",
        target: "https://1.1.1.1/hook",
        events: ["update"],
        name: "Raises",
      });
      const change = (who: TestBrowser, name: string) =>
        errorCode(
          who
            .call()
            .catalog.updateWebhook({ webhookId: id, watchColumns: [name] }),
        );
      expect({
        hidden: await change(planner, "salary"),
        unknown: await change(planner, NONE),
        shown: await change(planner, "team"),
        owner: await change(owner, "salary"),
      }).toEqual({
        hidden: "invalid_webhook",
        unknown: "invalid_webhook",
        shown: "ok",
        owner: "ok",
      });
    });
  });
});
