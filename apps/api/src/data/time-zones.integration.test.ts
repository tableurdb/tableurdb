/**
 * The zone a browser sends is read under its current name (`time-zones.ts`,
 * core): PostgreSQL's image installs no former one. Each zone the product
 * takes is held to the server's own list, and a page is read by zones it
 * does not know, or takes for an abbreviation with no summer time.
 */
import { randomBytes } from "node:crypto";
import {
  currentZone,
  formerZones,
  isTimeZone,
  type FilterCondition,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { loadEngine } from "./engine.js";
import { readPage } from "./rows.js";
import { insertBase, insertTable } from "./schema-ops.js";

const suffix = randomBytes(6).toString("hex");

describe("the reader's time zone, as PostgreSQL reads it", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let tableId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("time_zones");
    db = created.db;
    close = created.close;
    const { id: owner } = await db
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.org`, displayName: "Olive" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const base = await insertBase(db, owner, { name: "Calls" });
    tableId = (
      await insertTable(db, owner, {
        baseId: base.id,
        name: "Calls",
        columns: [
          { name: "k", label: "K", fieldType: "text" },
          { name: "at", label: "At", fieldType: "datetime" },
          {
            name: "there",
            label: "There",
            fieldType: "datetime",
            config: { date: { timeZone: "America/New_York" } },
          },
        ],
      })
    ).id;
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    // 1 July 2026: 00:30 in Brussels in summer, 23:30 the day before in
    // winter time; 04:00 in India.
    await withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
      sql
        .raw(
          `insert into "${physicalName}" (k, at, there) values ('night', '2026-06-30T22:30:00Z', '2026-07-01T03:30:00Z')`,
        )
        .execute(tx),
    );
  });

  afterAll(async () => {
    await close?.();
  });

  it("is one the server knows, whichever name the browser has for it", async () => {
    const { rows } = await sql<{
      name: string;
    }>`select name from pg_timezone_names`.execute(db);
    const known = new Set(rows.map((row) => row.name));
    const sent = [...Intl.supportedValuesOf("timeZone"), ...formerZones()];
    expect(sent.length).toBeGreaterThan(500);
    expect(sent.filter((zone) => !isTimeZone(zone))).toEqual([]);
    expect(sent.filter((zone) => !known.has(currentZone(zone)))).toEqual([]);
  });

  it("dates an instant by the zone's own clock, summer time included", async () => {
    const { engine } = await loadEngine(db, tableId, () => true);
    const on = async (timeZone: string, date: string) => {
      const page = await readPage(
        db,
        engine,
        {
          limit: 10,
          timeZone,
          filter: {
            conjunction: "and",
            conditions: [
              { column: "at", op: "is", value: { mode: "exact", date } },
            ],
          },
        },
        { total: false },
      );
      return page.rows.length;
    };
    for (const zone of ["Asia/Calcutta", "CET", "Europe/Brussels"]) {
      expect(await on(zone, "2026-07-01"), zone).toBe(1);
      expect(await on(zone, "2026-06-30"), zone).toBe(0);
    }
    expect(await on("America/Buenos_Aires", "2026-06-30")).toBe(1);
  });

  /*
   * `there` is shown and typed in New York, whoever reads: 30 June, 23:30.
   * In Brussels that instant is 1 July.
   */
  describe("a field that keeps its own zone", () => {
    const night = { limit: 10, timeZone: "Europe/Brussels" };
    const held = async (value: unknown, op = "is") => {
      const { engine } = await loadEngine(db, tableId, () => true);
      const page = await readPage(
        db,
        engine,
        {
          ...night,
          filter: {
            conjunction: "and",
            conditions: [{ column: "there", op, value } as FilterCondition],
          },
        },
        { total: false },
      );
      return page.rows.length;
    };

    it("is filtered by the day it shows", async () => {
      expect(await held({ mode: "exact", date: "2026-06-30" })).toBe(1);
      expect(await held({ mode: "exact", date: "2026-07-01" })).toBe(0);
      expect(await held(["2026-06-30", "2026-06-30"], "is_between")).toBe(1);
      expect(await held(["2026-07-01", ""], "is_between")).toBe(0);
    });

    it("is grouped by the day it shows, beside one read where the reader is", async () => {
      const { engine } = await loadEngine(db, tableId, () => true);
      const keys = async (column: string) => {
        const { groups } = await readPage(
          db,
          engine,
          { ...night, groupBy: [{ column, direction: "asc" }] },
          { total: false },
        );
        return groups.map((group) => group.keys);
      };
      expect(await keys("there")).toEqual([["2026-06-30"]]);
      expect(await keys("at")).toEqual([["2026-07-01"]]);
    });
  });
});
