/**
 * Rows leave a base through the roles that let them out (ADR 0129, 0131):
 * roles add up, so what someone reads through one that does not export
 * stays in the application, whatever another lets them export. Each way
 * out is asked, by someone who reads every row through a group's role and
 * exports some of them, with fewer fields, through their own.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import type { AutomationAction } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerAttachmentRoutes } from "../attachments.js";
import { loadBindings, requestActor } from "../auth/access.js";
import { keyRing } from "../auth/key-ring.js";
import { createApiToken } from "../auth/tokens.js";
import { scriptHost } from "../automation-scripts/host.js";
import {
  handleAutomationEvent,
  runAutomation,
  type AutomationDeps,
} from "../automations.js";
import { withAudit } from "../data/audit-context.js";
import { calendarFeedDocument } from "../data/calendar-feeds.js";
import { assertMayCopyRows } from "../data/data-ops.js";
import { exportTable } from "../data-transfer.js";
import { DiskStore } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import { jobFileReadableBy, type JobRow } from "../jobs.js";
import { getRecord, listRecords } from "../public-api/operations.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { uploadSlots } from "../upload-slots.js";
import { handleWebhookEvent } from "../webhooks.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const DAY = "2026-11-20";
/** Amounts no id or date holds by chance. */
const EU_AMOUNT = 918273645;
const US_AMOUNT = 827364519;

