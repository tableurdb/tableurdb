/**
 * Putting an earlier value back (ADR 0089): a new write, from the trail,
 * refused when the screen is stale, when a row is locked, when a field
 * is hidden, and when a field's type has changed.
 */
import { randomBytes } from "node:crypto";
import type { AutomationAction } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import { HISTORY_PAGE } from "../trail-cursor.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

describe("putting a value back", () => {
  let db: Database;
  let trailOwner: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const owner = browser();
  const editor = browser();
  let baseId = "";
  let tableId = "";
  let rowId = "";
  let editorId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("revert");
    db = created.db;
    trailOwner = created.owner.pool;
    close = created.close;
    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: PASSWORD,
    });
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Ledger" })).id;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Samples",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    rowId = (
      await owner.call().rows.insert({
        tableId,
        values: { title: "start" },
      })
    ).id;
    for (const title of ["one", "two", "three"]) {
      await owner.call().rows.updateMany({
        tableId,
        updates: [{ rowId, values: { title } }],
      });
    }
    editorId = await signUpProved(editor, db, {
      email: `editor-${suffix}@example.org`,
      displayName: "Ed Editor",
      password: PASSWORD,
    });
    await joinBase(db, { baseId, userId: editorId, role: "editor" });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  async function row() {
    const page = await owner.call().rows.read({ tableId, limit: 10 });
    const found = page.rows.find((item) => item.id === rowId);
    if (!found) throw new Error("row missing");
    return found;
  }

  it("puts a field back to the value before the latest edit", async () => {
    const history = await owner.call().rows.audit({ tableId, recordId: rowId });
    const event = history.events.find((item) => {
      const old = item.oldValue as { title?: string } | null;
      return item.action === "update" && old?.title === "two";
    });
    expect(event?.id).toEqual(expect.any(String));
    await owner.call().rows.revert({
      tableId,
      recordId: rowId,
      eventId: event?.id ?? "",
      field: "title",
      seen: await row(),
    });
    expect((await row()).title).toBe("two");
    const again = await owner.call().rows.audit({ tableId, recordId: rowId });
    expect(again.events[0]?.source).toBe("revert");
  });

  it("gives a long history a page at a time, from the place the page before gave", async () => {
    const long = await owner
      .call()
      .rows.insert({ tableId, values: { title: "long" } });
    const asked = { tableId, recordId: long.id };
    // A page's worth of changes after the row was made, by the trail's owner.
    await trailOwner.query(
      `insert into audit_events (user_id, action, table_id, record_id, new_value)
       select e.user_id, 'update', e.table_id, e.record_id, '{"title":"by hand"}'
         from audit_events e, generate_series(1, $3::int)
        where e.table_id = $1 and e.record_id = $2`,
      [tableId, long.id, HISTORY_PAGE],
    );

    const latest = await owner.call().rows.audit(asked);
    expect(latest.events).toHaveLength(HISTORY_PAGE);
    expect(latest.events.every((event) => event.action === "update")).toBe(
      true,
    );
    expect(latest.cut).toBe(false);
    const earlier = await owner
      .call()
      .rows.audit({ ...asked, cursor: latest.next ?? "" });
    expect(earlier.events.map((event) => event.action)).toEqual(["insert"]);
    expect(earlier).toMatchObject({ next: null, cut: false });

    // A place is what an answer gave, and nothing else.
    for (const cursor of ["", "w0", "1", `t2026-01-01T00:00:00Z~${long.id}`]) {
      expect(
        await errorCode(owner.call().rows.audit({ ...asked, cursor })),
        cursor,
      ).toBe("BAD_REQUEST");
    }
  });

  it("refuses when the value on screen is no longer the one stored", async () => {
    const history = await owner.call().rows.audit({ tableId, recordId: rowId });
    const event = history.events.find((item) => item.action === "update");
    const current = await row();
    expect(
      await errorCode(
        owner.call().rows.revert({
          tableId,
          recordId: rowId,
          eventId: event?.id ?? "",
          field: "title",
          seen: { ...current, title: "not what is stored" },
        }),
      ),
    ).toBe("revert_stale");
  });

  it("puts a value back into a field converted since, and never empties it", async () => {
    const { catalog, rows } = owner.call();
    const field = await catalog.addColumn({
      tableId,
      label: "Tags",
      fieldType: "text",
    });
    const write = (value: unknown) =>
      owner.call().rows.updateMany({
        tableId,
        updates: [{ rowId, values: { [field.name]: value as string } }],
      });
    await write("red");
    await write("blue");
    const changes = (await rows.audit({ tableId, recordId: rowId })).events;
    const event = changes.find(
      (item) =>
        (item.oldValue as Record<string, unknown> | null)?.[field.name] ===
        "red",
    );
    const putBack = async () =>
      owner.call().rows.revert({
        tableId,
        recordId: rowId,
        eventId: event?.id ?? "",
        field: field.name,
        seen: await row(),
      });

    await catalog.updateColumn({
      tableId,
      name: field.name,
      fieldType: "multi_select",
      config: { options: ["red", "blue"] },
    });
    expect((await row())[field.name]).toEqual(["blue"]);
    await putBack();
    expect((await row())[field.name]).toEqual(["red"]);

    // A number has no place for it: it is refused, the cell as it was.
    await catalog.updateColumn({
      tableId,
      name: field.name,
      fieldType: "text",
    });
    await write("12");
    await catalog.updateColumn({
      tableId,
      name: field.name,
      fieldType: "number",
    });
    const before = (await row())[field.name];
    expect(before).not.toBeNull();
    expect(await errorCode(putBack())).toBe("revert_not_exact");
    expect((await row())[field.name]).toBe(before);
  });

  it("puts a document back to the last digit of its numbers", async () => {
    const field = await owner.call().catalog.addColumn({
      tableId,
      label: "Document",
      fieldType: "json",
    });
    const write = (value: string | null) =>
      owner.call().rows.updateMany({
        tableId,
        updates: [{ rowId, values: { [field.name]: value } }],
      });
    const stored = async () => {
      const { rows } = await trailOwner.query<{ held: string }>(
        `select new_value -> $2 #>> '{}' as held from audit_events
          where record_id = $1 and action = 'update'
          order by write_order desc limit 1`,
        [rowId, field.name],
      );
      return rows[0]?.held;
    };
    await write('{"exact": 12345678901234567890.123}');
    await write('{"exact": 1}');
    const { events } = await owner
      .call()
      .rows.audit({ tableId, recordId: rowId });
    // Read beside its "Put back" as the cell reads it, its digits whole.
    const [last] = events;
    expect(last?.oldValue).toMatchObject({
      [field.name]: '{"exact": 12345678901234567890.123}',
    });
    expect(last?.newValue).toMatchObject({ [field.name]: '{"exact": 1}' });
    await owner.call().rows.revert({
      tableId,
      recordId: rowId,
      eventId: events[0]?.id ?? "",
      field: field.name,
      seen: await row(),
    });
    expect(await stored()).toBe('{"exact": 12345678901234567890.123}');
    // A change of the last digits alone is a change of two texts.
    await write('{"exact": 12345678901234567890.124}');
    await write(null);
    const since = await owner
      .call()
      .rows.audit({ tableId, recordId: rowId, field: field.name });
    expect(
      since.events
        .slice(0, 2)
        .map((event) =>
          [event.oldValue, event.newValue].map(
            (side) => (side as Record<string, unknown>)[field.name],
          ),
        ),
    ).toEqual([
      ['{"exact": 12345678901234567890.124}', null],
      [
        '{"exact": 12345678901234567890.123}',
        '{"exact": 12345678901234567890.124}',
      ],
    ]);
  });

  it("puts a row back whole, its links with its values, or not at all", async () => {
    const call = owner.call();
    const clients = (
      await call.catalog.createTable({
        baseId,
        name: "Clients",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
    await call.catalog.addRelation({
      tableId,
      targetTableId: clients,
      name: "client",
      label: "Client",
      kind: "one_to_many",
    });
    const { ids } = await call.rows.insertMany({
      tableId: clients,
      rows: [{ name: "North" }, { name: "South" }],
    });
    const [north = "", south = ""] = ids;
    const { id } = await call.rows.insert({
      tableId,
      values: { title: "before", client: [north] },
    });
    const write = (values: Record<string, unknown>) =>
      call.rows.updateMany({
        tableId,
        updates: [{ rowId: id, values: values as never }],
      });
    // A write is kept with the whole row it changed, its links included.
    await write({ title: "after" });
    const { events } = await call.rows.audit({ tableId, recordId: id });
    await write({ client: [south] });
    const held = async () => {
      const { rows } = await call.rows.read({ tableId, limit: 100 });
      const found = rows.find((item) => item.id === id);
      if (!found) throw new Error("row missing");
      const links = found.client as Array<{ label: string }>;
      return { found, as: [found.title, ...links.map(({ label }) => label)] };
    };
    const putBack = async (seen: Record<string, unknown>, field?: string) =>
      errorCode(
        owner.call().rows.revert({
          tableId,
          recordId: id,
          eventId: events[0]?.id ?? "",
          seen,
          ...(field ? { field } : {}),
        }),
      );
    expect((await held()).as).toEqual(["after", "South"]);

    // The row it named is in the trash: nothing of the row is written.
    await call.rows.deleteMany({ tableId: clients, rowIds: [north] });
    expect(await putBack((await held()).found)).toBe("unknown_row");
    expect((await held()).as).toEqual(["after", "South"]);
    await call.rows.restore({ tableId: clients, rowIds: [north] });

    // Linked elsewhere since the screen was read: nothing is, either.
    const { found } = await held();
    expect(await putBack({ ...found, client: [] })).toBe("revert_stale");
    expect((await held()).as).toEqual(["after", "South"]);

    expect(await putBack(found)).toBe("ok");
    expect((await held()).as).toEqual(["before", "North"]);

    // What the row holds already is not written again.
    const written = async () =>
      (await call.rows.audit({ tableId, recordId: id })).events.length;
    const before = await written();
    expect(await putBack((await held()).found, "client")).toBe("ok");
    expect(await written()).toBe(before);
  });

  it("refuses a hidden field and a locked row", async () => {
    const added = await owner.call().catalog.addColumn({
      tableId,
      label: "Secret",
      fieldType: "text",
    });
    await owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values: { [added.name]: "hidden" } }],
    });
    await owner.call().catalog.splitBaseRole({ baseId, userId: editorId });
    await owner.call().catalog.setTableAcl({
      tableId,
      userId: editorId,
      rowFilter: null,
      columns: [{ column: "title", access: "write" }],
    });
    const history = await owner.call().rows.audit({ tableId, recordId: rowId });
    const event = history.events.find((item) => {
      const next = item.newValue as Record<string, unknown> | null;
      return next?.[added.name] === "hidden";
    });
    expect(
      await errorCode(
        editor.call().rows.revert({
          tableId,
          recordId: rowId,
          eventId: event?.id ?? "",
          field: added.name,
          seen: await row(),
        }),
      ),
    ).toBe("access_denied");

    // An ordinary write's `expected` is not read on TableurDB's own
    // tables: compared with a field the editor cannot see, the answer
    // would tell whether a guess at it is right.
    for (const guess of ["hidden", "a wrong guess"]) {
      await editor.call().rows.updateMany({
        tableId,
        updates: [
          {
            rowId,
            values: { title: `after ${guess}` },
            expected: { [added.name]: guess },
          },
        ],
      });
    }
    expect((await row()).title).toBe("after a wrong guess");

    await owner.call().rows.setStatus({
      tableId,
      rowId,
      status: "submitted",
    });
    await owner.call().rows.setStatus({ tableId, rowId, status: "locked" });
    const open = history.events.find((item) => item.action === "update");
    expect(
      await errorCode(
        owner.call().rows.revert({
          tableId,
          recordId: rowId,
          eventId: open?.id ?? "",
          field: "title",
          seen: await row(),
        }),
      ),
    ).toBe("row_locked");
    await owner.call().rows.setStatus({ tableId, rowId, status: "draft" });
  });

  it("puts a base, a table, a field, a view, and a folder back", async () => {
    await owner.call().catalog.updateBase({ baseId, name: "Ledger 2" });
    await owner.call().catalog.updateBase({ baseId, name: "Ledger 3" });
    const bases = await owner
      .call()
      .catalog.earlier({ kind: "base", id: baseId });
    const renamed = bases.events.find((event) =>
      event.changes.some(
        (change) => change.field === "name" && change.before === "Ledger 2",
      ),
    );
    await owner.call().catalog.revert({
      kind: "base",
      id: baseId,
      eventId: renamed?.id ?? "",
      field: "name",
      seen: { name: "Ledger 3" },
    });
    const base = await db
      .selectFrom("bases")
      .select("name")
      .where("id", "=", baseId)
      .executeTakeFirstOrThrow();
    expect(base.name).toBe("Ledger 2");
    expect(
      await errorCode(
        owner.call().catalog.revert({
          kind: "base",
          id: baseId,
          eventId: renamed?.id ?? "",
          field: "name",
          seen: { name: "Ledger" },
        }),
      ),
    ).toBe("revert_stale");

    await owner.call().catalog.updateTable({ tableId, name: "Samples 2" });
    const tables = await owner
      .call()
      .catalog.earlier({ kind: "table", id: tableId });
    const tableEvent = tables.events.find((event) =>
      event.changes.some((change) => change.before === "Samples"),
    );
    await owner.call().catalog.revert({
      kind: "table",
      id: tableId,
      eventId: tableEvent?.id ?? "",
      field: "name",
      seen: { name: "Samples 2" },
    });

    await owner.call().catalog.updateColumn({
      tableId,
      name: "title",
      label: "Heading",
    });
    const column = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", "title")
      .executeTakeFirstOrThrow();
    const fields = await owner
      .call()
      .catalog.earlier({ kind: "column", id: column.id });
    const label = fields.events.find((event) =>
      event.changes.some((change) => change.field === "label"),
    );
    await owner.call().catalog.revert({
      kind: "column",
      id: column.id,
      eventId: label?.id ?? "",
      field: "label",
      seen: { label: "Heading" },
    });
    await owner.call().catalog.updateColumn({
      tableId,
      name: "title",
      fieldType: "single_select",
    });
    const converted = await owner
      .call()
      .catalog.earlier({ kind: "column", id: column.id });
    expect(converted.events[0]?.canRevertAll).toBe(false);
    expect(
      await errorCode(
        owner.call().catalog.revert({
          kind: "column",
          id: column.id,
          eventId: converted.events[0]?.id ?? "",
          seen: { label: "Title" },
        }),
      ),
    ).toBe("revert_unavailable");

    const views = await owner.call().catalog.views({ tableId });
    const view = views.views[0];
    if (!view) throw new Error("view missing");
    await owner.call().catalog.updateView({ viewId: view.id, name: "Grid 2" });
    const listed = await owner
      .call()
      .catalog.earlier({ kind: "view", id: view.id });
    const viewEvent = listed.events.find((event) => event.canRevertAll);
    await owner.call().catalog.revert({
      kind: "view",
      id: view.id,
      eventId: viewEvent?.id ?? "",
      seen: { name: "Grid 2", config: view.config },
    });

    const folder = await owner
      .call()
      .catalog.createFolder({ baseId, name: "Archive" });
    await owner
      .call()
      .catalog.updateFolder({ folderId: folder.id, name: "Archive 2" });
    const folders = await owner
      .call()
      .catalog.earlier({ kind: "folder", id: folder.id });
    const folderEvent = folders.events.find((event) =>
      event.changes.some((change) => change.before === "Archive"),
    );
    await owner.call().catalog.revert({
      kind: "folder",
      id: folder.id,
      eventId: folderEvent?.id ?? "",
      field: "name",
      seen: { name: "Archive 2" },
    });
  });

  it("puts a dashboard, a widget, an automation, and a webhook back", async () => {
    const dashboard = await owner
      .call()
      .dashboards.create({ baseId, name: "Board" });
    await owner
      .call()
      .dashboards.update({ dashboardId: dashboard.id, name: "Board 2" });
    const boards = await owner
      .call()
      .catalog.earlier({ kind: "dashboard", id: dashboard.id });
    const boardEvent = boards.events.find((event) =>
      event.changes.some((change) => change.before === "Board"),
    );
    await owner.call().catalog.revert({
      kind: "dashboard",
      id: dashboard.id,
      eventId: boardEvent?.id ?? "",
      field: "name",
      seen: { name: "Board 2" },
    });

    const widget = await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      title: "Orders",
      kind: "metric",
      config: { tableId, column: "notes", fn: "count_filled" },
    });
    await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      widgetId: widget.id,
      title: "Orders 2",
      kind: "metric",
      config: { tableId, column: "notes", fn: "count_filled" },
      x: widget.x,
      y: widget.y,
      w: widget.w,
      h: widget.h,
    });
    const widgets = await owner
      .call()
      .catalog.earlier({ kind: "widget", id: widget.id });
    const widgetEvent = widgets.events.find((event) =>
      event.changes.some((change) => change.field === "title"),
    );
    await owner.call().catalog.revert({
      kind: "widget",
      id: widget.id,
      eventId: widgetEvent?.id ?? "",
      field: "title",
      seen: {
        title: "Orders 2",
        kind: "metric",
        config: { tableId, column: "notes", fn: "count_filled" },
      },
    });
    const kept = await db
      .selectFrom("dashboardWidgets")
      .select(["title", "x"])
      .where("id", "=", widget.id)
      .executeTakeFirstOrThrow();
    expect(kept.title).toBe("Orders");
    expect(kept.x).toBe(widget.x);

    const automation = await owner.call().automations.create({
      tableId,
      name: "Notice",
      trigger: { type: "row_created" },
      actions: [{ type: "update_record", values: { title: "one" } }],
    });
    await owner.call().automations.update({
      automationId: automation.id,
      name: "Notice 2",
      trigger: { type: "row_created" },
      actions: [{ type: "update_record", values: { title: "one" } }],
    });
    const automations = await owner
      .call()
      .catalog.earlier({ kind: "automation", id: automation.id });
    const automationEvent = automations.events.find((event) =>
      event.changes.some((change) => change.field === "name"),
    );
    await owner.call().catalog.revert({
      kind: "automation",
      id: automation.id,
      eventId: automationEvent?.id ?? "",
      field: "name",
      seen: {
        name: "Notice 2",
        enabled: true,
        trigger: { type: "row_created" },
        actions: [{ type: "update_record", values: { title: "one" } }],
      },
    });

    // The trail holds no value of a call's header: the automation's own is
    // put back with the actions, or nothing is.
    const call = {
      type: "call_webhook" as const,
      url: "https://1.1.1.1/keyed",
      headers: { "X-Desk": "orders" },
    };
    const calling = await owner.call().automations.create({
      tableId,
      name: "Calling",
      enabled: false,
      trigger: { type: "row_created" },
      actions: [{ ...call, body: "first" }],
    });
    const actionsNow = async () =>
      (await owner.call().automations.list({ tableId })).automations.find(
        (item) => item.id === calling.id,
      )?.actions;
    const undoActions = async (actions: AutomationAction[]) => {
      await owner.call().automations.update({
        automationId: calling.id,
        name: "Calling",
        enabled: false,
        trigger: { type: "row_created" },
        actions,
      });
      const { events } = await owner
        .call()
        .catalog.earlier({ kind: "automation", id: calling.id });
      return owner.call().catalog.revert({
        kind: "automation",
        id: calling.id,
        eventId:
          events.find((event) =>
            event.changes.some((change) => change.field === "actions"),
          )?.id ?? "",
        field: "actions",
        seen: { actions: await actionsNow() },
      });
    };
    await undoActions([{ ...call, body: "second" }]);
    expect(await actionsNow()).toEqual([{ ...call, body: "first" }]);
    await expect(
      undoActions([{ type: "call_webhook", url: call.url }]),
    ).rejects.toThrow("This cannot be put back");

    // Nor what follows the `?` of its address, which may be a key: it is the
    // automation's own too, or the change is not offered back.
    const keyed = `${call.url}?token=k3y`;
    await owner.call().automations.update({
      automationId: calling.id,
      name: "Calling",
      enabled: false,
      trigger: { type: "row_created" },
      actions: [{ ...call, url: keyed, body: "third" }],
    });
    await undoActions([{ ...call, url: keyed, body: "fourth" }]);
    expect(await actionsNow()).toEqual([
      { ...call, url: keyed, body: "third" },
    ]);
    await expect(
      undoActions([{ ...call, url: `${call.url}/elsewhere?token=k3y` }]),
    ).rejects.toThrow("This cannot be put back");
    const onTrail = await db
      .selectFrom("auditEvents")
      .select(["oldValue", "newValue"])
      .where("catalogTable", "=", "automations")
      .execute();
    expect(JSON.stringify(onTrail)).not.toContain("k3y");
    expect(JSON.stringify(onTrail)).toContain(`${call.url}?…`);

    const hook = await owner.call().catalog.createWebhook({
      tableId,
      kind: "http",
      target: "https://1.1.1.1/hook",
      events: ["update"],
      name: "Outbound",
    });
    const sentTo = async (target: string) => {
      await owner.call().catalog.updateWebhook({ webhookId: hook.id, target });
      const { events } = await owner
        .call()
        .catalog.earlier({ kind: "webhook", id: hook.id });
      const change = events[0]?.changes[0];
      const answer = await errorCode(
        owner.call().catalog.revert({
          kind: "webhook",
          id: hook.id,
          eventId: events[0]?.id ?? "",
          field: "target",
          seen: { target },
        }),
      );
      return [change?.before, change?.canRevert, answer];
    };
    // An address the trail holds whole goes back; one with an end does not.
    expect(await sentTo("https://1.1.1.1/new?key=k3y")).toEqual([
      "https://1.1.1.1/hook",
      true,
      "ok",
    ]);
    await owner.call().catalog.updateWebhook({
      webhookId: hook.id,
      target: "https://1.1.1.1/new?key=k3y",
    });
    expect(await sentTo("https://1.1.1.1/newer")).toEqual([
      "https://1.1.1.1/new?…",
      false,
      "revert_unavailable",
    ]);
    await owner.call().catalog.updateWebhook({
      webhookId: hook.id,
      name: "Outbound 2",
    });
    const hooks = await owner
      .call()
      .catalog.earlier({ kind: "webhook", id: hook.id });
    expect(
      hooks.events.every((event) =>
        event.changes.every((change) => !change.field.includes("secret")),
      ),
    ).toBe(true);
    const hookEvent = hooks.events.find((event) =>
      event.changes.some((change) => change.before === "Outbound"),
    );
    await owner.call().catalog.revert({
      kind: "webhook",
      id: hook.id,
      eventId: hookEvent?.id ?? "",
      field: "name",
      seen: { name: "Outbound 2" },
    });

    const role = await db
      .selectFrom("auditEvents")
      .select("id")
      .where("catalogTable", "=", "attributions")
      .orderBy("occurredAt", "desc")
      .executeTakeFirstOrThrow();
    expect(
      await errorCode(
        owner.call().catalog.revert({
          kind: "base",
          id: baseId,
          eventId: role.id,
          seen: { name: "Ledger 2" },
        }),
      ),
    ).toBe("revert_unavailable");
  });

  it("keeps no key of an address, whatever the step and wherever it stands", async () => {
    const steps = (word: string) => [
      { type: "call_webhook", url: "https://1.1.1.1/call?k=k3y", body: word },
      {
        type: "send_slack",
        url: "https://1.1.1.1/services/T0/k3y",
        message: word,
      },
      {
        type: "send_teams",
        url: "https://1.0.0.1/invoke?sig=k3y",
        message: word,
      },
    ];
    const actions = (word: string) =>
      [
        ...steps(word),
        {
          type: "branch",
          when: {
            conjunction: "and",
            conditions: [{ column: "title", op: "is", value: "x" }],
          },
          then: steps(word),
          otherwise: steps(word),
        },
        { type: "for_each", tableId, limit: 5, actions: steps(word) },
      ] as AutomationAction[];
    const file = (key: string) =>
      [
        {
          type: "import_file",
          url: "https://1.1.1.1/list.csv?k=k3y",
          fields: [{ header: key, column: "title" }],
          key: "title",
          addOptions: true,
        },
      ] as AutomationAction[];
    for (const [name, trigger, before, after] of [
      ["Every step", { type: "row_created" }, actions("a"), actions("b")],
      [
        "A file",
        { type: "schedule", every: "day", at: "09:00", timeZone: "UTC" },
        file("Id"),
        file("Title"),
      ],
    ] as const) {
      const as = { name, enabled: false, trigger };
      const { id } = await owner
        .call()
        .automations.create({ ...as, tableId, actions: before });
      await owner
        .call()
        .automations.update({ ...as, automationId: id, actions: after });
      const events = await db
        .selectFrom("auditEvents")
        .select(["oldValue", "newValue"])
        .where("catalogTable", "=", "automations")
        .where(sql<string>`new_value ->> 'id'`, "=", id)
        .execute();
      expect(events).toHaveLength(2);
      expect(JSON.stringify(events)).toContain("https://1.1.1.1/");
      expect(JSON.stringify(events)).not.toContain("k3y");
      // What the trail left out is the automation's own: the change goes back.
      const history = await owner
        .call()
        .catalog.earlier({ kind: "automation", id });
      const now = (
        await owner.call().automations.list({ tableId })
      ).automations.find((item) => item.id === id)?.actions;
      expect(now).toEqual(after);
      await owner.call().catalog.revert({
        kind: "automation",
        id,
        eventId: history.events[0]?.id ?? "",
        field: "actions",
        seen: { actions: now },
      });
      const { automations } = await owner.call().automations.list({ tableId });
      expect(automations.find((item) => item.id === id)?.actions).toEqual(
        before,
      );
    }
  });

  it("puts back only the object its event is of, and only a field the trail lets go back", async () => {
    // A name the owner's base once had, on the trail of a base the editor
    // does not manage.
    await owner.call().catalog.updateBase({ baseId, name: "Codename Atlas" });
    await owner.call().catalog.updateBase({ baseId, name: "Ledger" });
    const theirs = (
      await owner.call().catalog.earlier({ kind: "base", id: baseId })
    ).events.find((event) =>
      event.changes.some((change) => change.before === "Codename Atlas"),
    );
    expect(theirs).toBeDefined();
    // The editor's own base, named in the call, with the owner's event.
    await enrollTotp(editor);
    const mine = (await editor.call().catalog.createBase({ name: "Mine" })).id;
    expect(
      await errorCode(
        editor.call().catalog.revert({
          kind: "base",
          id: mine,
          eventId: theirs?.id ?? "",
          field: "name",
          seen: { name: "Mine" },
        }),
      ),
    ).toBe("revert_unavailable");
    const names = await db
      .selectFrom("bases")
      .select(["id", "name"])
      .where("id", "in", [mine, baseId])
      .execute();
    expect(
      Object.fromEntries(names.map((base) => [base.id, base.name])),
    ).toEqual({ [mine]: "Mine", [baseId]: "Ledger" });
    // Its twin, of the editor's own base, goes back.
    await editor.call().catalog.updateBase({ baseId: mine, name: "Mine 2" });
    const own = (
      await editor.call().catalog.earlier({ kind: "base", id: mine })
    ).events.find((event) =>
      event.changes.some((change) => change.before === "Mine"),
    );
    await editor.call().catalog.revert({
      kind: "base",
      id: mine,
      eventId: own?.id ?? "",
      field: "name",
      seen: { name: "Mine 2" },
    });
    expect(
      (
        await db
          .selectFrom("bases")
          .select("name")
          .where("id", "=", mine)
          .executeTakeFirstOrThrow()
      ).name,
    ).toBe("Mine");

    // A field converted since: its own change is not put back alone.
    const column = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", "title")
      .executeTakeFirstOrThrow();
    const converted = (
      await owner.call().catalog.earlier({ kind: "column", id: column.id })
    ).events.find((event) => event.changes.some((change) => !change.canRevert));
    const held = converted?.changes.find((change) => !change.canRevert);
    expect(held).toBeDefined();
    expect(
      await errorCode(
        owner.call().catalog.revert({
          kind: "column",
          id: column.id,
          eventId: converted?.id ?? "",
          field: held?.field ?? "",
          seen: { [held?.field ?? ""]: held?.after ?? null },
        }),
      ),
    ).toBe("revert_unavailable");
  });
});
