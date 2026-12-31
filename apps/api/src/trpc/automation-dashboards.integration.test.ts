/**
 * An automation that reads a dashboard and sends its figures (ADR 0307): as
 * its author is shown them, once a run, and nobody else puts there what they
 * could not have sent.
 */
import type { AutomationAction, AutomationTrigger } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dashboardInWords } from "../automation-dashboards.js";
import { withAudit } from "../data/audit-context.js";
import { createMadeRole } from "../data/made-roles.js";
import { setMemberRole } from "../data/members.js";
import { giveTableByTable } from "../data/rules.test-helpers.js";
import { fakeSmtp, mailText } from "../mail.test-helpers.js";
import { messageStyle } from "../message-values.js";
import { writeSettings } from "../settings.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { enrollTotp, errorCode } from "./caller.test-helpers.js";

const NOWHERE = "7f3f0a52-5a55-4c0e-9d3e-3c1f0a5b9d11";

describe("an automation that reads a dashboard", () => {
  let world: BaseWorld;
  let db: Database;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let tableId = "";
  let otherId = "";
  let firstRow = "";

  const call = () => world.owner.call();
  const board = async (
    name: string,
    widgets: ReadonlyArray<{ kind: string; title: string; config: object }>,
  ) =>
    (
      await call().dashboards.create({
        baseId: world.baseId,
        name,
        widgets: widgets as never,
      })
    ).id;
  const metric = (title: string, more: object = {}) => ({
    kind: "metric",
    title,
    config: { tableId, column: "amount", fn: "sum", ...more },
  });
  const told: AutomationAction = {
    type: "send_email",
    to: "ann@example.org",
    subject: "Figures",
    body: "Hello.\n\n{{dashboard_text}}",
  };
  const notify = {
    type: "notify" as const,
    get users() {
      return [world.ownerId];
    },
    message: "{{table}}",
  };
  const read = (dashboardId: string, more: object = {}): AutomationAction => ({
    type: "read_dashboard",
    dashboardId,
    ...more,
  });
  const saved = (
    actions: AutomationAction[],
    who = world.owner,
    trigger: AutomationTrigger = { type: "row_created" },
  ) =>
    who.call().automations.create({
      tableId,
      name: "Tell the figures",
      enabled: false,
      trigger,
      actions,
    });
  /** Runs it for the first row: how it ended, and the mails it sent. */
  const run = async (id: string, who = world.owner) => {
    const before = smtp.received.length;
    const ended = await who
      .call()
      .automations.runNow({ automationId: id, rowId: firstRow });
    const mails = smtp.received.slice(before).map((mail) => {
      const text = mailText(mail).replaceAll("\r\n", "\n");
      return text
        .slice(text.indexOf("\n\n"))
        .replaceAll(/[\u00a0\u2009\u202f]/g, " ")
        .trim();
    });
    const { runs } = await call().automations.runs({ automationId: id });
    return { ended, mails, steps: runs[0]?.steps ?? [] };
  };
  let made = 0;
  const hold = async (permissions: readonly string[]) => {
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

  beforeAll(async () => {
    smtp = await fakeSmtp();
    world = await baseWorld("automation_dashboards", "Sales", {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: smtp.port,
      SMTP_FROM: "grid@example.org",
    });
    ({ db } = world);
    await enrollTotp(world.viewer);
    const table = async (name: string) =>
      (
        await call().catalog.createTable({
          baseId: world.baseId,
          name,
          columns: [
            { name: "client", label: "Client", fieldType: "text" },
            {
              name: "stage",
              label: "Stage",
              fieldType: "single_select",
              config: { options: ["Open", "Won"] },
            },
            {
              name: "amount",
              label: "Amount",
              fieldType: "number",
              config: { number: { style: "currency", currency: "EUR" } },
            },
            { name: "keeper", label: "Keeper", fieldType: "user" },
            { name: "sold", label: "Sold", fieldType: "datetime" },
          ],
        } as never)
      ).id;
    tableId = await table("Orders");
    otherId = await table("Refunds");
    const add = async (values: object, into = tableId) =>
      (await call().rows.insert({ tableId: into, values } as never)).id;
    firstRow = await add({
      client: "Acme",
      stage: "Open",
      amount: "1200",
      keeper: [world.viewerId],
      sold: "2026-05-04T22:30:00Z",
    });
    await add({ client: "Beta", stage: "Won", amount: "300.5" });
    await add({ client: "Gamma" });
    await add({ client: "Acme", amount: "40" }, otherId);
    await add({ client: "Beta", amount: "2" }, otherId);
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await world.close();
  });

  it("mails its figures, in the order they are read, and where it is", async () => {
    const { views } = await call().catalog.views({ tableId });
    const dashboardId = await board("Week", [
      metric("Turnover"),
      { kind: "text", title: "To know", config: { text: "Closed on Monday." } },
      {
        kind: "chart",
        title: "By stage",
        config: {
          tableId,
          groupBy: "stage",
          fn: "count_all",
          chartType: "bar",
        },
      },
      {
        kind: "pivot",
        title: "By client",
        config: { tableId, rowsBy: "client", fn: "sum", column: "amount" },
      },
      {
        kind: "view_embed",
        title: "Every order",
        config: { tableId, viewId: views[0]?.id },
      },
      metric("Last keeper", {
        column: "keeper",
        fn: "last",
        orderBy: "amount",
      }),
      metric("Last sold", { column: "sold", fn: "last", orderBy: "amount" }),
    ]);
    const { id } = await saved([read(dashboardId), told]);
    const { ended, mails, steps } = await run(id);
    expect(ended).toEqual({ status: "success" });
    expect(steps.map(({ type, ok }) => [type, ok])).toEqual([
      ["1.read_dashboard", true],
      ["2.send_email", true],
    ]);
    // The log says it was read, and gives none of its figures.
    expect(JSON.stringify(steps)).not.toContain("1,500");
    expect(mails).toHaveLength(1);
    expect(mails[0]).toBe(
      [
        "Hello.",
        `Week: https://grid.example.org/b/${world.baseId}/dashboards/${dashboardId}`,
        "Turnover: €1,500.50",
        "Last keeper: Vera Viewer",
        "Last sold: 04/05/2026, 22:30 UTC",
        "To know",
        "Closed on Monday.",
        "By stage\n- Open: 1\n- Won: 1\n- No value: 1",
        "Every order: to be seen on the dashboard",
        "By client\n- Acme: €1,200.00\n- Beta: €300.50\n- Gamma: —\n- Total: €1,500.50",
      ].join("\n\n"),
    );
  });

  it("is written in the instance's language", async () => {
    const { id } = await saved([
      read(await board("Semaine", [metric("Ventes")])),
      told,
    ]);
    await writeSettings(db, world.ownerId, { defaultLocale: "fr" });
    try {
      expect((await run(id)).mails[0]).toContain("Ventes : 1 500,50 €");
    } finally {
      await writeSettings(db, world.ownerId, { defaultLocale: "en" });
    }
  });

  it("reads it once a run, whatever rows a loop goes through", async () => {
    const dashboardId = await board("Counted", [
      {
        kind: "metric",
        title: "Notes",
        config: { tableId: otherId, column: "client", fn: "count_all" },
      },
    ]);
    const { id } = await saved([
      {
        type: "for_each",
        tableId: otherId,
        limit: 10,
        filter: {
          conjunction: "and",
          conditions: [{ column: "amount", op: "is_not_empty" }],
        },
        actions: [
          {
            type: "create_record",
            tableId: otherId,
            values: { client: "{{client}} again" },
          },
          read(dashboardId),
          told,
        ],
      } as never,
    ]);
    const { mails } = await run(id);
    expect(mails).toHaveLength(2);
    for (const mail of mails) expect(mail).toContain("Notes: 3");
    // The next run reads it anew.
    expect((await run(id)).mails[0]).toContain("Notes: 5");
  });

  it("tells a trial what it would say, and sends nothing", async () => {
    const dashboardId = await board("Tried", [metric("Turnover")]);
    const before = smtp.received.length;
    const trial = await call().automations.try({
      tableId,
      name: "On screen",
      trigger: { type: "row_created" },
      actions: [read(dashboardId), told],
    });
    expect(trial.steps[0]?.would).toEqual({
      gives: [
        {
          key: "dashboard_text",
          value: expect.stringMatching(/^Tried: https:.*\n\nTurnover: €1,500/),
        },
      ],
    });
    expect(trial.steps[1]?.would?.text).toContain("Turnover: €1,500.50");
    expect(smtp.received).toHaveLength(before);
  });

  it("says which figure could not be read, and fails when none could", async () => {
    const dashboardId = await board("Broken", [
      metric("Turnover"),
      metric("Stock"),
    ]);
    const { id } = await saved([read(dashboardId), told]);
    const breaks = (title: string) =>
      withAudit(db, { userId: world.ownerId, source: "test" }, (tx) =>
        tx
          .updateTable("dashboardWidgets")
          .set({
            config: sql`jsonb_set(config, '{column}', '"gone"')`,
          })
          .where("dashboardId", "=", dashboardId)
          .where("title", "=", title)
          .execute(),
      );
    await breaks("Stock");
    const { ended, mails } = await run(id);
    expect(ended.status).toBe("success");
    expect(mails[0]).toContain(
      "Turnover: €1,500.50\n\nStock: could not be read",
    );
    await breaks("Turnover");
    const failed = await run(id);
    expect(failed.ended.status).toBe("failed");
    expect(failed.mails).toEqual([]);
  });

  it("leaves with the figures it had the time to read", async () => {
    const dashboardId = await board("Long", [metric("Turnover")]);
    const said = await dashboardInWords(
      { db, webOrigin: "https://grid.example.org", log: () => undefined },
      world.ownerId,
      { baseId: world.baseId, dashboardId },
      { style: messageStyle("en", "UTC"), timeZone: "UTC", readingMs: 0 },
    );
    expect(said).toContain("Turnover: could not be read");
  });

  it("is saved with a dashboard of its base, and stops once that is gone", async () => {
    const elsewhere = await call().catalog.createBase({ name: "Elsewhere" });
    const { id: theirs } = await call().dashboards.create({
      baseId: elsewhere.id,
      name: "Theirs",
    });
    for (const dashboardId of [theirs, NOWHERE]) {
      expect(await errorCode(saved([read(dashboardId), told]))).toBe(
        "unknown_dashboard",
      );
    }
    // A text that puts in what nothing read is told, not left with a hole.
    expect(await errorCode(saved([told]))).toBe("unknown_text_key");
    const first = await board("First", [metric("Turnover")]);
    const second = await board("Second", [metric("Turnover")]);
    const { id } = await saved([read(second), told]);
    const { id: passes } = await saved([
      read(first),
      read(second, { goOn: true }),
      told,
    ]);
    await call().dashboards.delete({ dashboardId: second });
    const stopped = await run(id);
    expect(stopped.ended.status).toBe("failed");
    expect(stopped.steps).toHaveLength(1);
    // Passed over, it leaves no text: never the one of the step before.
    const { ended, mails } = await run(passes);
    expect(ended).toEqual({ status: "success", passed: 1 });
    expect(mails[0]).toBe("Hello.");
  });

  it("reads as its author may take rows out, when saved and at each run", async () => {
    const dashboardId = await board("Rights", [
      metric("Turnover"),
      metric("Orders", { fn: "count_all" }),
    ]);
    const actions = [read(dashboardId), told];
    // Told inside the instance alone, its figures are taken out all the same.
    const inside = [read(dashboardId), notify];
    await hold(["rows.read", "rows.write", "automations.manage"]);
    expect(await errorCode(saved([notify], world.viewer))).toBe("ok");
    expect(await errorCode(saved(inside, world.viewer))).toBe("access_denied");
    await hold([
      "rows.read",
      "rows.write",
      "automations.manage",
      "data.export",
    ]);
    const { id } = await saved(actions, world.viewer);
    expect((await run(id, world.viewer)).mails[0]).toContain(
      "Turnover: €1,500.50\n\nOrders: 3",
    );
    await giveTableByTable(db, world.ownerId, {
      tableId,
      userId: world.viewerId,
    });
    await call().catalog.setTableAcl({
      tableId,
      userId: world.viewerId,
      rowFilter: null,
      columns: [{ column: "amount", access: "hide" }],
    });
    const narrowed = await run(id, world.viewer);
    expect(narrowed.mails[0]).toContain(
      "Turnover: not shown, this automation may not read it\n\nOrders: 3",
    );
    expect(narrowed.mails[0]).not.toContain("1,500");

    // Started by someone who sees more, it tells its author's recipients no
    // more than its author may read.
    const byAnother = await run(id, world.owner);
    expect(byAnother.ended.status).toBe("success");
    expect(byAnother.mails[0]).toContain("Turnover: not shown");
    // A trial sends nothing, and is read as whoever tries it.
    const tried = async (who: typeof world.owner) =>
      (
        await who.call().automations.try({
          tableId,
          automationId: id,
          name: "On screen",
          trigger: { type: "row_created" },
          actions,
        })
      ).steps[1]?.would?.text;
    expect(await tried(world.owner)).toContain("Turnover: €1,500.50");
    expect(await tried(world.viewer)).toContain("Turnover: not shown");

    // With nothing left to tell, it sends nothing.
    const { id: alone } = await saved(
      [read(await board("Pay", [metric("Turnover")])), told],
      world.viewer,
    );
    const nothing = await run(alone, world.viewer);
    expect(nothing.ended.status).toBe("failed");
    expect(nothing.mails).toEqual([]);

    // Of a table that is not theirs, not even a title.
    await withAudit(db, { userId: world.ownerId, source: "test" }, (tx) =>
      tx
        .deleteFrom("attributions")
        .where("userId", "=", world.viewerId)
        .where("scopeId", "=", otherId)
        .execute(),
    );
    const theirs = await board("Refunds", [
      metric("Refunded", { tableId: otherId }),
    ]);
    expect(await errorCode(saved([read(theirs), told], world.viewer))).toBe(
      "access_denied",
    );
  });

  it("keeps the dashboard from who could not have sent what they put on it", async () => {
    await setMemberRole(db, world.ownerId, {
      baseId: world.baseId,
      userId: world.viewerId,
      role: "viewer",
    });
    await hold(["rows.read", "dashboards.manage", "views.manage"]);
    const { id: viewId } = await call().catalog.createView({
      tableId,
      name: "Counted",
      viewType: "grid",
    });
    const dashboardId = await board("Sent", [metric("Turnover", { viewId })]);
    const add = (who = world.viewer) =>
      errorCode(
        who.call().dashboards.upsertWidget({
          dashboardId,
          ...metric("Highest", { fn: "max" }),
        } as never),
      );
    const filter = (who = world.viewer, value = "Won") =>
      errorCode(
        who.call().catalog.updateView({
          viewId,
          patch: {
            filter: {
              conjunction: "and",
              conditions: [{ column: "stage", op: "is", value }],
            },
          },
        }),
      );
    const search = () =>
      errorCode(
        world.viewer
          .call()
          .catalog.updateView({ viewId, patch: { search: "Acme" } }),
      );
    expect([await add(), await search()]).toEqual(["ok", "ok"]);
    await saved([
      {
        type: "branch",
        when: {
          conjunction: "and",
          conditions: [{ column: "amount", op: "is_not_empty" }],
        },
        then: [read(dashboardId) as never, told],
      },
    ]);
    expect(await add()).toBe("dashboard_sent");
    expect(await filter()).toBe("dashboard_sent");
    expect(
      await errorCode(
        world.viewer
          .call()
          .catalog.updateView({ viewId, patch: { search: "Beta" } }),
      ),
    ).toBe("dashboard_sent");
    // Whose automation it is changes it, and whoever may send it all.
    expect([await add(world.owner), await filter(world.owner)]).toEqual([
      "ok",
      "ok",
    ]);
    // It asks no right to publish: nothing of it is public.
    await hold([
      "rows.read",
      "dashboards.manage",
      "views.manage",
      "data.export",
    ]);
    expect([await add(), await filter(world.viewer, "Open")]).toEqual([
      "ok",
      "ok",
    ]);

    // One's own automation sends what one put there oneself, and no more than
    // one may still take out.
    const { id: viewId2 } = await call().catalog.createView({
      tableId,
      name: "Theirs",
      viewType: "grid",
    });
    const own = await board("Own", [metric("Turnover", { viewId: viewId2 })]);
    const all = [
      "rows.read",
      "rows.write",
      "dashboards.manage",
      "views.manage",
      "automations.manage",
    ];
    await hold([...all, "data.export"]);
    await saved([read(own), told], world.viewer);
    await hold(all);
    expect(
      await errorCode(
        world.viewer.call().dashboards.upsertWidget({
          dashboardId: own,
          ...metric("Highest", { fn: "max" }),
        } as never),
      ),
    ).toBe("ok");
    expect(
      await errorCode(
        world.viewer
          .call()
          .catalog.updateView({ viewId: viewId2, patch: { search: "Acme" } }),
      ),
    ).toBe("ok");
  });

  it("keeps what its rows are chosen by from who could not send them", async () => {
    const formula = {
      name: "is_open",
      formulaSource: 'IF({stage} = "Open", "yes", "no")',
    };
    await call().catalog.addColumn({
      tableId,
      label: "Is open",
      fieldType: "formula",
      ...formula,
    } as never);
    const { id: viewId } = await call().catalog.createView({
      tableId,
      name: "Open ones",
      viewType: "grid",
      config: {
        filter: {
          conjunction: "and",
          conditions: [{ column: "is_open", op: "is", value: "yes" }],
        },
      },
    });
    const dashboardId = await board("Open orders", [
      metric("Orders", { viewId, fn: "count_all" }),
    ]);
    // A word looked for in the rows of one that is sent reads every field.
    const { views } = await call().catalog.views({ tableId });
    const searched = views.find((view) => view.name === "Counted")?.id ?? "";
    await call().catalog.updateView({
      viewId: searched,
      patch: { search: null },
    });
    await hold(["rows.read", "schema.manage"]);
    const define = (formulaSource: string) =>
      errorCode(
        world.viewer.call().catalog.updateColumn({
          tableId,
          name: formula.name,
          formulaSource,
        }),
      );
    expect(await define('IF({stage} = "Won", "yes", "no")')).toBe("ok");
    expect(await define(formula.formulaSource)).toBe("ok");
    await saved([read(dashboardId), told]);
    expect(await define('"yes"')).toBe("field_in_shared_filter");
  });

  it("leaves its name to a field that has it, and cuts no figure in two", async () => {
    const dashboardId = await board("All shops", [
      metric("Turnover"),
      metric("Turnover of the year, all shops and all clients together"),
      metric("Turnover of the year before, all shops and all clients"),
      metric("Turnover of the year before that, all shops"),
    ]);
    const tried = async () =>
      (
        await call().automations.try({
          tableId,
          name: "On screen",
          trigger: { type: "row_created" },
          actions: [
            read(dashboardId),
            { ...notify, message: "{{dashboard_text}}" },
          ],
        })
      ).steps[1]?.would?.text;
    const text = (await tried()) ?? "";
    expect(text.length).toBeLessThanOrEqual(300);
    // Every figure that is begun is whole.
    expect(text).toMatch(/€1,500\.50\n+…$/);
    await call().catalog.addColumn({
      tableId,
      name: "dashboard_text",
      label: "Dashboard text",
      fieldType: "text",
    } as never);
    expect(await tried()).not.toContain("€1,500.50");
  });
});
