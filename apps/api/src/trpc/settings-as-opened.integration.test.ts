/**
 * A setting saved from a page opened earlier (ADR 0311), through the real
 * router on a migrated database: it never undoes what someone else set since.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type BaseWorld,
  baseWorld,
  PASSWORD,
} from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

let world: BaseWorld;
const call = () => world.owner.call();

beforeAll(async () => {
  world = await baseWorld("settings_as_opened", "Shop");
}, 120_000);

afterAll(async () => {
  await world.close();
});

describe("the rules of a table", () => {
  let tableId = "";
  const NO_RULE = { rowFilter: null, columns: [], viewIds: null };
  const every = (
    pay: "hide" | "read" | "write",
    note: "hide" | "read" | "write" = "write",
  ) => [
    { column: "name", access: "write" as const },
    { column: "pay", access: pay },
    { column: "note", access: note },
  ];
  const mine = {
    conjunction: "and" as const,
    conditions: [{ column: "name", op: "is" as const, value: "Ada" }],
  };
  const save = (rule: object, opened?: object) =>
    errorCode(
      call().catalog.setTableAcl({
        tableId,
        userId: world.viewerId,
        rowFilter: null,
        columns: [],
        ...rule,
        ...(opened ? { opened } : {}),
      } as never),
    );
  const clear = (opened?: object) =>
    errorCode(
      call().catalog.clearTableAcl({
        tableId,
        userId: world.viewerId,
        ...(opened ? { opened } : {}),
      } as never),
    );
  /** The rule as a page is given it. */
  const shown = async () => {
    const { rules } = await call().catalog.tableAcl({ tableId });
    const rule = rules.find(
      (one) => "userId" in one && one.userId === world.viewerId,
    );
    if (!rule) return NO_RULE;
    const { rowFilter, columns, viewIds } = rule;
    return { rowFilter, columns, viewIds };
  };

  beforeAll(async () => {
    tableId = (
      await call().catalog.createTable({
        baseId: world.baseId,
        name: "People",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "pay", label: "Pay", fieldType: "number" },
          { name: "note", label: "Note", fieldType: "text" },
        ],
      })
    ).id;
    // A rule narrows a role given on the table, never one on its base.
    await call().catalog.splitBaseRole({
      baseId: world.baseId,
      userId: world.viewerId,
    });
  });

  it("refuses one opened on another than the one kept, and keeps that one", async () => {
    const opened = await shown();
    expect(opened).toEqual(NO_RULE);
    // A colleague hides the pay, from a page opened at the same moment.
    expect(await save({ columns: every("hide") }, opened)).toBe("ok");
    const theirs = await shown();
    expect(await save({ rowFilter: mine }, opened)).toBe("saved_meanwhile");
    expect(await shown()).toEqual(theirs);
    // Opened on theirs, whoever saves knows what it replaces.
    expect(
      await save({ rowFilter: mine, columns: every("hide") }, theirs),
    ).toBe("ok");
    expect(await shown()).toEqual({ ...theirs, rowFilter: mine });
  });

  it("takes again what is already kept, and a caller that names nothing", async () => {
    const opened = await shown();
    const next = { columns: every("read", "hide"), viewIds: null };
    expect(await save(next, opened)).toBe("ok");
    // Its answer lost, the same is sent again from the same page, its fields
    // in another order.
    const again = { ...next, columns: [...next.columns].reverse() };
    expect(await save(again, opened)).toBe("ok");
    expect(await save({ columns: every("hide") })).toBe("ok");
  });

  it("takes away no rule that whoever asks was not shown", async () => {
    const opened = await shown();
    expect(await save({ columns: every("hide", "hide") }, opened)).toBe("ok");
    expect(await clear(opened)).toBe("saved_meanwhile");
    const now = await shown();
    expect(now.columns).toContainEqual({ column: "pay", access: "hide" });
    expect(await clear(now)).toBe("ok");
    expect(await clear(now)).toBe("ok");
    expect(await shown()).toEqual(NO_RULE);
  });

  it("is saved by one of two who ask at once", async () => {
    const opened = await shown();
    const sent = await Promise.all([
      save({ columns: every("hide") }, opened),
      save({ columns: every("write", "hide") }, opened),
    ]);
    expect([...sent].sort()).toEqual(["ok", "saved_meanwhile"]);
    expect((await shown()).columns).toContainEqual({
      column: sent[0] === "ok" ? "pay" : "note",
      access: "hide",
    });
  });
});

