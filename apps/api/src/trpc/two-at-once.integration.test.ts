/**
 * Two people who set the same thing at once (ADR 0311), through the real
 * router on a migrated database: neither undoes what the other did without
 * knowing it.
 */
import { REMOVED_FIELD } from "@tableurdb/core";
import { sql } from "kysely";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadBindings } from "../auth/access.js";
import { type AuditTx, withAudit } from "../data/audit-context.js";
import { updateDashboard, upsertWidget } from "../data/dashboards.js";
import { createMadeRole } from "../data/made-roles.js";
import { setMemberRole } from "../data/members.js";
import { purgeColumn } from "../data/schema-ops.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

let world: BaseWorld;
let tableId = "";
const call = () => world.owner.call();

beforeAll(async () => {
  world = await baseWorld("two_at_once", "Shop");
  tableId = (
    await call().catalog.createTable({
      baseId: world.baseId,
      name: "Orders",
      columns: [
        { name: "name", label: "Name", fieldType: "text" },
        { name: "amount", label: "Amount", fieldType: "number" },
        { name: "note", label: "Note", fieldType: "text" },
      ],
    })
  ).id;
}, 120_000);

afterAll(async () => {
  await world.close();
});

/** Waits until `n` writes of this database wait for a lock. */
async function waiting(n = 1): Promise<void> {
  await vi.waitFor(
    async () => {
      const { rows } = await sql`
        select 1 from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock'
      `.execute(world.db);
      expect(rows).toHaveLength(n);
    },
    { timeout: 10_000, interval: 25 },
  );
}

/**
 * Someone else's write, kept only once `mine`, begun after it, waits for it:
 * what `mine` read is then what was there before.
 */
async function meanwhile<T>(
  theirs: (tx: AuditTx) => Promise<unknown>,
  mine: () => Promise<T>,
): Promise<T> {
  let begun: Promise<T> | undefined;
  await withAudit(
    world.db,
    { userId: world.ownerId, source: "web" },
    async (tx) => {
      await theirs(tx);
      begun = mine();
      // Its refusal is the caller's to read, once this is kept.
      begun.catch(() => undefined);
      await waiting();
    },
  );
  return begun as Promise<T>;
}

