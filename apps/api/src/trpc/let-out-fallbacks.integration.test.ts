/**
 * What somebody else shares, once what it named is gone, is read otherwise, or
 * comes back by another way than the screen's: nothing takes its place, and the
 * same is asked.
 */
import {
  type CircuitDefinition,
  definitionOf,
  type FilterGroup,
  type Permission,
} from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { withAudit } from "../data/audit-context.js";
import { assertStatesHold } from "../data/rule-reads.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { purgeColumn } from "../data/schema-ops.js";
import { errorCode } from "./caller.test-helpers.js";
import {
  HELD,
  KEEPER,
  PUBLISHER,
  SECRET,
  sharedBase,
} from "./let-out.test-helpers.js";

describe("what somebody else shares, left without what it named", () => {
  const base = sharedBase("let_out_fallbacks");
  const { owner, viewer, audit, hold, holdOn, only, text, date, table } = base;
  const { row, formula, change, view, linked, pair, columnId, feedOf } = base;
  const deleted = (tableId: string, name: string, who = viewer) =>
    errorCode(who().catalog.deleteColumn({ tableId, name }));
  /** A form of these fields, the owner's link to it, and what it asks. */
  const form = async (tableId: string, ...fields: string[]) => {
    const viewId = await view(tableId, "form", {
      form: { fields: fields.map((column) => ({ column })) },
    });
    const { token } = await owner().catalog.createShare({ viewId });
    return {
      viewId,
      asked: async () =>
        JSON.stringify((await owner().share.open({ token })).columns),
    };
  };
  /** Nothing the owner shares, sends or runs is left. */
  const unshared = () =>
    audit(async (tx) => {
      await tx.deleteFrom("delegatedAccesses").execute();
      await tx.deleteFrom("automations").execute();
    });
  /** The owner's link to figures of the rows a view's search finds. */
  const counted = async (tableId: string, search: string) => {
    const viewId = await view(tableId, "grid", { search });
    const { id: dashboardId } = await owner().dashboards.create({
      baseId: base.world.baseId,
      name: "Weekly",
      widgets: [
        {
          kind: "chart",
          title: "Rows",
          config: {
            tableId,
            viewId,
            fn: "count_all",
            groupBy: "title",
            chartType: "bar",
          },
        },
      ],
    } as never);
    await owner().catalog.createDashboardShare({ dashboardId });
  };
  /** What the owner's link to a row tells of it. */
  const rowLink = async (viewId: string, rowId: string) => {
    const { token } = await owner().catalog.createRowShare({ viewId, rowId });
    return async () =>
      JSON.stringify((await owner().share.open({ token })).row);
  };

  describe("a calendar's feed", () => {
    it("names its rows by no other field than the one chosen", async () => {
      const plans = await table("Plans", text("code"), date("day"));
      await row(plans, { title: SECRET, code: "P-1", day: "2026-06-20" });
      const viewId = await view(plans, "calendar", {
        startColumn: "day",
        titleColumn: "code",
      });
      const feed = await feedOf(viewId);
      expect(await feed.names()).toEqual(["P-1"]);
      const code = await columnId(plans, "code");
      expect(await deleted(plans, "code")).toBe("ok");
      expect(await feed.names()).toEqual(["#1"]);
      await purgeColumn(base.db, base.world.ownerId, code);
      expect(await feed.names()).toEqual(["#1"]);
      // Its owner says so where the names of the rows are to be told.
      await owner().catalog.updateView({
        viewId,
        config: { startColumn: "day" },
      });
      expect(await feed.names()).toEqual([SECRET]);
    });

    it("takes no other day than the one its view names", async () => {
      const plans = await table("Plans", date("born"), date("day"));
      await row(plans, { title: "A", born: "2026-06-01", day: "2026-06-20" });
      const viewId = await view(plans, "calendar");
      const feed = await feedOf(viewId);
      expect(await feed.days()).toEqual(["20260601"]);
      await owner().catalog.updateView({
        viewId,
        config: { startColumn: "day" },
      });
      expect(await feed.days()).toEqual(["20260620"]);
      const day = await columnId(plans, "day");
      expect(await deleted(plans, "day")).toBe("ok");
      expect(await feed.days()).toBeNull();
      await purgeColumn(base.db, base.world.ownerId, day);
      expect(await feed.days()).toBeNull();
      // Nor one made before it kept its day.
      await audit((tx) =>
        tx.updateTable("delegatedAccesses").set({ dayField: null }).execute(),
      );
      expect(await feed.days()).toBeNull();
    });

    it("begins again by a new address, with the day its calendar shows", async () => {
      const plans = await table("Plans", date("day"), date("due"));
      await row(plans, { title: "A", day: "2026-06-20", due: "2026-06-25" });
      const viewId = await view(plans, "calendar", { startColumn: "day" });
      const feed = await feedOf(viewId);
      const day = await columnId(plans, "day");
      expect(await deleted(plans, "day")).toBe("ok");
      expect(await feed.days()).toBeNull();
      const again = await feedOf(viewId);
      expect(await again.days()).toEqual(["20260625"]);
      await purgeColumn(base.db, base.world.ownerId, day);
      expect(await again.days()).toEqual(["20260625"]);
      // It is theirs to say what that one shows.
      expect(await change(plans, "due", { fieldType: "text" })).toBe("ok");
      expect(await again.days()).toBeNull();
    });

    it("is led elsewhere by nobody who could not have it", async () => {
      const plans = await table("Plans", text("code"), date("day"));
      await row(plans, { title: SECRET, code: "P-1", day: "2026-06-20" });
      const settings = { startColumn: "day", titleColumn: "code" };
      const viewId = await view(plans, "calendar", settings);
      await owner().catalog.updateView({ viewId, locked: true });
      const feed = await feedOf(viewId);
      const turned = (more: object) =>
        errorCode(
          viewer().catalog.updateView({
            viewId,
            config: { ...settings, ...more },
          }),
        );
      expect(await turned({ titleColumn: "title" })).toBe("view_fed");
      expect(await turned({ filter: only("code", "P-2") })).toBe("view_fed");
      expect(await feed.names()).toEqual(["P-1"]);
      // How the calendar is drawn is not the feed's.
      expect(await turned({ calendarScale: "week" })).toBe("ok");
      await hold(...KEEPER, "data.export");
      expect(await turned({ titleColumn: "title" })).toBe("ok");
      expect(await feed.names()).toEqual([SECRET]);
      // One that is over tells nothing, and their own is theirs.
      await viewer().catalog.renewCalendarFeed({ viewId });
      await hold(...KEEPER);
      expect(await turned({ titleColumn: "code" })).toBe("view_fed");
      await owner().catalog.revokeCalendarFeed({ viewId });
      expect(await turned({ titleColumn: "code" })).toBe("ok");
    });

    it("goes on by nobody else once its view was deleted", async () => {
      const plans = await table("Plans", date("day"));
      await row(plans, { title: SECRET, day: "2026-06-20" });
      const viewId = await view(plans, "calendar", { startColumn: "day" });
      await owner().catalog.updateView({ viewId, locked: true });
      const feed = await feedOf(viewId);
      await owner().catalog.deleteView({ viewId });
      expect(await feed.names()).toBeNull();
      const back = () =>
        errorCode(viewer().catalog.restore({ kind: "view", id: viewId }));
      expect(await back()).toBe("view_fed");
      await hold(...KEEPER, "data.export");
      expect(await back()).toBe("ok");
      expect(await feed.names()).toEqual([SECRET]);
    });
  });

  describe("a form", () => {
    it("asks nothing once the only field it named is gone", async () => {
      const deals = await table("Deals", text("note"), text("pay"));
      const rowId = await row(deals, { title: "D", note: "n", pay: SECRET });
      const { viewId } = await form(deals, "note");
      const told = await rowLink(viewId, rowId);
      expect(await told()).not.toContain(SECRET);
      const note = await columnId(deals, "note");
      expect(await deleted(deals, "note")).toBe("ok");
      await purgeColumn(base.db, base.world.ownerId, note);
      expect(await told()).not.toContain(SECRET);
      // Its author is shown it so, and changes its title as they see it.
      const { views } = await owner().catalog.views({ tableId: deals });
      const shown = views.find(({ id }) => id === viewId)?.config.form;
      await owner().catalog.updateView({
        viewId,
        patch: { form: { ...shown, title: "Your answer" } },
      });
      expect(await told()).not.toContain(SECRET);
    });

    it("asks nothing, and lets the fields be, where sections are left", async () => {
      const deals = await table("Deals", text("note"), text("pay"));
      await row(deals, { title: "D", pay: SECRET });
      const viewId = await view(deals, "form", {
        form: { fields: [{ section: "s1", title: "One" }, { column: "note" }] },
      });
      const { token } = await owner().catalog.createShare({ viewId });
      const note = await columnId(deals, "note");
      expect(await deleted(deals, "note")).toBe("ok");
      await purgeColumn(base.db, base.world.ownerId, note);
      expect((await owner().share.open({ token })).columns).toEqual([]);
      expect(await change(deals, "pay", { fieldType: "single_select" })).toBe(
        "ok",
      );
    });

    it("alone is told of the rows a rule refuses, once it is open", async () => {
      const deals = await table("Deals", text("pay"));
      await linked(deals, { hiddenFields: ["pay"] });
      const viewId = await view(deals, "form");
      await owner()
        .dashboards.create({
          baseId: base.world.baseId,
          name: "Answers",
          widgets: [
            {
              kind: "chart",
              title: "Answers",
              config: {
                tableId: deals,
                viewId,
                fn: "count_all",
                groupBy: "title",
                chartType: "bar",
              },
            },
          ],
        } as never)
        .then(({ id: dashboardId }) =>
          owner().catalog.createDashboardShare({ dashboardId }),
        );
      await formula(deals, "rule", '{pay} != "z"');
      expect(await change(deals, "rule", { config: { check: true } })).toBe(
        "ok",
      );
    });

    it("refuses no answer by a rule of who could not share what it reads", async () => {
      const deals = await table("Deals", text("note"), text("pay"));
      const rowId = await row(deals, { title: "D", note: "n", pay: SECRET });
      const { viewId } = await form(deals, "note");
      const { token } = await owner().catalog.createRowShare({ viewId, rowId });
      let times = 0;
      const answer = () =>
        errorCode(
          owner().share.submit({
            token,
            values: { note: `n${String((times += 1))}` },
          }),
        );
      const guess = 'OR({note} = "", FIND("secret", {pay}) = 0)';
      const added = (name: string, check: boolean) =>
        errorCode(
          viewer().catalog.addColumn({
            tableId: deals,
            name,
            label: name,
            fieldType: "formula",
            formulaSource: guess,
            config: { check },
          }),
        );
      expect(await added("made", true)).toBe(HELD);
      expect(await added("rule", false)).toBe("ok");
      const ruled = { config: { check: true } };
      expect(await change(deals, "rule", ruled)).toBe(HELD);
      await formula(deals, "kept", '{note} != "z"');
      expect(await change(deals, "kept", ruled, owner)).toBe("ok");
      expect(await change(deals, "kept", { formulaSource: guess })).toBe(HELD);
      // Its window saved, it is the rule it was.
      expect(await change(deals, "kept", ruled)).toBe("ok");
      // Nor by a formula that it reads.
      await formula(deals, "part", "1 = 1");
      await formula(deals, "whole", "{part}");
      expect(await change(deals, "whole", ruled, owner)).toBe("ok");
      expect(await change(deals, "part", { formulaSource: guess })).toBe(HELD);
      expect(await answer()).toBe("ok");
      // Taken off, it refuses nobody.
      const off = { config: { check: false }, formulaSource: guess };
      expect(await change(deals, "kept", off)).toBe("ok");
      await hold(...PUBLISHER);
      expect(await added("made", true)).toBe("ok");
      expect(await answer()).toBe("row_check_failed");
    });

    it("refuses no answer by what another table's fields say", async () => {
      const { visits, deals } = await pair();
      await owner().catalog.addLookup({
        tableId: deals,
        relation: "visit",
        target: "pay",
        name: "paid",
        label: "Paid",
      });
      await form(deals, "title");
      await holdOn([deals, PUBLISHER], [visits, ["rows.read"]]);
      const added = (name: string, formulaSource: string) =>
        errorCode(
          viewer().catalog.addColumn({
            tableId: deals,
            name,
            label: name,
            fieldType: "formula",
            formulaSource,
            config: { check: true },
          }),
        );
      expect(await added("guess", 'FIND("secret", {paid}) = 0')).toBe(HELD);
      expect(await added("plain", '{title} != "z"')).toBe("ok");
    });

    it("asks no field its table comes to require again by the change trail", async () => {
      const deals = await table("Deals", {
        name: "pay",
        label: "pay",
        fieldType: "single_select",
        required: true,
        config: { options: [SECRET, "Open"] },
      });
      const { asked } = await form(deals, "title");
      await change(deals, "pay", { required: false }, owner);
      expect(await asked()).not.toContain(SECRET);
      const id = await columnId(deals, "pay");
      const undo = async () => {
        const { events } = await viewer().catalog.earlier({
          kind: "column",
          id,
        });
        const event = events.find((item) =>
          item.changes.some(({ field }) => field === "required"),
        );
        return errorCode(
          viewer().catalog.revert({
            kind: "column",
            id,
            eventId: event?.id ?? "",
            field: "required",
            seen: { required: false },
          }),
        );
      };
      expect(await undo()).toBe(HELD);
      await hold(...PUBLISHER);
      expect(await undo()).toBe("ok");
      // Nor by its default, which goes with the option it named.
      await change(
        deals,
        "pay",
        { config: { options: [SECRET, "Open"], defaultValue: "Open" } },
        owner,
      );
      await hold(...KEEPER);
      const alone = { config: { options: [SECRET], defaultValue: "Open" } };
      expect(await change(deals, "pay", alone)).toBe(HELD);
      expect(await asked()).not.toContain(SECRET);
    });

    it("tells of a row no field that its state comes to let be written", async () => {
      const deals = await table("Deals", text("note"), text("pay"));
      const circuitNow = async (): Promise<CircuitDefinition> =>
        structuredClone(
          definitionOf(await owner().catalog.getCircuit({ tableId: deals })),
        );
      const drawn = async (writableFields: string[] | null, who = viewer) => {
        const circuit = await circuitNow();
        for (const state of circuit.states) {
          if (state.initial) state.writableFields = writableFields;
        }
        return errorCode(
          who().catalog.saveCircuit({ tableId: deals, circuit }),
        );
      };
      /** Takes a state off, its rows given another that lets all be written. */
      const without = async (key: string, to: string) => {
        const { states, steps, ...circuit } = await circuitNow();
        return errorCode(
          viewer().catalog.saveCircuit({
            tableId: deals,
            circuit: {
              ...circuit,
              states: states.flatMap((state) =>
                state.key === key
                  ? []
                  : state.key === to
                    ? {
                        ...state,
                        initial: true,
                        writable: true,
                        writableFields: null,
                      }
                    : state,
              ),
              steps: steps.filter(
                (step) => ![step.from, step.to].includes(key),
              ),
            },
            remap: { [key]: to },
          }),
        );
      };
      expect(await drawn(["title", "note"], owner)).toBe("ok");
      const rowId = await row(deals, { title: "D", note: "n", pay: SECRET });
      const { viewId } = await form(deals, "note", "pay");
      // A form that adds rows alone tells none.
      expect(await drawn(null)).toBe("ok");
      expect(await drawn(["title", "note"])).toBe("ok");
      const told = await rowLink(viewId, rowId);
      expect(await told()).not.toContain(SECRET);
      expect(await drawn(null)).toBe(HELD);
      expect(await told()).not.toContain(SECRET);
      // One it lets be written less is theirs to say.
      expect(await drawn(["note"])).toBe("ok");
      // Nor by the state its rows go to where theirs is taken off.
      expect(await without("draft", "submitted")).toBe(HELD);
      await hold(...PUBLISHER);
      expect(await drawn(null)).toBe("ok");
      expect(await told()).toContain(SECRET);
      // Whoever answered may correct it, or an automation has it completed.
      await hold(...KEEPER);
      await unshared();
      const asks = { fields: [{ column: "note" }, { column: "pay" }] };
      await owner().catalog.createShare({ viewId });
      expect(await drawn(["note"])).toBe("ok");
      await owner().catalog.updateView({
        viewId,
        config: { form: { ...asks, correctDays: 3 } },
      });
      expect(await drawn(null)).toBe(HELD);
      await owner().catalog.updateView({ viewId, config: { form: asks } });
      expect(await drawn(null)).toBe("ok");
      expect(await drawn(["note"])).toBe("ok");
      await unshared();
      await owner().automations.create({
        tableId: deals,
        name: "Ask",
        enabled: false,
        trigger: { type: "row_created" },
        actions: [{ type: "make_link", viewId }],
      });
      expect(await drawn(null)).toBe(HELD);
    });

    it("tells of a client's row no field that another first state lets be written", async () => {
      const deals = await table("Deals", text("note"), text("pay"));
      const drawn = async () =>
        structuredClone(
          definitionOf(await owner().catalog.getCircuit({ tableId: deals })),
        );
      const now = await drawn();
      for (const state of now.states) {
        if (state.initial) state.writableFields = ["title", "note"];
        if (state.key === "submitted") {
          state.writable = true;
          state.writableFields = null;
        }
      }
      await owner().catalog.saveCircuit({ tableId: deals, circuit: now });
      const rowId = await row(deals, { title: "D", note: "n", pay: SECRET });
      await rowLink((await form(deals, "note", "pay")).viewId, rowId);
      const { baseId, physicalName } = await base.db
        .selectFrom("dataTables")
        .select(["baseId", "physicalName"])
        .where("id", "=", deals)
        .executeTakeFirstOrThrow();
      const begun = async (storage: "native" | "external", key: string) => {
        const circuit = await drawn();
        for (const state of circuit.states) state.initial = state.key === key;
        return errorCode(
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
      };
      expect(await begun("external", "submitted")).toBe(HELD);
      expect(await begun("external", "draft")).toBe("ok");
      // A row TableurDB keeps holds its own state.
      expect(await begun("native", "submitted")).toBe("ok");
    });

    it("confirms no value a visitor guesses", async () => {
      const deals = await table("Deals", text("pay"), text("note"));
      await row(deals, { title: "D", pay: SECRET });
      await form(deals, "title", "pay");
      expect(await change(deals, "pay", { unique: true })).toBe(HELD);
      expect(await change(deals, "note", { unique: true })).toBe("ok");
      await hold(...PUBLISHER);
      expect(await change(deals, "pay", { unique: true })).toBe("ok");
    });
  });

  it("chooses no other row by the zone a day is read in", async () => {
    const calls = await table("Calls", {
      name: "at",
      label: "at",
      fieldType: "datetime",
      config: { date: { timeZone: "UTC" } },
    });
    await row(calls, { title: SECRET, at: "2026-06-01T23:30:00.000Z" });
    const since: FilterGroup = {
      conjunction: "and",
      conditions: [
        {
          column: "at",
          op: "is_on_or_after",
          value: { mode: "exact", date: "2026-06-02" },
        },
      ],
    };
    const link = await linked(calls, { filter: since });
    const zoned = (more: object) =>
      change(calls, "at", { config: { date: { timeZone: "UTC", ...more } } });
    expect(await zoned({ timeZone: "Europe/Paris" })).toBe(HELD);
    expect(await link.given()).toBe("[]");
    // How it is written chooses nothing.
    expect(await zoned({ format: "iso", hour12: true })).toBe("ok");
    await hold(...PUBLISHER, "views.manage");
    expect(await zoned({ timeZone: "Europe/Paris" })).toBe("ok");
    expect(await link.given()).toContain(SECRET);
  });

  it("counts no figure by another zone, nor by another type", async () => {
    const calls = await table("Calls", {
      name: "at",
      label: "at",
      fieldType: "datetime",
      config: { date: { timeZone: "UTC" } },
    });
    await row(calls, { title: "A", at: "2026-06-30T23:31:00.000Z" });
    const { id: dashboardId } = await owner().dashboards.create({
      baseId: base.world.baseId,
      name: "Weekly",
      widgets: [
        {
          kind: "chart",
          title: "Calls",
          config: {
            tableId: calls,
            fn: "count_all",
            groupBy: "at",
            period: "month",
            chartType: "bar",
          },
        },
      ],
    } as never);
    const { token } = await owner().catalog.createDashboardShare({
      dashboardId,
    });
    const { widgets } = await owner().share.openDashboard({ token });
    const figure = async () =>
      JSON.stringify(
        await owner().share.dashboardWidget({
          token,
          widgetId: widgets[0]?.id ?? "",
          choices: {},
        }),
      );
    const zoned = () =>
      change(calls, "at", { config: { date: { timeZone: "Europe/Paris" } } });
    const written = () => change(calls, "at", { fieldType: "text" });
    expect(await zoned()).toBe(HELD);
    expect(await written()).toBe(HELD);
    expect(await figure()).toContain("2026-06-01");
    await hold(...PUBLISHER);
    expect(await zoned()).toBe("ok");
    expect(await figure()).toContain("2026-07-01");
    // As a text, each row is counted by its own hour.
    expect(await written()).toBe("ok");
    expect(await figure()).toContain(":31:00");
  });

  it("finds no other row by the name an option takes", async () => {
    const deals = await table("Deals", {
      name: "stage",
      label: "stage",
      fieldType: "single_select",
      config: { options: ["North", "South"] },
    });
    await row(deals, { title: SECRET, stage: "South" });
    const renamed = () =>
      change(deals, "stage", {
        config: { options: ["North", "North 2"] },
        optionRenames: [{ from: "South", to: "North 2" }],
      });
    await counted(deals, "North");
    expect(await renamed()).toBe(HELD);
    await unshared();
    expect(await renamed()).toBe("ok");
  });

  it("finds no other row by what a linked one comes to say", async () => {
    const { visits, deals } = await base.pair();
    await formula(visits, "flag", '"no"');
    await owner().catalog.addLookup({
      tableId: deals,
      relation: "visit",
      target: "flag",
      name: "mark",
      label: "Mark",
    });
    const flagged = () =>
      change(visits, "flag", {
        formulaSource: 'IF(FIND("secret", {pay}) > 0, "yes", "no")',
      });
    await counted(deals, "yes");
    expect(await flagged()).toBe(HELD);
    await unshared();
    expect(await flagged()).toBe("ok");
  });

  it("answers no question on a value kept from whoever asks it", async () => {
    const { visits, deals } = await base.pair();
    await owner().catalog.addLookup({
      tableId: deals,
      relation: "visit",
      target: "pay",
      name: "cost",
      label: "Cost",
    });
    await formula(deals, "flag", '"no"');
    const link = await linked(deals, {
      filter: only("flag", "yes"),
      hiddenFields: ["seen", "cost", "flag"],
    });
    const all: Permission[] = [
      ...PUBLISHER,
      "views.manage",
      "automations.manage",
    ];
    await holdOn([deals, all], [visits, all]);
    await narrowOn(base.db, base.world.ownerId, {
      tableId: visits,
      userId: base.world.viewerId,
      rowFilter: null,
      columns: [{ column: "title", access: "read" }],
    });
    const guess = 'IF(FIND("secret", {cost}) > 0, "yes", "no")';
    expect(await change(deals, "flag", { formulaSource: guess })).toBe(HELD);
    expect(await link.given()).toBe("[]");
    // On what they read there, it tells them nothing.
    expect(
      await change(deals, "flag", { formulaSource: 'IF({seen} = "", "no")' }),
    ).toBe("ok");
    // Nor by the rows a search finds, or an automation takes up.
    await unshared();
    await counted(deals, "yes");
    expect(await change(deals, "flag", { formulaSource: guess })).toBe(HELD);
    await unshared();
    await owner().automations.create({
      tableId: deals,
      name: "Tell",
      enabled: false,
      trigger: { type: "row_created" },
      actions: [
        {
          type: "for_each",
          tableId: deals,
          limit: 5,
          filter: only("flag", "yes"),
          actions: [
            {
              type: "send_email",
              to: "ann@example.org",
              subject: "Deals",
              body: "One more",
            },
          ],
        },
      ],
    });
    expect(await change(deals, "flag", { formulaSource: guess })).toBe(HELD);
    await hold(...all);
    expect(await change(deals, "flag", { formulaSource: guess })).toBe("ok");
  });

  it("undoes their own deletion though a webhook has stopped by itself", async () => {
    const deals = await table("Deals", text("pay"));
    const { id } = await owner().catalog.createWebhook({
      tableId: deals,
      name: "Out",
      kind: "smtp",
      target: "ann@example.org",
      events: ["update"],
      includeValues: true,
    });
    const pay = await columnId(deals, "pay");
    const stopped = (source: string) =>
      withAudit(base.db, { userId: base.world.ownerId, source }, (tx) =>
        tx
          .updateTable("webhooks")
          .set({ active: false, disabledReason: "failing" })
          .where("id", "=", id)
          .execute(),
      );
    const back = () =>
      errorCode(viewer().catalog.restore({ kind: "column", id: pay }));
    expect(await deleted(deals, "pay")).toBe("ok");
    await stopped("worker");
    expect(await back()).toBe("ok");
    expect(await deleted(deals, "pay")).toBe("ok");
    await stopped("web");
    expect(await back()).toBe(HELD);
  });
});