describe("what leaves a base through several roles", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner: TestBrowser;
  let mixed: TestBrowser;
  const ids = {
    owner: "",
    mixed: "",
    base: "",
    table: "",
    log: "",
    eu: "",
    us: "",
  };
  const { browser, account, start } = adminBench("taking-out", PASSWORD);
  const { bus } = recordingBus();

  const view = (viewType: "grid" | "calendar") =>
    owner.call().catalog.createView({
      tableId: ids.table,
      name: `${viewType} ${randomBytes(3).toString("hex")}`,
      viewType,
    });
  const bearer = async () => ({
    authorization: `Bearer ${(await createApiToken(db, ids.mixed, "Script", { days: 1 })).token}`,
  });

  beforeAll(async () => {
    const bench = await start();
    ({ db, close } = bench);
    owner = browser();
    const ownerId = await signUpProved(owner, db, account("owner"));
    ids.owner = ownerId;
    await enrollTotp(owner);
    ids.base = (await owner.call().catalog.createBase({ name: "Sales" })).id;
    ids.table = (
      await owner.call().catalog.createTable({
        baseId: ids.base,
        name: "Orders",
        columns: [
          { name: "ref", label: "Ref", fieldType: "text" },
          { name: "region", label: "Region", fieldType: "text" },
          { name: "day", label: "Day", fieldType: "date" },
          { name: "amount", label: "Amount", fieldType: "number" },
          { name: "doc", label: "Doc", fieldType: "attachment" },
        ],
      })
    ).id;
    ids.log = (
      await owner.call().catalog.createTable({
        baseId: ids.base,
        name: "Log",
        columns: [
          { name: "said", label: "Said", fieldType: "text" },
          { name: "doc", label: "Doc", fieldType: "attachment" },
        ],
      })
    ).id;
    const add = async (region: string, amount: number) =>
      (
        await owner.call().rows.insert({
          tableId: ids.table,
          values: { ref: `${region}-1`, region, day: DAY, amount },
        })
      ).id;
    ids.eu = await add("EU", EU_AMOUNT);
    ids.us = await add("US", US_AMOUNT);

    mixed = browser();
    ids.mixed = await signUpProved(mixed, db, account("mixed"));
    const builder = (
      await bench.admin.call().admin.roles.create({
        name: "Builder without export",
        permissions: [
          "rows.read",
          "rows.write",
          "rows.delete",
          "api.access",
          "publish",
          "views.manage",
          "webhooks.manage",
          "automations.manage",
        ],
      })
    ).id;
    // Everything on the table through a group, without the export.
    await withAudit(db, { userId: ownerId }, async (tx) => {
      const group = await tx
        .insertInto("groups")
        .values({ displayName: "Everyone in sales" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await tx
        .insertInto("groupMembers")
        .values({ groupId: group.id, userId: ids.mixed })
        .execute();
      for (const scopeId of [ids.table, ids.log]) {
        await tx
          .insertInto("attributions")
          .values({
            groupId: group.id,
            madeRoleId: builder,
            scope: "table",
            scopeId,
          })
          .execute();
      }
    });
    // Their own role exports some rows, and not what they are worth.
    await owner.call().catalog.setTableRole({
      tableId: ids.table,
      userId: ids.mixed,
      role: "viewer",
    });
    await owner.call().catalog.setTableAcl({
      tableId: ids.table,
      userId: ids.mixed,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "region", op: "is", value: "EU" }],
      },
      columns: ["ref", "region", "day"].map((column) => ({
        column,
        access: "read" as const,
      })),
    });
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  /** Only what may go out: the one row, and no amount. */
  const only = (text: string) => {
    expect(text).toContain("EU-1");
    expect(text).not.toContain("US-1");
    expect(text).not.toContain(String(EU_AMOUNT));
    expect(text).not.toContain(String(US_AMOUNT));
  };

  it("shows every row and field in the application", async () => {
    const { rows } = await mixed
      .call()
      .rows.read({ tableId: ids.table, limit: 10 });
    expect(rows.map((row) => [row.ref, Number(row.amount)]).sort()).toEqual([
      ["EU-1", EU_AMOUNT],
      ["US-1", US_AMOUNT],
    ]);
  });

  it("a file holds what may be exported", async () => {
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", ids.table)
      .executeTakeFirstOrThrow();
    const folder = await mkdtemp(join(tmpdir(), "taking-out-"));
    for (const format of ["csv", "json"] as const) {
      const path = join(folder, `file.${format}`);
      await exportTable(
        { db },
        { userId: ids.mixed, bindings: await loadBindings(db, ids.mixed) },
        table,
        { format },
        { path, maxRows: 1_000 },
      );
      only(await readFile(path, "utf8"));
    }
  });

  it("a print holds what may be exported", async () => {
    const { id } = await view("grid");
    only(
      JSON.stringify(
        await mixed.call().rows.print({ tableId: ids.table, viewId: id }),
      ),
    );
  });

  it("a token reads what may be exported, by every way in", async () => {
    const headers = await bearer();
    const token = mixed.call(headers);
    only(
      JSON.stringify(await token.rows.read({ tableId: ids.table, limit: 10 })),
    );
    const total = async (who: typeof token) =>
      JSON.stringify(
        await who.rows.aggregate({
          tableId: ids.table,
          items: [{ column: "amount", fn: "sum" }],
        }),
      );
    // Not even added up: a hidden field reads as empty.
    expect(await total(token)).not.toMatch(/[1-9]/);
    expect(await total(mixed.call())).toContain(String(EU_AMOUNT + US_AMOUNT));
    expect(
      await errorCode(
        token.rows.audit({ tableId: ids.table, recordId: ids.us }),
      ),
    ).toBe("access_denied");
    only(
      JSON.stringify(
        await token.rows.audit({ tableId: ids.table, recordId: ids.eu }),
      ),
    );

    const actor = await requestActor(db, headers, undefined);
    if (!actor) throw new Error("no actor");
    const api = {
      db,
      bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    } as never;
    only(JSON.stringify(await listRecords(api, actor, ids.table, {})));
    expect(await errorCode(getRecord(api, actor, ids.table, ids.us))).toBe(
      "not_found",
    );
  });

  it("a token reads a dashboard's figure as it reads the table", async () => {
    const board = await owner
      .call()
      .dashboards.create({ baseId: ids.base, name: "Figures" });
    const { id: widgetId } = await owner.call().dashboards.upsertWidget({
      dashboardId: board.id,
      title: "Total",
      kind: "metric",
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      config: { tableId: ids.table, column: "amount", fn: "sum" },
    });
    const figure = async (who: ReturnType<TestBrowser["call"]>) =>
      JSON.stringify(
        await who.dashboards.widgetData({ dashboardId: board.id, widgetId }),
      );
    expect(await figure(mixed.call())).toContain(String(EU_AMOUNT + US_AMOUNT));
    const byToken = await figure(mixed.call(await bearer()));
    for (const amount of [EU_AMOUNT, US_AMOUNT, EU_AMOUNT + US_AMOUNT]) {
      expect(byToken).not.toContain(String(amount));
    }
  });

  it("a file is served only while its author may export what it holds", async () => {
    const job = {
      id: randomUUID(),
      kind: "export",
      userId: ids.mixed,
      tokenId: null,
      baseId: ids.base,
      tableId: ids.table,
      input: { tableId: ids.table, format: "csv" },
    } as unknown as JobRow;
    const store = new DiskStore(await mkdtemp(join(tmpdir(), "taking-out-")));
    const { result } = await jobRunners({
      db,
      bus,
      files: store,
      log: () => undefined,
    }).export({ job, progress: async () => {} } as never);
    const served = async (written: unknown) =>
      jobFileReadableBy(db, { ...job, result: written } as JobRow, {
        user: { id: ids.mixed, isAdmin: false },
        bindings: await loadBindings(db, ids.mixed),
      });
    expect(result).toMatchObject({ rulesPrint: expect.any(String) });
    expect(await served(result)).toBe(true);
    // Written when every role of theirs was read, or under no rule at all.
    expect(await served({ ...result, rulesPrint: null })).toBe(false);
  });

  it("a view's link shows what its maker may export", async () => {
    const { id } = await view("grid");
    const link = await mixed.call().catalog.createShare({ viewId: id });
    only(
      JSON.stringify(await browser().call().share.rows({ token: link.token })),
    );
  });

  it("a webhook sends what its maker may export", async () => {
    const { id } = await mixed.call().catalog.createWebhook({
      tableId: ids.table,
      kind: "smtp",
      target: "audit@example.org",
      events: ["update"],
      includeValues: true,
    });
    for (const rowId of [ids.eu, ids.us]) {
      await handleWebhookEvent(
        { db, key: new Map() as never, smtp: {}, log: () => undefined },
        { tableId: ids.table, rowId, event: "update" } as never,
      );
    }
    const sent = await db
      .selectFrom("deliveries")
      .select("payload")
      .where("webhookId", "=", id)
      .execute();
    expect(sent).toHaveLength(1);
    only(JSON.stringify(sent));
  });

  it("a calendar's feed holds what its owner may export", async () => {
    const { id } = await view("calendar");
    const feed = await mixed.call().catalog.renewCalendarFeed({ viewId: id });
    const address = JSON.stringify(feed);
    const secret = /\/([A-Za-z0-9_-]{20,})(?:\.ics)?"/.exec(address)?.[1] ?? "";
    const document = await calendarFeedDocument(
      db,
      secret,
      "https://grid.example.org",
    );
    only(document ?? address);
  });

  it("nor does it say a field its owner reads and may not export", async () => {
    const { id } = await view("calendar");
    const { url } = await mixed
      .call()
      .catalog.renewCalendarFeed({ viewId: id });
    const { feed } = await mixed.call().catalog.calendarFeed({ viewId: id });
    expect(feed?.fields).toContain("region");
    expect(feed?.fields).not.toContain("amount");
    const say = (says: string[]) =>
      errorCode(mixed.call().catalog.changeCalendarFeed({ viewId: id, says }));
    expect(await say(["region", "amount"])).toBe("unknown_column");
    expect(await say(["region"])).toBe("ok");
    // Chosen while they could, and kept from them since.
    const amount = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", ids.table)
      .where("name", "=", "amount")
      .executeTakeFirstOrThrow();
    await withAudit(db, { userId: ids.mixed, source: "web" }, (tx) =>
      tx
        .updateTable("delegatedAccesses")
        .set({ placeField: amount.id })
        .where("viewId", "=", id)
        .execute(),
    );
    const document =
      (await calendarFeedDocument(
        db,
        /\/ical\/(tdbcal_[A-Za-z0-9_-]+)/.exec(url)?.[1] ?? "",
        "https://grid.example.org",
      )) ?? "";
    only(document);
    expect(document).toContain("DESCRIPTION:Region: EU");
    expect(document).not.toContain("LOCATION");
  });

  const COPY = {
    type: "create_record" as const,
    values: { said: "{{ref}} {{amount}}" },
  };
  it.each([
    [
      "its row",
      (tableId: string): AutomationAction[] => [{ ...COPY, tableId }],
      () => ids.eu,
    ],
    [
      "the rows it loops over",
      (tableId: string): AutomationAction[] => [
        {
          type: "for_each" as const,
          tableId: ids.table,
          limit: 10,
          actions: [{ ...COPY, tableId }],
        },
      ],
      () => undefined,
    ],
  ])(
    "an automation takes out what its author may export of %s",
    async (name, actions, rowId) => {
      const logged = async () =>
        (
          await owner.call().rows.read({ tableId: ids.log, limit: 50 })
        ).rows.map((row) => row.said);
      const before = (await logged()).length;
      const saved = await mixed.call().automations.create({
        tableId: ids.table,
        name,
        enabled: true,
        trigger: { type: "row_updated" },
        actions: actions(ids.log),
      });
      const automation = await db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", saved.id)
        .executeTakeFirstOrThrow();
      const deps = {
        db,
        bus,
        webOrigin: "https://grid.example.org",
        log: () => undefined,
      } as unknown as AutomationDeps;
      // Its row, then one its author reads and may not take out.
      const rows = rowId() ? [ids.eu, ids.us] : [undefined];
      for (const row of rows) {
        await runAutomation(deps, automation, {
          ...(row ? { rowId: row } : {}),
          depth: 0,
          trigger: "row_updated",
        });
      }
      const written = (await logged()).slice(before);
      expect(written).toHaveLength(1);
      only(JSON.stringify(written));
    },
  );

  it("a script reads what its author may export, in any table it names", async () => {
    const author = await loadBindings(db, ids.mixed);
    const user = await db
      .selectFrom("users")
      .select(["id", "email", "displayName"])
      .where("id", "=", ids.mixed)
      .executeTakeFirstOrThrow();
    const host = scriptHost(
      {
        db,
        bus,
        publicUrl: "https://grid.example.org",
        keys: keyRing(randomBytes(32)),
        log: () => undefined,
      },
      {
        author: { user, bindings: author } as never,
        baseId: ids.base,
        origin: { source: "automation:test", depth: 1 },
      },
    );
    only(JSON.stringify(await host("records.list", { table: "Orders" })));
    expect(await host("records.get", { table: "Orders", id: ids.us })).toBe(
      null,
    );
    // It writes there, and reads nothing: no role of theirs lets it out.
    expect(
      await errorCode(Promise.resolve(host("records.list", { table: "Log" }))),
    ).toBe("access_denied");
    expect(
      await host("records.create", { table: "Log", fields: { said: "kept" } }),
    ).toBeTruthy();
  });

  it("no copy of a table holds what its author may not export", async () => {
    const copied = async (userId: string) => {
      const bindings = await loadBindings(db, userId);
      return errorCode(
        Promise.resolve().then(() => {
          assertMayCopyRows(
            { userId, bindings },
            { id: ids.table, baseId: ids.base },
          );
        }),
      );
    };
    expect(await copied(ids.owner)).toBe("ok");
    expect(await copied(ids.mixed)).toBe("copy_under_rules");
  });

  it("a token downloads the files it may read", async () => {
    const store = new DiskStore(await mkdtemp(join(tmpdir(), "taking-out-")));
    const attach = async (tableId: string, rowId: string) => {
      const key = `att${randomBytes(16).toString("hex")}`.slice(0, 30);
      await withAudit(db, { userId: ids.owner }, (tx) =>
        tx
          .insertInto("attachments")
          .values({
            key,
            tableId,
            filename: "contract.txt",
            mime: "text/plain",
            size: 8,
            createdBy: ids.owner,
          })
          .execute(),
      );
      await store.put(key, Buffer.from("contract"), "text/plain");
      await owner.call().rows.updateMany({
        tableId,
        updates: [{ rowId, values: { doc: [key] } }],
      });
      return key;
    };
    const logged = await owner.call().rows.insert({
      tableId: ids.log,
      values: { said: "with a file" },
    });
    const files = [
      // On a row their exporting role does not reach.
      await attach(ids.table, ids.us),
      // In a table where no role of theirs exports: no rule holds there.
      await attach(ids.log, logged.id),
    ];
    const app = Fastify();
    await app.register(cookie);
    await registerAttachmentRoutes(app, {
      db,
      files: store,
      encryptionKey: keyRing(randomBytes(32)),
      uploads: uploadSlots(1),
    });
    const download = async (userId: string) => {
      const { token } = await createApiToken(db, userId, "Files", { days: 1 });
      const answers: number[] = [];
      for (const key of files) {
        const answer = await app.inject({
          method: "GET",
          url: `/api/attachments/${key}`,
          headers: { authorization: `Bearer ${token}` },
        });
        answers.push(answer.statusCode);
      }
      return answers;
    };
    expect(await download(ids.owner)).toEqual([200, 200]);
    expect(await download(ids.mixed)).toEqual([404, 404]);
    await app.close();
  });

  it("a token reads a base's activity as it reads its rows", async () => {
    const activity = async (who: ReturnType<TestBrowser["call"]>) =>
      JSON.stringify(
        await who.catalog.baseActivity({ baseId: ids.base, limit: 50 }),
      );
    expect(await activity(mixed.call())).toContain("US-1");
    expect(await activity(mixed.call(await bearer()))).not.toContain("US-1");
  });

  it("a token reads the trash as it reads its rows", async () => {
    const gone = await owner.call().rows.insert({
      tableId: ids.table,
      values: { ref: "US-GONE", region: "US", day: DAY, amount: 1 },
    });
    await owner
      .call()
      .rows.deleteMany({ tableId: ids.table, rowIds: [gone.id] });
    const trash = async (who: ReturnType<TestBrowser["call"]>) =>
      JSON.stringify(await who.rows.trash({ tableId: ids.table, limit: 50 }));
    expect(await trash(mixed.call())).toContain("US-GONE");
    expect(await trash(mixed.call(await bearer()))).not.toContain("US-GONE");

    // One they deleted themselves, which nothing compares with a rule now.
    const own = await owner.call().rows.insert({
      tableId: ids.table,
      values: { ref: "US-OWN", region: "US", day: DAY, amount: 1 },
    });
    await mixed
      .call()
      .rows.deleteMany({ tableId: ids.table, rowIds: [own.id] });
    expect(await trash(mixed.call())).toContain("US-OWN");
    const byToken = await trash(mixed.call(await bearer()));
    expect(byToken).toContain(own.id);
    expect(byToken).not.toContain("US-OWN");
  });

  it("a token reads the comments of the rows it reads", async () => {
    for (const rowId of [ids.eu, ids.us]) {
      await owner.call().rows.addComment({
        tableId: ids.table,
        rowId,
        body: `about ${rowId}`,
      });
    }
    const comments = async (
      who: ReturnType<TestBrowser["call"]>,
      rowId: string,
    ) => JSON.stringify(await who.rows.comments({ tableId: ids.table, rowId }));
    expect(await comments(mixed.call(), ids.us)).toContain("about");
    const token = mixed.call(await bearer());
    expect(await comments(token, ids.eu)).toContain("about");
    expect(await errorCode(comments(token, ids.us))).toBe("access_denied");
  });

  it("a token counts the rows it reads", async () => {
    const counted = async (who: ReturnType<TestBrowser["call"]>) =>
      (await who.catalog.activity({ tableIds: [ids.table, ids.log] })).map(
        (table) => [table.tableId, table.rows?.total],
      );
    const inTheApplication = new Map((await counted(mixed.call())) as never);
    expect(inTheApplication.get(ids.table)).toBe(2);
    expect(inTheApplication.has(ids.log)).toBe(true);
    // One row of the first, and nothing of the second: no export there.
    expect(await counted(mixed.call(await bearer()))).toEqual([[ids.table, 1]]);
  });

  it("an automation's conditions ask nothing its author may not export", async () => {
    const big = {
      conjunction: "and" as const,
      conditions: [{ column: "amount", op: "gt" as const, value: 900_000_000 }],
    };
    const deps = {
      db,
      bus,
      webOrigin: "https://grid.example.org",
      log: () => undefined,
    } as unknown as AutomationDeps;
    const say = (said: string) => ({
      type: "create_record" as const,
      tableId: ids.log,
      values: { said },
    });
    const save = async (
      name: string,
      trigger: Parameters<
        ReturnType<TestBrowser["call"]>["automations"]["create"]
      >[0]["trigger"],
      actions: AutomationAction[],
    ) => {
      const { id } = await mixed.call().automations.create({
        tableId: ids.table,
        name,
        enabled: true,
        trigger,
        actions,
      });
      return db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
    };
    const branching = await save("Branch", { type: "row_updated" }, [
      {
        type: "branch",
        when: big,
        then: [say("told big")],
        otherwise: [say("told small")],
      },
    ]);
    await runAutomation(deps, branching, {
      rowId: ids.eu,
      depth: 0,
      trigger: "row_updated",
    });
    const log = JSON.stringify(
      (await owner.call().rows.read({ tableId: ids.log, limit: 50 })).rows,
    );
    expect(log).not.toContain("told big");

    const entering = await save(
      "Enters",
      { type: "enters_filter", filter: big },
      [say("entered")],
    );
    await handleAutomationEvent(deps, {
      tableId: ids.table,
      rowId: ids.eu,
      event: "update",
      columns: ["amount"],
    } as never);
    const matched = await db
      .selectFrom("automationMatches")
      .select("rowId")
      .where("automationId", "=", entering.id)
      .execute();
    expect(matched).toEqual([]);
  });
});
