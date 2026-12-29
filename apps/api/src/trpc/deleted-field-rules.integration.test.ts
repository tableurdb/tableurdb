/**
 * A field's rules once it is deleted, through the real router on a migrated
 * database: what a rule kept from someone stays kept in the rows' past,
 * and a field made later under its name takes up nothing of it.
 */
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { REMOVED_FIELD } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { freeFormerNames } from "../data/former-fields.test-helpers.js";
import { insertBase, insertTable, purgeColumn } from "../data/schema-ops.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  makeTokenHolders,
  plainBrowsers,
  sessionCalls,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

/** Nina's fields once the diagnosis is gone for good. */
const LEFT_BY_A_PURGE = { name: "read", ward: "read", [REMOVED_FIELD]: "hide" };

describe("a deleted field under a rule", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  /** Runs a migration's text as its owner does. */
  let migrating: (text: string) => Promise<void>;
  const browsers = plainBrowsers(() => db);
  const page = browsers();
  const ids = { owner: "", nina: "" };
  const tokens = { owner: "", nina: "" };
  let baseId = "";

  const sessionOf = sessionCalls(browsers, () => db);
  const owner = () => sessionOf(ids.owner);
  const as = (who: keyof typeof tokens) =>
    page.call({ authorization: `Bearer ${tokens[who]}` });

  beforeAll(async () => {
    const created = await createTestDatabase("deleted_field_rules");
    db = created.db;
    migrating = async (text) => {
      const client = await created.owner.pool.connect();
      try {
        await client.query(`begin; ${text}; commit`);
      } finally {
        client.release();
      }
    };
    close = created.close;
    await makeTokenHolders(db, ids, tokens, suffix);
    await writeSettings(db, ids.owner, { mfaScope: "admins" });
    baseId = (await insertBase(db, ids.owner, { name: "Hospital" })).id;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  /** A table of two patients, each with a past, and Nina's rule on it. */
  const patients = async (
    name: string,
    diagnosis: { access: "read" | "write" | "hide"; onNorth?: true },
  ) => {
    const tableId = (
      await insertTable(db, ids.owner, {
        baseId,
        name,
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "ward", label: "Ward", fieldType: "text" },
          { name: "diagnosis", label: "Diagnosis", fieldType: "text" },
        ],
      })
    ).id;
    await as("owner").rows.insertMany({
      tableId,
      rows: [
        { name: "Alba", ward: "north", diagnosis: "flu" },
        { name: "Boris", ward: "south", diagnosis: "cold" },
      ],
    });
    const { rows } = await as("owner").rows.read({ tableId, limit: 10 });
    const rowOf = (who: string) =>
      rows.find((row) => row.name === who)?.id ?? "";
    await withAudit(db, { userId: ids.owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: ids.nina,
          role: "editor",
          scope: "table",
          scopeId: tableId,
        })
        .execute(),
    );
    await (
      await owner()
    ).catalog.setTableAcl({
      tableId,
      userId: ids.nina,
      rowFilter: null,
      columns: [
        { column: "name", access: "read" },
        { column: "ward", access: "read" },
        {
          column: "diagnosis",
          access: diagnosis.access,
          ...(diagnosis.onNorth
            ? {
                rows: {
                  conjunction: "and",
                  conditions: [{ column: "ward", op: "is", value: "north" }],
                },
              }
            : {}),
        },
      ],
    });
    const past = async (who: string) =>
      JSON.stringify(
        (await as("nina").rows.audit({ tableId, recordId: rowOf(who) })).events,
      );
    return { tableId, past };
  };

  const stored = (tableId: string) =>
    db
      .selectFrom("attributions")
      .select("fieldAccess")
      .where("scopeId", "=", tableId)
      .where("userId", "=", ids.nina)
      .executeTakeFirstOrThrow();

  const purge = async (tableId: string, name: string) => {
    const field = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", name)
      .executeTakeFirstOrThrow();
    await purgeColumn(db, ids.owner, field.id);
    // What named it is asked to take up nothing by itself.
    await freeFormerNames(db);
  };

  it("keeps its past from the rows it was hidden on, in the trash and once gone", async () => {
    const { tableId, past } = await patients("Some rows", {
      access: "read",
      onNorth: true,
    });
    expect(await past("Boris")).not.toContain("cold");
    expect(await past("Alba")).toContain("flu");

    await (await owner()).catalog.deleteColumn({ tableId, name: "diagnosis" });
    expect(await past("Boris")).toContain("Boris");
    expect(await past("Boris")).not.toContain("cold");
    // Where it was shown, its past is told as before.
    expect(await past("Alba")).toContain("flu");

    await purge(tableId, "diagnosis");
    expect(await past("Boris")).toContain("Boris");
    expect(await past("Boris")).not.toContain("cold");
  });

  it("keeps its past from who reads the table through a view that hid it", async () => {
    const { tableId, past } = await patients("Through a view", {
      access: "write",
    });
    const session = await owner();
    const view = await session.catalog.createView({
      tableId,
      name: "Beds",
      viewType: "grid",
      config: { hiddenFields: ["diagnosis"] },
    });
    await session.catalog.setTableAcl({
      tableId,
      userId: ids.nina,
      rowFilter: null,
      columns: [],
      viewIds: [view.id],
    });
    expect(await past("Alba")).toContain("Alba");
    expect(await past("Alba")).not.toContain("flu");
    await session.catalog.deleteColumn({ tableId, name: "diagnosis" });
    expect(await past("Alba")).not.toContain("flu");
    await purge(tableId, "diagnosis");
    expect(await past("Alba")).toContain("Alba");
    expect(await past("Alba")).not.toContain("flu");
  });

  it("names it in the base's activity to no one it was hidden from", async () => {
    const { tableId } = await patients("In the activity", { access: "write" });
    const session = await owner();
    const view = await session.catalog.createView({
      tableId,
      name: "Beds",
      viewType: "grid",
      config: { hiddenFields: ["diagnosis"] },
    });
    await session.catalog.setTableAcl({
      tableId,
      userId: ids.nina,
      rowFilter: null,
      columns: [],
      viewIds: [view.id],
    });
    const fieldsTold = async (who: keyof typeof tokens) =>
      (await as(who).catalog.baseActivity({ baseId, limit: 50 })).events
        .filter((event) => event.tableId === tableId && event.field !== null)
        .map((event) => [event.kind, event.field]);
    await session.catalog.deleteColumn({ tableId, name: "ward" });
    await session.catalog.deleteColumn({ tableId, name: "diagnosis" });
    expect(await fieldsTold("nina")).toEqual([["field_deleted", "Ward"]]);
    await purge(tableId, "diagnosis");
    expect(JSON.stringify(await fieldsTold("nina"))).not.toContain("Diagnosis");
    expect(await fieldsTold("owner")).toContainEqual([
      "field_deleted",
      "Diagnosis",
    ]);

    // Through a group too, whose rule names the fields it shows: no view
    // limits Nina then, and what hid the field said nothing else of it.
    await session.catalog.updateView({
      viewId: view.id,
      config: { hiddenFields: ["ward", "name"] },
    });
    await withAudit(db, { userId: ids.owner, source: "web" }, async (tx) => {
      const { id: groupId } = await tx
        .insertInto("groups")
        .values({ displayName: "Night shift" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await tx
        .insertInto("groupMembers")
        .values({ groupId, userId: ids.nina })
        .execute();
      await tx
        .insertInto("attributions")
        .values({
          groupId,
          role: "viewer",
          scope: "table",
          scopeId: tableId,
          fieldAccess: { ward: "read" },
        })
        .execute();
    });
    const told = JSON.stringify(await fieldsTold("nina"));
    expect(told).toContain("Ward");
    expect(told).not.toContain("Diagnosis");
  });

  it("leaves nothing to a field made later under its name", async () => {
    const { tableId, past } = await patients("Same name", { access: "write" });
    const session = await owner();
    await session.catalog.deleteColumn({ tableId, name: "diagnosis" });
    await purge(tableId, "diagnosis");
    const made = await session.catalog.addColumn({
      tableId,
      label: "Diagnosis",
      fieldType: "text",
    });
    expect(made.name).toBe("diagnosis");
    // Its place in the rule is kept: one that names no field shows them all.
    expect((await stored(tableId)).fieldAccess).toEqual(LEFT_BY_A_PURGE);
    await as("owner").rows.insertMany({
      tableId,
      rows: [{ name: "Carla", ward: "north", diagnosis: "secret" }],
    });
    // A field the rule never named is hidden, as any added since.
    const read = await as("nina").rows.read({ tableId, limit: 10 });
    expect(read.rows.map((row) => row.name)).toContain("Carla");
    expect(JSON.stringify(read.rows)).not.toContain("secret");
    expect(await past("Alba")).not.toContain("flu");
  });

  it("is forgotten by the rules of a version that kept its name", async () => {
    const stale = await patients("Before", { access: "write" });
    const whole = await patients("Whole", { access: "write" });
    const trashed = await patients("In the trash", { access: "write" });
    await (
      await owner()
    ).catalog.deleteColumn({ tableId: trashed.tableId, name: "diagnosis" });
    const kept = await stored(whole.tableId);
    expect(await stored(trashed.tableId)).toEqual(kept);
    const migration = await readFile(
      new URL(
        "../../../../packages/db/migrations/0011_access_to_deleted_fields.sql",
        import.meta.url,
      ),
      "utf8",
    );
    // As a purge left it: the field gone, and its name in the rule.
    await withAudit(db, { userId: ids.owner, source: "trash" }, (tx) =>
      tx
        .deleteFrom("dataColumns")
        .where("tableId", "=", stale.tableId)
        .where("name", "=", "diagnosis")
        .execute(),
    );
    await migrating(migration);
    expect((await stored(stale.tableId)).fieldAccess).toEqual(LEFT_BY_A_PURGE);
    expect(await stored(whole.tableId)).toEqual(kept);
    expect(await stored(trashed.tableId)).toEqual(kept);
  });
});
