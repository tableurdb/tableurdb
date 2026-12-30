/** A dashboard copied, and one that goes to the trash and back (ADR 0298). */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listAccesses } from "../data/accesses.js";
import { withAudit } from "../data/audit-context.js";
import { listBaseOverview } from "../data/outbound.js";
import { purgeColumn } from "../data/schema-ops.js";
import { countedByOpenLink, hasOpenLink } from "../data/sharing.js";
import { dueTrashItems, purgeItem } from "../data/trash.js";
import { DiskStore } from "../files/index.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  errorCode,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

describe("a dashboard's copy, and its way through the trash", () => {
  let world: BaseWorld;
  let db: Database;
  let owner: TestBrowser;
  /** Signed in, with no role on the base. */
  let stranger: TestBrowser;
  let baseId = "";
  let tableId = "";

  const boards = async () =>
    (await owner.call().dashboards.list({ baseId })).dashboards.map(
      ({ name }) => name,
    );
  const read = (dashboardId: string) =>
    owner.call().dashboards.get({ dashboardId });
  const trash = async (browser = owner) =>
    (await browser.call().catalog.trash({ baseId })).items.filter(
      ({ kind }) => kind === "dashboard",
    );
  const restore = (id: string, browser = owner) =>
    browser.call().catalog.restore({ kind: "dashboard", id });
  const remove = (dashboardId: string) =>
    owner.call().dashboards.delete({ dashboardId });

  /** A field of the table deleted, then purged. */
  async function purge(name: string) {
    await owner.call().catalog.deleteColumn({ tableId, name });
    const field = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", name)
      .executeTakeFirstOrThrow();
    await purgeColumn(db, world.ownerId, field.id);
  }

  /** A dashboard of a title and a figure, filtered by a field. */
  async function board(name: string) {
    const { id: dashboardId } = await owner.call().dashboards.create({
      baseId,
      name,
      description: "What came in",
    });
    const place = { dashboardId, x: 2, w: 6 };
    await owner.call().dashboards.upsertWidget({
      ...place,
      ...{ title: "Orders", kind: "text", y: 0, h: 1 },
      config: { text: "Before tax." },
    });
    await owner.call().dashboards.upsertWidget({
      ...place,
      ...{ title: "Total", kind: "metric", y: 1, h: 3 },
      config: {
        ...{ tableId, column: "amount", fn: "sum" },
        ...{ goal: "500", goalName: "Budget" },
      },
    });
    await owner.call().dashboards.update({
      dashboardId,
      filters: [
        { id: "team", label: "Team", fields: [{ tableId, column: "team" }] },
      ],
    });
    return dashboardId;
  }

  /** What it draws, ids apart. */
  async function drawn(dashboardId: string) {
    const { dashboard, widgets } = await read(dashboardId);
    return {
      description: dashboard.description,
      filters: dashboard.filters,
      widgets: widgets.map(({ kind, title, x, y, w, h, config }) => ({
        ...{ kind, title, x, y, w, h, config },
      })),
    };
  }

  beforeAll(async () => {
    world = await baseWorld("dashboard_trash", "Shop");
    ({ db, owner, baseId } = world);
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Orders",
        columns: [
          { name: "team", label: "Team", fieldType: "text" },
          { name: "amount", label: "Amount", fieldType: "number" },
          { name: "cost", label: "Cost", fieldType: "number" },
          { name: "rent", label: "Rent", fieldType: "number" },
        ],
      })
    ).id;
    stranger = plainBrowsers(() => db)();
    await signUpProved(stranger, db, {
      email: "stranger@example.org",
      displayName: "Sam Stranger",
      password: "correct horse battery staple",
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("copies one right after itself, whole but for its public links", async () => {
    const first = await board("North");
    await board("South");
    await owner.call().catalog.createDashboardShare({ dashboardId: first });
    const copy = await owner.call().dashboards.duplicate({
      dashboardId: first,
    });
    expect(copy.name).toBe("North (copy)");
    expect(await boards()).toEqual(["North", "North (copy)", "South"]);
    expect(await drawn(copy.id)).toEqual(await drawn(first));
    expect((await drawn(copy.id)).widgets).toHaveLength(2);
    expect(
      (await owner.call().catalog.dashboardShares({ dashboardId: copy.id }))
        .shares,
    ).toEqual([]);

    // Each goes its own way, and a second copy is told from the first.
    const [text] = (await read(copy.id)).widgets;
    await owner.call().dashboards.deleteWidget({
      dashboardId: copy.id,
      widgetId: text?.id ?? "",
    });
    expect((await drawn(first)).widgets).toHaveLength(2);
    await owner.call().dashboards.duplicate({ dashboardId: first });
    await owner
      .call()
      .dashboards.duplicate({ dashboardId: first, name: "East" });
    expect(await boards()).toEqual([
      "North",
      "East",
      "North (copy 2)",
      "North (copy)",
      "South",
    ]);
    expect(
      await errorCode(
        owner
          .call()
          .dashboards.duplicate({ dashboardId: first, name: "South" }),
      ),
    ).toBe("dashboard_already_exists");
  });

  it("copies none for who only reads the base, nor for a stranger", async () => {
    const dashboardId = await board("Kept to its makers");
    expect(
      await errorCode(
        world.viewer.call().dashboards.duplicate({ dashboardId }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(stranger.call().dashboards.duplicate({ dashboardId })),
    ).toBe("unknown_dashboard");
    expect(await boards()).not.toContain("Kept to its makers (copy)");
  });

  it("brings one back with its widgets, its filters and its link", async () => {
    const id = await board("Week");
    const before = await drawn(id);
    const link = await owner
      .call()
      .catalog.createDashboardShare({ dashboardId: id });
    const opened = () =>
      errorCode(
        plainBrowsers(() => db)()
          .call()
          .share.openDashboard({ token: link.token }),
      );
    const state = async () =>
      (
        await listAccesses(db, {
          limit: 100,
          offset: 0,
          revoked: false,
          baseId,
        })
      ).accesses.find((access) => access.id === link.id)?.state;
    expect([await opened(), await state()]).toEqual(["ok", "live"]);
    const ways = async () =>
      (await listBaseOverview(db, { limit: 10, offset: 0 })).bases.find(
        (base) => base.id === baseId,
      )?.outbound ?? 0;
    const out = await ways();

    await remove(id);
    expect(await ways()).toBe(out - 1);
    expect(await boards()).not.toContain("Week");
    expect([await opened(), await state()]).toEqual([
      "unknown_share",
      "suspended",
    ]);
    expect(await trash()).toMatchObject([
      { id, name: "Week", tableId: null, deletedBy: "Olive Owner" },
    ]);
    // Who only reads the base is told of nothing they could bring back.
    expect(await trash(world.viewer)).toEqual([]);
    expect(await errorCode(restore(id, world.viewer))).toBe("access_denied");

    expect(await restore(id)).toEqual({ baseId, tableId: null });
    expect(await boards()).toContain("Week");
    expect(await drawn(id)).toEqual(before);
    expect([await opened(), await state()]).toEqual(["ok", "live"]);
    expect(await trash()).toEqual([]);
    expect(await errorCode(restore(id))).toBe("no_row");
  });

  it("gives its name away while it is in the trash, and comes back under another", async () => {
    const id = await board("Month");
    await remove(id);
    const other = await board("Month");
    const copied = async () =>
      (await owner.call().dashboards.duplicate({ dashboardId: other })).name;
    expect(await copied()).toBe("Month (copy)");
    const copy = (
      await owner.call().dashboards.list({ baseId })
    ).dashboards.find(({ name }) => name === "Month (copy)");
    await remove(copy?.id ?? "");
    expect(await copied()).toBe("Month (copy)");
    await owner.call().catalog.restore({
      kind: "dashboard",
      id: copy?.id ?? "",
    });
    await restore(id);
    expect((await read(id)).dashboard.name).toBe("Month (2)");
    expect((await read(other)).dashboard.name).toBe("Month");
  });

  it("puts a copy after its model where another holds the same place", async () => {
    const [a, b, c] = [
      await board("Rank A"),
      await board("Rank B"),
      await board("Rank C"),
    ];
    const ranks = async () =>
      (await boards()).filter((name) => name.startsWith("Rank"));
    const { dashboards } = await owner.call().dashboards.list({ baseId });
    const others = dashboards
      .map(({ id }) => id)
      .filter((id) => ![a, b, c].includes(id));
    const reorder = (...last: string[]) =>
      owner.call().dashboards.reorder({ baseId, order: [...others, ...last] });
    await reorder(a, b, c);
    await remove(a);
    // One in the trash is no part of the order given: its place is taken.
    await reorder(c, b);
    await restore(a);
    expect(await ranks()).toEqual(["Rank A", "Rank C", "Rank B"]);
    await owner.call().dashboards.duplicate({ dashboardId: a });
    expect(await ranks()).toEqual([
      "Rank A",
      "Rank A (copy)",
      "Rank C",
      "Rank B",
    ]);
  });

  it("tells a stranger of one in the trash what it tells of none", async () => {
    const id = await board("Unseen");
    const link = await owner
      .call()
      .catalog.createDashboardShare({ dashboardId: id });
    const [widget] = (await read(id)).widgets;
    const asked = async (widgetId: string, shareId: string) => [
      await errorCode(
        stranger.call().catalog.earlier({ kind: "widget", id: widgetId }),
      ),
      await errorCode(stranger.call().catalog.revokeShare({ shareId })),
      await errorCode(
        stranger.call().catalog.changeShare({ shareId, expiresInDays: 3 }),
      ),
    ];
    const none = "00000000-0000-4000-8000-00000000dead";
    const nothing = ["unknown_widget", "no_row", "no_row"];
    expect(await asked(none, none)).toEqual(nothing);
    expect(await asked(widget?.id ?? "", link.id)).toEqual(nothing);
    await remove(id);
    expect(await asked(widget?.id ?? "", link.id)).toEqual(nothing);
    await restore(id);

    // A view's link, the same.
    const { id: viewId } = await owner
      .call()
      .catalog.createView({ tableId, name: "Unseen", viewType: "grid" });
    const shown = await owner.call().catalog.createShare({ viewId });
    await owner.call().catalog.deleteView({ viewId });
    expect(await asked(none, shown.id)).toEqual(nothing);
  });

  it("still counts, in the trash, as a way out for the rows of a view it draws", async () => {
    const { id: viewId } = await owner.call().catalog.createView({
      tableId,
      name: "North alone",
      viewType: "grid",
    });
    const id = await board("Drawn");
    await owner.call().dashboards.upsertWidget({
      dashboardId: id,
      title: "Those",
      kind: "metric",
      config: { tableId, viewId, column: "amount", fn: "sum" },
    });
    expect(await hasOpenLink(db, viewId)).toBe(false);
    await owner.call().catalog.createDashboardShare({ dashboardId: id });
    expect(await hasOpenLink(db, viewId)).toBe(true);
    // Brought back, its link would show what the view keeps by then.
    await remove(id);
    expect(await hasOpenLink(db, viewId)).toBe(true);
    expect(await countedByOpenLink(db, viewId)).toBe(true);
    await restore(id);
  });

  it("is written on the trail, going and coming back", async () => {
    const id = await board("Traced");
    const [text] = (await read(id)).widgets;
    const earlier = (kind: "dashboard" | "widget", of: string) =>
      owner.call().catalog.earlier({ kind, id: of });
    const before = (await earlier("dashboard", id)).events;
    await remove(id);
    // Nothing of it is put back as it was while it is there.
    expect(await errorCode(earlier("dashboard", id))).toBe("unknown_dashboard");
    expect(await errorCode(earlier("widget", text?.id ?? ""))).toBe(
      "unknown_widget",
    );
    await restore(id);
    // Going and coming back change nothing of it that could be put back.
    const after = (await earlier("dashboard", id)).events;
    expect(after.slice(0, 2).map(({ changes }) => changes)).toEqual([[], []]);
    expect(after.slice(2)).toEqual(before);
    const events = await db
      .selectFrom("auditEvents")
      .select(["oldValue", "newValue"])
      .where("catalogTable", "=", "dashboards")
      .orderBy("id", "desc")
      .limit(2)
      .execute();
    const deletedAt = (value: unknown) =>
      (value as { id: string; deleted_at: string | null }).deleted_at !== null;
    expect(
      events.map(({ oldValue, newValue }) => [
        deletedAt(oldValue),
        deletedAt(newValue),
      ]),
    ).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it("forgets, in the trash too, a field deleted for good", async () => {
    const id = await board("Costs");
    await owner.call().dashboards.update({
      dashboardId: id,
      filters: [
        { id: "cost", label: "Cost", fields: [{ tableId, column: "cost" }] },
      ],
    });
    await owner.call().dashboards.upsertWidget({
      dashboardId: id,
      title: "Cost",
      kind: "metric",
      config: { tableId, column: "cost", fn: "sum" },
    });
    await remove(id);
    // Nothing is told to stop by the field's going: it is on no page.
    const { dashboards } = await owner
      .call()
      .catalog.fieldUses({ tableId, name: "cost" });
    expect(dashboards).toEqual([]);
    await purge("cost");
    await restore(id);
    const { dashboard, widgets } = await read(id);
    expect(JSON.stringify(widgets)).not.toContain('"column":"cost"');
    expect(JSON.stringify(dashboard.filters)).not.toContain('"column":"cost"');
  });

  it("forgets it in a copy made meanwhile", async () => {
    const id = await board("Rents");
    await owner.call().dashboards.upsertWidget({
      dashboardId: id,
      title: "Rent",
      kind: "metric",
      config: { tableId, column: "rent", fn: "sum" },
    });
    const next = await board("After the rents");
    const waiting = (count: number) =>
      vi.waitFor(
        async () => {
          const { rows } = await sql`
            select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
          `.execute(db);
          expect(rows).toHaveLength(count);
        },
        { timeout: 10_000, interval: 25 },
      );
    let copied: Promise<{ id: string }> | undefined;
    let purged: Promise<unknown> | undefined;
    // The one after it is held: the copy waits to move it, under way.
    await withAudit(
      db,
      { userId: world.ownerId, source: "web" },
      async (tx) => {
        await tx
          .selectFrom("dashboards")
          .select("id")
          .where("id", "=", next)
          .forUpdate()
          .execute();
        copied = owner.call().dashboards.duplicate({ dashboardId: id });
        await waiting(1);
        purged = purge("rent");
        await waiting(2);
      },
    );
    const copy = await copied;
    await purged;
    const { widgets } = await read(copy?.id ?? "");
    expect(widgets).toHaveLength(3);
    expect(JSON.stringify(widgets)).not.toContain('"column":"rent"');
  });

  it("goes for good once its days are over, or when the trash is emptied", async () => {
    const files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-")));
    const deps = { db, files, log: () => undefined };
    const id = await board("Old");
    const purge = () =>
      purgeItem(deps, { kind: "dashboard", id, actorId: world.ownerId });
    // One in use is never taken.
    expect(await purge()).toBe(false);
    await remove(id);
    const due = async (at: number) =>
      (await dueTrashItems(db, new Date(at))).filter((item) => item.id === id);
    expect(await due(Date.now() + 29 * 86_400_000)).toEqual([]);
    expect(await due(Date.now() + 31 * 86_400_000)).toEqual([
      { kind: "dashboard", id, actorId: world.ownerId },
    ]);
    const { jobId } = await owner.call().catalog.purgeTrash({ baseId });
    expect(jobId).not.toBeNull();
    expect(await purge()).toBe(true);
    expect(await trash()).toEqual([]);
    expect(
      await db
        .selectFrom("dashboardWidgets")
        .select("id")
        .where("dashboardId", "=", id)
        .execute(),
    ).toEqual([]);
    expect(await errorCode(restore(id))).toBe("no_row");
  });
});
