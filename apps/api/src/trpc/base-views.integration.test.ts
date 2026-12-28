/**
 * The views of a base by name (`catalog.baseViews`), against a real
 * database: each reader is told the views their tables list for them, and
 * no other.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession, SESSION_COOKIE } from "../auth/session.js";
import { createApiToken } from "../auth/tokens.js";
import { setTableAcl } from "../data/acl.js";
import { grantMember, splitBaseRole } from "../data/members.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import { loadBindings } from "../auth/access.js";
import { listTables, type PublicApiDeps } from "../public-api/index.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { errorCode, plainBrowsers } from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

describe("the views of a base, by name", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const browsers = plainBrowsers(() => db);
  const page = browsers();
  const signedIn = browsers();
  let owner = "";
  let ownerToken = "";
  let ninaToken = "";
  let edToken = "";
  let samToken = "";
  let baseId = "";
  let patientsId = "";
  let visitsId = "";
  let northId = "";

  const as = (token: string) => page.call({ authorization: `Bearer ${token}` });
  const account = async (name: string) => {
    const { id } = await db
      .insertInto("users")
      .values({
        email: `${name}-${suffix}@example.org`,
        displayName: name,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const { token } = await createApiToken(db, id, name, { days: 1 });
    return { id, token };
  };
  /** What a reader is told: each view as "table: view", in the order given. */
  const told = async (token: string) => {
    const { views } = await as(token).catalog.baseViews({ baseId });
    const table = new Map([
      [patientsId, "Patients"],
      [visitsId, "Visits"],
    ]);
    return views.map(
      (view) => `${table.get(view.tableId) ?? view.tableId}: ${view.name}`,
    );
  };

  beforeAll(async () => {
    const created = await createTestDatabase("base_views");
    db = created.db;
    close = created.close;
    const made = await account("owner");
    owner = made.id;
    ownerToken = made.token;
    const nina = await account("nina");
    ninaToken = nina.token;
    const ed = await account("ed");
    edToken = ed.token;
    samToken = (await account("sam")).token;
    signedIn.jar[SESSION_COOKIE] = (await createSession(db, owner)).token;
    await writeSettings(db, owner, { mfaScope: "admins" });
    baseId = (await insertBase(db, owner, { name: "Ward" })).id;
    const columns = [
      { name: "name", label: "Name", fieldType: "text" as const },
    ];
    patientsId = (
      await insertTable(db, owner, { baseId, name: "Patients", columns })
    ).id;
    visitsId = (
      await insertTable(db, owner, { baseId, name: "Visits", columns })
    ).id;
    northId = (
      await as(ownerToken).catalog.createView({
        tableId: patientsId,
        name: "North",
        viewType: "grid",
      })
    ).id;
    await as(ownerToken).catalog.createView({
      tableId: patientsId,
      name: "Owner's own",
      viewType: "grid",
      personal: true,
    });
    await as(ownerToken).catalog.createView({
      tableId: visitsId,
      name: "Board",
      viewType: "kanban",
    });
    // Nina reads both tables, Patients through the view "North" alone.
    await grantMember(db, owner, {
      baseId,
      email: `nina-${suffix}@example.org`,
      role: "editor",
    });
    await splitBaseRole(db, owner, { baseId, userId: nina.id });
    await setTableAcl(db, owner, {
      tableId: patientsId,
      userId: nina.id,
      rowFilter: null,
      columns: [],
      viewIds: [northId],
    });
    await as(ninaToken).catalog.createView({
      tableId: patientsId,
      name: "Nina's own",
      viewType: "grid",
      personal: true,
    });
    // Ed holds a role on Visits and none on the base.
    await giveOnTableOnly(db, owner, visitsId, ed.id, "viewer");
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("tells every shared view and the reader's own, tables then views in their order", async () => {
    const { views } = await as(ownerToken).catalog.baseViews({ baseId });
    const first = (await as(ownerToken).catalog.views({ tableId: patientsId }))
      .views[0];
    expect(await told(ownerToken)).toEqual([
      `Patients: ${first?.name ?? ""}`,
      "Patients: North",
      "Patients: Owner's own",
      expect.stringMatching(/^Visits: /),
      "Visits: Board",
    ]);
    expect(views.find((view) => view.name === "Board")).toEqual({
      id: expect.any(String),
      name: "Board",
      viewType: "kanban",
      tableId: visitsId,
      personal: false,
    });
  });

  it("tells what a view is for, where someone wrote it", async () => {
    await as(ownerToken).catalog.updateView({
      viewId: northId,
      config: { description: "Who the northern team calls" },
    });
    const { views } = await as(ownerToken).catalog.baseViews({ baseId });
    expect(
      views.flatMap((view) =>
        view.description === undefined ? [] : [[view.name, view.description]],
      ),
    ).toEqual([["North", "Who the northern team calls"]]);
  });

  it("tells a reader limited to some views those, and their own, on that table", async () => {
    const mine = await told(ninaToken);
    expect(mine.filter((line) => line.startsWith("Patients: "))).toEqual([
      "Patients: North",
      "Patients: Nina's own",
    ]);
    // A table their role does not narrow lists every shared view.
    expect(mine).toContain("Visits: Board");
    expect(mine).not.toContain("Patients: Owner's own");
  });

  it("tells a program the same, each view with the table it is of", async () => {
    // A program reads through the roles of its token's account.
    const deps = { db, publicUrl: "https://grid.example.org" } as PublicApiDeps;
    const listed = async (name: string) => {
      const user = await db
        .selectFrom("users")
        .select(["id", "email", "displayName"])
        .where("email", "=", `${name}-${suffix}@example.org`)
        .executeTakeFirstOrThrow();
      const { tables } = await listTables(
        deps,
        {
          user: {
            ...user,
            isAdmin: false,
            isSupport: false,
            isAuditor: false,
            instanceRoles: [],
          },
          bindings: await loadBindings(db, user.id),
        },
        baseId,
      );
      return tables;
    };
    const named = (tables: Awaited<ReturnType<typeof listed>>) =>
      tables.flatMap((table) =>
        table.views.map((view) => `${table.name}: ${view.name}`),
      );
    expect(named(await listed("owner"))).toEqual(await told(ownerToken));
    expect(named(await listed("nina"))).toEqual(await told(ninaToken));
    expect(named(await listed("ed"))).toEqual(await told(edToken));
    const patients = (await listed("nina")).find(
      (table) => table.id === patientsId,
    );
    expect(patients?.views).toEqual([
      {
        id: northId,
        name: "North",
        type: "grid",
        personal: false,
        description: "Who the northern team calls",
      },
      {
        id: expect.any(String),
        name: "Nina's own",
        type: "grid",
        personal: true,
        description: null,
      },
    ]);
  });

  it("tells a reader of one table that table's views alone", async () => {
    const mine = await told(edToken);
    expect(mine.length).toBe(2);
    expect(mine.every((line) => line.startsWith("Visits: "))).toBe(true);
  });

  it("refuses whoever reads nothing of the base, a real base or none alike", async () => {
    expect(await errorCode(as(samToken).catalog.baseViews({ baseId }))).toBe(
      "access_denied",
    );
    expect(
      await errorCode(
        as(samToken).catalog.baseViews({
          baseId: "7d0f6a52-9b1e-4c59-8a35-0f6f3f2f8f11",
        }),
      ),
    ).toBe("access_denied");
    // The control: the same call by a reader answers.
    expect(await errorCode(as(edToken).catalog.baseViews({ baseId }))).toBe(
      "ok",
    );
  });

  it("leaves out a view, then a table, in the trash, and refuses a base in the trash", async () => {
    await signedIn.call().catalog.deleteView({ viewId: northId });
    expect(await told(ownerToken)).not.toContain("Patients: North");
    // Whoever read the table through that view alone is told their own.
    expect(
      (await told(ninaToken)).filter((line) => line.startsWith("Patients: ")),
    ).toEqual(["Patients: Nina's own"]);

    await signedIn.call().catalog.deleteTable({ tableId: visitsId });
    const left = await told(ownerToken);
    expect(left.some((line) => line.startsWith("Visits: "))).toBe(false);
    expect(left.some((line) => line.startsWith("Patients: "))).toBe(true);

    await signedIn.call().catalog.deleteBase({ baseId });
    expect(await errorCode(as(ownerToken).catalog.baseViews({ baseId }))).toBe(
      "access_denied",
    );
  });
});
