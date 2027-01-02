/**
 * What a table's settings say of a field hidden from whoever reads them,
 * through the real router on a migrated database: a view, a widget, a
 * field's own settings, and a public link.
 */
import { randomBytes } from "node:crypto";
import type { ViewConfig, ViewType } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requestActor } from "../auth/access.js";
import { keyRing } from "../auth/key-ring.js";
import { createApiToken } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { addRelation } from "../data/relations.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { createBaseShare, createShare } from "../data/sharing.js";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import type { Env } from "../env.js";
import { listTables } from "../public-api/operations.js";
import type { PublicApiDeps } from "../public-api/types.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  errorCode,
  signedInBrowser,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
/** What no reader under the rule may find in an answer. */
const FIELD = "salary";
const THRESHOLD = "91234";

describe("a field hidden from its reader", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: vi.fn(() => 0),
    closeAllBut: vi.fn(() => 0),
    closeSession: vi.fn(() => 0),
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const page = browser();
  let owner = "";
  let member = "";
  let ownerToken = "";
  let memberToken = "";
  let baseId = "";
  let tableId = "";
  let viewId = "";
  let dashboardId = "";

  const as = (token: string) => page.call({ authorization: `Bearer ${token}` });
  const viewOf = async (token: string, id = viewId) => {
    const { views } = await as(token).catalog.views({ tableId });
    const view = views.find((item) => item.id === id);
    if (!view) throw new Error("no view");
    return view;
  };
  const storedConfig = async (id = viewId) =>
    (
      await db
        .selectFrom("views")
        .select("config")
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).config as Record<string, unknown>;

  /** What the member does with each field, set from the owner's session. */
  const fieldRules = (
    person: ReturnType<ReturnType<typeof browser>["call"]>,
    team: "read" | "write",
  ) =>
    person.catalog.setTableAcl({
      tableId,
      userId: member,
      rowFilter: null,
      columns: [
        { column: "title", access: "write" },
        { column: "team", access: team },
        { column: "band", access: "read" },
        { column: "shout", access: "read" },
        { column: FIELD, access: "hide" },
      ],
    });

  const filter = {
    conjunction: "and" as const,
    conditions: [
      { column: "team", op: "is" as const, value: "North" },
      { column: FIELD, op: "gt" as const, value: Number(THRESHOLD) },
    ],
  };

  beforeAll(async () => {
    const created = await createTestDatabase("hidden_fields");
    db = created.db;
    close = created.close;
    [owner, member] = (
      await db
        .insertInto("users")
        .values([
          { email: `owner-${suffix}@example.org`, displayName: "Owner" },
          { email: `member-${suffix}@example.org`, displayName: "Member" },
        ])
        .returning("id")
        .execute()
    ).map((row) => row.id) as [string, string];
    await writeSettings(db, owner, { mfaScope: "admins" });
    baseId = (await insertBase(db, owner, { name: "Pay" })).id;
    await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: member,
          role: "editor",
          scope: "base",
          scopeId: baseId,
        })
        .execute(),
    );
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "People",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "team", label: "Team", fieldType: "text" },
          { name: FIELD, label: "Salary", fieldType: "number" },
        ],
      })
    ).id;
    ownerToken = (await createApiToken(db, owner, "owner", { days: 1 })).token;
    memberToken = (await createApiToken(db, member, "member", { days: 1 }))
      .token;
    const manager = as(ownerToken);
    await manager.catalog.addColumn({
      tableId,
      name: "band",
      label: "Band",
      fieldType: "formula",
      formulaSource: `IF({${FIELD}} > ${THRESHOLD}, "high", "low")`,
    });
    await manager.catalog.addColumn({
      tableId,
      name: "shout",
      label: "Shout",
      fieldType: "formula",
      formulaSource: "UPPER({title})",
    });
    viewId = (
      await manager.catalog.createView({
        tableId,
        name: "Well paid",
        viewType: "grid",
        config: {
          filter,
          sort: [{ column: FIELD, direction: "desc" }],
          fieldOrder: ["title", FIELD, "team"],
          hiddenFields: [FIELD],
          columnWidths: { [FIELD]: 111, title: 222 },
          aggregations: { [FIELD]: "sum" },
          format: [
            {
              filter: {
                conjunction: "and",
                conditions: [
                  { column: FIELD, op: "gt", value: Number(THRESHOLD) },
                ],
              },
              fields: ["title"],
              style: { fill: "red" },
            },
          ],
          color: {
            mode: "rules",
            rules: [
              {
                color: "red",
                filter: {
                  conjunction: "and",
                  conditions: [
                    {
                      column: FIELD,
                      op: "gt",
                      value: Number(THRESHOLD),
                    },
                  ],
                },
              },
            ],
          },
        },
      })
    ).id;
    // Who reaches the base, and how, is set by the owner's own session
    // (ADR 0151).
    const person = (await signedInBrowser(browser, db, owner)).call();
    await person.catalog.splitBaseRole({ baseId, userId: member });
    await fieldRules(person, "write");
    dashboardId = (await manager.dashboards.create({ baseId, name: "Numbers" }))
      .id;
    await manager.dashboards.upsertWidget({
      dashboardId,
      kind: "metric",
      title: "Payroll",
      config: { tableId, column: FIELD, fn: "sum" },
    });
    await manager.dashboards.upsertWidget({
      dashboardId,
      kind: "chart",
      title: "By team",
      config: {
        tableId,
        groupBy: "team",
        seriesBy: FIELD,
        chartType: "bar",
        column: FIELD,
        fn: "sum",
      },
    });
    await manager.dashboards.upsertWidget({
      dashboardId,
      kind: "chart",
      title: "People and payroll",
      config: {
        tableId,
        groupBy: "team",
        chartType: "bar",
        secondColumn: FIELD,
        secondFn: "sum",
      },
    });
    await manager.dashboards.upsertWidget({
      dashboardId,
      kind: "pivot",
      title: "Payroll by team",
      config: {
        tableId,
        rowsBy: FIELD,
        columnsBy: "team",
        column: FIELD,
        fn: "sum",
      },
    });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("leaves the field out of the views its reader lists", async () => {
    const view = await viewOf(memberToken);
    const text = JSON.stringify(view);
    expect(text).not.toContain(FIELD);
    expect(text).not.toContain(THRESHOLD);
    expect(view.config.filter?.conditions).toEqual([
      { column: "team", op: "is", value: "North" },
    ]);
    // It says so, beside settings that stay theirs to write back.
    expect(view.partial).toContain("filter");
  });

  it("shows the table's owner the whole view", async () => {
    const view = await viewOf(ownerToken);
    expect(view).not.toHaveProperty("partial");
    expect(JSON.stringify(view)).toContain(FIELD);
    expect(JSON.stringify(view)).toContain(THRESHOLD);
  });

  it("keeps what an editor cannot see when they save the view", async () => {
    const before = await storedConfig();
    const saved = await as(memberToken).catalog.updateView({
      viewId,
      patch: { rowHeight: "tall" },
    });
    expect(JSON.stringify(saved)).not.toContain(FIELD);
    const after = await storedConfig();
    expect(after).toEqual({ ...before, rowHeight: "tall" });
  });

  it("keeps the hidden parts when an editor saves all they saw", async () => {
    const before = await storedConfig();
    const { config } = await viewOf(memberToken);
    await as(memberToken).catalog.updateView({ viewId, config });
    expect(await storedConfig()).toEqual(before);
  });

  it("keeps a hidden condition when an editor changes the filter", async () => {
    await as(memberToken).catalog.updateView({
      viewId,
      patch: {
        filter: {
          conjunction: "and",
          conditions: [{ column: "team", op: "is", value: "South" }],
        },
      },
    });
    const stored = (await storedConfig()).filter as typeof filter;
    expect(stored.conditions).toContainEqual({
      column: "team",
      op: "is",
      value: "South",
    });
    expect(stored.conditions).toContainEqual(filter.conditions[1]);
    await as(ownerToken).catalog.updateView({ viewId, patch: { filter } });
  });

  it("takes nothing an editor writes about a field hidden from them", async () => {
    const made = await as(memberToken).catalog.createView({
      tableId,
      name: "Guess",
      viewType: "grid",
      config: {
        filter: {
          conjunction: "and",
          conditions: [{ column: FIELD, op: "gt", value: 1 }],
        },
        sort: [{ column: FIELD, direction: "asc" }],
      },
    });
    expect(JSON.stringify(await storedConfig(made.id))).not.toContain(FIELD);
    await as(memberToken).catalog.updateView({
      viewId: made.id,
      config: { sort: [{ column: FIELD, direction: "desc" }] },
    });
    expect(JSON.stringify(await storedConfig(made.id))).not.toContain(FIELD);
    await as(memberToken).catalog.deleteView({ viewId: made.id });
  });

  it("gives a copy of a view its hidden parts, and not to read", async () => {
    const copy = await as(memberToken).catalog.duplicateView({
      viewId,
      name: "Copy",
    });
    expect(JSON.stringify(copy)).not.toContain(FIELD);
    expect(JSON.stringify(await storedConfig(copy.id))).toContain(FIELD);
    await as(memberToken).catalog.deleteView({ viewId: copy.id });
  });

  it("tells its reader of a view that filters, sorts or groups by it, and no one else", async () => {
    const reading = async (
      token: string,
      config: Record<string, unknown>,
      more: { ignoreViewFilter?: boolean } = {},
    ) => {
      const { id } = await as(ownerToken).catalog.createView({
        tableId,
        name: "Read",
        viewType: "grid",
        config,
      });
      const { hiddenReading } = await as(token).rows.read({
        tableId,
        viewId: id,
        ...more,
      });
      await as(ownerToken).catalog.deleteView({ viewId: id });
      return hiddenReading;
    };
    const on = (column: string, value: string | number = 1) => ({
      filter: {
        conjunction: "and",
        conditions: [
          { column, op: typeof value === "string" ? "is" : "gt", value },
        ],
      },
    });
    const by = (column: string) => [{ column, direction: "asc" }];
    const seen = { ...on("team", "North"), sort: by("title") };
    expect([
      await reading(memberToken, on(FIELD)),
      // Worked out from it, a field reads as empty too.
      await reading(memberToken, on("band", "high")),
      await reading(memberToken, { ...seen, sort: by(FIELD) }),
      await reading(memberToken, { ...seen, groupBy: by(FIELD) }),
      await reading(memberToken, seen),
      await reading(memberToken, { ...on(FIELD), filtersDisabled: true }),
      await reading(memberToken, on(FIELD), { ignoreViewFilter: true }),
      await reading(ownerToken, { ...on(FIELD), sort: by(FIELD) }),
    ]).toEqual([
      "filter",
      "filter",
      "order",
      "order",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("tells its reader of a view that places its rows by it", async () => {
    const deals = await insertTable(db, owner, {
      baseId,
      name: "Deals",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        ...["stage", "status"].map((name) => ({
          name,
          label: name,
          fieldType: "single_select" as const,
          config: { options: [{ name: "Open", color: "blue" as const }] },
        })),
        { name: "signed", label: "Signed", fieldType: "date" },
        { name: "due", label: "Due", fieldType: "date" },
        { name: "site", label: "Site", fieldType: "place" },
      ],
    });
    await addRelation(db, owner, {
      tableId: deals.id,
      name: "under",
      label: "Under",
      kind: "one_to_many",
      targetTableId: deals.id,
    });
    await giveOnTableOnly(db, owner, deals.id, member, "editor");
    const person = (await signedInBrowser(browser, db, owner)).call();
    await person.catalog.setTableAcl({
      tableId: deals.id,
      userId: member,
      rowFilter: null,
      columns: [
        ...["title", "status", "due"].map((column) => ({
          column,
          access: "write" as const,
        })),
        ...["stage", "signed", "site", "under"].map((column) => ({
          column,
          access: "hide" as const,
        })),
      ],
    });
    const reading = async (
      token: string,
      viewType: ViewType,
      config: ViewConfig = {},
      own = false,
    ) => {
      const { id } = await as(ownerToken).catalog.createView({
        tableId: deals.id,
        name: "Placed",
        viewType,
        config,
      });
      const { hiddenReading } = await as(token).rows.read({
        tableId: deals.id,
        viewId: id,
        ...(own ? { ignoreViewFilter: true } : {}),
      });
      await as(ownerToken).catalog.deleteView({ viewId: id });
      return hiddenReading;
    };
    const byStage = { stackColumn: "stage" };
    for (const [viewType, config] of [
      ["kanban", byStage],
      ["kanban", { stackColumn: "status", laneColumn: "stage" }],
      ["calendar", { startColumn: "signed" }],
      ["timeline", { startColumn: "due", endColumn: "signed" }],
      // By the first of the table that can, where its settings name none.
      ["kanban", {}],
      ["calendar", {}],
      ["map", {}],
      ["list", {}],
    ] as const) {
      const said = `${viewType} ${JSON.stringify(config)}`;
      expect(await reading(memberToken, viewType, config), said).toBe("place");
      expect(await reading(ownerToken, viewType, config), said).toBeUndefined();
    }
    // Their own filter or order leaves the rows where the view places them.
    expect(await reading(memberToken, "kanban", byStage, true)).toBe("place");
    const sort = [{ column: "stage", direction: "asc" as const }];
    expect([
      await reading(memberToken, "kanban", { ...byStage, sort }),
      await reading(memberToken, "kanban", { stackColumn: "status" }),
      await reading(memberToken, "calendar", { startColumn: "due" }),
      await reading(memberToken, "list", { parentColumn: "" }),
      // A board's columns are not its groups, which it does not draw.
      await reading(memberToken, "kanban", {
        stackColumn: "status",
        groupBy: sort,
      }),
    ]).toEqual(["order", undefined, undefined, undefined, undefined]);
  });

  it("leaves the field out of a dashboard's widgets", async () => {
    const seen = await as(memberToken).dashboards.get({ dashboardId });
    expect(JSON.stringify(seen.widgets)).not.toContain(FIELD);
    const full = await as(ownerToken).dashboards.get({ dashboardId });
    expect(JSON.stringify(full.widgets)).toContain(FIELD);
    // A figure of the hidden field, a chart's second one, a table by it: no
    // zero is told in their place, nor what the others of the widget say.
    const kinds = new Map<string, string>();
    for (const widget of full.widgets) {
      const shown = seen.widgets.find(({ id }) => id === widget.id);
      expect(JSON.stringify(shown?.config)).not.toContain(FIELD);
      const read = { dashboardId, widgetId: widget.id };
      kinds.set(
        widget.title,
        (await as(memberToken).dashboards.widgetData(read)).kind,
      );
      expect((await as(ownerToken).dashboards.widgetData(read)).kind).toBe(
        widget.kind,
      );
    }
    expect(kinds.get("People and payroll")).toBe("withheld");
    expect(new Set(kinds.values())).toEqual(new Set(["withheld"]));
  });

  it("says so of a figure on a field worked out from the hidden one, and draws one that is not", async () => {
    const manager = as(ownerToken);
    const { id } = await manager.dashboards.create({
      baseId,
      name: "Worked out",
    });
    const read = async (kind: "metric" | "chart", column: string) => {
      const widget = await manager.dashboards.upsertWidget(
        kind === "metric"
          ? {
              dashboardId: id,
              kind,
              title: column,
              config: { tableId, column, fn: "count_filled" },
            }
          : {
              dashboardId: id,
              kind,
              title: column,
              config: { tableId, groupBy: column, chartType: "bar" },
            },
      );
      const asked = { dashboardId: id, widgetId: widget.id };
      return Promise.all(
        [ownerToken, memberToken].map(
          async (token) => (await as(token).dashboards.widgetData(asked)).kind,
        ),
      );
    };
    expect(await read("metric", "band")).toEqual(["metric", "withheld"]);
    expect(await read("chart", "band")).toEqual(["chart", "withheld"]);
    expect(await read("metric", "shout")).toEqual(["metric", "metric"]);
    expect(await read("chart", "shout")).toEqual(["chart", "chart"]);
    await manager.dashboards.delete({ dashboardId: id });
  });

  it("takes the formula out of a field that reads the hidden one", async () => {
    const deps = {
      db,
      bus: recordingBus().bus,
      publicUrl: env.PUBLIC_URL,
    } as unknown as PublicApiDeps;
    const reader = await requestActor(
      db,
      { authorization: `Bearer ${memberToken}` },
      undefined,
    );
    if (!reader) throw new Error("no reader");
    const { tables } = await listTables(deps, reader, baseId);
    const fields = tables.find((table) => table.id === tableId)?.fields ?? [];
    expect(JSON.stringify(fields)).not.toContain(FIELD);
    expect(JSON.stringify(fields)).not.toContain(THRESHOLD);
    // One on fields the reader sees stays readable.
    const shout = fields.find((field) => field.name === "shout");
    expect(JSON.stringify(shout?.config)).toContain("title");

    const manager = await requestActor(
      db,
      { authorization: `Bearer ${ownerToken}` },
      undefined,
    );
    if (!manager) throw new Error("no manager");
    const all = await listTables(deps, manager, baseId);
    expect(JSON.stringify(all.tables)).toContain(THRESHOLD);
  });

  it("does the same in the catalog a member's pages read", async () => {
    const bases = await as(memberToken).catalog.list();
    const text = JSON.stringify(bases);
    expect(text).not.toContain(THRESHOLD);
    expect(text).not.toContain(`{${FIELD}}`);
  });

  it("gives a public link what it draws and nothing else", async () => {
    const shared = await as(ownerToken).catalog.createView({
      tableId,
      name: "Public",
      viewType: "grid",
      config: { hiddenFields: [FIELD] },
    });
    const { token } = await createShare(db, {
      viewId: shared.id,
      createdBy: owner,
      allowCopy: false,
    });
    const opened = await page.call().share.open({ token });
    const text = JSON.stringify(opened);
    expect(opened.columns.map((column) => column.name)).toContain("band");
    expect(text).not.toContain(FIELD);
    expect(text).not.toContain(THRESHOLD);
    for (const column of opened.columns) {
      expect(column.config).not.toHaveProperty("expr");
      expect(column.formula).toBeNull();
      expect(column.formulaSource).toBeNull();
      expect(column.computed).toBeNull();
    }
  });

  it("asks on a form only what its creator may write", async () => {
    // The member writes the title and the team, reads the two formulas,
    // and is hidden the salary: their form asks the first two. A field
    // they come to read only leaves the form, whose answer never wrote it.
    const form = await as(ownerToken).catalog.createView({
      tableId,
      name: "Join",
      viewType: "form",
      config: { form: {} },
    });
    const { token } = await createShare(db, {
      viewId: form.id,
      createdBy: member,
      allowCopy: false,
    });
    const asked = async () =>
      (await page.call().share.open({ token })).columns.map(
        (column) => column.name,
      );
    expect(await asked()).toEqual(["title", "team"]);
    const person = (await signedInBrowser(browser, db, owner)).call();
    await fieldRules(person, "read");
    try {
      expect(await asked()).toEqual(["title"]);
    } finally {
      await fieldRules(person, "write");
    }
  });

  it("gives a link to the base no more than a link to a view", async () => {
    const { token } = await createBaseShare(db, { baseId, createdBy: owner });
    const opened = await page.call().share.openBase({ token });
    const table = opened.tables.find((item) => item.id === tableId);
    expect(table?.columns.map((column) => column.name)).toContain("band");
    expect(JSON.stringify(table)).not.toContain(THRESHOLD);
    for (const column of table?.columns ?? []) {
      expect(column.config).not.toHaveProperty("expr");
      expect(column.computed).toBeNull();
    }
  });

  it("says a base in the trash is not found, and an empty one is empty", async () => {
    const deps = {
      db,
      bus: recordingBus().bus,
      publicUrl: env.PUBLIC_URL,
    } as unknown as PublicApiDeps;
    const manager = await requestActor(
      db,
      { authorization: `Bearer ${ownerToken}` },
      undefined,
    );
    if (!manager) throw new Error("no manager");
    const empty = (await as(ownerToken).catalog.createBase({ name: "Empty" }))
      .id;
    const fresh = await requestActor(
      db,
      { authorization: `Bearer ${ownerToken}` },
      undefined,
    );
    expect(await listTables(deps, fresh as never, empty)).toEqual({
      tables: [],
    });
    await as(ownerToken).catalog.deleteBase({ baseId: empty });
    expect(await errorCode(listTables(deps, fresh as never, empty))).toBe(
      "not_found",
    );
  });
});
