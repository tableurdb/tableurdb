/** What an automation chooses of a dashboard's filters (ADR 0309). */
import type { AutomationAction, DashboardFilter } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dashboardInWords } from "../automation-dashboards.js";
import { createMadeRole } from "../data/made-roles.js";
import { setMemberRole } from "../data/members.js";
import { giveTableByTable } from "../data/rules.test-helpers.js";
import { fakeSmtp, mailText } from "../mail.test-helpers.js";
import { messageStyle } from "../message-values.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { enrollTotp, errorCode } from "./caller.test-helpers.js";

describe("an automation that chooses in a dashboard's filters", () => {
  let world: BaseWorld;
  let db: Database;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  // Orders: one open, two won, four lost. Refunds: one open, two won.
  let orders = "";
  let refunds = "";
  let firstRow = "";
  let made = 0;
  const call = () => world.owner.call();
  const told: AutomationAction = {
    type: "send_email",
    to: "ann@example.org",
    subject: "Figures",
    body: "{{dashboard_text}}",
  };
  const count = (title: string, tableId: string) => ({
    kind: "metric",
    title,
    config: { tableId, column: "client", fn: "count_all" },
  });
  const on = (column: string, tableId = orders) => ({ tableId, column });
  const filter = (
    label: string,
    ...fields: DashboardFilter["fields"]
  ): DashboardFilter => ({ id: label.toLowerCase(), label, fields });
  const board = async (
    filters: DashboardFilter[],
    widgets = [count("Orders", orders), count("Refunds", refunds)],
    name = `Week ${String((made += 1))}`,
  ) => {
    const { id: dashboardId } = await call().dashboards.create({
      baseId: world.baseId,
      name,
      widgets: widgets as never,
    });
    await call().dashboards.update({ dashboardId, filters });
    // As the screen makes them: each with the fields its filter reads then.
    const keeping = (choices: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(choices).map(([id, choice]) => [
          id,
          {
            choice,
            fields: filters.find((item) => item.id === id)?.fields ?? [
              on("stage"),
            ],
          },
        ]),
      );
    const read = (choices: Record<string, unknown>) =>
      ({
        type: "read_dashboard",
        dashboardId,
        filters: keeping(choices),
      }) as AutomationAction;
    return {
      dashboardId,
      read,
      filterBy: (now: DashboardFilter[]) =>
        call().dashboards.update({ dashboardId, filters: now }),
      save: (choices: Record<string, unknown>, who = world.owner) =>
        saved([read(choices), told], who),
      /** Its lines under those choices, as its owner reads them. */
      lines: async (choices: Record<string, unknown>, timeZone = "UTC") =>
        linesOf(
          await dashboardInWords(
            { db, webOrigin: "https://grid.example.org", log: () => undefined },
            world.ownerId,
            {
              baseId: world.baseId,
              dashboardId,
              filters: keeping(choices) as never,
            },
            { style: messageStyle("en", timeZone), timeZone },
          ),
        ),
    };
  };
  const linesOf = (text: string) =>
    text.replaceAll(/[\u00a0\u2009\u202f]/g, " ").split(/\n+/);
  const saved = async (actions: AutomationAction[], who = world.owner) =>
    (
      await who.call().automations.create({
        tableId: orders,
        name: "Tell the figures",
        enabled: false,
        trigger: { type: "row_created" },
        actions,
      })
    ).id;
  /** The lines of each mail a run sends. */
  const mails = async (automationId: string, who = world.owner) => {
    const before = smtp.received.length;
    await who.call().automations.runNow({ automationId, rowId: firstRow });
    return smtp.received.slice(before).map((mail) => {
      const text = mailText(mail).replaceAll("\r\n", "\n");
      return linesOf(text.slice(text.indexOf("\n\n")).trim());
    });
  };
  /** The same, past where the dashboard is. */
  const mailed = async (automationId: string, who = world.owner) =>
    (await mails(automationId, who)).map((lines) => lines.slice(1));
  const lastSteps = async (automationId: string) => {
    const { runs } = await call().automations.runs({ automationId });
    return JSON.stringify(runs[0]?.steps);
  };
  const hold = async (...permissions: string[]) => {
    const role = await createMadeRole(db, world.ownerId, {
      name: `Role ${String((made += 1))}`,
      permissions: permissions as never,
    });
    await setMemberRole(db, world.ownerId, {
      baseId: world.baseId,
      userId: world.viewerId,
      role,
    });
  };
  const options = (
    names: string[],
    renames: Array<[from: string, to: string]>,
    tableId = orders,
    who = world.owner,
  ) =>
    who.call().catalog.updateColumn({
      tableId,
      name: "stage",
      config: { options: names },
      optionRenames: renames.map(([from, to]) => ({ from, to })),
    });
  const hide = async (column: string) => {
    await giveTableByTable(db, world.ownerId, {
      tableId: orders,
      userId: world.viewerId,
    });
    await call().catalog.setTableAcl({
      tableId: orders,
      userId: world.viewerId,
      rowFilter: null,
      columns: [{ column, access: "hide" }],
    });
  };
  const link = async () =>
    (
      await call().catalog.addRelation({
        tableId: orders,
        name: "refund",
        label: "Refund",
        kind: "many_to_many",
        targetTableId: refunds,
        twoWay: false,
      })
    ).name;
  const linked = async (column: string, client?: string) => {
    const { id } = await call().rows.insert({
      tableId: refunds,
      values: client === undefined ? {} : { client },
    });
    await call().rows.setLinks({
      tableId: orders,
      rowId: firstRow,
      column,
      targetIds: [id],
    });
    return id;
  };

  beforeAll(async () => {
    smtp = await fakeSmtp();
    world = await baseWorld("dashboard_choices", "Sales", {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: smtp.port,
      SMTP_FROM: "grid@example.org",
    });
    ({ db } = world);
    await enrollTotp(world.viewer);
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await world.close();
  });

  beforeEach(async () => {
    const table = async (name: string, stages: Record<string, number>) => {
      const { id: tableId } = await call().catalog.createTable({
        baseId: world.baseId,
        name: `${name} ${String((made += 1))}`,
        columns: [
          { name: "client", label: "Client", fieldType: "text" },
          {
            name: "stage",
            label: "Stage",
            fieldType: "single_select",
            config: { options: ["Open", "Won", "Lost"] },
          },
          { name: "keeper", label: "Keeper", fieldType: "user" },
          { name: "sold", label: "Sold", fieldType: "datetime" },
          { name: "paid", label: "Paid", fieldType: "boolean" },
        ],
      } as never);
      const rows = Object.entries(stages).flatMap(([stage, times]) =>
        Array.from({ length: times }, (_, at) => ({
          client: `${stage} ${String(at)}`,
          stage,
        })),
      );
      const { ids } = await call().rows.insertMany({ tableId, rows });
      return { tableId, first: ids[0] ?? "" };
    };
    const sales = await table("Orders", { Open: 1, Won: 2, Lost: 4 });
    ({ tableId: orders, first: firstRow } = sales);
    ({ tableId: refunds } = await table("Refunds", { Open: 1, Won: 2 }));
  });

  it("is read by what is chosen, which it says and leads to", async () => {
    const { dashboardId, read } = await board([
      filter("Stage", on("stage")),
      filter("Client", on("client"), on("client", refunds)),
    ]);
    const chosen = {
      client: { text: "Open 0", whole: true },
      stage: { values: ["Open"] },
    };
    // Twice, by other choices: each is read apart from the other.
    const id = await saved([
      read(chosen),
      told,
      { type: "read_dashboard", dashboardId },
      told,
    ]);
    const sent = await mails(id);
    expect(sent.map((lines) => lines.slice(1))).toEqual([
      [
        "Stage: Open",
        "Client: Open 0",
        "Orders: 1",
        "Refunds: 1 · Not filtered by: Stage",
      ],
      ["Orders: 7", "Refunds: 3"],
    ]);
    const [address = ""] = /https:\S+/.exec(sent[0]?.[0] ?? "") ?? [];
    const { origin, pathname, searchParams } = new URL(address);
    expect(origin + pathname).toBe(
      `https://grid.example.org/b/${world.baseId}/dashboards/${dashboardId}`,
    );
    expect(JSON.parse(searchParams.get("filters") ?? "")).toEqual(chosen);
  });

  it("leads a notification to the dashboard, and leaves room for its figures", async () => {
    const { dashboardId, read } = await board(
      [filter("Stage", on("stage")), filter("Client", on("client"))],
      undefined,
      "Turnover of the northern shops, week by week, with goals",
    );
    const { steps } = await call().automations.try({
      tableId: orders,
      name: "On screen",
      trigger: { type: "row_created" },
      actions: [
        read({
          stage: { values: ["Open", "Won"] },
          client: { text: "Open 0", whole: true },
        }),
        {
          type: "notify",
          users: [world.ownerId],
          message: "{{dashboard_text}}",
        },
      ],
    });
    const [, ...lines] = linesOf(steps[1]?.would?.text ?? "");
    expect(steps[1]?.would?.text).toContain(`/dashboards/${dashboardId}\n`);
    expect(lines.slice(0, 3)).toEqual([
      "Stage: Open, Won",
      "Client: Open 0",
      "Orders: 1",
    ]);
  });

  it("says each kind of choice by what it names", async () => {
    await call().rows.updateMany({
      tableId: orders,
      updates: [
        {
          rowId: firstRow,
          values: {
            keeper: [world.viewerId],
            sold: "2026-05-04T22:30:00Z",
            paid: true,
          },
        },
      ],
    });
    const { lines } = await board(
      ["Keeper", "Sold", "Paid", "Client"].map((label) =>
        filter(label, on(label.toLowerCase())),
      ),
    );
    const said = async (choices: Record<string, unknown>, zone?: string) =>
      (await lines(choices, zone)).slice(1, 3);
    expect(await said({ keeper: { values: [world.viewerId] } })).toEqual([
      "Keeper: Vera Viewer",
      "Orders: 1",
    ]);
    expect(await said({ paid: { checked: true } })).toEqual([
      "Paid: Yes",
      "Orders: 1",
    ]);
    expect(await said({ client: { text: "pen" } })).toEqual([
      "Client: …pen…",
      "Orders: 1",
    ]);
    // The days are those of the zone the figures are read in.
    const night = { sold: { from: "2026-05-05", until: "2026-05-05" } };
    expect(await said(night)).toEqual(["Sold: 5 May 2026", "Orders: 0"]);
    expect(await said(night, "Europe/Paris")).toEqual([
      "Sold: 5 May 2026",
      "Orders: 1",
    ]);
    // "Me" is its author, whoever opens the address it sends.
    const [address, me] = await lines({ keeper: { values: ["me"] } });
    const { displayName } = await db
      .selectFrom("users")
      .select("displayName")
      .where("id", "=", world.ownerId)
      .executeTakeFirstOrThrow();
    expect(me).toBe(`Keeper: ${displayName}`);
    expect(decodeURIComponent(address ?? "")).toContain(world.ownerId);
  });

  it("gives a period by its days, in its address too", async () => {
    const { lines } = await board([filter("Sold", on("sold"))]);
    const year = String(new Date().getUTCFullYear());
    const [address, sold] = await lines({ sold: { period: "this_year" } });
    expect(sold).toBe(`Sold: 1 Jan – 31 Dec ${year}`);
    // Opened a year later, it shows the figures that were sent.
    expect(decodeURIComponent(address ?? "")).toContain(
      `{"sold":{"from":"${year}-01-01","until":"${year}-12-31"}}`,
    );
  });

  it("names a linked row as the screen does, by its identifier where it has no name", async () => {
    const column = await link();
    const target = await linked(column);
    const { lines, save } = await board([filter("Refund", on(column))]);
    const by = { refund: { values: [target] } };
    expect((await lines(by)).slice(1, 3)).toEqual([
      `Refund: ${target}`,
      "Orders: 1",
    ]);
    const id = await save(by);
    expect(await mailed(id)).toHaveLength(1);
    // Once deleted, it keeps nothing.
    await call().rows.deleteMany({ tableId: refunds, rowIds: [target] });
    expect(await mailed(id)).toEqual([]);
  });

  it("goes on with what is left of a choice, and counts no more than it says", async () => {
    const { save } = await board([filter("Stage", on("stage"))]);
    const id = await save({ stage: { values: ["Open", "Won"] } });
    expect((await mailed(id))[0]?.slice(0, 2)).toEqual([
      "Stage: Open, Won",
      "Orders: 3",
    ]);
    // Its rows may still hold an option taken out of the list.
    await options(["Won", "Lost"], []);
    expect((await mailed(id))[0]?.slice(0, 2)).toEqual([
      "Stage: Won",
      "Orders: 2",
    ]);
    await options(["Lost"], []);
    expect(await mailed(id)).toEqual([]);
  });

  it("is saved with choices its filters take, and no other", async () => {
    const { save, lines } = await board([
      filter("Stage", on("stage")),
      filter("Client", on("client")),
    ]);
    for (const choices of [
      { other: { values: ["Open"] } },
      { stage: { checked: true } },
      { stage: { values: ["Never"] } },
      { client: { text: "Open" }, other: { text: "Open" } },
    ]) {
      expect(await errorCode(save(choices)), JSON.stringify(choices)).toBe(
        "dashboard_filter_gone",
      );
      expect(await errorCode(lines(choices))).toBe("dashboard_filter_gone");
    }
    // A field that a link brings has no list to choose in.
    const column = await link();
    const brought = await call().catalog.addLookup({
      tableId: orders,
      label: "Refund stage",
      relation: column,
      target: "stage",
    });
    const through = await board([filter("Brought", on(brought.name))]);
    expect(
      await errorCode(through.save({ brought: { values: ["Open"] } })),
    ).toBe("dashboard_filter_gone");
    expect(await errorCode(through.save({ brought: { text: "Open" } }))).toBe(
      "ok",
    );
  });

  it("sends nothing once its filter is gone, or loses one table's field", async () => {
    const both = filter("Stage", on("stage"), on("stage", refunds));
    const open = { stage: { values: ["Open"] } };
    const sent = ["Stage: Open", "Orders: 1", "Refunds: 1"];
    const { save, filterBy } = await board([both]);
    const id = await save(open);
    expect(await mailed(id)).toEqual([sent]);
    // Every order would go, to those who were to read the open ones.
    for (const now of [[], [filter("Stage", on("stage", refunds))]]) {
      await filterBy(now);
      expect(await mailed(id)).toEqual([]);
      expect(await lastSteps(id)).toContain("no longer has a filter");
    }
    await filterBy([both]);
    expect(await mailed(id)).toEqual([sent]);
    // A field that is no longer chosen in so is lost as much.
    const converted = await board([both]);
    const other = await converted.save(open);
    for (const fieldType of ["text", "number"] as const) {
      await call().catalog.updateColumn({
        tableId: refunds,
        name: "stage",
        fieldType,
      });
      expect(await mailed(other)).toEqual([]);
      expect(await lastSteps(other)).toContain("no longer has a filter");
    }
    // Its field deleted by who may not send the rows, it does not run.
    await hold("rows.read", "schema.manage");
    await world.viewer
      .call()
      .catalog.deleteColumn({ tableId: orders, name: "stage" });
    expect(await mailed(id)).toEqual([]);
  });

  it("sends nothing once a field it reads is hidden from its author", async () => {
    const { save } = await board([
      filter("Stage", on("stage"), on("stage", refunds)),
    ]);
    await hold("rows.read", "rows.write", "automations.manage", "data.export");
    const open = { stage: { values: ["Open"] } };
    const id = await save(open, world.viewer);
    expect(await mailed(id, world.viewer)).toHaveLength(1);
    await hide("stage");
    // Started by who sees it all, it still acts as its author: and to them,
    // it names a field that is not there.
    expect(await mailed(id)).toEqual([]);
    expect(await lastSteps(id)).toContain("no longer has a filter");
    const runNow = world.viewer.call().automations.runNow;
    expect(await errorCode(runNow({ automationId: id, rowId: firstRow }))).toBe(
      "no_row",
    );
    expect(await errorCode(save(open, world.viewer))).toBe(
      "dashboard_filter_gone",
    );
  });

  it("follows an option renamed, unless it would take other rows", async () => {
    const both = [filter("Stage", on("stage"), on("stage", refunds))];
    const choose = async (...values: string[]) =>
      (await board(both)).save({ stage: { values } });
    const open = await choose("Open");
    const won = await choose("Won");
    await options(["Begun", "Won", "Lost"], [["Open", "Begun"]]);
    expect(await mailed(open)).toEqual([
      ["Stage: Begun, Open", "Orders: 1", "Refunds: 1"],
    ]);
    await options(["Begun", "Won", "Lost"], [["Open", "Begun"]], refunds);
    expect(await mailed(open)).toEqual([
      ["Stage: Begun", "Orders: 1", "Refunds: 1"],
    ]);
    // Won is what was begun, in one table of the two.
    await options(
      ["Won", "Begun", "Lost"],
      [
        ["Begun", "Won"],
        ["Won", "Begun"],
      ],
    );
    expect(await mailed(open)).toEqual([]);
    expect(await mailed(won)).toEqual([]);
  });

  it("follows its options while its filter is without their field", async () => {
    const alone = filter("Stage", on("stage"));
    const both = filter("Stage", on("stage"), on("stage", refunds));
    const one = await board([alone]);
    const two = await board([both]);
    const open = { stage: { values: ["Open"] } };
    const ids = [await one.save(open), await two.save(open)];
    await one.filterBy([]);
    await two.filterBy([filter("Stage", on("stage", refunds))]);
    // Open is what was won: put back, the filter would count those.
    await options(
      ["Begun", "Open", "Lost"],
      [
        ["Open", "Begun"],
        ["Won", "Open"],
      ],
    );
    await one.filterBy([alone]);
    await two.filterBy([both]);
    expect(await mailed(ids[0] ?? "")).toEqual([
      ["Stage: Begun", "Orders: 1", "Refunds: 3 · Not filtered by: Stage"],
    ]);
    expect(await mailed(ids[1] ?? "")).toEqual([]);
  });

  it("stops where an option is merged into another in one table alone", async () => {
    const both = filter("Stage", on("stage"), on("stage", refunds));
    const { save } = await board([both]);
    const id = await save({ stage: { values: ["Won"] } });
    await options(["Open", "Lost"], [["Won", "Open"]]);
    expect(await mailed(id)).toEqual([]);
  });

  it("counts no more rows by a change of who could not send them", async () => {
    for (const tableId of [orders, refunds]) {
      await call().catalog.addColumn({
        tableId,
        name: "is_open",
        label: "Is open",
        fieldType: "formula",
        formulaSource: 'IF({stage} = "Open", "yes", "no")',
      } as never);
    }
    const filters = [
      filter("Stage", on("stage")),
      filter("Formula", on("is_open")),
    ];
    const { save, filterBy } = await board(filters);
    const merged = await save({ stage: { values: ["Open"] } });
    const worked = await save({ formula: { text: "yes" } });
    expect((await mailed(worked))[0]).toContain("Orders: 1");
    await hold("rows.read", "schema.manage");
    const define = (
      formulaSource: string,
      who = world.viewer,
      tableId = orders,
    ) =>
      errorCode(
        who.call().catalog.updateColumn({
          tableId,
          name: "is_open",
          formulaSource,
        }),
      );
    expect(await define('"yes"')).toBe("field_in_shared_filter");
    // Nor while the filter is off, which may be put back.
    await filterBy([]);
    expect(await define('"yes"')).toBe("field_in_shared_filter");
    // Nor the one of a field that the filter was given since.
    const also = filter("Formula", on("is_open"), on("is_open", refunds));
    await filterBy([filters[0] ?? also, also]);
    expect(await define('"yes"', world.viewer, refunds)).toBe(
      "field_in_shared_filter",
    );
    await filterBy(filters);
    expect(await define('IF({stage} = "Won", "yes", "no")', world.owner)).toBe(
      "ok",
    );
    expect((await mailed(worked))[0]).toContain("Orders: 2");
    // The formula reads the options too: only the filter by them is left.
    await call().automations.delete({ automationId: worked });
    await filterBy(filters.slice(0, 1));
    await options(["Open", "Lost"], [["Won", "Open"]], orders, world.viewer);
    expect(await mailed(merged)).toEqual([]);
  });
});
