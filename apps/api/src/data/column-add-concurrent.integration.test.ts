/**
 * Fields added to one table at once: each moves the fields after its
 * place, one after the other. And two forgotten at once in one base.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import {
  addColumn,
  forgetColumn,
  insertBase,
  insertTable,
} from "./schema-ops.js";

const suffix = randomBytes(6).toString("hex");

describe("concurrent column adds", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let baseId = "";
  let tableId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("column_add_concurrent");
    db = created.db;
    close = created.close;
    owner = (
      await db
        .insertInto("users")
        .values({
          email: `owner-${suffix}@example.com`,
          displayName: "Owner",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, owner, { name: "Lab" })).id;
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Items",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
  });

  afterAll(async () => {
    await close?.();
  });

  it("inserts many columns before the others at once, each in a place of its own", async () => {
    // Inserted before the last column, each add moves the ones after it:
    // two at once deadlocked on those rows, or missed each other's column
    // and left two in one place.
    const results = await Promise.allSettled(
      Array.from({ length: 16 }, (_, i) =>
        addColumn(
          db,
          owner,
          tableId,
          {
            name: `f_${String(i)}`,
            label: `Field ${String(i)}`,
            fieldType: "text",
          },
          i % 2,
        ),
      ),
    );
    expect(results.filter((result) => result.status === "rejected")).toEqual(
      [],
    );
    const positions = (
      await db
        .selectFrom("dataColumns")
        .select("position")
        .where("tableId", "=", tableId)
        .where("deletedAt", "is", null)
        .orderBy("position")
        .execute()
    ).map((row) => row.position);
    expect(positions).toEqual(positions.map((_, index) => index));
  });

  it("forgets a field of a base once another is forgotten, and none waits for the other in turn", async () => {
    const other = await insertTable(db, owner, {
      baseId,
      name: "Others",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const forget = (id: string, then: () => Promise<void>) =>
      withAudit(
        db,
        { userId: owner, tableId: id, source: "trash" },
        async (tx) => {
          await forgetColumn(tx, id, "gone");
          await then();
          // Another link of the same table: its own turn through the base.
          await forgetColumn(tx, id, "gone_too");
        },
      );
    const ended: string[] = [];
    let second: Promise<void> = Promise.resolve();
    await forget(tableId, async () => {
      second = forget(other.id, () => Promise.resolve()).then(() => {
        ended.push("second");
      });
      await vi.waitFor(async () => {
        const { rows } = await sql<{ n: number }>`
          select count(*)::int as n from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'
        `.execute(db);
        expect(rows[0]?.n).toBe(1);
      });
      expect(ended).toEqual([]);
    });
    await second;
    expect(ended).toEqual(["second"]);
  });
});
