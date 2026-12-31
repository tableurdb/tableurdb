/**
 * A base whose fields somebody manages without sharing it (`KEEPER`), and what
 * its owner shares of it: for the tests of what a change of the fields has go
 * out by somebody else's links, feeds, dashboards and automations.
 */
import type { FilterGroup, Permission } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { calendarFeedDocument } from "../data/calendar-feeds.js";
import { createMadeRole } from "../data/made-roles.js";
import { bindRole } from "../data/members.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { enrollTotp, errorCode } from "./caller.test-helpers.js";

/** Whoever may change the fields, and take nothing out. */
export const KEEPER: Permission[] = ["rows.read", "schema.manage"];
export const PUBLISHER: Permission[] = [...KEEPER, "data.export", "publish"];
export const SECRET = "secret-4711";
export const HELD = "field_in_shared_filter";

/** Called in a `describe`: made before its tests, emptied before each. */
export function sharedBase(name: string) {
  let world: BaseWorld;
  let db: Database;
  let made = 0;
  const owner = () => world.owner.call();
  const viewer = () => world.viewer.call();
  const audit = <T>(work: Parameters<typeof withAudit<T>>[2]) =>
    withAudit(db, { userId: world.ownerId, source: "web" }, work);

  const hold = async (...permissions: Permission[]) => {
    const role = await createMadeRole(db, world.ownerId, {
      name: `Role ${String((made += 1))}`,
      permissions,
    });
    await audit(async (tx) => {
      await tx
        .deleteFrom("attributions")
        .where("userId", "=", world.viewerId)
        .execute();
      await bindRole(tx, world.viewerId, role, world.baseId);
    });
  };
  /** Holds a role on each of these tables, and none on their base. */
  const holdOn = async (...given: Array<[string, Permission[]]>) => {
    const roles: Array<{ scopeId: string; madeRoleId: string }> = [];
    for (const [scopeId, permissions] of given) {
      const role = await createMadeRole(db, world.ownerId, {
        name: `Role ${String((made += 1))}`,
        permissions,
      });
      roles.push({ scopeId, madeRoleId: role.id });
    }
    await audit(async (tx) => {
      await tx
        .deleteFrom("attributions")
        .where("userId", "=", world.viewerId)
        .execute();
      for (const role of roles) {
        await tx
          .insertInto("attributions")
          .values({ ...role, userId: world.viewerId, scope: "table" })
          .execute();
      }
    });
  };
  const only = (column: string, value: string): FilterGroup => ({
    conjunction: "and",
    conditions: [{ column, op: "is", value }],
  });
  type Columns = Parameters<
    ReturnType<typeof owner>["catalog"]["createTable"]
  >[0]["columns"];
  const text = (name: string) => ({
    name,
    label: name,
    fieldType: "text" as const,
  });
  const date = (name: string) => ({
    name,
    label: name,
    fieldType: "date" as const,
  });
  const table = async (name: string, ...more: NonNullable<Columns>) =>
    (
      await owner().catalog.createTable({
        baseId: world.baseId,
        name: `${name} ${String((made += 1))}`,
        columns: [text("title"), ...more],
      })
    ).id;
  const row = async (tableId: string, values: Record<string, unknown>) =>
    (await owner().rows.insert({ tableId, values } as never)).id;
  const formula = (
    tableId: string,
    name: string,
    formulaSource: string,
    who = owner,
    position?: number,
  ) =>
    who().catalog.addColumn({
      tableId,
      name,
      label: name,
      fieldType: "formula",
      formulaSource,
      ...(position !== undefined && { position }),
    });
  const change = (tableId: string, name: string, more: object, who = viewer) =>
    errorCode(who().catalog.updateColumn({ tableId, name, ...more }));
  const view = async (
    tableId: string,
    viewType: "grid" | "calendar" | "form",
    config: object = {},
  ) => {
    const { id } = await owner().catalog.createView({
      tableId,
      name: `View ${String((made += 1))}`,
      viewType,
    });
    await owner().catalog.updateView({ viewId: id, config });
    return id;
  };
  /** The owner's link to such a view, and what whoever holds it is given. */
  const linked = async (tableId: string, config: object = {}) => {
    const viewId = await view(tableId, "grid", config);
    const { token } = await owner().catalog.createShare({ viewId });
    return {
      viewId,
      given: async () =>
        JSON.stringify((await owner().share.rows({ token })).rows),
    };
  };
  /** A deal linked to one visit, whose price is kept off what is shared. */
  const pair = async (twoWay = false) => {
    const visits = await table("Visits", text("pay"));
    const deals = await table("Deals");
    const visit = await row(visits, { title: "Visit A", pay: SECRET });
    const deal = await row(deals, { title: "Deal 1" });
    await owner().catalog.addRelation({
      tableId: deals,
      name: "visit",
      label: "Visit",
      kind: "many_to_many",
      targetTableId: visits,
      twoWay,
    });
    await owner().rows.setLinks({
      tableId: deals,
      rowId: deal,
      column: "visit",
      targetIds: [visit],
    });
    await owner().catalog.addLookup({
      tableId: deals,
      relation: "visit",
      target: "title",
      name: "seen",
      label: "Seen",
    });
    return { visits, deals };
  };
  const columnId = async (tableId: string, name: string) =>
    (
      await db
        .selectFrom("dataColumns")
        .select("id")
        .where("tableId", "=", tableId)
        .where("name", "=", name)
        .executeTakeFirstOrThrow()
    ).id;
  const back = (kind: "table" | "column" | "view" | "dashboard", id: string) =>
    errorCode(viewer().catalog.restore({ kind, id }));

  beforeAll(async () => {
    world = await baseWorld(name, "Sales");
    ({ db } = world);
    await enrollTotp(world.viewer);
  }, 120_000);
  afterAll(async () => {
    await world.close();
  });
  beforeEach(async () => {
    await audit(async (tx) => {
      await tx.deleteFrom("delegatedAccesses").execute();
      await tx.deleteFrom("automations").execute();
      await tx.deleteFrom("dashboards").execute();
      await tx.deleteFrom("webhooks").execute();
    });
    await hold(...KEEPER);
  });
  /** An address of the owner's feed of a calendar, and what it tells. */
  const feedOf = async (viewId: string) => {
    const { url } = await owner().catalog.renewCalendarFeed({ viewId });
    const token = /\/ical\/(tdbcal_[A-Za-z0-9_-]+)/.exec(url)?.[1] ?? "";
    const told = async (property: string) => {
      const document = await calendarFeedDocument(
        db,
        token,
        "https://grid.example.org",
        new Date("2026-06-15T12:00:00.000Z"),
      );
      return document === null
        ? null
        : document
            .split("\r\n")
            .filter((line) => line.startsWith(property))
            .map((line) => line.slice(line.indexOf(":") + 1));
    };
    return {
      days: () => told("DTSTART"),
      names: () => told("SUMMARY"),
    };
  };

  return {
    get world() {
      return world;
    },
    get db() {
      return db;
    },
    owner,
    viewer,
    audit,
    hold,
    holdOn,
    only,
    text,
    date,
    table,
    row,
    formula,
    change,
    view,
    linked,
    pair,
    columnId,
    back,
    feedOf,
  };
}