describe("a view two people set at once", () => {
  const made = async () =>
    (
      await call().catalog.createView({
        tableId,
        name: "Review",
        viewType: "grid",
      })
    ).id;
  const stored = (id: string) =>
    world.db
      .selectFrom("views")
      .select(["name", "config", "locked"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  it("keeps what each of them set", async () => {
    const viewId = await made();
    await meanwhile(
      (tx) =>
        tx
          .updateTable("views")
          .set({ config: { hiddenFields: ["note"] }, name: "Theirs" })
          .where("id", "=", viewId)
          .execute(),
      () => call().catalog.updateView({ viewId, patch: { rowHeight: "tall" } }),
    );
    expect(await stored(viewId)).toMatchObject({
      name: "Theirs",
      config: { hiddenFields: ["note"], rowHeight: "tall" },
    });
  });

  it("asks again who may change it", async () => {
    const mine = world.viewer.call().catalog;
    const { id } = await mine.createView({
      tableId,
      name: "Mine",
      viewType: "grid",
      personal: true,
    });
    // Made someone else's while they set it.
    const refused = await errorCode(
      meanwhile(
        (tx) =>
          tx
            .updateTable("views")
            .set({ ownerId: world.ownerId })
            .where("id", "=", id)
            .execute(),
        () => mine.updateView({ viewId: id, patch: { rowHeight: "tall" } }),
      ),
    );
    expect(refused).not.toBe("ok");
    expect((await stored(id)).config).toEqual({});
  });

  it("holds under many changes of one view sent together", async () => {
    const viewId = await made();
    await Promise.all([
      call().catalog.updateView({ viewId, patch: { rowHeight: "tall" } }),
      call().catalog.updateView({ viewId, patch: { hiddenFields: ["note"] } }),
      call().catalog.updateView({ viewId, patch: { frozenColumns: 2 } }),
      call().catalog.updateView({ viewId, name: "Renamed" }),
    ]);
    expect(await stored(viewId)).toMatchObject({
      name: "Renamed",
      config: { rowHeight: "tall", hiddenFields: ["note"], frozenColumns: 2 },
    });
  });

  it("keeps what is saved while a field it names is deleted for good", async () => {
    const column = await call().catalog.addColumn({
      tableId,
      label: "Gone",
      fieldType: "text",
    });
    const viewId = await made();
    await call().catalog.updateView({
      viewId,
      patch: { sort: [{ column: column.name, direction: "asc" }] },
    });
    await call().catalog.deleteColumn({ tableId, name: column.name });
    const { id } = await world.db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", column.name)
      .executeTakeFirstOrThrow();
    await meanwhile(
      (tx) =>
        tx
          .updateTable("views")
          .set({
            config: sql`config || '{"rowHeight":"tall"}'::jsonb`,
          })
          .where("id", "=", viewId)
          .execute(),
      () => purgeColumn(world.db, world.ownerId, id),
    );
    const { config } = await stored(viewId);
    expect(config).toMatchObject({ rowHeight: "tall" });
    expect(JSON.stringify(config)).not.toContain(column.name);
    expect(JSON.stringify(config)).not.toContain(REMOVED_FIELD);
  });
});

describe("a dashboard two people set at once", () => {
  const board = async () =>
    (await call().dashboards.create({ baseId: world.baseId, name: made() })).id;
  let boards = 0;
  const made = () => `Board ${String((boards += 1))}`;
  const figure = (fn = "sum") => ({
    kind: "metric" as const,
    config: { tableId, column: "amount", fn },
  });
  const widget = async (dashboardId: string, place: object = {}) =>
    (
      await call().dashboards.upsertWidget({
        dashboardId,
        title: "Total",
        ...figure(),
        ...place,
      })
    ).id;
  const read = (dashboardId: string) => call().dashboards.get({ dashboardId });
  const shown = async (dashboardId: string, id: string) => {
    const { widgets } = await read(dashboardId);
    const found = widgets.find((item) => item.id === id);
    if (!found) throw new Error("the widget is not there");
    return found;
  };
  const openedOn = async (dashboardId: string, id: string) => {
    const { title, kind, config } = await shown(dashboardId, id);
    return { title, kind, config };
  };
  const on = (column: string) => ({
    id: `by${column}`,
    label: column,
    fields: [{ tableId, column }],
  });

  it("refuses filters opened on others than those stored, and keeps these", async () => {
    const dashboardId = await board();
    const save = (filters: ReturnType<typeof on>[], opened = filters) =>
      call().dashboards.update({ dashboardId, filters, opened });
    await save([on("name")], []);
    expect(await errorCode(save([on("note")], []))).toBe("saved_meanwhile");
    // Sent again, its answer lost, a save is not refused for its own doing.
    await save([on("name")], []);
    expect((await read(dashboardId)).dashboard.filters).toEqual([on("name")]);
    // Named as what they are now, they are replaced; not said, as before.
    await save([on("note")], [on("name")]);
    await call().dashboards.update({ dashboardId, filters: [on("name")] });
    // A name is no part of them.
    await call().dashboards.update({ dashboardId, name: made() });
    await save([], [on("name")]);
    expect((await read(dashboardId)).dashboard.filters).toEqual([]);
  });

  it("compares the filters as they are stored once it is their turn", async () => {
    const dashboardId = await board();
    const refused = await errorCode(
      meanwhile(
        (tx) =>
          tx
            .updateTable("dashboards")
            .set({ filters: [on("name")] })
            .where("id", "=", dashboardId)
            .execute(),
        () =>
          call().dashboards.update({
            dashboardId,
            filters: [on("note")],
            opened: [],
          }),
      ),
    );
    expect(refused).toBe("saved_meanwhile");
  });

  it("refuses a widget drawn otherwise meanwhile, never for its name or its place", async () => {
    const dashboardId = await board();
    const id = await widget(dashboardId);
    const opened = await openedOn(dashboardId, id);
    const save = (change: object) =>
      call().dashboards.upsertWidget({
        dashboardId,
        widgetId: id,
        title: opened.title,
        ...figure(),
        opened,
        ...change,
      });
    // Renamed and moved by someone else: what it draws is saved all the same,
    // and both stay.
    await call().dashboards.upsertWidget({
      dashboardId,
      widgetId: id,
      title: "Renamed",
      ...figure(),
    });
    await call().dashboards.layout({
      dashboardId,
      widgets: [{ id, x: 4, y: 5, w: 4, h: 3 }],
    });
    await save(figure("max"));
    expect(await shown(dashboardId, id)).toMatchObject({
      title: "Renamed",
      config: figure("max").config,
      x: 4,
      y: 5,
    });
    await save(figure("max"));
    // Drawn otherwise by now: refused, but for a name alone.
    expect(await errorCode(save(figure("min")))).toBe("saved_meanwhile");
    await save({ title: "Mine" });
    expect(await shown(dashboardId, id)).toMatchObject({
      title: "Mine",
      config: figure("max").config,
    });
  });

  it("compares with what who saves is shown, a hidden field left out of both", async () => {
    const dashboardId = await board();
    const id = await widget(dashboardId);
    const filters = [on("name"), on("amount")];
    await call().dashboards.update({ dashboardId, filters });
    // Someone who reads the table, and is not shown the amount.
    const { id: userId } = await world.db
      .insertInto("users")
      .values({ email: "reader@example.org", displayName: "Rita Reader" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const person = { tableId, userId };
    await withAudit(world.db, { userId: world.ownerId }, (tx) =>
      tx
        .insertInto("attributions")
        .values({ userId, role: "viewer", scope: "table", scopeId: tableId })
        .execute(),
    );
    await call().catalog.setTableAcl({
      ...person,
      rowFilter: null,
      columns: [
        { column: "name", access: "read" },
        { column: "note", access: "read" },
        { column: "amount", access: "hide" },
      ],
    });
    const reader = { userId, bindings: await loadBindings(world.db, userId) };
    const save = (opened: typeof filters) =>
      updateDashboard(
        world.db,
        userId,
        { dashboardId, filters, opened },
        "web",
        reader,
      );
    expect(await errorCode(save(filters))).toBe("saved_meanwhile");
    await save([on("name")]);
    const { column: _hidden, ...seen } = figure().config;
    const redraw = (config: Record<string, unknown>) =>
      upsertWidget(
        world.db,
        userId,
        world.baseId,
        {
          dashboardId,
          widgetId: id,
          title: "Total",
          ...figure("max"),
          opened: { title: "Total", kind: "metric", config },
        },
        "web",
        reader,
      );
    expect(await errorCode(redraw(figure().config))).toBe("saved_meanwhile");
    // Nor is the field told in what the save gives back.
    expect(JSON.stringify(await redraw(seen))).not.toContain("amount");
  });

  it("moves aside a widget that an arrangement did not know of", async () => {
    const dashboardId = await board();
    const first = await widget(dashboardId, { x: 0, y: 0, w: 6, h: 2 });
    const theirs = await widget(dashboardId, { x: 6, y: 0, w: 6, h: 2 });
    await call().dashboards.layout({
      dashboardId,
      widgets: [{ id: first, x: 0, y: 0, w: 12, h: 2 }],
    });
    expect(await shown(dashboardId, first)).toMatchObject({ x: 0, y: 0 });
    expect(await shown(dashboardId, theirs)).toMatchObject({ x: 0, y: 2 });
    // One made where another stands goes beside it, and one made larger
    // leaves it none the less.
    const third = await widget(dashboardId, { x: 0, y: 2, w: 6, h: 2 });
    expect(await shown(dashboardId, third)).toMatchObject({ x: 6, y: 2 });
    await call().dashboards.upsertWidget({
      dashboardId,
      widgetId: theirs,
      title: "Total",
      ...figure(),
      w: 12,
    });
    expect(await shown(dashboardId, theirs)).toMatchObject({ x: 0, y: 2 });
    expect(await shown(dashboardId, third)).toMatchObject({ x: 0, y: 4 });
  });

  it("gives two widgets added at once a place each", async () => {
    const dashboardId = await board();
    const ids = await Promise.all([1, 2, 3].map(() => widget(dashboardId)));
    const places = await Promise.all(
      ids.map(async (id) => {
        const { x, y } = await shown(dashboardId, id);
        return `${String(x)} ${String(y)}`;
      }),
    );
    expect(places.sort()).toEqual(["0 0", "3 0", "6 0"]);
  });

  it("adds and moves a widget past the two hundredth row", async () => {
    const dashboardId = await board();
    for (let at = 0; at < 18; at += 1) {
      await widget(dashboardId, { w: 12, h: 12 });
    }
    const last = await widget(dashboardId);
    const { x, y, w, h } = await shown(dashboardId, last);
    expect({ x, y }).toEqual({ x: 0, y: 216 });
    await call().dashboards.layout({
      dashboardId,
      widgets: [{ id: last, x: 3, y, w, h }],
    });
    expect(await shown(dashboardId, last)).toMatchObject({ x: 3, y: 216 });
  });
});

describe("an automation two people set at once", () => {
  const body = (name: string) => ({
    name,
    trigger: { type: "row_created" as const },
    actions: [
      { type: "update_record" as const, values: { note: `By ${name}` } },
    ],
  });
  const create = (input: object = {}) =>
    call().automations.create({ tableId, ...body("First"), ...input });
  const update = (automationId: string, input: object) =>
    call().automations.update({ automationId, ...body("Mine"), ...input });
  const read = async (id: string) => {
    const { automations } = await call().automations.list({ tableId });
    const found = automations.find((item) => item.id === id);
    if (!found) throw new Error("the automation is not there");
    return found;
  };
  const stored = (id: string) =>
    world.db
      .selectFrom("automations")
      .select(["name", "enabled", "trigger", "nextRunAt"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  const daily = {
    type: "schedule" as const,
    every: "day" as const,
    at: "09:00",
    timeZone: "Europe/Paris",
  };

  it("refuses one saved or switched off since its editor was opened", async () => {
    const { id, updatedAt } = await create();
    const { updatedAt: opened } = await read(id);
    expect(opened).toBe(updatedAt);
    const theirs = await update(id, { name: "Theirs", opened });
    expect(await errorCode(update(id, { opened }))).toBe("saved_meanwhile");
    expect(await stored(id)).toMatchObject({ name: "Theirs" });
    // Sent again, its answer lost, a save is not refused for its own doing.
    await update(id, { name: "Theirs", opened });
    const { updatedAt: last } = await read(id);
    expect(last).not.toBe(theirs.updatedAt);
    // Told when it was saved, its own author goes on.
    const again = await update(id, { opened: last });
    const off = await call().automations.setEnabled({
      automationId: id,
      enabled: false,
    });
    expect(off.was).toBe(again.updatedAt);
    const changed = (opened: string) => update(id, { name: "New", opened });
    expect(await errorCode(changed(off.was))).toBe("saved_meanwhile");
    // Whoever switched it goes on from there, and it stays switched off.
    await changed(off.updatedAt);
    expect(await stored(id)).toMatchObject({ name: "New", enabled: false });
    // A caller that does not say is not refused.
    await update(id, { name: "By a program" });
    expect(await stored(id)).toMatchObject({ enabled: false });
  });

  it("compares with what is stored once it is its turn", async () => {
    const { id, updatedAt: opened } = await create();
    const refused = await errorCode(
      meanwhile(
        (tx) =>
          tx
            .updateTable("automations")
            .set({ name: "Theirs", updatedAt: new Date() })
            .where("id", "=", id)
            .execute(),
        () => update(id, { opened }),
      ),
    );
    expect(refused).toBe("saved_meanwhile");
    expect(await stored(id)).toMatchObject({ name: "Theirs" });
  });

  it("puts no earlier version back over what was saved meanwhile", async () => {
    const { id } = await create();
    await update(id, { name: "Renamed" });
    const { events } = await call().catalog.earlier({ kind: "automation", id });
    const event = events.find((item) =>
      item.changes.some((change) => change.field === "name"),
    );
    const now = await read(id);
    const refused = await errorCode(
      meanwhile(
        (tx) =>
          tx
            .updateTable("automations")
            .set({ name: "Theirs", updatedAt: new Date() })
            .where("id", "=", id)
            .execute(),
        () =>
          call().catalog.revert({
            kind: "automation",
            id,
            eventId: event?.id ?? "",
            field: "name",
            seen: {
              name: now.name,
              description: now.description,
              enabled: now.enabled,
              trigger: now.trigger,
              actions: now.actions,
            },
          }),
      ),
    );
    expect(refused).toBe("revert_stale");
    expect(await stored(id)).toMatchObject({ name: "Theirs" });
  });

  it("switches it alone, as what someone else saved of it asks", async () => {
    const { id } = await create();
    await meanwhile(
      (tx) =>
        tx
          .updateTable("automations")
          .set({
            name: "Theirs",
            trigger: daily,
            enabled: false,
            nextRunAt: null,
            updatedAt: new Date(),
          })
          .where("id", "=", id)
          .execute(),
      () => call().automations.setEnabled({ automationId: id, enabled: true }),
    );
    const now = await stored(id);
    expect(now).toMatchObject({ name: "Theirs", enabled: true });
    expect(now.trigger).toEqual(daily);
    // Its next hour is the new trigger's: read from the first, it has none.
    expect(now.nextRunAt).not.toBeNull();
  });

  it("gives a webhook a new address, and refuses nobody who had it open", async () => {
    const { id, updatedAt: opened } = await create({
      trigger: { type: "webhook" },
      actions: [
        { type: "create_record", tableId, values: { name: "{{body}}" } },
      ],
    });
    await call().automations.renewWebhook({ automationId: id });
    expect((await read(id)).updatedAt).toBe(opened);
  });
});

describe("what is sent again, its answer lost", () => {
  const hook = (name: string) => ({
    tableId,
    name,
    trigger: { type: "webhook" as const },
    actions: [
      {
        type: "create_record" as const,
        tableId,
        values: { name: "{{body}}" },
      },
    ],
  });
  const counted = (table: "automations" | "comments") =>
    world.db
      .selectFrom(table)
      .select(({ fn }) => fn.countAll<string>().as("rows"))
      .where("tableId", "=", tableId)
      .executeTakeFirstOrThrow()
      .then(({ rows }) => Number(rows));

  beforeAll(async () => {
    const role = await createMadeRole(world.db, world.ownerId, {
      name: "Comments and automates",
      permissions: [
        "rows.read",
        "rows.comment",
        "rows.write",
        "automations.manage",
      ],
    });
    await setMemberRole(world.db, world.ownerId, {
      baseId: world.baseId,
      userId: world.viewerId,
      role,
    });
  });

  it("is one automation, saved as it now is, at a new address", async () => {
    const id = randomUUID();
    const before = await counted("automations");
    const first = await call().automations.create({ id, ...hook("Calls") });
    await call().automations.setEnabled({ automationId: id, enabled: false });
    const again = await call().automations.create({ id, ...hook("Calls us") });
    expect(first.id).toBe(id);
    expect(again.id).toBe(id);
    expect(again.webhookUrl).toBeDefined();
    expect(again.webhookUrl).not.toBe(first.webhookUrl);
    expect(await counted("automations")).toBe(before + 1);
    const made = await world.db
      .selectFrom("automations")
      .select(["name", "enabled"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(made).toEqual({ name: "Calls us", enabled: false });
  });

  it("is one automation, sent twice at the same moment", async () => {
    const id = randomUUID();
    const before = await counted("automations");
    const sent = await Promise.all(
      [1, 2, 3].map(() =>
        call().automations.create({ id, ...hook("At once") }),
      ),
    );
    expect(new Set(sent.map((saved) => saved.id))).toEqual(new Set([id]));
    expect(await counted("automations")).toBe(before + 1);
  });

  it("says nothing of an automation that is someone else's", async () => {
    const id = randomUUID();
    await call().automations.create({ id, ...hook("Theirs") });
    const taken = world.viewer
      .call()
      .automations.create({ id, ...hook("Mine") });
    expect(await errorCode(taken)).toBe("invalid_automation");
    const { name } = await world.db
      .selectFrom("automations")
      .select("name")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(name).toBe("Theirs");
  });

  it("is one comment, and whoever it names is told once", async () => {
    const { id: rowId } = await call().rows.insert({
      tableId,
      values: { name: "Desk" },
    });
    const told = async () =>
      (
        await world.db
          .selectFrom("notifications")
          .select("id")
          .where("userId", "=", world.viewerId)
          .where("rowId", "=", rowId)
          .execute()
      ).length;
    const id = randomUUID();
    const comment = {
      id,
      tableId,
      rowId,
      body: `Look @[Vera](${world.viewerId})`,
    };
    const say = (change: object = {}) =>
      call().rows.addComment({ ...comment, ...change });
    await Promise.all([say(), say()]);
    expect(await say()).toEqual({ id });
    expect(await told()).toBe(1);
    const { comments } = await call().rows.comments({ tableId, rowId });
    expect(comments.map((item) => item.id)).toEqual([id]);
    // In another place, or someone else's, it says nothing of what it is.
    expect(await errorCode(say({ field: "note" }))).toBe("invalid_comment");
    const theirs = world.viewer.call().rows.addComment(comment);
    expect(await errorCode(theirs)).toBe("invalid_comment");
    await say({ id: undefined });
    expect(await told()).toBe(2);
  });
});
