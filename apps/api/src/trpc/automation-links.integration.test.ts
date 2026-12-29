/**
 * An automation that gives each row the link that completes it (ADR 0267):
 * made as its author, within the instance's rule for links, mailed and not
 * kept; and one that an answer by such a link starts.
 */
import { emptyStore } from "../files/store.test-helpers.js";
import { randomBytes } from "node:crypto";
import type { AutomationAction, AutomationTrigger } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AutomationDeps, handleAutomationEvent } from "../automations.js";
import { withAudit } from "../data/audit-context.js";
import { createMadeRole } from "../data/made-roles.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { purgeRowLinks } from "../data/sharing.js";
import { fakeSmtp, mailText } from "../mail.test-helpers.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { writeSettings } from "../settings.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const ADDRESS = /https:\/\/[^\s]+\/s\/([A-Za-z0-9_-]+)/;

describe("an automation that sends a row's link", () => {
  let world: BaseWorld;
  let db: Database;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let nobody: TestBrowser;
  let keeper: TestBrowser;
  let keeperId = "";
  let tableId = "";
  let otherId = "";
  let formId = "";
  let otherForm = "";

  const automations = () => world.owner.call().automations;
  const add = async (values: Record<string, string>, into = tableId) =>
    (await world.owner.call().rows.insert({ tableId: into, values })).id;
  const phoneOf = async (rowId: string) =>
    (await world.owner.call().rows.get({ tableId, rowIds: [rowId] })).rows[0]
      ?.phone;
  const send = (more: Partial<AutomationAction> = {}): AutomationAction[] => [
    { type: "make_link", viewId: formId, ...more } as AutomationAction,
    {
      type: "send_email",
      to: "{{email}}",
      subject: "Your details",
      body: "Hello {{company}}, complete them here: {{form_link}}",
    },
  ];
  const save = (
    actions: AutomationAction[],
    trigger: AutomationTrigger = { type: "row_created" },
    who = world.owner,
  ) =>
    who.call().automations.create({
      tableId,
      name: "Ask for their details",
      enabled: true,
      trigger,
      actions,
    });
  const policy = (patch: Parameters<typeof writeSettings>[2]) =>
    writeSettings(db, world.ownerId, patch);
  /** The link the last mail gives, read as its reader does. */
  const mailed = () => {
    const mail = smtp.received.at(-1);
    return ADDRESS.exec(mail ? mailText(mail) : "")?.[1] ?? "";
  };
  const shares = async (rowId: string) =>
    (await world.owner.call().catalog.rowShares({ tableId, rowId })).shares;

  beforeAll(async () => {
    smtp = await fakeSmtp();
    world = await baseWorld("automation_links", "Suppliers", {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: smtp.port,
      SMTP_FROM: "grid@example.org",
    });
    ({ db } = world);
    const browsers = plainBrowsers(() => db);
    nobody = browsers();
    keeper = browsers();
    keeperId = await signUpProved(keeper, db, {
      email: `kim-${randomBytes(6).toString("hex")}@example.org`,
      displayName: "Kim Keeper",
      password: PASSWORD,
    });
    await joinBase(db, {
      baseId: world.baseId,
      userId: keeperId,
      role: "editor",
    });
    const made = async (name: string) => {
      const { id } = await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name,
        columns: [
          { name: "company", label: "Company", fieldType: "text" },
          { name: "email", label: "Mail", fieldType: "text" },
          { name: "phone", label: "Phone", fieldType: "text" },
        ],
      });
      const view = await world.owner.call().catalog.createView({
        tableId: id,
        name: "Your details",
        viewType: "form",
        config: {
          form: { fields: [{ column: "company" }, { column: "phone" }] },
        },
      });
      return [id, view.id] as const;
    };
    [tableId, formId] = await made("Suppliers");
    [otherId, otherForm] = await made("Clients");
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await world.close();
  });

  it("mails each row its own link, whose answer completes that row", async () => {
    const { id } = await save(send({ days: 7 }));
    const rowId = await add({ company: "Acme", email: "ann@example.org" });
    const run = await automations().runNow({ automationId: id, rowId });
    expect(run).toEqual({ status: "success" });
    const token = mailed();
    expect(token).not.toBe("");
    const opened = await nobody.call().share.open({ token });
    expect(opened.row?.values).toEqual({ company: "Acme", phone: null });
    await nobody.call().share.submit({
      token,
      values: { phone: "01 02 03" },
      seen: { phone: null },
    });
    expect(await phoneOf(rowId)).toBe("01 02 03");
    // Listed on its row, as one made by hand is, for the days it was given.
    const [share] = await shares(rowId);
    expect(share).toMatchObject({ form: "Your details" });
    const life =
      new Date(share?.expiresAt ?? 0).getTime() -
      new Date(share?.createdAt ?? 0).getTime();
    expect(Math.round(life / 86_400_000)).toBe(7);
    const [making] = await db
      .selectFrom("auditEvents")
      .select(["userId", "source"])
      .where("source", "=", `automation:${id}`)
      .execute();
    expect(making?.userId).toBe(world.ownerId);
    // The run says a link was made, and gives it to nobody.
    const { runs } = await automations().runs({ automationId: id });
    expect(runs[0]?.steps?.map((step) => [step.type, step.ok])).toEqual([
      ["1.make_link", true],
      ["2.send_email", true],
    ]);
    expect(JSON.stringify(runs)).not.toContain(token);
  });

  it("gives each row of a loop its own", async () => {
    const people = [
      await add({ company: "One", email: "one@example.org" }, otherId),
      await add({ company: "Two", email: "two@example.org" }, otherId),
    ];
    const { id } = await save([
      {
        type: "for_each",
        tableId: otherId,
        limit: 10,
        actions: send({ viewId: otherForm }) as never,
      },
    ]);
    const before = smtp.received.length;
    await automations().runNow({
      automationId: id,
      rowId: await add({ company: "Zed", email: "zed@example.org" }),
    });
    const mails = smtp.received.slice(before);
    expect(mails.map((mail) => mail.to[0]).sort()).toEqual([
      "one@example.org",
      "two@example.org",
    ]);
    const tokens = mails.map((mail) => ADDRESS.exec(mailText(mail))?.[1] ?? "");
    expect(new Set(tokens).size).toBe(people.length);
    const companies = await Promise.all(
      tokens.map(
        async (token) =>
          (await nobody.call().share.open({ token })).row?.values.company,
      ),
    );
    expect(companies.sort()).toEqual(["One", "Two"]);
  });

  it("leaves no link where it failed and was passed over, not the one made before", async () => {
    const { id: gone } = await world.owner.call().catalog.createView({
      tableId,
      name: "A form that goes",
      viewType: "form",
      config: { form: { fields: [{ column: "phone" }] } },
    });
    const [link, mail] = send();
    if (!link || !mail) throw new Error("no actions");
    const { id } = await save([
      link,
      { type: "make_link", viewId: gone, goOn: true },
      mail,
    ]);
    await world.owner.call().catalog.deleteView({ viewId: gone });
    const rowId = await add({ company: "Last", email: "last@example.org" });
    expect(await automations().runNow({ automationId: id, rowId })).toEqual({
      status: "success",
      passed: 1,
    });
    expect(smtp.received.at(-1)?.to).toEqual(["last@example.org"]);
    expect(mailed()).toBe("");
  });

  it("makes no link in a trial, and says which form it would open", async () => {
    const rowId = await add({ company: "Tried", email: "try@example.org" });
    const before = smtp.received.length;
    const trial = await automations().try({
      tableId,
      name: "On screen",
      trigger: { type: "row_created" },
      actions: send(),
    });
    expect(trial.steps[0]?.would).toEqual({ form: "Your details" });
    expect(trial.steps[1]?.would?.text).toMatch(/\/s\/…$/);
    expect(await shares(rowId)).toEqual([]);
    expect(smtp.received).toHaveLength(before);
  });

  it("keeps to the instance's rule for links, when saved and at each run", async () => {
    const { id } = await save(send({ days: 90 }));
    const rowId = await add({ company: "Ruled", email: "rule@example.org" });
    const run = () => automations().runNow({ automationId: id, rowId });
    await policy({ publicLinks: "password" });
    expect(await errorCode(save(send()))).toBe("share_password_required");
    expect((await run()).status).toBe("failed");
    // Asked of every link since: this one asks it too.
    await policy({ publicLinks: "signed_in", tokenMaxDays: 30 });
    expect(await errorCode(save(send({ days: 90 })))).toBe(
      "token_lifetime_too_long",
    );
    expect((await run()).status).toBe("success");
    const [share] = await shares(rowId);
    expect(share?.signedInOnly).toBe(true);
    const life = new Date(share?.expiresAt ?? 0).getTime() - Date.now();
    expect(Math.round(life / 86_400_000)).toBe(30);
    await policy({ publicLinks: "allowed", tokenMaxDays: 365 });
  });

  it("is saved with a form of the row's table, by who may make its links", async () => {
    expect(await errorCode(save(send({ viewId: otherForm })))).toBe(
      "invalid_view",
    );
    // A text that puts in a link nothing made is told, not left with a hole.
    expect(await errorCode(save(send().slice(1)))).toBe("unknown_text_key");
    // Who manages automations and takes rows out, and may publish nothing.
    const role = await createMadeRole(db, world.ownerId, {
      name: "Automation keeper",
      permissions: [
        "rows.read",
        "rows.write",
        "automations.manage",
        "data.export",
      ],
    });
    await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx
        .updateTable("attributions")
        .set({ role: null, madeRoleId: role.id })
        .where("userId", "=", keeperId)
        .where("scopeId", "=", world.baseId)
        .execute(),
    );
    const asKeeper = (actions: AutomationAction[]) =>
      errorCode(save(actions, { type: "row_created" }, keeper));
    expect(await asKeeper(send())).toBe("access_denied");
    expect(
      await asKeeper([
        { type: "send_email", to: "{{email}}", subject: "Hello", body: "" },
      ]),
    ).toBe("ok");
  });

  it("keeps its form from who could not have made its links", async () => {
    // They change views and publish, and take nothing out (ADR 0198).
    const role = await createMadeRole(db, world.ownerId, {
      name: "Form changer",
      permissions: ["rows.read", "rows.write", "publish", "views.manage"],
    });
    await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx
        .updateTable("attributions")
        .set({ role: null, madeRoleId: role.id })
        .where("userId", "=", keeperId)
        .where("scopeId", "=", world.baseId)
        .execute(),
    );
    const { id: viewId } = await world.owner.call().catalog.createView({
      tableId,
      name: "Another form",
      viewType: "form",
      config: { form: { fields: [{ column: "phone" }] } },
    });
    const widen = () =>
      errorCode(
        keeper.call().catalog.updateView({
          viewId,
          patch: {
            form: { fields: [{ column: "phone" }, { column: "email" }] },
          },
        }),
      );
    const loop = await save([
      {
        type: "for_each",
        tableId,
        limit: 10,
        actions: send({ viewId }) as never,
      },
    ]);
    expect(await widen()).toBe("view_linked");
    // Off, another would switch it on and it would run as its author.
    await automations().setEnabled({ automationId: loop.id, enabled: false });
    expect(await widen()).toBe("view_linked");
    await automations().delete({ automationId: loop.id });
    expect(await widen()).toBe("ok");
  });

  it("keeps the rows its form offers from who could not let them out", async () => {
    const { catalog } = world.owner.call();
    // They complete a supplier by a link, and read some of the clients.
    const lee = plainBrowsers(() => db)();
    const userId = await signUpProved(lee, db, {
      email: `lee-${randomBytes(6).toString("hex")}@example.org`,
      displayName: "Lee Ledger",
      password: PASSWORD,
    });
    await enrollTotp(lee);
    await joinBase(db, { baseId: world.baseId, userId, role: "editor" });
    const only = (company: string) => ({
      conjunction: "and" as const,
      conditions: [{ column: "company", op: "is" as const, value: company }],
    });
    await narrowOn(db, world.ownerId, {
      tableId: otherId,
      userId,
      rowFilter: only("Fjord"),
      columns: [],
    });
    await catalog.setTableRole({ tableId, userId, role: "owner" });
    const taken = await catalog.createView({
      tableId: otherId,
      name: "Taken by suppliers",
      viewType: "grid",
    });
    const shown = { filter: only("Fjord") };
    await catalog.updateView({ viewId: taken.id, config: shown });
    const client = await catalog.addRelation({
      tableId,
      name: "client",
      label: "Client",
      kind: "one_to_many",
      targetTableId: otherId,
      twoWay: false,
    });
    const byView = { selectFrom: { view: taken.id } };
    const select = (config: object, who = lee) =>
      errorCode(
        who.call().catalog.updateColumn({
          tableId,
          name: client.name,
          config,
        } as never),
      );
    expect(await select(byView, world.owner)).toBe("ok");
    const { id: viewId } = await catalog.createView({
      tableId,
      name: "Whose supplier",
      viewType: "form",
      config: { form: { fields: [{ column: "phone" }] } },
    });
    const asks = (...columns: string[]) =>
      errorCode(
        lee.call().catalog.updateView({
          viewId,
          patch: { form: { fields: columns.map((column) => ({ column })) } },
        }),
      );
    const widen = (patch: object) =>
      errorCode(lee.call().catalog.updateView({ viewId: taken.id, patch }));

    const maker = await save(send({ viewId }));
    // No link is open: the next one would offer what is added meanwhile.
    expect(await asks("phone", client.name)).toBe("view_linked");
    expect(await asks("phone", "email")).toBe("ok");
    await catalog.updateView({
      viewId,
      patch: { form: { fields: [{ column: client.name }] } },
    });
    // Nor by the view its choices are in, nor by the field itself.
    expect(await widen({ filter: null })).toBe("view_linked");
    expect(await select({})).toBe("link_offered");

    await automations().delete({ automationId: maker.id });
    expect(await widen({ filter: null })).toBe("ok");
    expect(await select({})).toBe("ok");
  });

  it("keeps it while the automation's table is in the trash, which comes back as it was", async () => {
    const { catalog } = world.owner.call();
    const { id: goneId } = await catalog.createTable({
      baseId: world.baseId,
      name: "Seasonal",
      columns: [{ name: "email", label: "Mail", fieldType: "text" }],
    });
    // A form of the suppliers, by an automation of another table.
    const { id: viewId } = await catalog.createView({
      tableId,
      name: "By season",
      viewType: "form",
      config: { form: { fields: [{ column: "phone" }] } },
    });
    await automations().create({
      tableId: goneId,
      name: "Ask them all",
      enabled: true,
      trigger: { type: "row_created" },
      actions: [
        {
          type: "for_each",
          tableId,
          limit: 10,
          actions: send({ viewId }) as never,
        },
      ],
    });
    await catalog.deleteTable({ tableId: goneId });
    expect(
      await errorCode(
        keeper.call().catalog.updateView({
          viewId,
          patch: {
            form: { fields: [{ column: "phone" }, { column: "email" }] },
          },
        }),
      ),
    ).toBe("view_linked");
  });

  it("is made by a form whose fields are chosen: another would ask those added later too", async () => {
    const { catalog } = world.owner.call();
    const { id: viewId } = await catalog.createView({
      tableId,
      name: "Everything",
      viewType: "form",
    });
    expect(await errorCode(save(send({ viewId })))).toBe("form_asks_all");
    const choose = (columns: string[]) =>
      catalog.updateView({
        viewId,
        patch: { form: { fields: columns.map((column) => ({ column })) } },
      });
    await choose(["phone"]);
    const { id } = await save(send({ viewId }));
    const rowId = await add({ company: "Open", email: "open@example.org" });
    const run = async () =>
      (await automations().runNow({ automationId: id, rowId })).status;
    expect(await run()).toBe("success");
    await catalog.addColumn({
      tableId,
      name: "iban",
      label: "IBAN",
      fieldType: "text",
    });
    await run();
    expect(
      (await nobody.call().share.open({ token: mailed() })).columns.map(
        ({ name }) => name,
      ),
    ).toEqual(["phone"]);
    // Opened to every field since, by someone who may: it makes no more.
    await choose([]);
    expect(await run()).toBe("failed");
  });

  it("leaves its row's list some months after it ended, and not before", async () => {
    const rowId = await add({ company: "Long ago" });
    const made = async () =>
      (
        await world.owner
          .call()
          .catalog.createRowShare({ viewId: formId, rowId, expiresInDays: 1 })
      ).id;
    const [open, ended, revoked] = [await made(), await made(), await made()];
    await world.owner.call().catalog.revokeShare({ shareId: revoked });
    const at = (days: number) => new Date(Date.now() + days * 86_400_000);
    const left = async () => (await shares(rowId)).map(({ id }) => id).sort();
    await purgeRowLinks(db, at(89));
    expect(await left()).toEqual([open, ended, revoked].sort());
    // Revoked today, ended tomorrow.
    await purgeRowLinks(db, at(90.5));
    expect(await left()).toEqual([open, ended].sort());
    await purgeRowLinks(db, at(91.5));
    expect(await left()).toEqual([]);
  });

  it("starts on an answer that completes a row, and not on one that adds one", async () => {
    const completed = await save([{ type: "delete_record" }], {
      type: "form_submitted",
      viewId: formId,
      completes: true,
    });
    const added = await save([{ type: "delete_record" }], {
      type: "form_submitted",
    });
    const rowId = await add({ company: "Told", email: "told@example.org" });
    const link = await world.owner
      .call()
      .catalog.createRowShare({ viewId: formId, rowId });
    const plain = await world.owner
      .call()
      .catalog.createShare({ viewId: formId });
    const deps: AutomationDeps = {
      db,
      bus: recordingBus().bus,
      smtp: {},
      files: emptyStore,
      webOrigin: "https://grid.example.org",
      log: () => undefined,
    };
    const fired = async (
      event: "insert" | "update",
      shareId: string,
      row = rowId,
      table = tableId,
    ) => {
      await sql`delete from graphile_worker._private_jobs`.execute(db);
      await handleAutomationEvent(deps, {
        tableId: table,
        rowId: row,
        event,
        source: `form:${shareId}`,
      });
      const queued = await sql<{ id: string }>`
        select j.payload->>'automationId' as id
          from graphile_worker._private_jobs j
          join graphile_worker._private_tasks t on t.id = j.task_id
         where t.identifier = 'automation_run'`.execute(db);
      return queued.rows
        .map((one) => one.id)
        .filter((one) => one === completed.id || one === added.id);
    };
    expect(await fired("update", link.id)).toEqual([completed.id]);
    expect(await fired("insert", plain.id)).toEqual([added.id]);
    // A row its answer links to is not the one it was asked of.
    const other = await add({ company: "Linked" });
    expect(await fired("update", link.id, other)).toEqual([]);
  });
});
