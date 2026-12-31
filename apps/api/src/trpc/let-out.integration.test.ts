/**
 * What somebody else lets out of a base, by a link, a calendar feed, the
 * figures of a dashboard or an automation's messages, is worked out as they
 * chose it: a field shown there is worked out otherwise by whoever could let
 * out all it would then hold, and by nobody else.
 */
import type {
  AutomationAction,
  FilterGroup,
  Permission,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { createMadeRole } from "../data/made-roles.js";
import { bindRole } from "../data/members.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { enrollTotp, errorCode } from "./caller.test-helpers.js";

/** Whoever may change the fields, and take nothing out. */
const KEEPER: Permission[] = ["rows.read", "schema.manage"];
/** The same, who may take out all they read. */
const PUBLISHER: Permission[] = [
  ...KEEPER,
  "data.export",
  "publish",
  "views.manage",
  "dashboards.manage",
  "automations.manage",
];
const north = {
  conjunction: "and" as const,
  conditions: [{ column: "region", op: "is" as const, value: "North" }],
};

describe("a field worked out, let out by somebody else", () => {
  let world: BaseWorld;
  let db: Database;
  let tableId = "";
  let visitsId = "";
  /** On the deals: a link to the visits, and a lookup of their titles. */
  const visit = "visit";
  const seen = "seen";
  let made = 0;

  const owner = () => world.owner.call();
  const viewer = () => world.viewer.call();

  const define = async (name: string, formulaSource: string, on = tableId) =>
    errorCode(
      viewer().catalog.updateColumn({ tableId: on, name, formulaSource }),
    );
  /** Said anew by them, then put back by its owner. */
  const redefined = async (name: string, on = tableId) => {
    const said = await define(name, 'UPPER({title}) & "!"', on);
    await owner().catalog.updateColumn({
      tableId: on,
      name,
      formulaSource: name === "upon" ? "{bucket}" : "{region}",
    });
    return said;
  };
  /** Holds these on the base, and on one table to its rows of the North. */
  const hold = async (
    permissions: readonly Permission[],
    ruled: string | null = null,
    kept: readonly string[] = [],
    rowFilter: FilterGroup = north,
  ) => {
    const role = await createMadeRole(db, world.ownerId, {
      name: `Role ${String((made += 1))}`,
      permissions,
    });
    await withAudit(
      db,
      { userId: world.ownerId, source: "web" },
      async (tx) => {
        await tx
          .deleteFrom("attributions")
          .where("userId", "=", world.viewerId)
          .execute();
        await bindRole(tx, world.viewerId, role, world.baseId);
      },
    );
    if (ruled === null) return;
    const columns = await db
      .selectFrom("dataColumns")
      .select("name")
      .where("tableId", "=", ruled)
      .where("deletedAt", "is", null)
      .execute();
    await narrowOn(db, world.ownerId, {
      tableId: ruled,
      userId: world.viewerId,
      rowFilter,
      columns: columns.map(({ name }) => ({
        column: name,
        access: kept.includes(name) ? "hide" : "read",
      })),
    });
  };
  const filterOn = (column: string) => ({
    column,
    op: "contains" as const,
    value: "North",
  });
  const widget = (config: object, kind = "chart") => ({
    kind,
    title: "Deals",
    config: { tableId, fn: "count_all", ...config },
  });
  const bars = (groupBy: string) => widget({ groupBy, chartType: "bar" });
  const board = async (...widgets: object[]) =>
    (
      await owner().dashboards.create({
        baseId: world.baseId,
        name: "Weekly",
        widgets: widgets as never,
      })
    ).id;
  const automate = (actions: AutomationAction[], who = world.owner) =>
    who.call().automations.create({
      tableId,
      name: "Tell",
      enabled: false,
      trigger: { type: "row_created" },
      actions,
    });
  const mail = (body: string): AutomationAction => ({
    type: "send_email",
    to: "ann@example.org",
    subject: "Deals",
    body,
  });
  const view = async (
    viewType: "grid" | "calendar",
    config: object,
    on = tableId,
  ) => {
    const { id } = await owner().catalog.createView({
      tableId: on,
      name: "Public",
      viewType,
    });
    await owner().catalog.updateView({ viewId: id, config });
    return id;
  };
  const formula = (name: string, formulaSource: string, on = tableId) =>
    owner().catalog.addColumn({
      tableId: on,
      name,
      label: name,
      fieldType: "formula",
      formulaSource,
    });

  beforeAll(async () => {
    world = await baseWorld("let_out", "Sales");
    ({ db } = world);
    await enrollTotp(world.viewer);
    const table = async (name: string) =>
      (
        await owner().catalog.createTable({
          baseId: world.baseId,
          name,
          columns: [
            { name: "title", label: "Title", fieldType: "text" },
            { name: "region", label: "Region", fieldType: "text" },
            { name: "day", label: "Day", fieldType: "date" },
          ],
        })
      ).id;
    tableId = await table("Deals");
    visitsId = await table("Visits");
    for (const on of [tableId, visitsId]) {
      await formula("bucket", "{region}", on);
      await formula("spare", "{region}", on);
      await formula("upon", "{bucket}", on);
    }
    await owner().catalog.addRelation({
      tableId,
      name: visit,
      label: "Visit",
      kind: "many_to_many",
      targetTableId: visitsId,
      twoWay: false,
    });
    await owner().catalog.addLookup({
      tableId,
      relation: visit,
      target: "title",
      name: seen,
      label: "Seen",
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  // Each says what leaves: nothing does before it.
  beforeEach(async () => {
    await withAudit(
      db,
      { userId: world.ownerId, source: "web" },
      async (tx) => {
        await tx.deleteFrom("delegatedAccesses").execute();
        await tx.deleteFrom("automations").execute();
        await tx.deleteFrom("dashboards").execute();
        await tx.deleteFrom("webhooks").execute();
        await tx.deleteFrom("views").where("name", "=", "Public").execute();
      },
    );
    await hold(KEEPER);
  });

  it("is theirs to say while nobody lets it out", async () => {
    await board(bars("bucket"));
    await view("grid", {});
    expect(await redefined("bucket")).toBe("ok");
  });

  it("is kept where a dashboard's link shows it", async () => {
    const dashboardId = await board(
      bars("bucket"),
      widget({ column: "title", fn: "count_unique" }, "metric"),
    );
    await owner().catalog.createDashboardShare({ dashboardId });
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
    expect(await redefined("spare")).toBe("ok");
    // One who reads it all may let it out as well as its owner.
    await hold(PUBLISHER);
    expect(await redefined("bucket")).toBe("ok");
    await hold(PUBLISHER, visitsId);
    expect(await redefined("bucket")).toBe("ok");
    await hold(PUBLISHER.filter((one) => one !== "data.export"));
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
    await hold(PUBLISHER.filter((one) => one !== "publish"));
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
  });

  it("is kept with all that is worked out from it", async () => {
    const dashboardId = await board(bars("upon"));
    await owner().catalog.createDashboardShare({ dashboardId });
    expect(await redefined("upon")).toBe("field_in_shared_filter");
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
    expect(await redefined("spare")).toBe("ok");
    // The same name in another table is another field.
    expect(await redefined("upon", visitsId)).toBe("ok");
  });

  it("is kept while what shows it is in the trash, which comes back", async () => {
    const dashboardId = await board(bars("upon"));
    await owner().catalog.createDashboardShare({ dashboardId });
    const { id } = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", "upon")
      .executeTakeFirstOrThrow();
    await viewer().catalog.deleteColumn({ tableId, name: "upon" });
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
    expect(await redefined("spare")).toBe("ok");
    await viewer().catalog.restore({ kind: "column", id });
    expect(await redefined("bucket")).toBe("field_in_shared_filter");

    const viewId = await view("grid", {});
    await owner().catalog.createShare({ viewId });
    await owner().catalog.deleteView({ viewId });
    expect(await redefined("spare")).toBe("field_in_shared_filter");
  });

  it("is kept where a dashboard is filtered by it", async () => {
    const dashboardId = await board(bars("title"));
    await owner().dashboards.update({
      dashboardId,
      filters: [
        {
          id: "regn1",
          label: "Where",
          fields: [{ tableId, column: "bucket" }],
        },
      ],
    });
    expect(await redefined("bucket")).toBe("ok");
    await owner().catalog.createDashboardShare({ dashboardId });
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
  });

  it("is kept where a word is looked for in the rows a figure counts", async () => {
    const viewId = await view("grid", { search: "North" });
    const dashboardId = await board(
      widget({ column: "title", viewId }, "metric"),
    );
    expect(await redefined("spare")).toBe("ok");
    await owner().catalog.createDashboardShare({ dashboardId });
    expect(await redefined("spare")).toBe("field_in_shared_filter");
    await owner().catalog.updateView({ viewId, config: {} });
    expect(await redefined("spare")).toBe("ok");
  });

  it("is let go once the link is over", async () => {
    const dashboardId = await board(bars("bucket"));
    const { id } = await owner().catalog.createDashboardShare({ dashboardId });
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
    await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx
        .updateTable("delegatedAccesses")
        .set({ endsAt: new Date(Date.now() - 1000) })
        .where("id", "=", id)
        .execute(),
    );
    expect(await redefined("bucket")).toBe("ok");
  });

  it("is kept where somebody else's automation sends the dashboard", async () => {
    const dashboardId = await board(bars("bucket"));
    const actions = [
      { type: "read_dashboard" as const, dashboardId },
      mail("{{dashboard_text}}"),
    ];
    // Their own sends what they are shown themselves.
    await hold(PUBLISHER);
    await automate(actions, world.viewer);
    await hold(KEEPER);
    expect(await redefined("bucket")).toBe("ok");
    await automate(actions);
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
    expect(await redefined("spare")).toBe("ok");
    await hold(PUBLISHER);
    expect(await redefined("bucket")).toBe("ok");
  });

  it("is kept where somebody else's automation writes it in a message", async () => {
    // Their own says what they may take out themselves, or stops.
    await hold(PUBLISHER);
    await automate([mail("A deal of {{bucket}}")], world.viewer);
    await hold(KEEPER);
    expect(await redefined("bucket")).toBe("ok");
    await automate([mail("A deal of {{bucket}}")]);
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
    expect(await redefined("spare")).toBe("ok");
    await hold(PUBLISHER);
    expect(await redefined("bucket")).toBe("ok");
  });

  it("is kept where somebody else's automation tells it in the base", async () => {
    await automate([
      {
        type: "notify",
        users: [world.ownerId],
        message: "A deal of {{bucket}}",
      },
    ]);
    // It takes nothing out: reading it all is enough.
    expect(await redefined("bucket")).toBe("ok");
    await hold(KEEPER, visitsId);
    expect(await redefined("bucket")).toBe("ok");
    expect(await define("bucket", `{${seen}}`)).toBe("field_in_shared_filter");
    expect(await define("spare", `{${seen}}`)).toBe("ok");
    expect(await redefined("spare")).toBe("ok");
  });

  it("is kept where a view's link shows it, and not where it is hidden", async () => {
    const viewId = await view("grid", { hiddenFields: ["spare"] });
    await owner().catalog.createShare({ viewId });
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
    expect(await redefined("spare")).toBe("ok");
    await hold(PUBLISHER);
    expect(await redefined("bucket")).toBe("ok");
    // A field the link does not know yet is not on it.
    await formula("later", "{region}");
    await hold(KEEPER);
    expect(await redefined("later")).toBe("ok");
  });

  it("is kept where a calendar's feed names its events by it", async () => {
    const viewId = await view("calendar", {
      startColumn: "day",
      titleColumn: "bucket",
    });
    await owner().catalog.renewCalendarFeed({ viewId });
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
    expect(await redefined("spare")).toBe("ok");
  });

  it("is not led to a table they do not read whole", async () => {
    const dashboardId = await board(bars("bucket"));
    await owner().catalog.createDashboardShare({ dashboardId });
    await hold(PUBLISHER);
    expect(await define("bucket", `{${seen}}`)).toBe("ok");
    expect(await define("bucket", "{region}")).toBe("ok");
    // Every deal is theirs to read, and some visits alone.
    await hold(PUBLISHER, visitsId);
    expect(await define("bucket", `{${seen}}`)).toBe("field_in_shared_filter");
    expect(await define("bucket", "{title}")).toBe("ok");
    expect(await define("bucket", "{region}")).toBe("ok");
  });

  it("is kept where somebody else's webhook sends the values of the row", async () => {
    const hook = (tableOf: string, includeValues: boolean) =>
      owner().catalog.createWebhook({
        tableId: tableOf,
        name: "Out",
        kind: "smtp",
        target: "ann@example.org",
        events: ["update"],
        includeValues,
      });
    /** The visits' titles, which the deals look up. */
    const looked = () => redefined("bucket", visitsId);
    const brought = () =>
      errorCode(
        viewer().catalog.addLookup({
          tableId,
          relation: visit,
          target: "region",
          name: `brought_${String((made += 1))}`,
        }),
      );
    await owner().catalog.updateColumn({
      tableId,
      name: seen,
      config: { relation: visit, target: "bucket" },
    });
    await hook(tableId, false);
    await hook(visitsId, true);
    expect([await looked(), await brought()]).toEqual(["ok", "ok"]);
    await hook(tableId, true);
    // It sends all its row holds, however a field of it is worked out: what
    // comes from other rows is one more.
    expect(await redefined("spare")).toBe("ok");
    const kept = ["field_in_shared_filter", "field_in_shared_filter"];
    expect([await looked(), await brought()]).toEqual(kept);
    await hold(PUBLISHER);
    expect([await looked(), await brought()]).toEqual(kept);
    await hold([...PUBLISHER, "webhooks.manage"]);
    expect([await looked(), await brought()]).toEqual(["ok", "ok"]);
    // Some visits are kept from them.
    await hold([...PUBLISHER, "webhooks.manage"], visitsId);
    expect(await brought()).toBe("field_in_shared_filter");
    await owner().catalog.updateColumn({
      tableId,
      name: seen,
      config: { relation: visit, target: "title" },
    });
  });

  it("is kept where somebody else's automation is given the whole row", async () => {
    const { id } = await automate([mail("A deal")]);
    // Written there: saved, its address would be looked for on the network.
    const does = (action: AutomationAction) =>
      withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
        tx
          .updateTable("automations")
          .set({ actions: JSON.stringify([action]) })
          .where("id", "=", id)
          .execute(),
      );
    const call: AutomationAction = {
      type: "call_webhook",
      url: "https://hooks.example.org/deals",
    };
    const whole: AutomationAction[] = [
      { type: "run_script", code: "return Object.values(input.values);" },
      call,
      { ...call, method: "PUT" },
      { type: "for_each", tableId, limit: 10, actions: [call] },
    ];
    const looked = () => redefined("bucket", visitsId);
    await owner().catalog.updateColumn({
      tableId,
      name: seen,
      config: { relation: visit, target: "bucket" },
    });
    for (const action of whole) {
      await does(action);
      expect(await redefined("spare")).toBe("ok");
      expect(await looked()).toBe("field_in_shared_filter");
    }
    // One that says what it sends names its fields, and some send nothing.
    for (const action of [
      { ...call, body: '{"deal":"{{title}}"}' },
      { ...call, method: "DELETE" as const },
    ]) {
      await does(action);
      expect(await looked()).toBe("ok");
    }
    await owner().catalog.updateColumn({
      tableId,
      name: seen,
      config: { relation: visit, target: "title" },
    });
  });

  it("is kept where a link's rows come in its order", async () => {
    const viewId = await view("grid", {
      hiddenFields: ["bucket", "spare", "upon"],
      sort: [{ column: "bucket", direction: "asc" }],
    });
    await owner().catalog.createShare({ viewId });
    expect(await redefined("spare")).toBe("ok");
    expect(await redefined("bucket")).toBe("field_in_shared_filter");
  });

  it("is kept where a calendar's feed tells it as its day", async () => {
    const viewId = await view("calendar", { titleColumn: "title" });
    await owner().catalog.renewCalendarFeed({ viewId });
    expect(await redefined("spare")).toBe("ok");
    // One of before, which has not been read since, may take any.
    const keep = (dayField: string | null) =>
      withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
        tx
          .updateTable("delegatedAccesses")
          .set({ dayField })
          .where("viewId", "=", viewId)
          .execute(),
      );
    await keep(null);
    expect(await redefined("spare")).toBe("field_in_shared_filter");
    const spare = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", "spare")
      .executeTakeFirstOrThrow();
    await keep(spare.id);
    expect(await redefined("spare")).toBe("field_in_shared_filter");
    await owner().catalog.updateView({
      viewId,
      config: {
        titleColumn: "title",
        startColumn: "day",
        cardFields: ["spare"],
      },
    });
    // The fields of its cards are not told by its feed.
    expect(await redefined("spare")).toBe("ok");
    // Those its person has it say are, as its place or in its description.
    const say = (change: { place?: string | null; says?: string[] }) =>
      owner().catalog.changeCalendarFeed({ viewId, ...change });
    await say({ place: "spare" });
    expect(await redefined("spare")).toBe("field_in_shared_filter");
    await say({ place: null, says: ["spare"] });
    expect(await redefined("spare")).toBe("field_in_shared_filter");
    await say({ says: [] });
    expect(await redefined("spare")).toBe("ok");
  });

  it("is let go to whoever could let the same out by the same way", async () => {
    const grid = await view("grid", {});
    await owner().catalog.createShare({ viewId: grid });
    await hold([...KEEPER, "data.export"]);
    expect(await redefined("spare")).toBe("field_in_shared_filter");
    await hold([...KEEPER, "data.export", "publish"]);
    expect(await redefined("spare")).toBe("ok");
    await owner().catalog.deleteView({ viewId: grid });
    await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx.deleteFrom("delegatedAccesses").execute(),
    );
    const days = await view("calendar", {
      startColumn: "day",
      titleColumn: "spare",
    });
    await owner().catalog.renewCalendarFeed({ viewId: days });
    expect(await redefined("spare")).toBe("ok");
    // A feed asks an export alone.
    await hold([...KEEPER, "data.export"]);
    expect(await redefined("spare")).toBe("ok");
    // A filter chooses the rows: whoever sets the view's may.
    await owner().catalog.updateView({
      viewId: days,
      config: {
        startColumn: "day",
        titleColumn: "title",
        filter: { conjunction: "and", conditions: [filterOn("spare")] },
      },
    });
    expect(await redefined("spare")).toBe("field_in_shared_filter");
    await owner().catalog.deleteView({ viewId: days });
    await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx.deleteFrom("delegatedAccesses").execute(),
    );
    await automate([mail("{{spare}}")]);
    expect(await redefined("spare")).toBe("field_in_shared_filter");
    await hold([...KEEPER, "data.export", "automations.manage"]);
    expect(await redefined("spare")).toBe("ok");
  });

  it("is theirs where the link is their own", async () => {
    await hold([...KEEPER, "data.export", "publish", "views.manage"]);
    await viewer().catalog.createShare({ viewId: await view("grid", {}) });
    await hold(KEEPER);
    expect(await redefined("spare")).toBe("ok");
  });

  it("chooses no other row for somebody else's automation", async () => {
    const converted = () =>
      errorCode(
        viewer().catalog.updateColumn({
          tableId,
          name: "region",
          fieldType: "number",
        }),
      );
    await automate([
      {
        type: "for_each",
        tableId,
        limit: 5,
        filter: { conjunction: "and", conditions: [filterOn("region")] },
        actions: [mail("A deal")],
      } as AutomationAction,
    ]);
    expect(await converted()).toBe("field_in_shared_filter");
    await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx.deleteFrom("automations").execute(),
    );
    expect(await converted()).toBe("ok");
    await owner().catalog.updateColumn({
      tableId,
      name: "region",
      fieldType: "text",
    });
  });

  it("is judged by what it draws on, where a table they do not read looks it up", async () => {
    await owner().catalog.createShare({ viewId: await view("grid", {}) });
    const { name: back } = await owner().catalog.addRelation({
      tableId: visitsId,
      name: "deal",
      label: "Deal",
      kind: "many_to_many",
      targetTableId: tableId,
      twoWay: false,
    });
    const lookup = async (name: string, more: object = {}) =>
      owner().catalog.addLookup({
        tableId: visitsId,
        relation: back,
        target: "spare",
        name,
        label: name,
        ...more,
      });
    await lookup("dealing");
    const there = await view("grid", {}, visitsId);
    await owner().catalog.createShare({ viewId: there });
    await hold(PUBLISHER, visitsId);
    expect(await redefined("spare")).toBe("ok");
    // Mixed there with what is kept from them, it would tell it.
    await formula("mixed", 'IF({dealing} = "", {title}, "")', visitsId);
    const again = await view("grid", {}, visitsId);
    await owner().catalog.createShare({ viewId: again });
    expect(await redefined("spare")).toBe("field_in_shared_filter");
    await owner().catalog.deleteColumn({ tableId: visitsId, name: "mixed" });
    for (const viewId of [there, again]) {
      await owner().catalog.updateView({
        viewId,
        config: { hiddenFields: ["mixed"] },
      });
    }
    expect(await redefined("spare")).toBe("ok");
    // And a filter would choose rows that are.
    await owner().catalog.updateView({
      viewId: there,
      config: {
        hiddenFields: ["mixed"],
        filter: { conjunction: "and", conditions: [filterOn("dealing")] },
      },
    });
    expect(await redefined("spare")).toBe("field_in_shared_filter");
  });

  it("is theirs to name, to show otherwise, and to say as it is", async () => {
    await owner().catalog.createShare({ viewId: await view("grid", {}) });
    // A base's own link opens no view: the filter of one counts for nothing.
    await owner().catalog.createBaseShare({ baseId: world.baseId });
    const change = (name: string, more: object) =>
      errorCode(viewer().catalog.updateColumn({ tableId, name, ...more }));
    // As a field's window sends them: every setting, changed or not.
    expect(
      await change(seen, { label: "Seen by", description: null, config: {} }),
    ).toBe("ok");
    expect(await change("bucket", { formulaSource: "{region}" })).toBe("ok");
    expect(await change("bucket", { config: { appearance: "qr" } })).toBe("ok");
    expect(await change("bucket", { formulaSource: "{title}" })).toBe(
      "field_in_shared_filter",
    );
  });

  it("is kept through a condition taken off, or a field emptied by its new type", async () => {
    const add = (name: string, filter: FilterGroup) =>
      owner().catalog.addLookup({
        tableId,
        relation: visit,
        target: "region",
        name,
        label: name,
        filter,
      });
    await add("chosen", north);
    await add("empties", {
      conjunction: "and",
      conditions: [{ column: "title", op: "is_empty" }],
    });
    await owner().catalog.createShare({ viewId: await view("grid", {}) });
    const change = (on: string, name: string, more: object) =>
      errorCode(viewer().catalog.updateColumn({ tableId: on, name, ...more }));
    expect(await change(tableId, "chosen", { config: {} })).toBe(
      "field_in_shared_filter",
    );
    // Said again without its settings, it keeps its condition.
    expect(await change(tableId, "chosen", { fieldType: "lookup" })).toBe("ok");
    const number = { fieldType: "number" };
    expect(await change(visitsId, "title", number)).toBe(
      "field_in_shared_filter",
    );
    for (const name of ["chosen", "empties"]) {
      await owner().catalog.deleteColumn({ tableId, name });
    }
  });

  it("keeps the values of a text out of the options of a list somebody else shows", async () => {
    const { id: form } = await owner().catalog.createView({
      tableId,
      name: "Public",
      viewType: "form",
    });
    const asks = (...columns: string[]) =>
      owner().catalog.updateView({
        viewId: form,
        config: { form: { fields: columns.map((column) => ({ column })) } },
      });
    await asks("region");
    const { id } = await owner().catalog.createShare({ viewId: form });
    const lists = () =>
      errorCode(
        viewer().catalog.updateColumn({
          tableId,
          name: "region",
          fieldType: "single_select",
        }),
      );
    const text = () =>
      owner().catalog.updateColumn({
        tableId,
        name: "region",
        fieldType: "text",
      });
    expect(await lists()).toBe("field_in_shared_filter");
    // One that names no field asks them all.
    await asks();
    expect(await lists()).toBe("field_in_shared_filter");
    await asks("title");
    expect(await lists()).toBe("ok");
    await text();
    // What the table requires is asked too, named or not.
    const requires = (required: boolean) =>
      owner().catalog.updateColumn({ tableId, name: "region", required });
    await requires(true);
    expect(await lists()).toBe("field_in_shared_filter");
    await requires(false);
    await asks("region");
    await owner().catalog.revokeShare({ shareId: id });
    expect(await lists()).toBe("ok");
    await text();
    // So do the links an automation makes, though none opens yet.
    await automate([{ type: "make_link", viewId: form }]);
    expect(await lists()).toBe("field_in_shared_filter");
  });

  it("is theirs under a form, which asks for none worked out", async () => {
    const { id: form } = await owner().catalog.createView({
      tableId,
      name: "Public",
      viewType: "form",
    });
    await owner().catalog.createShare({ viewId: form });
    expect(await redefined("spare")).toBe("ok");
  });

  it("is not brought back from the trash by whoever could not let it out", async () => {
    const { id } = await owner().catalog.addColumn({
      tableId,
      name: "cost",
      label: "Cost",
      fieldType: "text",
    });
    const viewId = await view("grid", {});
    await owner().catalog.createShare({ viewId });
    const drop = (who: typeof owner) =>
      who().catalog.deleteColumn({ tableId, name: "cost" });
    const back = (who: typeof owner) =>
      errorCode(who().catalog.restore({ kind: "column", id }));
    // What they put there themselves comes back as it was.
    await drop(viewer);
    expect(await back(viewer)).toBe("ok");
    await drop(owner);
    expect(await back(viewer)).toBe("field_in_shared_filter");
    await hold(PUBLISHER);
    expect(await back(viewer)).toBe("ok");
    await drop(owner);
    await owner().catalog.updateView({
      viewId,
      config: { hiddenFields: ["cost"] },
    });
    await hold(KEEPER);
    expect(await back(viewer)).toBe("ok");
    await owner().catalog.deleteColumn({ tableId, name: "cost" });
  });

  it("comes back with its table by the same rule, on a base's link too", async () => {
    const { id } = await owner().catalog.createTable({
      baseId: world.baseId,
      name: "Notes",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const drop = () => owner().catalog.deleteTable({ tableId: id });
    const back = () =>
      errorCode(viewer().catalog.restore({ kind: "table", id }));
    await drop();
    expect(await back()).toBe("ok");
    await owner().catalog.createBaseShare({ baseId: world.baseId });
    await drop();
    expect(await back()).toBe("field_in_shared_filter");
    await hold(PUBLISHER);
    expect(await back()).toBe("ok");
  });

  describe("the field that names a table's rows", () => {
    let guest = "";
    let viewId = "";

    const name = (column: string) =>
      errorCode(
        viewer().catalog.setPrimaryColumn({ tableId: visitsId, name: column }),
      );
    /** Named so by them, then by their title again. */
    const renamed = async (column: string) => {
      const said = await name(column);
      await owner().catalog.setPrimaryColumn({
        tableId: visitsId,
        name: "title",
      });
      return said;
    };
    const share = () => owner().catalog.createShare({ viewId });
    /** The other side of the link to the guests. */
    const inverse = async () =>
      (
        await db
          .selectFrom("relations as r")
          .innerJoin("dataColumns as c", "c.id", "r.inverseColumnId")
          .select("c.name")
          .where("r.toTableId", "=", visitsId)
          .where("c.tableId", "=", visitsId)
          .executeTakeFirstOrThrow()
      ).name;

    beforeAll(async () => {
      for (const on of [visitsId, tableId]) {
        await owner().catalog.addColumn({
          tableId: on,
          name: "pay",
          label: "Pay",
          fieldType: "text",
        });
      }
      guest = (
        await owner().catalog.addRelation({
          tableId,
          name: "guest",
          label: "Guest",
          kind: "many_to_many",
          targetTableId: visitsId,
          twoWay: true,
        })
      ).name;
      const { id: ann } = await owner().rows.insert({
        tableId: visitsId,
        values: { title: "Ann", region: "South", pay: "4321" },
      });
      const { id: deal } = await owner().rows.insert({
        tableId,
        values: { title: "Deal", region: "North" },
      });
      await owner().rows.setLinks({
        tableId,
        rowId: deal,
        column: guest,
        targetIds: [ann],
      });
    });

    beforeEach(async () => {
      viewId = await view("grid", {});
    });

    it("is not one worked out from what is kept from whoever chooses it", async () => {
      await owner().catalog.addLookup({
        tableId: visitsId,
        relation: await inverse(),
        target: "pay",
        name: "dealt",
        label: "Dealt",
      });
      await formula("owed", '{dealt} & ""', visitsId);
      await hold(KEEPER, tableId, ["pay"]);
      expect(await renamed("owed")).toBe("primary_field_held");
      expect(await renamed("region")).toBe("ok");
      expect(await renamed("nothing")).toBe("unknown_column");
      await hold(KEEPER);
      expect(await renamed("owed")).toBe("ok");
    });

    it("is kept where a link shows the names of its rows", async () => {
      const { token } = await share();
      const names = async () => {
        const read = await viewer().share.rows({ token, limit: 10 });
        return read.rows.flatMap(
          (row) => (row[guest] as Array<{ label: string }>)[0]?.label ?? [],
        );
      };
      expect(await names()).toEqual(["Ann"]);
      expect(await name("region")).toBe("primary_field_held");
      expect(await names()).toEqual(["Ann"]);
      // Already so, it changes nothing.
      expect(await name("title")).toBe("ok");
      await hold(PUBLISHER);
      expect(await name("region")).toBe("ok");
      expect(await names()).toEqual(["South"]);
      await owner().catalog.setPrimaryColumn({
        tableId: visitsId,
        name: "title",
      });
      // Without the links, what is brought through one stays the same field.
      await owner().catalog.updateView({
        viewId,
        config: { hiddenFields: [guest, visit] },
      });
      await hold(KEEPER);
      expect(await renamed("region")).toBe("ok");
      // A formula says the names.
      await formula("said", `{${guest}} & ""`);
      await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
        tx.deleteFrom("delegatedAccesses").execute(),
      );
      await share();
      expect(await renamed("region")).toBe("primary_field_held");
    });

    it("is not left to one a link would show", async () => {
      const drop = () =>
        errorCode(
          viewer().catalog.deleteColumn({ tableId: visitsId, name: "title" }),
        );
      const convert = () =>
        errorCode(
          viewer().catalog.updateColumn({
            tableId: visitsId,
            name: "title",
            fieldType: "boolean",
          }),
        );
      // The first of the others takes its place.
      await share();
      expect(await drop()).toBe("primary_field_held");
      expect(await convert()).toBe("primary_field_held");
      // Another field goes as it did.
      expect(
        await errorCode(
          viewer().catalog.deleteColumn({ tableId: visitsId, name: "pay" }),
        ),
      ).toBe("ok");
    });

    it("is kept where a dashboard, a feed, a form or an automation says it", async () => {
      const dashboardId = await board(bars(guest));
      expect(await renamed("region")).toBe("ok");
      const { id } = await owner().catalog.createDashboardShare({
        dashboardId,
      });
      expect(await renamed("region")).toBe("primary_field_held");
      const over = () =>
        withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
          tx.deleteFrom("delegatedAccesses").execute(),
        );
      expect(id).not.toBe("");
      await over();
      expect(await renamed("region")).toBe("ok");

      const days = await view("calendar", { startColumn: "day" }, visitsId);
      await owner().catalog.renewCalendarFeed({ viewId: days });
      expect(await renamed("region")).toBe("primary_field_held");
      await over();

      const { id: form } = await owner().catalog.createView({
        tableId,
        name: "Public",
        viewType: "form",
      });
      await owner().catalog.createShare({ viewId: form });
      // One that names nothing asks for no link.
      expect(await renamed("region")).toBe("ok");
      await owner().catalog.updateView({
        viewId: form,
        config: { form: { fields: [{ column: "title" }, { column: guest }] } },
      });
      expect(await renamed("region")).toBe("primary_field_held");
      await over();
      expect(await renamed("region")).toBe("ok");

      await automate([mail(`Seen by {{${guest}}}`)]);
      expect(await renamed("region")).toBe("primary_field_held");
      await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
        tx.deleteFrom("automations").execute(),
      );
      await automate([{ type: "make_link", viewId: form }]);
      expect(await renamed("region")).toBe("primary_field_held");
    });

    it("is kept while the table that links to its rows is in the trash", async () => {
      await share();
      await owner().catalog.deleteTable({ tableId });
      expect(await renamed("region")).toBe("primary_field_held");
      await owner().catalog.restore({ kind: "table", id: tableId });
    });

    it("is kept from the other side of a link too", async () => {
      const other = await view("grid", {}, visitsId);
      await owner().catalog.createShare({ viewId: other });
      const region = () =>
        errorCode(
          viewer().catalog.setPrimaryColumn({ tableId, name: "region" }),
        );
      expect(await region()).toBe("primary_field_held");
      await owner().catalog.updateView({
        viewId: other,
        config: { hiddenFields: [await inverse(), "deal", "dealt", "owed"] },
      });
      expect(await region()).toBe("ok");
      await owner().catalog.setPrimaryColumn({ tableId, name: "title" });
    });

    it("is worked out as its owner said, where it is a formula", async () => {
      await formula("long", '{title} & ""', visitsId);
      await owner().catalog.setPrimaryColumn({
        tableId: visitsId,
        name: "long",
      });
      const said = (field: string) =>
        define("long", `{${field}} & ""`, visitsId);
      expect([await said("region"), await said("title")]).toEqual(["ok", "ok"]);
      await owner().catalog.updateView({
        viewId,
        config: { hiddenFields: [guest, visit, "said"] },
      });
      const { id } = await share();
      expect([await said("region"), await said("title")]).toEqual(["ok", "ok"]);
      await owner().catalog.updateView({ viewId, config: {} });
      expect(await said("region")).toBe("field_in_shared_filter");
      await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
        tx.deleteFrom("delegatedAccesses").where("id", "=", id).execute(),
      );
      expect([await said("region"), await said("title")]).toEqual(["ok", "ok"]);
      const days = await view("calendar", { startColumn: "day" }, visitsId);
      await owner().catalog.renewCalendarFeed({ viewId: days });
      expect(await said("region")).toBe("field_in_shared_filter");
      // One who reads all of it may name them as well as its owner.
      await hold(PUBLISHER);
      expect([await said("region"), await said("title")]).toEqual(["ok", "ok"]);
      await owner().catalog.setPrimaryColumn({
        tableId: visitsId,
        name: "title",
      });
    });

    it("is not what a rule of theirs reads", async () => {
      await hold(KEEPER, tableId, [], {
        conjunction: "and",
        conditions: [{ column: guest, op: "contains", value: "Ann" }],
      });
      expect(await renamed("region")).toBe("field_in_rule");
      // How it is written changes no name.
      expect(
        await errorCode(
          viewer().catalog.updateColumn({
            tableId: visitsId,
            name: "title",
            config: {},
          }),
        ),
      ).toBe("ok");
    });
  });
});
