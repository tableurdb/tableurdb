/**
 * The ways a change reaches what somebody else shares without saying anything
 * of the field shown: what a form comes to ask, the state its rows are in, what
 * an automation writes, what comes back from the trash, what a lookup is turned
 * to, the day a feed tells.
 */
import type {
  AutomationAction,
  CircuitDefinition,
  FilterGroup,
  Permission,
} from "@tableurdb/core";
import { definitionOf } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { assertStatesHold } from "../data/rule-reads.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";
import {
  HELD,
  KEEPER,
  PUBLISHER,
  SECRET,
  sharedBase,
} from "./let-out.test-helpers.js";

describe("what somebody else shares, reached by another way", () => {
  const base = sharedBase("let_out_doors");
  const { owner, viewer, audit, hold, holdOn, only, text, table, row } = base;
  const { formula, change, view, linked, pair, columnId, back, feedOf } = base;

  it("has a form ask no field more because its table requires it", async () => {
    const deals = await table("Deals", text("pay"), text("note"));
    await row(deals, { title: "D", pay: SECRET });
    const viewId = await view(deals, "form", {
      form: { fields: [{ column: "title" }, { column: "note" }] },
    });
    const { token } = await owner().catalog.createShare({ viewId });
    const asked = async () =>
      JSON.stringify((await owner().share.open({ token })).columns);
    // A list the form does not ask is theirs to make of a text.
    expect(await change(deals, "pay", { fieldType: "single_select" })).toBe(
      "ok",
    );
    expect(await change(deals, "pay", { required: true })).toBe(HELD);
    expect(await asked()).not.toContain(SECRET);
    // One it asks already tells nothing more, required.
    expect(await change(deals, "note", { required: true })).toBe("ok");
    await hold(...PUBLISHER);
    expect(await change(deals, "pay", { required: true })).toBe("ok");
    expect(await asked()).toContain(SECRET);
    // Nor by the default it had, taken off.
    await change(
      deals,
      "pay",
      { config: { options: [SECRET], defaultValue: SECRET } },
      owner,
    );
    expect(await asked()).not.toContain(SECRET);
    await hold(...KEEPER);
    expect(await change(deals, "pay", { config: { options: [SECRET] } })).toBe(
      HELD,
    );
  });

  it("gives no row another state that a link shows", async () => {
    const deals = await table("Deals", {
      name: "state",
      label: "State",
      fieldType: "row_state",
    });
    const spare = await table("Spare");
    await formula(deals, "told", 'IF({state} = "submitted", {title}, "")');
    await row(deals, { title: SECRET });
    const drawn = async (
      tableId: string,
      edit: (circuit: CircuitDefinition) => void,
      remap?: Record<string, string>,
    ) => {
      const circuit = structuredClone(
        definitionOf(await owner().catalog.getCircuit({ tableId })),
      );
      edit(circuit);
      return errorCode(
        viewer().catalog.saveCircuit({
          tableId,
          circuit,
          ...(remap ? { remap } : {}),
        }),
      );
    };
    const without = (key: string) => (circuit: CircuitDefinition) => {
      circuit.states = circuit.states.filter((state) => state.key !== key);
      circuit.steps = circuit.steps.filter(
        ({ from, to }) => from !== key && to !== key,
      );
      const [first] = circuit.states;
      if (first && !circuit.states.some(({ initial }) => initial)) {
        first.initial = true;
      }
    };
    const named = (circuit: CircuitDefinition) => {
      for (const state of circuit.states) state.label = `${state.label}!`;
    };
    const told = await linked(deals, { hiddenFields: ["title", "state"] });
    const submitted = { draft: "submitted" };
    expect(await drawn(deals, without("draft"), submitted)).toBe(HELD);
    await owner().catalog.updateColumn({
      tableId: deals,
      name: "told",
      formulaSource: '""',
    });
    await owner().catalog.updateView({
      viewId: told.viewId,
      config: { hiddenFields: ["title", "state", "told"] },
    });
    const locked = await linked(deals, {
      filter: only("state", "locked"),
      hiddenFields: ["told"],
    });
    expect(await drawn(deals, without("draft"), { draft: "locked" })).toBe(
      HELD,
    );
    expect(await locked.given()).not.toContain(SECRET);
    expect(await told.given()).not.toContain(SECRET);
    // A state no row is in goes as they wish, and any in a table nobody shares.
    expect(await drawn(deals, named)).toBe("ok");
    expect(await drawn(deals, without("signed"))).toBe("ok");
    expect(await drawn(spare, without("draft"), { draft: "locked" })).toBe(
      "ok",
    );
    await hold(...PUBLISHER, "views.manage");
    expect(await drawn(deals, without("draft"), { draft: "locked" })).toBe(
      "ok",
    );
    expect(await locked.given()).toContain(SECRET);
  });

  it("gives a client's rows no other first state that a link shows", async () => {
    const deals = await table("Deals", {
      name: "state",
      label: "State",
      fieldType: "row_state",
    });
    await linked(deals, { filter: only("state", "submitted") });
    const { baseId, physicalName } = await base.db
      .selectFrom("dataTables")
      .select(["baseId", "physicalName"])
      .where("id", "=", deals)
      .executeTakeFirstOrThrow();
    const circuit = structuredClone(
      definitionOf(await owner().catalog.getCircuit({ tableId: deals })),
    );
    const draw = async (storage: "native" | "external") =>
      errorCode(
        assertStatesHold(
          base.db,
          {
            userId: base.world.viewerId,
            bindings: await loadBindings(base.db, base.world.viewerId),
          },
          { id: deals, baseId, physicalName, storage },
          circuit,
        ),
      );
    expect(await draw("external")).toBe("ok");
    for (const state of circuit.states) {
      state.initial = state.key === "submitted";
    }
    expect(await draw("external")).toBe(HELD);
    // A row TableurDB keeps holds its own.
    expect(await draw("native")).toBe("ok");
  });

  it("gives no row a state that a rule of theirs reads", async () => {
    const { visits, deals } = await pair();
    await owner().catalog.addColumn({
      tableId: visits,
      name: "state",
      label: "State",
      fieldType: "row_state",
    });
    await owner().catalog.addLookup({
      tableId: deals,
      relation: "visit",
      target: "state",
      name: "stood",
      label: "Stood",
    });
    const redraw = async () => {
      const circuit = structuredClone(
        definitionOf(await owner().catalog.getCircuit({ tableId: visits })),
      );
      circuit.states = circuit.states.filter(({ key }) => key !== "draft");
      circuit.steps = circuit.steps.filter(
        ({ from, to }) => from !== "draft" && to !== "draft",
      );
      const [first] = circuit.states;
      if (first) first.initial = true;
      return errorCode(
        viewer().catalog.saveCircuit({
          tableId: visits,
          circuit,
          remap: { draft: "locked" },
        }),
      );
    };
    await holdOn([visits, KEEPER], [deals, ["rows.read"]]);
    await narrowOn(base.db, base.world.ownerId, {
      tableId: deals,
      userId: base.world.viewerId,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "stood", op: "contains", value: "locked" }],
      },
      columns: [],
    });
    expect(await redraw()).toBe("field_in_rule");
    await holdOn([visits, KEEPER], [deals, ["rows.read"]]);
    expect(await redraw()).toBe("ok");
  });

  it("has a formula say no more by the options it reads", async () => {
    const deals = await table("Deals", text("pay"), {
      name: "stage",
      label: "Stage",
      fieldType: "single_select",
      config: { options: ["Open", "Closed"] },
    });
    await formula(deals, "said", 'IF({stage} = "Closed", {title}, {pay})');
    const link = await linked(deals, { hiddenFields: ["pay", "stage"] });
    await row(deals, { title: "D", pay: SECRET, stage: "Closed" });
    const fewer = { config: { options: ["Open"] } };
    const merged = {
      ...fewer,
      optionRenames: [{ from: "Closed", to: "Open" }],
    };
    const codes = [
      await change(deals, "stage", merged),
      await change(deals, "stage", fewer),
    ];
    expect(await link.given()).not.toContain(SECRET);
    expect(codes[0]).toBe(HELD);
  });

  it("has an automation write nothing they could not", async () => {
    const deals = await table("Deals", text("pay"), text("pub"), text("shown"));
    await formula(deals, "bucket", "{title}");
    await formula(deals, "flag", '"no"');
    const rowId = await row(deals, { title: "D", pay: SECRET });
    const automate = async (
      actions: AutomationAction[],
      filter?: FilterGroup,
    ) =>
      (
        await owner().automations.create({
          tableId: deals,
          name: "Copy",
          enabled: true,
          trigger: filter
            ? { type: "enters_filter", filter }
            : { type: "row_updated" },
          actions,
        })
      ).id;
    const copies = await automate([
      { type: "update_record", values: { pub: "{{bucket}}" } },
    ]);
    const link = await linked(deals, { hiddenFields: ["pay", "bucket"] });
    const define = (name: string, formulaSource: string) =>
      change(deals, name, { formulaSource });
    expect(await define("bucket", "{pay}")).toBe(HELD);
    await owner().automations.runNow({ automationId: copies, rowId });
    expect(await link.given()).not.toContain(SECRET);
    expect(await define("flag", '"yes"')).toBe("ok");
    // Nor chooses the rows it marks, which a link may show.
    await automate(
      [{ type: "update_record", values: { shown: "yes" } }],
      only("flag", "yes"),
    );
    expect(await define("flag", '"no"')).toBe(HELD);
    // Whoever writes there could have written it by hand.
    const writer: Permission[] = [...KEEPER, "rows.write"];
    await hold(...writer);
    expect(await define("flag", '"no"')).toBe("ok");
    expect(await define("bucket", "{pay}")).toBe("ok");
    await owner().catalog.updateColumn({
      tableId: deals,
      name: "bucket",
      formulaSource: "{title}",
    });
    // Whoever may share the table could show it from where it is.
    await owner().catalog.updateColumn({
      tableId: deals,
      name: "bucket",
      formulaSource: "{title}",
    });
    await hold(...PUBLISHER);
    expect(await define("bucket", "{pay}")).toBe("ok");
    await hold(...writer);
    // In a table of which a rule lets them write a part, no more than there.
    const desk = await table("Desk", text("about"));
    await formula(deals, "sent", "{title}");
    await automate([
      { type: "create_record", tableId: desk, values: { about: "{{sent}}" } },
    ]);
    await hold(...writer, "data.export", "automations.manage");
    expect(await define("sent", "{pay}")).toBe("ok");
    await narrowOn(base.db, base.world.ownerId, {
      tableId: desk,
      userId: base.world.viewerId,
      rowFilter: null,
      columns: [
        { column: "title", access: "write" },
        { column: "about", access: "read" },
      ],
    });
    expect(await define("sent", "{title}")).toBe(HELD);
  });

  it("has an automation write nothing from a table they may not share", async () => {
    const { visits, deals } = await pair();
    await owner().catalog.addColumn({ tableId: deals, ...text("pub") });
    await owner().automations.create({
      tableId: deals,
      name: "Copy",
      enabled: false,
      trigger: { type: "row_updated" },
      actions: [{ type: "update_record", values: { pub: "{{seen}}" } }],
    });
    const turn = (target: string) =>
      change(deals, "seen", { config: { relation: "visit", target } });
    await holdOn([deals, PUBLISHER], [visits, KEEPER]);
    expect(await turn("pay")).toBe(HELD);
    await holdOn([deals, PUBLISHER], [visits, PUBLISHER]);
    expect(await turn("pay")).toBe("ok");
  });

  it("empties no field by which an automation chooses what it does", async () => {
    const deals = await table("Deals", text("note"), text("pub"));
    const automate = (trigger: object, actions: AutomationAction[]) =>
      owner().automations.create({
        tableId: deals,
        name: "Mark",
        enabled: false,
        trigger,
        actions,
      } as never);
    const empty: FilterGroup = {
      conjunction: "and",
      conditions: [{ column: "note", op: "is_empty" }],
    };
    const drop = async () => {
      await audit((tx) => tx.deleteFrom("automations").execute());
      return change(deals, "note", { fieldType: "text" }, owner);
    };
    const emptied = () => change(deals, "note", { fieldType: "number" });
    const enters = { type: "enters_filter", filter: empty };
    // It marks rows that a link may show.
    await automate(enters, [{ type: "update_record", values: { pub: "yes" } }]);
    expect(await emptied()).toBe(HELD);
    await hold(...KEEPER, "rows.write");
    expect(await emptied()).toBe("ok");
    expect(await drop()).toBe("ok");
    await hold(...KEEPER);
    // It calls one that sends what its own author may.
    const { id } = await automate({ type: "called" }, [
      {
        type: "send_email",
        to: "ann@example.org",
        subject: "Deals",
        body: "{{title}}",
      },
    ]);
    await automate(enters, [{ type: "call_automation", automationId: id }]);
    expect(await emptied()).toBe(HELD);
    await hold(...PUBLISHER, "automations.manage");
    expect(await emptied()).toBe("ok");
    expect(await drop()).toBe("ok");
    await hold(...KEEPER);
    // It tells people of the base, and nobody else.
    await automate(enters, [
      { type: "notify", users: [base.world.ownerId], message: "A deal" },
    ]);
    expect(await emptied()).toBe("ok");
  });

  it("brings back no value into what sends a row whole", async () => {
    const deals = await table("Deals", text("pay"));
    const id = await columnId(deals, "pay");
    const drop = () =>
      owner().catalog.deleteColumn({ tableId: deals, name: "pay" });
    await drop();
    expect(await back("column", id)).toBe("ok");
    await owner().catalog.createWebhook({
      tableId: deals,
      name: "Out",
      kind: "smtp",
      target: "ann@example.org",
      events: ["update"],
      includeValues: true,
    });
    await drop();
    expect(await back("column", id)).toBe(HELD);
  });

  it("brings back no name with a table that links lead to", async () => {
    const { visits, deals } = await pair();
    const link = await linked(deals, { hiddenFields: ["seen"] });
    expect(await link.given()).toContain("Visit A");
    await owner().catalog.deleteTable({ tableId: visits });
    expect(await back("table", visits)).toBe(HELD);
    expect(await link.given()).not.toContain("Visit A");
    await hold(...PUBLISHER);
    expect(await back("table", visits)).toBe("ok");
    expect(await link.given()).toContain("Visit A");
  });

  it("brings back no name with the other side of a link", async () => {
    const { visits, deals } = await pair(true);
    const link = await linked(visits, { hiddenFields: ["pay"] });
    expect(await link.given()).toContain("Deal 1");
    const id = await columnId(deals, "visit");
    for (const name of ["seen", "visit"]) {
      await owner().catalog.deleteColumn({ tableId: deals, name });
    }
    expect(await back("column", id)).toBe(HELD);
    expect(await link.given()).not.toContain("Deal 1");
    await hold(...PUBLISHER);
    expect(await back("column", id)).toBe("ok");
    expect(await link.given()).toContain("Deal 1");
  });

  it("undoes their own deletion while nothing was shared since", async () => {
    const deals = await table("Deals", text("pay"));
    const id = await columnId(deals, "pay");
    const drop = () =>
      viewer().catalog.deleteColumn({ tableId: deals, name: "pay" });
    await linked(deals);
    await drop();
    expect(await back("column", id)).toBe("ok");
    // What they change themselves is no reason to ask.
    await hold(...KEEPER, "views.manage");
    await drop();
    await viewer().catalog.createView({
      tableId: deals,
      name: "Theirs",
      viewType: "grid",
    });
    expect(await back("column", id)).toBe("ok");
    await hold(...KEEPER);
    await drop();
    await owner().catalog.createBaseShare({ baseId: base.world.baseId });
    expect(await back("column", id)).toBe(HELD);
    const { visits } = await pair();
    await viewer().catalog.deleteTable({ tableId: visits });
    expect(await back("table", visits)).toBe("ok");
    await viewer().catalog.deleteTable({ tableId: visits });
    await view(deals, "grid");
    expect(await back("table", visits)).toBe(HELD);
  });

  it("opens no link again with a view or a dashboard that comes back", async () => {
    const deals = await table("Deals");
    const { viewId } = await linked(deals);
    const { id: dashboardId } = await owner().dashboards.create({
      baseId: base.world.baseId,
      name: "Weekly",
      widgets: [
        {
          kind: "chart",
          title: "Deals",
          config: {
            tableId: deals,
            fn: "count_all",
            groupBy: "title",
            chartType: "bar",
          },
        },
      ],
    } as never);
    const board = await owner().catalog.createDashboardShare({ dashboardId });
    await owner().catalog.deleteView({ viewId });
    await owner().dashboards.delete({ dashboardId });
    const manages: Permission[] = [
      "rows.read",
      "views.manage",
      "dashboards.manage",
    ];
    await hold(...manages);
    expect(await back("view", viewId)).toBe("view_linked");
    expect(await back("dashboard", dashboardId)).toBe("dashboard_linked");
    expect(
      await errorCode(owner().share.openDashboard({ token: board.token })),
    ).toBe("unknown_share");
    await hold(...manages, "data.export", "publish");
    expect(await back("view", viewId)).toBe("ok");
    expect(await back("dashboard", dashboardId)).toBe("ok");
    // Whoever put it there takes it back.
    await hold(...manages);
    await viewer().dashboards.delete({ dashboardId });
    expect(await back("dashboard", dashboardId)).toBe("ok");
    // And one nobody shares comes back for whoever manages the views.
    const quiet = await view(deals, "grid");
    await owner().catalog.deleteView({ viewId: quiet });
    expect(await back("view", quiet)).toBe("ok");
    // One whose rows a dashboard counts, that an automation sends.
    const { id: counting } = await owner().dashboards.create({
      baseId: base.world.baseId,
      name: "Counting",
      widgets: [
        {
          kind: "chart",
          title: "Deals",
          config: {
            tableId: deals,
            viewId: quiet,
            fn: "count_all",
            groupBy: "title",
            chartType: "bar",
          },
        },
      ],
    } as never);
    await audit((tx) => tx.deleteFrom("delegatedAccesses").execute());
    await owner().automations.create({
      tableId: deals,
      name: "Weekly",
      enabled: false,
      trigger: { type: "row_created" },
      actions: [
        { type: "read_dashboard", dashboardId: counting },
        {
          type: "send_email",
          to: "ann@example.org",
          subject: "Deals",
          body: "{{dashboard_text}}",
        },
      ],
    } as never);
    await owner().catalog.deleteView({ viewId: quiet });
    expect(await back("view", quiet)).toBe("dashboard_sent");
    await hold(...manages, "data.export");
    expect(await back("view", quiet)).toBe("ok");
  });

  it("turns no lookup to a field hidden from whoever does", async () => {
    const { visits, deals } = await pair();
    await owner().catalog.addRollup({
      tableId: deals,
      relation: "visit",
      target: "title",
      fn: "count",
      name: "many",
      label: "Many",
    });
    await narrowOn(base.db, base.world.ownerId, {
      tableId: visits,
      userId: base.world.viewerId,
      rowFilter: null,
      columns: [{ column: "pay", access: "hide" }],
    });
    const turn = (name: string, more: object) =>
      change(deals, name, { config: { relation: "visit", ...more } });
    expect(await turn("seen", { target: "pay" })).toBe("unknown_column");
    expect(await turn("many", { target: "pay", fn: "count_unique" })).toBe(
      "unknown_column",
    );
    expect(await turn("seen", { target: "title" })).toBe("ok");
    // Nor in a table they do not read at all.
    await holdOn([deals, KEEPER]);
    expect(await turn("seen", { target: "pay" })).toBe("access_denied");
  });

  it("has a feed keep the day it began with", async () => {
    const plans = await table(
      "Plans",
      text("born"),
      { name: "day", label: "Day", fieldType: "date" },
      { name: "due", label: "Due", fieldType: "date" },
    );
    await row(plans, {
      title: "Ann",
      born: "2026-06-01",
      day: "2026-06-20",
      due: "2026-06-25",
    });
    const viewId = await view(plans, "calendar");
    const feed = await feedOf(viewId);
    expect(await feed.days()).toEqual(["20260620"]);
    await formula(plans, "first", "DATEADD({day}, 1, 'day')", viewer, 0);
    expect(await feed.days()).toEqual(["20260620"]);
    // One of before began with a field its table had by then.
    await audit((tx) =>
      tx.updateTable("delegatedAccesses").set({ dayField: null }).execute(),
    );
    expect(await feed.days()).toEqual(["20260620"]);
    expect(await change(plans, "born", { fieldType: "date" })).toBe("ok");
    expect(await feed.days()).toEqual(["20260620"]);
    // Once it is gone, no other takes its place.
    await owner().catalog.deleteColumn({ tableId: plans, name: "first" });
    await owner().catalog.deleteColumn({ tableId: plans, name: "day" });
    expect(await feed.days()).toBeNull();
    // Its view says another, or its owner asks for a new address.
    await owner().catalog.updateView({
      viewId,
      config: { startColumn: "due" },
    });
    expect(await feed.days()).toEqual(["20260625"]);
    // Named no more, it is the one its calendar is drawn by, and stays it.
    await owner().catalog.updateView({ viewId, config: {} });
    expect(await feed.days()).toEqual(["20260601"]);
    expect(await (await feedOf(viewId)).days()).toEqual(["20260601"]);
    expect(await change(plans, "born", { fieldType: "text" })).toBe("ok");
    expect(await feed.days()).toBeNull();
  });

  it("leaves theirs what their own form offers", async () => {
    const { visits, deals } = await pair();
    await formula(visits, "flag", '"yes"');
    await owner().catalog.updateColumn({
      tableId: deals,
      name: "visit",
      config: { selectFrom: { filter: only("flag", "yes") } },
    });
    const form = async (who: typeof owner) => {
      const { id } = await who().catalog.createView({
        tableId: deals,
        name: who === owner ? "Asked by the owner" : "Asked by them",
        viewType: "form",
      });
      await who().catalog.updateView({
        viewId: id,
        config: {
          form: { fields: [{ column: "title" }, { column: "visit" }] },
        },
      });
      await who().catalog.createShare({ viewId: id });
    };
    await hold(...PUBLISHER, "views.manage");
    await form(viewer);
    await hold(...KEEPER);
    const define = () => change(visits, "flag", { formulaSource: "{title}" });
    expect(await define()).toBe("ok");
    await form(owner);
    expect(await define()).toBe("ok");
    expect(await change(visits, "flag", { formulaSource: '"yes"' })).toBe(HELD);
  });

  it("takes no followed field off a date somebody else's link tells", async () => {
    const deals = await table("Deals", text("note"), {
      name: "noted",
      label: "Noted",
      fieldType: "last_modified_time",
      config: { watch: ["note"] },
    });
    await linked(deals);
    const settings = { config: { date: { format: "iso" } } };
    expect(await change(deals, "noted", settings)).toBe(HELD);
    expect(
      await change(deals, "noted", {
        config: { ...settings.config, watch: ["note"] },
      }),
    ).toBe("ok");
  });

  it("lets a text take a type that keeps it as it is", async () => {
    const deals = await table("Deals", text("note"));
    await formula(deals, "said", "{note}");
    await linked(deals);
    expect(await change(deals, "note", { fieldType: "long_text" })).toBe("ok");
    expect(await change(deals, "note", { fieldType: "number" })).toBe(HELD);
  });
});
