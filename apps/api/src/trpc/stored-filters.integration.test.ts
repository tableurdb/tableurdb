import { randomBytes } from "node:crypto";
import { keyRing } from "../auth/key-ring.js";
/**
 * What a view, a link, a feed, a link field or a webhook lets out never
 * grows because something its filter depends on changed or went: a field
 * converted, a formula written anew, two options merged, a field in the trash
 * or deleted for good, a setting stored that no longer reads. It shows no
 * row, and says why to whoever may change it. An option renamed is followed.
 */
import { tmpdir } from "node:os";
import type { Database } from "@tableurdb/db";
import { TRPCError } from "@trpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requestActor } from "../auth/access.js";
import { createApiToken } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { freeFormerNames } from "../data/former-fields.test-helpers.js";
import { calendarFeedDocument } from "../data/calendar-feeds.js";
import { DiskStore } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import { type JobRow, runJob } from "../jobs.js";
import { registry } from "../observability.js";
import { addLocalGroupMember, createLocalGroup } from "../scim/groups.js";
import { listRecords } from "../public-api/operations.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { handleWebhookEvent } from "../webhooks.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import { describeTRPCError } from "./map-error.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const DAY = 86_400_000;

type Value = string | boolean;
type Condition = { column: string; op: "is" | "is_not"; value: Value };

const where = (...conditions: Condition[]) => ({
  conjunction: "and" as const,
  conditions,
});

