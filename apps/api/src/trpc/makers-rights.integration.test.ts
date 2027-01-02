/**
 * What leaves a base goes out with the rights of whoever made it: a view's
 * public link, a webhook. Someone else who changes it without those rights,
 * a member whose rules hide a field or some rows, or whose role may not
 * publish, never makes it let out more.
 */
import {
  MAX_TABLE_FIELDS,
  type ViewConfig,
  type ViewConfigPatch,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addLocalGroupMember, createLocalGroup } from "../scim/groups.js";
import { withAudit } from "../data/audit-context.js";
import { fakeSmtp } from "../mail.test-helpers.js";
import { runDelivery } from "../outbound/deliveries.js";
import {
  handleWebhookEvent,
  testWebhook,
  webhookDestination,
} from "../webhooks.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const where = (column: string, value: string) => ({
  conjunction: "and" as const,
  conditions: [{ column, op: "is" as const, value }],
});

describe("a view changed by a member who could not make its link", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner: TestBrowser;
  let editor: TestBrowser;
  let visitor: TestBrowser;
  let admin: TestBrowser;
  let tableId = "";
  let baseId = "";
  let groupId = "";
  let ownerId = "";
  let serial = 0;
  const { browser, account, start } = adminBench(
    "narrowed_editor",
    "correct horse battery staple",
  );

  beforeAll(async () => {
    ({ db, close, admin } = await start());
    owner = browser();
    ownerId = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    editor = browser();
    const editorId = await signUpProved(editor, db, account("editor"));
    await enrollTotp(editor);
    visitor = browser();
    baseId = (await owner.call().catalog.createBase({ name: "Staff" })).id;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "People",
        columns: ["title", "team", "salary"].map((name) => ({
          name,
          label: name,
          fieldType: "text" as const,
        })),
      })
    ).id;
    for (const [title, salary] of [
      ["Ana", "100"],
      ["Ben", "900"],
    ] as const) {
      await owner
        .call()
        .rows.insert({ tableId, values: { title, team: "North", salary } });
    }
    groupId = (
      await createLocalGroup(db, ownerId, {
        displayName: "Planners",
        description: null,
      })
    ).id;
    await addLocalGroupMember(db, ownerId, { groupId, userId: editorId });
    await owner
      .call()
      .catalog.setTableRole({ tableId, groupId, role: "editor" });
    await owner.call().catalog.setTableAcl({
      tableId,
      groupId,
      rowFilter: null,
      columns: [
        { column: "title", access: "write" },
        { column: "team", access: "write" },
      ],
    });
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  /** A table whose editors by the group read the rows of one team only. */
  async function ruledByRow() {
    const { id: base } = await owner
      .call()
      .catalog.createBase({ name: "Teams" });
    const { id } = await owner.call().catalog.createTable({
      baseId: base,
      name: "People",
      columns: ["title", "team"].map((name) => ({
        name,
        label: name,
        fieldType: "text" as const,
      })),
    });
    for (const [title, team] of [
      ["Ana", "North"],
      ["Ben", "South"],
    ] as const) {
      await owner.call().rows.insert({ tableId: id, values: { title, team } });
    }
    await owner
      .call()
      .catalog.setTableRole({ tableId: id, groupId, role: "editor" });
    await owner.call().catalog.setTableAcl({
      tableId: id,
      groupId,
      rowFilter: where("team", "North"),
      columns: [],
    });
    return { baseId: base, tableId: id };
  }

  /** A view its owner set. */
  async function viewOf(
    of: string,
    viewType: "grid" | "form",
    config: ViewConfig,
  ) {
    serial += 1;
    const { id: viewId } = await owner.call().catalog.createView({
      tableId: of,
      name: `View ${String(serial)}`,
      viewType,
    });
    await owner.call().catalog.updateView({ viewId, config });
    return viewId;
  }

  const change = (viewId: string, patch: ViewConfigPatch, by = editor) =>
    by.call().catalog.updateView({ viewId, patch });

  /** What whoever holds a link to the view sees. */
  async function linked(viewId: string) {
    const share = await owner.call().catalog.createShare({ viewId });
    const { token } = share;
    return {
      id: share.id,
      rows: async () =>
        (await visitor.call().share.rows({ token, limit: 10 })).rows,
      opened: async () =>
        JSON.stringify(await visitor.call().share.open({ token })),
    };
  }

  it("tells nothing of a field added since to whom a rule hides it, and lets them publish none", async () => {
    const viewId = await viewOf(tableId, "grid", { hiddenFields: ["salary"] });
    const link = await linked(viewId);
    await owner.call().catalog.addColumn({
      tableId,
      column: { name: "bonus", label: "Bonus", fieldType: "text" },
    });
    const seenBy = async (who: TestBrowser) => {
      const listed = await who.call().catalog.shares({ viewId });
      return {
        waiting: listed.shares.flatMap((share) => share.waiting),
        mayShowFields: listed.mayShowFields,
      };
    };
    const { waiting, mayShowFields } = await seenBy(owner);
    expect(waiting.map((field) => field.label)).toEqual(["Bonus"]);
    expect(mayShowFields).toBe(true);
    expect(await seenBy(editor)).toEqual({ waiting: [], mayShowFields: false });
    expect(
      await errorCode(
        editor.call().catalog.showFieldsOnShare({
          shareId: link.id,
          fields: waiting.map((field) => field.id),
        }),
      ),
    ).toBe("view_linked");
    expect(await link.opened()).not.toContain("bonus");
    await owner.call().catalog.deleteColumn({ tableId, name: "bonus" });
    await owner.call().catalog.revokeShare({ shareId: link.id });
  });

  it("leaves what a view's link shows to those who could make that link", async () => {
    const byField = await viewOf(tableId, "grid", {
      filter: where("salary", "100"),
      hiddenFields: ["salary"],
    });
    const form = await viewOf(tableId, "form", {
      form: { fields: [{ column: "title" }] },
    });
    const teams = await ruledByRow();
    const byRow = await viewOf(teams.tableId, "grid", {
      filter: where("team", "North"),
    });
    for (const viewId of [byField, form, byRow]) {
      const link = await linked(viewId);
      const before = await link.opened();
      for (const patch of [
        { filter: null },
        { filter: where("title", "Ben") },
        { filtersDisabled: true },
        { hiddenFields: [] },
        { hiddenFields: ["team"] },
        { form: null },
        { form: { title: "Ask" } },
      ]) {
        const answer = await errorCode(change(viewId, patch));
        // What the view did not hold, taken away, changes nothing.
        expect(["view_linked", "access_denied", "ok"]).toContain(answer);
        expect(await link.opened()).toBe(before);
      }
      expect(
        await errorCode(change(viewId, { filtersDisabled: true })),
      ).not.toBe("ok");
      // What arranges it stays theirs to change.
      await change(viewId, {
        rowHeight: "tall",
        sort: [{ column: "title", direction: "desc" }],
      });
      // Once the link is gone, the view is theirs again.
      await owner.call().catalog.revokeShare({ shareId: link.id });
      await change(viewId, { hiddenFields: ["title"] });
    }

    // An editor no rule narrows could make the link: they change it.
    const whole = browser();
    const wholeId = await signUpProved(whole, db, account("whole"));
    await enrollTotp(whole);
    await joinBase(db, {
      baseId: teams.baseId,
      userId: wholeId,
      role: "editor",
    });
    const open = await viewOf(teams.tableId, "grid", {
      filter: where("team", "North"),
    });
    const link = await linked(open);
    expect(await link.rows()).toHaveLength(1);
    await change(open, { filter: null }, whole);
    expect(await link.rows()).toHaveLength(2);
  });

  it("asks the right to publish of who changes what a link shows", async () => {
    const role = await admin.call().admin.roles.create({
      name: "Arranger",
      permissions: ["rows.read", "views.manage"],
    });
    const arranger = browser();
    const arrangerId = await signUpProved(arranger, db, account("arranger"));
    await enrollTotp(arranger);
    await joinBase(db, { baseId, userId: arrangerId, role: "reader" });
    await owner.call().catalog.grant({
      baseId,
      email: account("arranger").email,
      role: role.id,
    });
    const viewId = await viewOf(tableId, "grid", {
      filter: where("title", "Ana"),
    });
    await change(viewId, { filter: where("title", "Ben") }, arranger);
    const link = await linked(viewId);
    expect(await errorCode(change(viewId, { filter: null }, arranger))).toBe(
      "view_linked",
    );
    expect((await link.rows()).map((row) => row.title)).toEqual(["Ben"]);
  });

  it("keeps hidden the field a view hides, whatever list of fields they save", async () => {
    const viewId = await viewOf(tableId, "grid", { hiddenFields: ["salary"] });
    const names = Array.from(
      { length: MAX_TABLE_FIELDS },
      (_, index) => `f${String(index)}`,
    );
    expect(await errorCode(change(viewId, { hiddenFields: names }))).toBe(
      "invalid_view",
    );
    for (const hiddenFields of [["team"], [], null]) {
      await change(viewId, { hiddenFields });
    }
    const [row] = await (await linked(viewId)).rows();
    expect(row).toMatchObject({ title: "Ana", team: "North" });
    expect(row).not.toHaveProperty("salary");
  });

  it("keeps out the rows a condition on the field keeps out", async () => {
    const viewId = await viewOf(tableId, "grid", {
      filter: where("salary", "100"),
    });
    expect(await errorCode(change(viewId, { filtersDisabled: true }))).toBe(
      "access_denied",
    );
    await change(viewId, { filter: null });
    const rows = await (await linked(viewId)).rows();
    expect(rows.map((row) => row.title)).toEqual(["Ana"]);
    // A filter they see whole, they may set aside.
    const open = await viewOf(tableId, "grid", {
      filter: where("title", "Ana"),
    });
    await change(open, { filtersDisabled: true });
    expect(await (await linked(open)).rows()).toHaveLength(2);
  });

  it("keeps a form's list of fields to those they see, once emptied", async () => {
    for (const form of [null, { fields: [] }, { title: "Ask", fields: null }]) {
      const viewId = await viewOf(tableId, "form", {
        form: { fields: [{ column: "title" }] },
      });
      await change(viewId, { form });
      const opened = await (await linked(viewId)).opened();
      expect(opened).toContain("team");
      expect(opened).not.toContain("salary");
    }
  });

  it("shows and puts back an earlier version only to who sees every field", async () => {
    const viewId = await viewOf(tableId, "grid", {
      filter: where("salary", "100"),
    });
    const earlier = { kind: "view" as const, id: viewId };
    expect(await errorCode(editor.call().catalog.earlier(earlier))).toBe(
      "access_denied",
    );
    // The list of views says it, so that the page offers it to no one else.
    const seesAll = async (by: TestBrowser) =>
      (await by.call().catalog.views({ tableId })).seesEveryField;
    expect([await seesAll(owner), await seesAll(editor)]).toEqual([
      true,
      false,
    ]);
    const { events } = await owner.call().catalog.earlier(earlier);
    const eventId = events[0]?.id ?? "";
    expect(eventId).not.toBe("");
    expect(
      await errorCode(
        editor.call().catalog.revert({
          ...earlier,
          eventId,
          field: "config",
          seen: { config: {} },
        }),
      ),
    ).toBe("access_denied");
  });

  it("puts back no earlier filter of a linked view by who could not link it", async () => {
    const { tableId: people } = await ruledByRow();
    const viewId = await viewOf(people, "grid", {});
    await owner.call().catalog.updateView({
      viewId,
      config: { filter: where("team", "North") },
    });
    const link = await linked(viewId);
    const earlier = { kind: "view" as const, id: viewId };
    const { events } = await editor.call().catalog.earlier(earlier);
    const eventId = events[0]?.id ?? "";
    const { views } = await editor.call().catalog.views({ tableId: people });
    const seen = { config: views.find((view) => view.id === viewId)?.config };
    const revert = (by: TestBrowser) =>
      errorCode(
        by
          .call()
          .catalog.revert({ ...earlier, eventId, field: "config", seen }),
      );
    expect(await revert(editor)).toBe("view_linked");
    expect(await link.rows()).toHaveLength(1);
    expect(await revert(owner)).toBe("ok");
    expect(await link.rows()).toHaveLength(2);
  });

  it("sends a webhook's rows as whoever last said what it sends", async () => {
    const { tableId: people } = await ruledByRow();
    const role = await admin.call().admin.roles.create({
      name: "Hook keeper",
      permissions: ["rows.read", "data.export", "webhooks.manage"],
    });
    await owner
      .call()
      .catalog.setTableRole({ tableId: people, groupId, role: role.id });
    const { id: webhookId } = await owner.call().catalog.createWebhook({
      tableId: people,
      kind: "smtp",
      target: "ops@example.org",
      events: ["insert"],
      includeValues: true,
      filter: where("team", "North"),
    });
    /** How many messages a row of each team makes. */
    const sent = async () => {
      const before = await count();
      for (const team of ["North", "South"]) {
        const row = await owner
          .call()
          .rows.insert({ tableId: people, values: { title: "Cy", team } });
        await handleWebhookEvent(
          { db, key: new Map() as never, smtp: {}, log: () => undefined },
          { tableId: people, rowId: row.id, event: "insert" } as never,
        );
      }
      return (await count()) - before;
    };
    const count = async () =>
      (
        await db
          .selectFrom("deliveries")
          .select("id")
          .where("webhookId", "=", webhookId)
          .execute()
      ).length;
    expect(await sent()).toBe(1);
    // Switched off and on, it stays its maker's.
    const hooks = editor.call().catalog;
    await hooks.updateWebhook({ webhookId, active: false });
    await hooks.updateWebhook({ webhookId, active: true });
    await owner.call().catalog.updateWebhook({ webhookId, filter: null });
    expect(await sent()).toBe(2);
    // Told by someone else what to send, it sends what they may take out.
    await hooks.updateWebhook({ webhookId, filter: null });
    expect(await sent()).toBe(1);
  });

  describe("a webhook's delivery kept, then sent for another maker", () => {
    let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
    let keeperRole = "";
    let people = "";
    let rows: Record<"north" | "south", string>;
    let hooks = 0;

    beforeAll(async () => {
      smtp = await fakeSmtp();
      ({ id: keeperRole } = await admin.call().admin.roles.create({
        name: "Delivery keeper",
        permissions: [
          "rows.read",
          "data.export",
          "webhooks.manage",
          "rows.comment",
        ],
      }));
      ({ tableId: people } = await ruledByRow());
      await owner.call().catalog.addColumn({
        tableId: people,
        column: { name: "salary", label: "Salary", fieldType: "text" },
      });
      await owner
        .call()
        .catalog.setTableRole({ tableId: people, groupId, role: keeperRole });
      await rules(where("team", "North"));
      const made = async (team: string) =>
        (
          await owner.call().rows.insert({
            tableId: people,
            values: { title: "Cy", team, salary: "91234" },
          })
        ).id;
      rows = { north: await made("North"), south: await made("South") };
    });

    afterAll(() => smtp.close());

    /** What the editor's group reads: no salary, and the rows of `rowFilter`. */
    const rules = (rowFilter: ReturnType<typeof where> | null) =>
      owner.call().catalog.setTableAcl({
        tableId: people,
        groupId,
        rowFilter,
        columns: [
          { column: "title", access: "read" },
          { column: "team", access: "read" },
          { column: "salary", access: "hide" },
        ],
      });

    /** A webhook its owner made, and what it was to send when it failed. */
    async function kept(event: Record<string, unknown>) {
      hooks += 1;
      const target = `hook-${String(hooks)}@example.org`;
      const { id: webhookId } = await owner.call().catalog.createWebhook({
        tableId: people,
        kind: "smtp",
        target,
        events: ["insert", "update", "delete", "comment"],
        includeValues: true,
      });
      await handleWebhookEvent(
        { db, key: new Map() as never, smtp: {}, log: () => undefined },
        { tableId: people, ...event } as never,
      );
      const delivery = await db
        .selectFrom("deliveries")
        .select("id")
        .where("webhookId", "=", webhookId)
        .executeTakeFirstOrThrow();
      // Those of the tests before it hear of the same event.
      await owner.call().catalog.updateWebhook({ webhookId, active: false });
      await owner.call().catalog.updateWebhook({ webhookId, active: true });
      return { webhookId, deliveryId: delivery.id, target };
    }

    /** One attempt, the relay answering: what it mailed, or why it did not. */
    async function attempt(deliveryId: string, target: string) {
      await runDelivery(
        db,
        {
          webhook: webhookDestination({
            db,
            key: new Map() as never,
            smtp: {
              SMTP_HOST: "127.0.0.1",
              SMTP_PORT: smtp.port,
              SMTP_FROM: "grid@example.org",
            },
            log: () => undefined,
          }),
        },
        deliveryId,
      );
      const { status, error } = await db
        .selectFrom("deliveries")
        .select(["status", "error"])
        .where("id", "=", deliveryId)
        .executeTakeFirstOrThrow();
      if (status !== "success") return { status, error };
      const { data } = await smtp.next(target);
      return JSON.parse(data.slice(data.indexOf("{"))) as Record<
        string,
        unknown
      >;
    }

    const refused = { status: "failed", error: "Not told any more" };

    it("keeps from who gave it another address the field a rule hides from them", async () => {
      const { webhookId, deliveryId } = await kept({
        rowId: rows.north,
        event: "update",
        columns: ["title", "salary"],
      });
      const mine = "mine@example.org";
      await editor.call().catalog.updateWebhook({ webhookId, target: mine });
      // Given up, then asked for again by them: the same is held to.
      await db
        .updateTable("deliveries")
        .set({ status: "failed", finishedAt: new Date() })
        .where("id", "=", deliveryId)
        .execute();
      await editor.call().catalog.retryDelivery({ deliveryId });
      const sent = await attempt(deliveryId, mine);
      expect(sent).toMatchObject({
        changed: ["title"],
        row: { id: rows.north },
      });
      expect(sent).not.toHaveProperty("row.fields.salary");
      expect(sent).toHaveProperty("row.fields.title", "Cy");
      const [last] = await db
        .selectFrom("deliveries")
        .select("payload")
        .where("id", "=", deliveryId)
        .execute();
      expect(last?.payload).toBeNull();
    });

    it("sends its maker, unchanged, what it kept, the row gone since", async () => {
      const row = await owner.call().rows.insert({
        tableId: people,
        values: { title: "Di", team: "South", salary: "91234" },
      });
      const { deliveryId, target } = await kept({
        rowId: row.id,
        event: "insert",
      });
      await owner.call().rows.deleteMany({ tableId: people, rowIds: [row.id] });
      expect(await attempt(deliveryId, target)).toMatchObject({
        row: { fields: { title: "Di", team: "South", salary: "91234" } },
      });
    });

    it.each([
      [
        "a row their rule keeps from them",
        () => ({ rowId: rows.south, event: "insert" }),
      ],
      [
        "a change of a field hidden from them alone",
        () => ({ rowId: rows.north, event: "update", columns: ["salary"] }),
      ],
      [
        "a deletion, which their rule cannot be asked about",
        () => ({ rowId: rows.north, event: "delete" }),
      ],
    ])("sends another maker nothing of %s", async (_what, event) => {
      const { webhookId, deliveryId, target } = await kept(event());
      await editor.call().catalog.updateWebhook({ webhookId, target });
      expect(await attempt(deliveryId, target)).toEqual(refused);
    });

    it("sends another maker the row of a test as they read it, and none kept from them", async () => {
      /** A test of its owner that failed, then given to the editor and sent again. */
      const again = async (team: string) => {
        hooks += 1;
        const target = `hook-${String(hooks)}@example.org`;
        const { id: webhookId } = await owner.call().catalog.createWebhook({
          tableId: people,
          kind: "smtp",
          target,
          events: ["update"],
          filter: {
            conjunction: "and",
            conditions: [
              ...where("team", team).conditions,
              ...where("title", "Cy").conditions,
            ],
          },
          includeValues: true,
        });
        await testWebhook(
          { db, key: new Map() as never, smtp: {}, log: () => undefined },
          webhookId,
        );
        const { id: deliveryId, payload } = await db
          .selectFrom("deliveries")
          .select(["id", "payload"])
          .where("webhookId", "=", webhookId)
          .executeTakeFirstOrThrow();
        expect(payload).toMatchObject({ row: { fields: { salary: "91234" } } });
        await editor.call().catalog.updateWebhook({ webhookId, target });
        await editor.call().catalog.retryDelivery({ deliveryId });
        return attempt(deliveryId, target);
      };
      const sent = await again("North");
      expect(sent).toMatchObject({ event: "test", rowId: rows.north });
      expect(sent).toHaveProperty("row.fields.title", "Cy");
      expect(sent).not.toHaveProperty("row.fields.salary");
      expect(await again("South")).toEqual(refused);
    });

    it("sends another maker a deletion where no rule keeps rows from them", async () => {
      await rules(null);
      const { webhookId, deliveryId, target } = await kept({
        rowId: rows.south,
        event: "delete",
      });
      await editor.call().catalog.updateWebhook({ webhookId, target });
      expect(await attempt(deliveryId, target)).toMatchObject({
        event: "delete",
        rowId: rows.south,
      });
      await rules(where("team", "North"));
    });

    it("sends another maker a comment on the row, and none on a field hidden from them", async () => {
      const said = async (field?: string) => {
        const { id } = await owner.call().rows.addComment({
          tableId: people,
          rowId: rows.north,
          body: "Look",
          ...(field ? { field } : {}),
        });
        const { webhookId, deliveryId, target } = await kept({
          rowId: rows.north,
          event: "comment",
          comment: { id },
        });
        await editor.call().catalog.updateWebhook({ webhookId, target });
        return attempt(deliveryId, target);
      };
      expect(await said()).toMatchObject({ comment: { text: "Look" } });
      expect(await said("salary")).toEqual(refused);
    });

    it("sends no value it was told since to leave out, a comment's words included", async () => {
      const about = { rowId: rows.north };
      const { id } = await owner
        .call()
        .rows.addComment({ tableId: people, ...about, body: "Look" });
      const inserted = await kept({ ...about, event: "insert" });
      const said = await kept({ ...about, event: "comment", comment: { id } });
      for (const { webhookId } of [inserted, said]) {
        await owner
          .call()
          .catalog.updateWebhook({ webhookId, includeValues: false });
      }
      expect(await attempt(inserted.deliveryId, inserted.target)).toMatchObject(
        { event: "insert", rowId: rows.north, row: null },
      );
      const comment = await attempt(said.deliveryId, said.target);
      expect(comment.row).toBeNull();
      expect(comment.comment).toEqual({ id, replyTo: null, field: null });
    });

    it("tells nothing once its maker's account is erased, of what comes nor of what waits", async () => {
      const waiting = await kept({ rowId: rows.north, event: "insert" });
      const { webhookId, target } = waiting;
      await owner
        .call()
        .catalog.updateWebhook({ webhookId, filter: where("team", "North") });
      // What an erasure leaves of its maker.
      await withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
        tx
          .updateTable("webhooks")
          .set({ createdBy: null })
          .where("id", "=", webhookId)
          .execute(),
      );
      const made = () =>
        db
          .selectFrom("deliveries")
          .select("id")
          .where("webhookId", "=", webhookId)
          .execute();
      const before = await made();
      const tell = async () => {
        for (const event of [
          { rowId: rows.north, event: "insert" },
          { rowId: rows.south, event: "insert" },
          { rowId: rows.north, event: "update", columns: ["salary"] },
          { rowId: rows.north, event: "delete" },
          { event: "import", count: 2 },
        ]) {
          await handleWebhookEvent(
            { db, key: new Map() as never, smtp: {}, log: () => undefined },
            { tableId: people, ...event } as never,
          );
        }
      };
      await tell();
      expect(await made()).toEqual(before);
      expect(await attempt(waiting.deliveryId, target)).toEqual(refused);
      // Saved again, it is theirs who saved it.
      await owner
        .call()
        .catalog.updateWebhook({ webhookId, filter: where("team", "North") });
      await tell();
      expect((await made()).length).toBeGreaterThan(before.length);
      await owner.call().catalog.updateWebhook({ webhookId, active: false });
    });

    it("sends nothing while its table or its base is in the trash", async () => {
      const mine = await kept({ rowId: rows.north, event: "insert" });
      const trashed = (table: "bases" | "dataTables", deletedAt: Date | null) =>
        withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
          tx
            .updateTable(table)
            .set({ deletedAt })
            .where(
              "id",
              "=",
              table === "bases"
                ? tx
                    .selectFrom("dataTables")
                    .select("baseId")
                    .where("id", "=", people)
                : people,
            )
            .execute(),
        );
      for (const table of ["bases", "dataTables"] as const) {
        await trashed(table, new Date());
        expect(await attempt(mine.deliveryId, mine.target)).toEqual(refused);
        await trashed(table, null);
        await owner
          .call()
          .catalog.retryDelivery({ deliveryId: mine.deliveryId });
      }
      expect(await attempt(mine.deliveryId, mine.target)).toMatchObject({
        row: { id: rows.north },
      });
    });

    it("stops with its maker's right to take the rows out", async () => {
      const { webhookId, deliveryId, target } = await kept({
        rowId: rows.north,
        event: "insert",
      });
      await editor.call().catalog.updateWebhook({ webhookId, target });
      await owner
        .call()
        .catalog.setTableRole({ tableId: people, groupId, role: "reader" });
      expect(await attempt(deliveryId, target)).toEqual(refused);
      await owner
        .call()
        .catalog.setTableRole({ tableId: people, groupId, role: keeperRole });
    });
  });
});