describe("what holds several things, each set by itself", () => {
  const settings = async () => await call().admin.settings();

  beforeAll(async () => {
    await call().admin.stepUp({ password: PASSWORD });
  });

  it("keeps the permission and the name someone else gave a role", async () => {
    const { id } = await call().admin.roles.create({
      name: "Helper",
      permissions: ["rows.read"],
    });
    // Two pages were opened on it: one renames it, the other gives a right.
    await Promise.all([
      call().admin.roles.update({ id, name: "Reader of rows" }),
      call().admin.roles.update({ id, permissions: { "data.export": true } }),
      call().admin.roles.update({ id, permissions: { "rows.comment": true } }),
    ]);
    const { made } = await call().admin.roles.list();
    const role = made.find((one) => one.id === id);
    expect(role?.name).toBe("Reader of rows");
    expect([...(role?.permissions ?? [])].sort()).toEqual([
      "data.export",
      "rows.comment",
      "rows.read",
    ]);
    // What a role must keep to is asked of what the two make together.
    expect(
      await errorCode(
        call().admin.roles.update({ id, permissions: { "rows.read": null } }),
      ),
    ).toBe("invalid_permissions");
  });

  it("keeps the limits someone else set, and every one of several lists", async () => {
    await Promise.all([
      call().admin.updateSettings({ limits: { "rate.auth": 40 } }),
      call().admin.updateSettings({ limits: { "rate.share": 60 } }),
      call().admin.updateSettings({ signupDomains: { "a.example": true } }),
      call().admin.updateSettings({ signupDomains: { "b.example": true } }),
      call().admin.updateSettings({ attachmentRefusedKinds: { page: true } }),
      call().admin.updateSettings({ attachmentRefusedKinds: { script: true } }),
    ]);
    const held = await settings();
    expect(held.limits).toEqual({ "rate.auth": 40, "rate.share": 60 });
    expect([...held.signupDomains].sort()).toEqual(["a.example", "b.example"]);
    expect([...held.attachmentRefusedKinds].sort()).toEqual(["page", "script"]);
    await call().admin.updateSettings({
      limits: { "rate.auth": null },
      signupDomains: { "a.example": null },
    });
    const left = await settings();
    expect(left.limits).toEqual({ "rate.share": 60 });
    expect(left.signupDomains).toEqual(["b.example"]);
  });

  it("keeps the address someone else corrected beside the name", async () => {
    const userId = world.viewerId;
    await Promise.all([
      call().admin.updateAccount({ userId, displayName: "Vera Reader" }),
      call().admin.updateAccount({ userId, email: "vera@example.org" }),
    ]);
    await call().admin.updateAccount({ userId });
    expect(
      await world.db
        .selectFrom("users")
        .select(["displayName", "email"])
        .where("id", "=", userId)
        .executeTakeFirst(),
    ).toEqual({ displayName: "Vera Reader", email: "vera@example.org" });
  });

  it("keeps the channels someone else chose for a kind of notice", async () => {
    const chosen = { event: "mention" as const };
    await Promise.all([
      call().notifications.setPreference({
        ...chosen,
        channels: { email_daily: true },
      }),
      call().notifications.setPreference({
        ...chosen,
        channels: { email_weekly: true },
      }),
      call().admin.notificationDefaults.set({
        ...chosen,
        channels: { email_daily: true },
      }),
      call().admin.notificationDefaults.set({
        ...chosen,
        channels: { email_weekly: true },
      }),
    ]);
    const { events } = await call().notifications.preferences();
    const defaults = await call().admin.notificationDefaults.get();
    for (const list of [events, defaults.events]) {
      const channels = list.find((one) => one.id === "mention")?.channels;
      expect(channels).toContain("email_daily");
      expect(channels).toContain("email_weekly");
    }
  });
});