describe("a stored filter whose field changed or went", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner: TestBrowser;
  let keeper: TestBrowser;
  let visitor: TestBrowser;
  let baseId = "";
  let ownerId = "";
  let keeperId = "";
  const { browser, account, start } = adminBench("stored_filters", PASSWORD);
  let serial = 0;

  beforeAll(async () => {
    const bench = await start();
    ({ db, close } = bench);
    owner = browser();
    ownerId = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Cases" })).id;
    // A made role that may change fields, and neither views nor links.
    const role = await bench.admin.call().admin.roles.create({
      name: "Field keeper",
      permissions: ["rows.read", "schema.manage"],
    });
    keeper = browser();
    keeperId = await signUpProved(keeper, db, account("keeper"));
    await enrollTotp(keeper);
    await joinBase(db, { baseId, userId: keeperId, role: "viewer" });
    await owner.call().catalog.grant({
      baseId,
      email: account("keeper").email,
      role: role.id,
    });
    visitor = browser();
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  /** A table, its rows, and a view of it filtered on `secret`, shared. */
  async function shared(input: {
    secret: {
      fieldType: "text" | "number" | "boolean" | "single_select";
      config?: Record<string, unknown>;
    };
    values: Value[];
    filter: Condition;
    hiddenFields?: string[];
  }) {
    serial += 1;
    const { id } = await owner.call().catalog.createTable({
      baseId,
      name: `Cases ${String(serial)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        {
          name: "secret",
          label: "Secret",
          fieldType: input.secret.fieldType,
          ...(input.secret.config ? { config: input.secret.config } : {}),
        },
      ],
    });
    for (const [index, secret] of input.values.entries()) {
      await owner.call().rows.insert({
        tableId: id,
        values: { title: `Case ${String(index + 1)}`, secret },
      });
    }
    const view = await owner
      .call()
      .catalog.createView({ tableId: id, name: "Public", viewType: "grid" });
    await owner.call().catalog.updateView({
      viewId: view.id,
      config: {
        filter: where(input.filter),
        ...(input.hiddenFields ? { hiddenFields: input.hiddenFields } : {}),
      },
    });
    const { token } = await owner
      .call()
      .catalog.createShare({ viewId: view.id });
    return { id, viewId: view.id, token };
  }

  const shown = async (token: string) =>
    (await visitor.call().share.rows({ token, limit: 100 })).rows.length;
  const refusal = (token: string) =>
    errorCode(visitor.call().share.rows({ token, limit: 100 }));
  const page = (tableId: string, viewId: string) =>
    owner.call().rows.read({ tableId, viewId, limit: 100 });
  const unreadable = async (tableId: string, viewId: string) =>
    (await owner.call().catalog.views({ tableId })).views.find(
      (view) => view.id === viewId,
    )?.config.unreadable;

  /** The nightly purge, run now for fields in the trash for 90 days. */
  async function purgeTrash(tableId: string, name: string) {
    await withAudit(db, { userId: keeperId, source: "web" }, (tx) =>
      tx
        .updateTable("dataColumns")
        .set({ deletedAt: new Date(Date.now() - 90 * DAY) })
        .where("tableId", "=", tableId)
        .where("name", "=", name)
        .execute(),
    );
    await purgeDue();
  }

  /** The same for a table. */
  async function purgeTable(id: string) {
    await withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
      tx
        .updateTable("dataTables")
        .set({ deletedAt: new Date(Date.now() - 90 * DAY) })
        .where("id", "=", id)
        .execute(),
    );
    await purgeDue();
  }

  async function purgeDue() {
    const job: JobRow = await db
      .insertInto("jobs")
      .values({
        kind: "trash_purge",
        userId: null,
        input: JSON.stringify({ due: true }),
        status: "running",
        attempts: 1,
        startedAt: new Date(),
        leaseUntil: new Date(Date.now() + 60_000),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const { bus } = recordingBus();
    const files = new DiskStore(tmpdir());
    const log = () => undefined;
    const done = await runJob(
      { db, bus, files, log },
      job,
      jobRunners({ db, bus, files, log }).trash_purge,
      new AbortController().signal,
    );
    expect(done?.status).toBe("done");
    // What named it is asked to take up nothing by itself.
    await freeFormerNames(db);
  }

  describe("by a role that may change fields, not views", () => {
    it("may not change the view itself", async () => {
      const { id, viewId } = await shared({
        secret: { fieldType: "boolean" },
        values: [false],
        filter: { column: "secret", op: "is", value: false },
      });
      expect(
        await errorCode(
          keeper.call().catalog.updateView({ viewId, config: {} }),
        ),
      ).toBe("access_denied");
      expect(
        await errorCode(keeper.call().catalog.createShare({ viewId })),
      ).toBe("access_denied");
      expect(id).not.toBe("");
    });

    it("converting the field a link filters on shows no more rows", async () => {
      const { id, viewId, token } = await shared({
        secret: { fieldType: "text" },
        values: ["no", "no", "yes"],
        filter: { column: "secret", op: "is", value: "no" },
      });
      expect(await shown(token)).toBe(2);
      // Asked first, the conversion names the view it stops.
      const preview = await keeper.call().catalog.previewConversion({
        tableId: id,
        name: "secret",
        fieldType: "boolean",
      });
      expect(preview.views.map((view) => view.name)).toEqual(["Public"]);
      const conversion = {
        tableId: id,
        name: "secret",
        fieldType: "boolean",
      } as const;
      // Refused to whoever may not change the filter; it holds after others.
      expect(
        await errorCode(keeper.call().catalog.updateColumn(conversion)),
      ).toBe("field_in_shared_filter");
      expect(await shown(token)).toBe(2);
      await owner.call().catalog.updateColumn(conversion);
      expect(await refusal(token)).toBe("invalid_filter");
      const read = await page(id, viewId);
      expect(read.rows).toEqual([]);
      expect(read.viewFilterBroken).toBe("changed");
    });

    const options = (...names: string[]) =>
      names.map((name) => ({ name, color: "gray" as const }));
    const cases = (filter: Condition) =>
      shared({
        secret: {
          fieldType: "single_select",
          config: { options: options("Open", "Restricted") },
        },
        values: ["Open", "Open", "Restricted"],
        filter,
      });
    const rename = (
      who: TestBrowser,
      tableId: string,
      names: string[],
      ...pairs: Array<[string, string]>
    ) =>
      errorCode(
        who.call().catalog.updateColumn({
          tableId,
          name: "secret",
          config: { options: options(...names) },
          optionRenames: pairs.map(([from, to]) => ({ from, to })),
        }),
      );

    it("an option renamed is followed: a link shows the rows it showed", async () => {
      for (const filter of [
        { column: "secret", op: "is_not", value: "Restricted" },
        { column: "secret", op: "is", value: "Open" },
      ] as const) {
        const { id, viewId, token } = await cases(filter);
        expect(await shown(token)).toBe(2);
        const swap = await rename(
          keeper,
          id,
          ["Open", "Restricted"],
          ["Open", "Restricted"],
          ["Restricted", "Open"],
        );
        expect(swap).toBe("ok");
        expect(await shown(token)).toBe(2);
        expect(
          await rename(
            keeper,
            id,
            ["Public", "Closed"],
            ["Restricted", "Public"],
            ["Open", "Closed"],
          ),
        ).toBe("ok");
        const read = await page(id, viewId);
        expect(read.viewFilterBroken).toBeUndefined();
        expect(read.rows.map((row) => row.secret)).toEqual([
          "Public",
          "Public",
        ]);
        expect(await shown(token)).toBe(2);
      }
    });

    it("an option merged into another shows no more rows by a link", async () => {
      for (const [filter, names] of [
        [{ column: "secret", op: "is", value: "Open" }, ["Open"]],
        [
          { column: "secret", op: "is_not", value: "Restricted" },
          ["Open", "Restricted"],
        ],
      ] as const) {
        const { id, token } = await cases(filter);
        expect(
          await rename(keeper, id, [...names], ["Restricted", "Open"]),
        ).toBe("ok");
        expect(await refusal(token)).toBe("invalid_filter");
      }
    });

    it("an option merged by who may write every row joins those a link shows", async () => {
      const { id, token } = await cases({
        column: "secret",
        op: "is",
        value: "Open",
      });
      expect(await rename(owner, id, ["Open"], ["Restricted", "Open"])).toBe(
        "ok",
      );
      expect(await shown(token)).toBe(3);
    });

    /** A formula of `secret`, and a link that shows the rows it says yes on. */
    async function byFormula() {
      const made = await cases({ column: "secret", op: "is", value: "Open" });
      for (const [name, formulaSource] of [
        ["open", 'IF({secret} = "Open", "yes", "no")'],
        ["said", "{open}"],
        ["other", "UPPER({title})"],
      ] as const) {
        await owner.call().catalog.addColumn({
          tableId: made.id,
          name,
          label: name,
          fieldType: "formula",
          formulaSource,
        });
      }
      await owner.call().catalog.updateView({
        viewId: made.viewId,
        config: { filter: where({ column: "said", op: "is", value: "yes" }) },
      });
      return made;
    }
    const define = (who: TestBrowser, tableId: string, name: string) =>
      errorCode(
        who.call().catalog.updateColumn({
          tableId,
          name,
          formulaSource: '"yes"',
        }),
      );

    it("changes no formula a link's filter reads, straight or through another", async () => {
      const { id, token } = await byFormula();
      expect(await shown(token)).toBe(2);
      for (const name of ["said", "open"]) {
        expect(await define(keeper, id, name)).toBe("field_in_shared_filter");
      }
      expect(
        await errorCode(
          keeper.call().catalog.updateColumn({
            tableId: id,
            name: "secret",
            fieldType: "number",
          }),
        ),
      ).toBe("field_in_shared_filter");
      expect(await shown(token)).toBe(2);
      // What no filter reads, how a field is named, and the options stay theirs.
      expect(await define(keeper, id, "other")).toBe("ok");
      expect(
        await errorCode(
          keeper.call().catalog.updateColumn({
            tableId: id,
            name: "said",
            label: "Said aloud",
          }),
        ),
      ).toBe("ok");
      // Whoever may change the filter changes the formula it reads.
      expect(await define(owner, id, "said")).toBe("ok");
      expect(await shown(token)).toBe(3);
    });

    it("merges no options a link's filter reads through a formula", async () => {
      const { id, token } = await byFormula();
      expect(await rename(keeper, id, ["Open"], ["Restricted", "Open"])).toBe(
        "field_in_shared_filter",
      );
      expect(await shown(token)).toBe(2);
      expect(await rename(owner, id, ["Open"], ["Restricted", "Open"])).toBe(
        "ok",
      );
      expect(await shown(token)).toBe(3);
    });

    it("changes no formula that says which rows a rollup counts for a link", async () => {
      const { id } = await byFormula();
      const call = owner.call();
      const { id: holders } = await call.catalog.createTable({
        baseId,
        name: `Counted ${String(serial)}`,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      await call.catalog.addRelation({
        tableId: holders,
        name: "link",
        kind: "many_to_many",
        targetTableId: id,
      });
      const { rows } = await call.rows.read({ tableId: id, limit: 10 });
      for (const linked of rows) {
        const row = await call.rows.insert({
          tableId: holders,
          values: { title: "Holder" },
        });
        await call.rows.setLinks({
          tableId: holders,
          rowId: row.id,
          column: "link",
          targetIds: [linked.id],
        });
      }
      await call.catalog.addRollup({
        tableId: holders,
        name: "open_cases",
        label: "Open cases",
        relation: "link",
        target: "title",
        fn: "count",
        filter: where({ column: "other", op: "is_not", value: "CASE 3" }),
      });
      const view = await call.catalog.createView({
        tableId: holders,
        name: "With one",
        viewType: "grid",
      });
      await call.catalog.updateView({
        viewId: view.id,
        config: {
          filter: where({ column: "open_cases", op: "is", value: "1" }),
        },
      });
      const { token } = await call.catalog.createShare({ viewId: view.id });
      expect(await shown(token)).toBe(2);
      expect({
        answer: await define(keeper, id, "other"),
        shown: await shown(token),
      }).toEqual({ answer: "field_in_shared_filter", shown: 2 });
    });

    it("changes no formula that says which rows a form offers by its link", async () => {
      const { id } = await byFormula();
      const { catalog } = owner.call();
      const { id: visits } = await catalog.createTable({
        baseId,
        name: `Visits ${String(serial)}`,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      await catalog.addRelation({
        tableId: visits,
        name: "case",
        kind: "one_to_many",
        targetTableId: id,
      });
      const choose = (selectFrom: object) =>
        catalog.updateColumn({
          tableId: visits,
          name: "case",
          config: { selectFrom },
        });
      const chosen = where({ column: "other", op: "is_not", value: "CASE 3" });
      const view = await catalog.createView({
        tableId: id,
        name: "Taken",
        viewType: "grid",
      });
      await catalog.updateView({
        viewId: view.id,
        config: { filter: chosen },
      });
      const form = await catalog.createView({
        tableId: visits,
        name: "Ask",
        viewType: "form",
        config: { form: { fields: [{ column: "case" }] } },
      });
      const { id: shareId, token } = await catalog.createShare({
        viewId: form.id,
      });
      const offered = async () =>
        (await visitor.call().share.linkRows({ token, column: "case" })).rows
          .length;
      // By a view of the cases, or by the field's own filter.
      for (const selectFrom of [{ view: view.id }, { filter: chosen }]) {
        await choose(selectFrom);
        expect(await offered()).toBe(2);
        expect(await define(keeper, id, "other")).toBe(
          "field_in_shared_filter",
        );
        expect(await offered()).toBe(2);
      }
      await catalog.revokeShare({ shareId });
      expect(await define(keeper, id, "other")).toBe("ok");
    });

    it("changes it once the link is gone, unless a webhook's filter reads it", async () => {
      const { id, viewId } = await byFormula();
      const share = await db
        .selectFrom("delegatedAccesses")
        .select("id")
        .where("viewId", "=", viewId)
        .executeTakeFirstOrThrow();
      await owner.call().catalog.revokeShare({ shareId: share.id });
      expect(await define(keeper, id, "said")).toBe("ok");
      await owner.call().catalog.createWebhook({
        tableId: id,
        kind: "smtp",
        target: "desk@example.org",
        events: ["insert"],
        filter: where({ column: "open", op: "is", value: "yes" }),
      });
      expect(await define(keeper, id, "open")).toBe("field_in_shared_filter");
    });

    it("changes no formula that says which rows an automation sends out", async () => {
      const { id, viewId } = await byFormula();
      const call = owner.call();
      const share = await db
        .selectFrom("delegatedAccesses")
        .select("id")
        .where("viewId", "=", viewId)
        .executeTakeFirstOrThrow();
      await call.catalog.revokeShare({ shareId: share.id });
      const { id: desk } = await call.catalog.createTable({
        baseId,
        name: `Desk ${String(serial)}`,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      const open = where({ column: "open", op: "is", value: "yes" });
      const mail = {
        type: "send_email" as const,
        to: "desk@example.org",
        subject: "Case",
        body: "{{title}}",
      };
      const keep = {
        type: "update_record" as const,
        values: { title: "Seen" },
      };
      type Made = Parameters<typeof call.automations.create>[0];
      const held: Array<Pick<Made, "tableId" | "trigger" | "actions">> = [
        {
          tableId: id,
          trigger: { type: "enters_filter", filter: open },
          actions: [mail],
        },
        {
          tableId: id,
          trigger: { type: "row_created" },
          actions: [{ type: "branch", when: open, then: [mail] }],
        },
        {
          tableId: desk,
          trigger: { type: "row_created" },
          actions: [
            {
              type: "for_each",
              tableId: id,
              filter: open,
              limit: 10,
              actions: [mail],
            },
          ],
        },
      ];
      for (const parts of held) {
        const made = await call.automations.create({ name: "Tell", ...parts });
        expect(await define(keeper, id, "open")).toBe("field_in_shared_filter");
        expect(await define(keeper, id, "other")).toBe("ok");
        await call.automations.delete({ automationId: made.id });
      }
      // One that marks its rows chooses what a link of theirs may filter on;
      // one that tells people of the base holds nobody back.
      const mark = await call.automations.create({
        tableId: id,
        name: "Mark",
        trigger: { type: "enters_filter", filter: open },
        actions: [keep],
      });
      expect(await define(keeper, id, "open")).toBe("field_in_shared_filter");
      await call.automations.delete({ automationId: mark.id });
      await call.automations.create({
        tableId: id,
        name: "Say",
        trigger: { type: "enters_filter", filter: open },
        actions: [{ type: "notify", users: [ownerId], message: "A case" }],
      });
      expect(await define(keeper, id, "open")).toBe("ok");
    });

    it("every setting that names an option follows it, through a link too", async () => {
      const { id } = await cases({ column: "secret", op: "is", value: "Open" });
      const call = owner.call();
      const { id: notes } = await call.catalog.createTable({
        baseId,
        name: `Notes ${String(serial)}`,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      const link = await call.catalog.addRelation({
        tableId: notes,
        targetTableId: id,
        kind: "one_to_many",
        label: "Case",
      });
      const lookup = await call.catalog.addLookup({
        tableId: notes,
        relation: link.name,
        target: "secret",
      });
      const far = await call.catalog.createView({
        tableId: notes,
        name: "Held back",
        viewType: "grid",
      });
      const flag = await call.catalog.addColumn({
        tableId: id,
        name: "flag",
        label: "Flag",
        fieldType: "formula",
        formulaSource: 'IF({secret} = "Restricted", "no", "yes")',
      });
      const named = (option: string) =>
        where({ column: "secret", op: "is_not", value: option });
      const through = (option: string) => ({
        conjunction: "and" as const,
        conditions: [
          { column: lookup.name, op: "has_none_of" as const, value: [option] },
        ],
      });
      await call.catalog.updateView({
        viewId: far.id,
        config: { filter: through("Restricted") },
      });
      await call.catalog.createWebhook({
        tableId: id,
        kind: "smtp",
        target: "desk@example.org",
        events: ["insert"],
        filter: named("Restricted"),
      });
      await call.automations.create({
        tableId: id,
        name: "Hold",
        trigger: { type: "enters_filter", filter: named("Restricted") },
        actions: [{ type: "update_record", values: { secret: "Restricted" } }],
      });
      expect(
        await rename(keeper, id, ["Open", "Sealed"], ["Restricted", "Sealed"]),
      ).toBe("ok");
      const rows = await call.rows.read({ tableId: id, limit: 10 });
      expect(rows.rows.map((row) => row[flag.name]).sort()).toEqual([
        "no",
        "yes",
        "yes",
      ]);
      const hook = await db
        .selectFrom("webhooks")
        .select("filter")
        .where("tableId", "=", id)
        .executeTakeFirstOrThrow();
      expect(hook.filter).toEqual(named("Sealed"));
      const automation = await db
        .selectFrom("automations")
        .select(["trigger", "actions"])
        .where("tableId", "=", id)
        .executeTakeFirstOrThrow();
      expect(automation.trigger).toMatchObject({ filter: named("Sealed") });
      expect(automation.actions).toMatchObject([
        { values: { secret: "Sealed" } },
      ]);
      const view = await db
        .selectFrom("views")
        .select("config")
        .where("id", "=", far.id)
        .executeTakeFirstOrThrow();
      expect(view.config).toMatchObject({ filter: through("Sealed") });
    });

    it("relabelling a field changes nothing a link shows or hides", async () => {
      const { id, token } = await shared({
        secret: { fieldType: "text" },
        values: ["CODE-A", "CODE-A", "CODE-B"],
        filter: { column: "secret", op: "is", value: "CODE-A" },
        hiddenFields: ["secret"],
      });
      expect(await shown(token)).toBe(2);
      await keeper.call().catalog.updateColumn({
        tableId: id,
        name: "secret",
        label: "Title 2",
      });
      const rows = await visitor.call().share.rows({ token, limit: 100 });
      expect(rows.rows).toHaveLength(2);
      expect(JSON.stringify(rows)).not.toContain("CODE-");
    });

    it("a field in the trash, then deleted for good, shows no more rows, even under its name again", async () => {
      const { id, viewId, token } = await shared({
        secret: { fieldType: "boolean" },
        values: [false, false, true],
        filter: { column: "secret", op: "is", value: false },
      });
      expect(await shown(token)).toBe(2);
      await keeper.call().catalog.deleteColumn({ tableId: id, name: "secret" });
      expect(await refusal(token)).toBe("invalid_filter");
      expect((await page(id, viewId)).viewFilterBroken).toBe("gone");
      expect(await unreadable(id, viewId)).toEqual(["filter"]);

      await purgeTrash(id, "secret");
      expect(await refusal(token)).toBe("invalid_filter");
      expect((await page(id, viewId)).viewFilterBroken).toBe("gone");
      // A field made later under the same name takes up no condition.
      await keeper.call().catalog.addColumn({
        tableId: id,
        name: "secret",
        label: "Secret",
        fieldType: "boolean",
      });
      expect(await refusal(token)).toBe("invalid_filter");
      // An editor of the view saves its filter without the condition.
      await owner
        .call()
        .catalog.updateView({ viewId, patch: { filter: null } });
      expect(await shown(token)).toBe(3);
      expect(await unreadable(id, viewId)).toBeUndefined();
    });

    it("a field a rollup reads, converted, lets no more rows through the rollup", async () => {
      const target = await shared({
        secret: { fieldType: "number" },
        values: ["2", "3"],
        filter: { column: "secret", op: "is", value: "2" },
      });
      const targetRows = (
        await owner.call().rows.read({ tableId: target.id, limit: 10 })
      ).rows.map((row) => row.id);
      const { id } = await owner.call().catalog.createTable({
        baseId,
        name: `Holders ${String(serial)}`,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      await owner.call().catalog.addRelation({
        tableId: id,
        name: "link",
        kind: "many_to_many",
        targetTableId: target.id,
      });
      for (const linked of [targetRows[0], targetRows[1], targetRows[0]]) {
        const row = await owner
          .call()
          .rows.insert({ tableId: id, values: { title: "Holder" } });
        await owner.call().rows.setLinks({
          tableId: id,
          rowId: row.id,
          column: "link",
          targetIds: [linked ?? ""],
        });
      }
      await owner.call().catalog.addRollup({
        tableId: id,
        name: "total",
        label: "Total",
        relation: "link",
        target: "secret",
        fn: "sum",
      });
      const view = await owner
        .call()
        .catalog.createView({ tableId: id, name: "Small", viewType: "grid" });
      await owner.call().catalog.updateView({
        viewId: view.id,
        config: {
          filter: where({ column: "total", op: "is_not", value: "3" }),
        },
      });
      const { token } = await owner
        .call()
        .catalog.createShare({ viewId: view.id });
      expect(await shown(token)).toBe(2);
      // Asked first, the conversion names the rollup it stops.
      const preview = await keeper.call().catalog.previewConversion({
        tableId: target.id,
        name: "secret",
        fieldType: "text",
      });
      expect(preview.fields.map((field) => field.label)).toEqual(["Total"]);
      const conversion = {
        tableId: target.id,
        name: "secret",
        fieldType: "text",
      } as const;
      // A link of the other table reads it, through the rollup.
      expect(
        await errorCode(keeper.call().catalog.updateColumn(conversion)),
      ).toBe("field_in_shared_filter");
      await owner.call().catalog.updateColumn(conversion);
      // The rollup reads as empty: its condition is not read against that.
      expect(await refusal(token)).toBe("invalid_filter");
      expect((await page(id, view.id)).viewFilterBroken).toBe("changed");
    });
  });

  it("a member's calendar feed shows no more events once the base's owner converts its field", async () => {
    const member = browser();
    const memberId = await signUpProved(member, db, account("member"));
    await enrollTotp(member);
    await joinBase(db, { baseId, userId: memberId, role: "editor" });
    const { id } = await owner.call().catalog.createTable({
      baseId,
      name: "Agenda",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "day", label: "Day", fieldType: "date" },
        { name: "secret", label: "Secret", fieldType: "text" },
      ],
    });
    const today = new Date().toISOString().slice(0, 10);
    for (const [title, secret] of [
      ["Visit", "no"],
      ["Review", "no"],
      ["Board", "yes"],
    ] as const) {
      await owner
        .call()
        .rows.insert({ tableId: id, values: { title, day: today, secret } });
    }
    const view = await member.call().catalog.createView({
      tableId: id,
      name: "Mine",
      viewType: "calendar",
      personal: true,
    });
    await member.call().catalog.updateView({
      viewId: view.id,
      config: {
        startColumn: "day",
        filter: where({ column: "secret", op: "is", value: "no" }),
      },
    });
    // A member's own view is not there for the owner.
    expect(
      await errorCode(
        owner.call().catalog.updateView({ viewId: view.id, config: {} }),
      ),
    ).toBe("unknown_view");
    const { url } = await member
      .call()
      .catalog.renewCalendarFeed({ viewId: view.id });
    const token = /\/ical\/([^/]+)\.ics$/.exec(url)?.[1] ?? "";
    const events = async () => {
      const document = await calendarFeedDocument(
        db,
        token,
        "https://grid.example.org",
      );
      return document === null
        ? null
        : document.split("BEGIN:VEVENT").length - 1;
    };
    expect(await events()).toBe(2);
    await owner.call().catalog.updateColumn({
      tableId: id,
      name: "secret",
      fieldType: "boolean",
    });
    // Answered as a feed it may no longer read: no event leaves.
    expect(await events()).toBeNull();
    expect(
      (
        await member
          .call()
          .rows.read({ tableId: id, viewId: view.id, limit: 100 })
      ).viewFilterBroken,
    ).toBe("changed");
  });

  it("a webhook whose filter no longer reads sends nothing, says so, and holds back no other", async () => {
    const { id } = await owner.call().catalog.createTable({
      baseId,
      name: "Hooked",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "secret", label: "Secret", fieldType: "text" },
        { name: "note", label: "Note", fieldType: "text" },
      ],
    });
    const row = await owner.call().rows.insert({
      tableId: id,
      values: { title: "Case", secret: "yes", note: "kept" },
    });
    const hook = async (name: string, filter?: Condition) =>
      (
        await owner.call().catalog.createWebhook({
          tableId: id,
          name,
          kind: "smtp",
          target: `${name}@example.org`,
          events: ["update"],
          includeValues: true,
          ...(filter ? { filter: where(filter) } : {}),
        })
      ).id;
    const converted = await hook("converted", {
      column: "secret",
      op: "is",
      value: "no",
    });
    const trashed = await hook("trashed", {
      column: "note",
      op: "is",
      value: "kept",
    });
    const plain = await hook("plain");
    await owner.call().catalog.updateColumn({
      tableId: id,
      name: "secret",
      fieldType: "boolean",
    });
    await keeper.call().catalog.deleteColumn({ tableId: id, name: "note" });

    const refused = async () =>
      (
        await registry
          .getSingleMetric("tableurdb_webhook_filters_refused_total")
          ?.get()
      )?.values[0]?.value ?? 0;
    const before = await refused();
    await handleWebhookEvent(
      { db, key: new Map() as never, smtp: {}, log: () => undefined },
      { tableId: id, rowId: row.id, event: "update" } as never,
    );
    const sent = await db
      .selectFrom("deliveries")
      .select("webhookId")
      .where("webhookId", "in", [converted, trashed, plain])
      .execute();
    expect(sent.map((delivery) => delivery.webhookId)).toEqual([plain]);
    expect(await refused()).toBe(before + 2);
    const listed = (await owner.call().catalog.webhooks({ tableId: id }))
      .webhooks;
    expect(
      Object.fromEntries(listed.map((item) => [item.name, item.filterBroken])),
    ).toEqual({ converted: true, trashed: true, plain: false });
    // A filter saved again is checked as deliveries read it.
    expect(
      await errorCode(
        owner.call().catalog.updateWebhook({
          webhookId: converted,
          filter: where({ column: "secret", op: "is", value: "no" }),
        }),
      ),
    ).toBe("invalid_webhook");
  });

  it("one webhook whose filter names a field in the trash holds back none of the table's others", async () => {
    const { id } = await owner.call().catalog.createTable({
      baseId,
      name: "Hooked twice",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "note", label: "Note", fieldType: "text" },
      ],
    });
    const row = await owner.call().rows.insert({
      tableId: id,
      values: { title: "Case", note: "kept" },
    });
    const hook = async (name: string, filter?: Condition) =>
      (
        await owner.call().catalog.createWebhook({
          tableId: id,
          name,
          kind: "smtp",
          target: `${name}@example.org`,
          events: ["update"],
          includeValues: false,
          ...(filter ? { filter: where(filter) } : {}),
        })
      ).id;
    // Made first, it is met first.
    const broken = await hook("broken", {
      column: "note",
      op: "is",
      value: "kept",
    });
    const other = await hook("other");
    await owner.call().catalog.deleteColumn({ tableId: id, name: "note" });

    await handleWebhookEvent(
      { db, key: new Map() as never, smtp: {}, log: () => undefined },
      { tableId: id, rowId: row.id, event: "update" } as never,
    );
    const sent = await db
      .selectFrom("deliveries")
      .select("webhookId")
      .where("webhookId", "in", [broken, other])
      .execute();
    expect(sent.map((delivery) => delivery.webhookId)).toEqual([other]);
  });

  it("a webhook whose filter's field is deleted for good sends nothing through a field made under its name again", async () => {
    const { id } = await owner.call().catalog.createTable({
      baseId,
      name: "Hooked, then purged",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "secret", label: "Secret", fieldType: "text" },
      ],
    });
    const row = await owner.call().rows.insert({
      tableId: id,
      values: { title: "Case", secret: "yes" },
    });
    const hook = async (name: string, filter: Condition) =>
      (
        await owner.call().catalog.createWebhook({
          tableId: id,
          name,
          kind: "smtp",
          target: `${name}@example.org`,
          events: ["update"],
          includeValues: false,
          filter: where(filter),
        })
      ).id;
    const purged = await hook("purged", {
      column: "secret",
      op: "is",
      value: "no",
    });
    const titled = await hook("titled", {
      column: "title",
      op: "is",
      value: "Case",
    });
    await keeper.call().catalog.deleteColumn({ tableId: id, name: "secret" });
    await purgeTrash(id, "secret");
    await keeper.call().catalog.addColumn({
      tableId: id,
      name: "secret",
      label: "Secret",
      fieldType: "text",
    });
    await owner.call().rows.updateMany({
      tableId: id,
      updates: [{ rowId: row.id, values: { secret: "no" } }],
    });

    await handleWebhookEvent(
      { db, key: new Map() as never, smtp: {}, log: () => undefined },
      { tableId: id, rowId: row.id, event: "update" } as never,
    );
    const sent = await db
      .selectFrom("deliveries")
      .select("webhookId")
      .where("webhookId", "in", [purged, titled])
      .execute();
    // The filter on another field is left as it was, and still sends.
    expect(sent.map((delivery) => delivery.webhookId)).toEqual([titled]);
    const listed = (await owner.call().catalog.webhooks({ tableId: id }))
      .webhooks;
    expect(
      Object.fromEntries(listed.map((item) => [item.name, item.filterBroken])),
    ).toEqual({ purged: true, titled: false });
  });

  const notSecret = where({ column: "secret", op: "is", value: "no" });

  /**
   * People, and a case whose link field offers those whose secret is "no";
   * linked to them all first, if asked.
   */
  async function assigning(linkAll: boolean) {
    serial += 1;
    const people = await owner.call().catalog.createTable({
      baseId,
      name: `People ${String(serial)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "secret", label: "Secret", fieldType: "text" },
      ],
    });
    const ids: string[] = [];
    for (const [title, secret] of [
      ["Ada", "no"],
      ["Grace", "no"],
      ["Linus", "yes"],
    ] as const) {
      ids.push(
        (
          await owner
            .call()
            .rows.insert({ tableId: people.id, values: { title, secret } })
        ).id,
      );
    }
    const cases = await owner.call().catalog.createTable({
      baseId,
      name: `Assigned ${String(serial)}`,
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const assigned = await owner
      .call()
      .rows.insert({ tableId: cases.id, values: { title: "First" } });
    await owner.call().catalog.addRelation({
      tableId: cases.id,
      name: "person",
      kind: "many_to_many",
      targetTableId: people.id,
    });
    if (linkAll) {
      await owner.call().rows.setLinks({
        tableId: cases.id,
        rowId: assigned.id,
        column: "person",
        targetIds: ids,
      });
    }
    await owner.call().catalog.updateColumn({
      tableId: cases.id,
      name: "person",
      config: { selectFrom: { filter: notSecret } },
    });
    const candidates = () =>
      owner.call().rows.linkCandidates({ tableId: cases.id, column: "person" });
    const offered = async () =>
      (await candidates()).rows.map((item) => item.label).sort();
    expect(await offered()).toEqual(["Ada", "Grace"]);
    return { people, cases, ids, assigned, candidates, offered };
  }

  it("a link field offers no more rows once the field its selection filters on is converted", async () => {
    const { people, cases, ids, assigned, candidates } = await assigning(false);
    await keeper.call().catalog.updateColumn({
      tableId: people.id,
      name: "secret",
      fieldType: "boolean",
    });
    expect(await errorCode(candidates())).toBe("invalid_filter");
    expect(
      await errorCode(
        owner.call().rows.setLinks({
          tableId: cases.id,
          rowId: assigned.id,
          column: "person",
          targetIds: [ids[2] ?? ""],
        }),
      ),
    ).toBe("invalid_filter");
  });

  it("a link's choices and a rollup's count whose field is deleted for good take up no field made under its name again", async () => {
    const { people, cases, ids, candidates, offered } = await assigning(true);
    await owner.call().catalog.addRollup({
      tableId: cases.id,
      name: "counted",
      label: "Counted",
      relation: "person",
      target: "title",
      fn: "count",
      filter: notSecret,
    });
    const counted = async () =>
      (await owner.call().rows.read({ tableId: cases.id, limit: 10 })).rows[0]
        ?.counted;
    expect(Number(await counted())).toBe(2);

    await keeper.call().catalog.deleteColumn({
      tableId: people.id,
      name: "secret",
    });
    await purgeTrash(people.id, "secret");
    // Made again under its name, and every person "no".
    await keeper.call().catalog.addColumn({
      tableId: people.id,
      name: "secret",
      label: "Secret",
      fieldType: "text",
    });
    await owner.call().rows.updateMany({
      tableId: people.id,
      updates: ids.map((rowId) => ({ rowId, values: { secret: "no" } })),
    });
    // Neither offers nor counts Linus through the new field.
    expect(await errorCode(candidates())).toBe("invalid_filter");
    expect(await counted()).toBeNull();

    // Saved again by its owner, each reads the field made since.
    await owner.call().catalog.updateColumn({
      tableId: cases.id,
      name: "person",
      config: { selectFrom: { filter: notSecret } },
    });
    expect(await offered()).toEqual(["Ada", "Grace", "Linus"]);
  });

  it("a form field shown only on a field's answer stays hidden once that field is deleted for good", async () => {
    serial += 1;
    const { id } = await owner.call().catalog.createTable({
      baseId,
      name: `Requests ${String(serial)}`,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "reason", label: "Reason", fieldType: "text" },
        { name: "detail", label: "Detail", fieldType: "text" },
      ],
    });
    const form = await owner
      .call()
      .catalog.createView({ tableId: id, name: "Ask", viewType: "form" });
    await owner.call().catalog.updateView({
      viewId: form.id,
      config: {
        form: {
          fields: [
            { column: "title" },
            { column: "reason" },
            {
              column: "detail",
              showIf: where({ column: "reason", op: "is", value: "other" }),
            },
          ],
        },
      },
    });
    const { token } = await owner
      .call()
      .catalog.createShare({ viewId: form.id });
    await keeper.call().catalog.deleteColumn({ tableId: id, name: "reason" });
    await purgeTrash(id, "reason");
    // A field made since under the deleted one's name answers nothing for it.
    await keeper.call().catalog.addColumn({
      tableId: id,
      name: "reason",
      label: "Reason",
      fieldType: "text",
    });
    const submit = (values: Record<string, string>) =>
      visitor.call().share.submit({ token, values });
    expect(
      await errorCode(
        submit({ title: "Laptop", reason: "other", detail: "Sent anyway" }),
      ),
    ).toBe("form_field_hidden");
    await submit({ title: "Laptop", reason: "other" });
    const rows = (await owner.call().rows.read({ tableId: id, limit: 10 }))
      .rows;
    expect(rows.map((row) => [row.title, row.reason, row.detail])).toEqual([
      ["Laptop", null, null],
    ]);
    // The link and the form's editor both read the condition as held.
    const opened = await visitor.call().share.open({ token });
    const marked = {
      column: "detail",
      showIf: {
        conjunction: "and",
        conditions: [{ column: "tableurdb_removed", op: "is_not_empty" }],
      },
    };
    expect(opened.view?.config.form?.fields?.at(-1)).toEqual(marked);
    const edited = (
      await owner.call().catalog.views({ tableId: id })
    ).views.find((view) => view.id === form.id);
    expect(edited?.config.form?.fields?.at(-1)?.showIf).toEqual(
      where({ column: "tableurdb_removed", op: "is", value: "other" }),
    );
  });

  it("a member's rule whose field is deleted for good shows them no row and no field, even under its name again", async () => {
    const reader = browser();
    const readerId = await signUpProved(reader, db, account("reader"));
    await enrollTotp(reader);
    // A group's role on a table, narrowed by its rule (ADR 0131).
    const groupId = (
      await createLocalGroup(db, ownerId, {
        displayName: "Readers",
        description: null,
      })
    ).id;
    await addLocalGroupMember(db, ownerId, { groupId, userId: readerId });
    /** A table, its rows, the group's role on it, and their rule. */
    const ruled = async (
      rule: {
        rowFilter: ReturnType<typeof where> | null;
        columns: Array<{
          column: string;
          access: "read";
          rows?: ReturnType<typeof where>;
        }>;
      },
      rows: Array<Record<string, string>>,
    ) => {
      serial += 1;
      const { id } = await owner.call().catalog.createTable({
        baseId,
        name: `Ruled ${String(serial)}`,
        columns: ["title", "region", "level", "salary"].map((name) => ({
          name,
          label: name,
          fieldType: "text" as const,
        })),
      });
      for (const values of rows) {
        await owner.call().rows.insert({ tableId: id, values });
      }
      await owner
        .call()
        .catalog.setTableRole({ tableId: id, groupId, role: "viewer" });
      await owner.call().catalog.setTableAcl({ tableId: id, groupId, ...rule });
      return id;
    };
    const read = async (tableId: string) =>
      Object.fromEntries(
        (await reader.call().rows.read({ tableId, limit: 100 })).rows.map(
          (row) => [String(row.title), row.salary ?? null],
        ),
      );
    /** Deleted for good, then made again under its name and filled. */
    const goneAndBack = async (tableId: string, name: string) => {
      await keeper.call().catalog.deleteColumn({ tableId, name });
      await purgeTrash(tableId, name);
      await keeper.call().catalog.addColumn({
        tableId,
        name,
        label: name,
        fieldType: "text",
      });
      const all = (await owner.call().rows.read({ tableId, limit: 100 })).rows;
      await owner.call().rows.updateMany({
        tableId,
        updates: all.map((row) => ({
          rowId: row.id,
          values: { [name]: name === "region" ? "EU" : "senior" },
        })),
      });
    };
    const people = [
      { title: "Ana", region: "EU", level: "senior", salary: "100" },
      { title: "Ben", region: "US", level: "junior", salary: "200" },
    ];

    // The rows a rule gives: none once their field went, not every one.
    const regional = await ruled(
      {
        rowFilter: where({ column: "region", op: "is", value: "EU" }),
        columns: [],
      },
      people,
    );
    expect(await read(regional)).toEqual({ Ana: "100" });
    await goneAndBack(regional, "region");
    expect(await read(regional)).toEqual({});

    // A field shown on some rows: on none once their field went.
    const levelled = await ruled(
      {
        rowFilter: null,
        columns: [
          { column: "title", access: "read" },
          {
            column: "salary",
            access: "read",
            rows: where({ column: "level", op: "is", value: "senior" }),
          },
        ],
      },
      people,
    );
    expect(await read(levelled)).toEqual({ Ana: "100", Ben: null });
    await goneAndBack(levelled, "level");
    expect(await read(levelled)).toEqual({ Ana: null, Ben: null });

    // Saved again by its owner, the rule reads the field made since.
    await owner.call().catalog.setTableAcl({
      tableId: regional,
      groupId,
      rowFilter: where({ column: "region", op: "is", value: "EU" }),
      columns: [],
    });
    expect(await read(regional)).toEqual({ Ana: "100", Ben: "200" });
  });

  it("a field that led to a table deleted for good leaves nothing to a field made under its name", async () => {
    serial += 1;
    const reader = browser();
    const readerId = await signUpProved(reader, db, account("follower"));
    await enrollTotp(reader);
    const groupId = (
      await createLocalGroup(db, ownerId, {
        displayName: "Followers",
        description: null,
      })
    ).id;
    await addLocalGroupMember(db, ownerId, { groupId, userId: readerId });
    const as = owner.call();
    const text = { fieldType: "text" as const };
    const clients = await as.catalog.createTable({
      baseId,
      name: `Clients ${String(serial)}`,
      columns: [{ name: "name", label: "Name", ...text }],
    });
    const acme = await as.rows.insert({
      tableId: clients.id,
      values: { name: "Acme" },
    });
    const { id } = await as.catalog.createTable({
      baseId,
      name: `Notes ${String(serial)}`,
      columns: [{ name: "title", label: "Title", ...text }],
    });
    const link = await as.catalog.addRelation({
      tableId: id,
      name: "client",
      label: "Client",
      kind: "one_to_many",
      targetTableId: clients.id,
    });
    expect(link.name).toBe("client");
    await as.rows.insert({ tableId: id, values: { title: "Open" } });
    await as.rows.insert({
      tableId: id,
      values: { title: "Kept", client: acme.id },
    });
    const free = { column: "client", op: "is_empty" as const };
    const unlinked = { conjunction: "and" as const, conditions: [free] };
    const view = await as.catalog.createView({
      tableId: id,
      name: "Without a client",
      viewType: "grid",
    });
    await as.catalog.updateView({
      viewId: view.id,
      config: { filter: unlinked },
    });
    const { token } = await as.catalog.createShare({ viewId: view.id });
    await as.catalog.setTableRole({ tableId: id, groupId, role: "viewer" });
    await as.catalog.setTableAcl({
      tableId: id,
      groupId,
      rowFilter: unlinked,
      columns: [
        { column: "title", access: "read" },
        { column: "client", access: "read" },
      ],
    });
    const read = async () =>
      (await reader.call().rows.read({ tableId: id, limit: 100 })).rows;
    expect((await read()).map((row) => row.title)).toEqual(["Open"]);
    expect(await shown(token)).toBe(1);

    await as.catalog.deleteTable({ tableId: clients.id });
    await purgeTable(clients.id);
    expect(await read()).toEqual([]);
    expect(await refusal(token)).toBe("invalid_filter");

    await keeper.call().catalog.addColumn({
      tableId: id,
      name: "client",
      label: "Client",
      ...text,
    });
    expect(await read()).toEqual([]);
    expect(await refusal(token)).toBe("invalid_filter");
    // What the rule gave of the first field gives nothing of the second.
    const { fieldAccess } = await db
      .selectFrom("attributions")
      .select("fieldAccess")
      .where("scopeId", "=", id)
      .executeTakeFirstOrThrow();
    expect(fieldAccess).toEqual({ title: "read", tableurdb_removed: "hide" });
  });

  it.each([
    ["a field", "office_region", "contains", "EU"],
    ["a formula", "place", "is", "somewhere"],
  ] as const)(
    "%s that read a link to a table deleted for good reads none made under its name",
    async (_, column, op, value) => {
      serial += 1;
      const reader = browser();
      const readerId = await signUpProved(reader, db, account(column));
      await enrollTotp(reader);
      const groupId = (
        await createLocalGroup(db, ownerId, {
          displayName: `Readers by ${column}`,
          description: null,
        })
      ).id;
      await addLocalGroupMember(db, ownerId, { groupId, userId: readerId });
      const as = owner.call();
      const text = { fieldType: "text" as const };
      /** A table of places, and the row of one, in the EU. */
      const places = async (name: string) => {
        const { id } = await as.catalog.createTable({
          baseId,
          name: `${name} ${String(serial)}`,
          columns: [
            { name: "name", label: "Name", ...text },
            { name: "region", label: "Region", ...text },
          ],
        });
        const row = await as.rows.insert({
          tableId: id,
          values: { name: "Lyon", region: "EU" },
        });
        return { id, rowId: row.id };
      };
      const first = await places("Offices");
      const { id } = await as.catalog.createTable({
        baseId,
        name: `Cases of offices ${String(serial)}`,
        columns: [{ name: "title", label: "Title", ...text }],
      });
      const linkTo = (targetTableId: string) =>
        as.catalog.addRelation({
          tableId: id,
          name: "office",
          label: "Office",
          kind: "one_to_many",
          targetTableId,
        });
      await linkTo(first.id);
      await as.catalog.addLookup({
        tableId: id,
        name: "office_region",
        label: "Region",
        relation: "office",
        target: "region",
      });
      await as.catalog.addColumn({
        tableId: id,
        name: "place",
        label: "Place",
        fieldType: "formula",
        formulaSource: 'IF({Office} = BLANK(), "nowhere", "somewhere")',
      });
      const shownRow = await as.rows.insert({
        tableId: id,
        values: { title: "Theirs", office: first.rowId },
      });
      const kept = await as.rows.insert({
        tableId: id,
        values: { title: "Not theirs" },
      });
      await as.catalog.setTableRole({ tableId: id, groupId, role: "viewer" });
      await as.catalog.setTableAcl({
        tableId: id,
        groupId,
        rowFilter: { conjunction: "and", conditions: [{ column, op, value }] },
        columns: [],
      });
      const read = async () =>
        (await reader.call().rows.read({ tableId: id, limit: 100 })).rows.map(
          (row) => row.title,
        );
      expect(await read()).toEqual(["Theirs"]);

      await as.catalog.deleteTable({ tableId: first.id });
      await purgeTable(first.id);
      expect(await read()).toEqual([]);

      const second = await places("Rooms");
      await linkTo(second.id);
      await as.rows.updateMany({
        tableId: id,
        updates: [shownRow.id, kept.id].map((rowId) => ({
          rowId,
          values: { office: second.rowId },
        })),
      });
      expect(await read()).toEqual([]);
      // Kept as it is, it may be called something else.
      expect(
        await errorCode(
          as.catalog.updateColumn({
            tableId: id,
            name: column,
            label: "Once read",
          }),
        ),
      ).toBe("ok");
    },
  );

  const TEXT = { fieldType: "text" as const };
  const addText = (tableId: string, name: string) =>
    owner.call().catalog.addColumn({ tableId, name, label: name, ...TEXT });
  /** What the catalog keeps of a field, the trash included. */
  const configOf = async (tableId: string, name: string) =>
    (
      await db
        .selectFrom("dataColumns")
        .select("config")
        .where("tableId", "=", tableId)
        .where("name", "=", name)
        .executeTakeFirstOrThrow()
    ).config;

  it("a webhook that waits for a field, and a button's address, take up none made under its name", async () => {
    const as = owner.call();
    const { id } = await as.catalog.createTable({
      baseId,
      name: "Waited for, then purged",
      columns: [
        { name: "title", label: "Title", ...TEXT },
        { name: "code", label: "Code", ...TEXT },
      ],
    });
    const row = await as.rows.insert({ tableId: id, values: { title: "One" } });
    const hook = async (name: string, watchColumns: string[]) =>
      (
        await as.catalog.createWebhook({
          tableId: id,
          name,
          kind: "smtp",
          target: `${name}@example.org`,
          events: ["update"],
          includeValues: false,
          watchColumns,
        })
      ).id;
    const alone = await hook("alone", ["code"]);
    const both = await hook("both", ["title", "code"]);
    await as.catalog.addColumn({
      tableId: id,
      name: "open",
      label: "Open",
      fieldType: "button",
      config: {
        button: {
          label: "Open",
          action: "open_url",
          url: "https://example.org/{{ title }}?c={{code}}",
        },
      },
    });
    await as.catalog.deleteColumn({ tableId: id, name: "code" });
    await purgeTrash(id, "code");
    await addText(id, "code");

    const sentFor = async (columns: string[]) => {
      await handleWebhookEvent(
        { db, key: new Map() as never, smtp: {}, log: () => undefined },
        { tableId: id, rowId: row.id, event: "update", columns } as never,
      );
      const sent = await db
        .deleteFrom("deliveries")
        .where("webhookId", "in", [alone, both])
        .returning("webhookId")
        .execute();
      return sent.map((delivery) => delivery.webhookId).sort();
    };
    expect(await sentFor(["code"])).toEqual([]);
    expect(await sentFor(["title"])).toEqual([both]);
    // Changed since, it may keep the one that went, and take no other.
    const follow = (webhookId: string, watchColumns: string[]) =>
      errorCode(as.catalog.updateWebhook({ webhookId, watchColumns }));
    expect(await follow(alone, ["tableurdb_removed", "title"])).toBe("ok");
    expect(await follow(both, ["title", "nowhere"])).toBe("invalid_webhook");
    expect(await sentFor(["code"])).toEqual([]);
    expect(await sentFor(["title"])).toEqual([alone, both]);
    expect(await configOf(id, "open")).toMatchObject({
      button: {
        label: "Open",
        url: "https://example.org/{{ title }}?c={{tableurdb_removed}}",
      },
    });
  });

  it("a table's circuit opens no closed row to a field made under a deleted one's name, and waits for none", async () => {
    const as = owner.call();
    const { id } = await as.catalog.createTable({
      baseId,
      name: "Reviewed, then purged",
      columns: [
        { name: "title", label: "Title", ...TEXT },
        { name: "note", label: "Note", ...TEXT },
        { name: "seen", label: "Seen", ...TEXT },
      ],
    });
    const state = (key: string, writableFields: string[] | null) => ({
      key,
      label: key,
      initial: key === "draft",
      writable: true,
      writableFields,
      delete: true,
      seal: false,
    });
    const step = (key: string, from: string, to: string, fields: string[]) => ({
      key,
      label: key,
      from,
      to,
      reason: false,
      fields,
      signature: "none" as const,
      fourEyes: false,
      roles: ["owner" as const],
      madeRoles: [],
    });
    await as.catalog.saveCircuit({
      tableId: id,
      circuit: {
        name: "Review",
        states: [
          state("draft", null),
          state("review", ["note", "seen"]),
          state("done", ["note"]),
        ],
        steps: [
          step("submit", "draft", "review", []),
          step("finish", "review", "done", ["note", "seen"]),
        ],
      },
    });
    const row = await as.rows.insert({ tableId: id, values: { title: "One" } });
    const take = (transitionKey: string) =>
      errorCode(
        as.rows.transition({ tableId: id, rowId: row.id, transitionKey }),
      );
    const write = (values: Record<string, string>) =>
      errorCode(
        as.rows.updateMany({
          tableId: id,
          updates: [{ rowId: row.id, values }],
        }),
      );
    expect(await take("submit")).toBe("ok");
    await as.catalog.deleteColumn({ tableId: id, name: "note" });
    await purgeTrash(id, "note");
    await addText(id, "note");

    expect(await write({ note: "x" })).toBe("row_locked");
    expect(await take("finish")).toBe("value_required");
    expect(await write({ seen: "x" })).toBe("ok");
    // The first field, which nobody could fill, is no longer waited for.
    expect(await take("finish")).toBe("ok");
    // A state that opened that field alone opens none, rather than each.
    expect(await write({ note: "x" })).toBe("row_locked");
    expect(await write({ title: "x" })).toBe("row_locked");
  });

  it("a field that reads another table takes up none made there under its target's name", async () => {
    const { people, cases } = await assigning(true);
    const as = owner.call();
    await as.catalog.addLookup({
      tableId: cases.id,
      name: "secrets",
      label: "Secrets",
      relation: "person",
      target: "secret",
    });
    await as.catalog.addLookup({
      tableId: cases.id,
      name: "titles",
      label: "Titles",
      relation: "person",
      target: "title",
    });
    // In the trash, it no longer keeps its target from going.
    await as.catalog.deleteColumn({ tableId: cases.id, name: "secrets" });
    await as.catalog.deleteColumn({ tableId: people.id, name: "secret" });
    await purgeTrash(people.id, "secret");
    await addText(people.id, "secret");

    expect(await configOf(cases.id, "secrets")).toMatchObject({
      relation: "person",
      target: "tableurdb_removed",
    });
    expect(await configOf(cases.id, "titles")).toMatchObject({
      relation: "person",
      target: "title",
    });
  });

  describe("a stored setting that no longer reads", () => {
    async function stored(config: Record<string, unknown>) {
      const made = await shared({
        secret: { fieldType: "text" },
        values: ["no", "no", "yes"],
        filter: { column: "secret", op: "is", value: "no" },
      });
      await withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
        tx
          .updateTable("views")
          .set({ config })
          .where("id", "=", made.viewId)
          .execute(),
      );
      return made;
    }
    const broken = {
      conjunction: "and",
      conditions: [{ column: "secret", op: "is_like", value: "no" }],
    };

    it("keeps every row out wherever the view's filter is applied", async () => {
      const { id, viewId, token } = await stored({ filter: broken });
      expect(await refusal(token)).toBe("invalid_filter");
      const read = await page(id, viewId);
      expect(read.rows).toEqual([]);
      expect(read.viewFilterBroken).toBe("unreadable");
      expect(await unreadable(id, viewId)).toEqual(["filter"]);

      const actor = await requestActor(
        db,
        {
          authorization: `Bearer ${(await createApiToken(db, ownerId, "Script", { days: 1 })).token}`,
        },
        undefined,
      );
      if (!actor) throw new Error("no actor");
      const api = {
        db,
        bus: recordingBus().bus,
        publicUrl: "https://grid.example.org",
        keys: keyRing(randomBytes(32)),
        log: () => undefined,
      } as never;
      expect(
        await errorCode(listRecords(api, actor, id, { view: viewId })),
      ).toBe("invalid_filter");

      const dashboard = await owner
        .call()
        .dashboards.create({ baseId, name: `Board ${String(serial)}` });
      const widget = await owner.call().dashboards.upsertWidget({
        dashboardId: dashboard.id,
        title: "Count",
        kind: "metric",
        config: { tableId: id, viewId, column: "title", fn: "count_all" },
      });
      expect(
        await errorCode(
          owner.call().dashboards.widgetData({
            dashboardId: dashboard.id,
            widgetId: widget.id,
          }),
        ),
      ).toBe("invalid_filter");

      // Another setting saved keeps it apart; the filter saved replaces it.
      await owner
        .call()
        .catalog.updateView({ viewId, patch: { rowHeight: "tall" } });
      expect(await refusal(token)).toBe("invalid_filter");
      await owner.call().catalog.updateView({
        viewId,
        patch: { filter: where({ column: "secret", op: "is", value: "no" }) },
      });
      expect(await shown(token)).toBe(2);
    });

    it("stays closed through other saves when one of its two filters no longer reads", async () => {
      // A view made before the filters of now, filtered again since: both apply.
      const { id, viewId, token } = await stored({
        filter: where({ column: "title", op: "is_not", value: "Case 1" }),
        filters: [{ column: "secret", op: "near", value: "no" }],
      });
      for (const rowHeight of ["tall", "medium", "short"] as const) {
        expect(await refusal(token)).toBe("invalid_filter");
        expect(await unreadable(id, viewId)).toEqual(["filter"]);
        await owner.call().catalog.updateView({ viewId, patch: { rowHeight } });
      }
      expect(await refusal(token)).toBe("invalid_filter");
      await owner.call().catalog.updateView({
        viewId,
        patch: { filter: where({ column: "secret", op: "is", value: "no" }) },
      });
      expect(await shown(token)).toBe(2);
    });

    it("closes a link whose shown fields no longer read", async () => {
      const { id, viewId, token } = await stored({ hiddenFields: "secret" });
      expect(await refusal(token)).toBe("invalid_view");
      expect(await unreadable(id, viewId)).toEqual(["hiddenFields"]);
      await owner
        .call()
        .catalog.updateView({ viewId, patch: { hiddenFields: ["secret"] } });
      expect(await shown(token)).toBe(3);
    });
  });

  it("refuses a range without two ends at the door, as an invalid filter", async () => {
    const { id, viewId } = await shared({
      secret: { fieldType: "number" },
      values: ["2"],
      filter: { column: "secret", op: "is", value: "2" },
    });
    const range = (value: unknown) => ({
      conjunction: "and" as const,
      conditions: [{ column: "secret", op: "is_between" as const, value }],
    });
    // What a page is told, as the server words a refusal.
    const told = (call: Promise<unknown>) =>
      call.then(
        () => "ok",
        (error: unknown) =>
          error instanceof TRPCError ? describeTRPCError(error).code : "other",
      );
    for (const value of ["10", ["10"]]) {
      expect(
        await told(
          owner
            .call()
            .rows.read({ tableId: id, limit: 10, filter: range(value) }),
        ),
      ).toBe("invalid_filter");
      // Saved, it was refused as a view that does not fit its table.
      expect(
        await told(
          owner
            .call()
            .catalog.updateView({ viewId, config: { filter: range(value) } }),
        ),
      ).toBe("invalid_filter");
    }
    expect(
      await told(
        owner
          .call()
          .rows.read({ tableId: id, limit: 10, filter: range(["", "5"]) }),
      ),
    ).toBe("ok");
  });
});
