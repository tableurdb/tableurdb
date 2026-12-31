/**
 * Where a row of a client's live table stands in a read, against a real
 * database: asked of a table small enough to be numbered, whether or not
 * the engine's statistics say so, and given up on past the source's limit.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  clientSource,
  type ClientSource,
} from "../sources/client-source.test-helpers.js";
import { withAudit } from "./audit-context.js";
import { rowPlace } from "./rows.js";

describe("the place of a client's row", () => {
  let source: ClientSource;

  const place = (rowId: string) =>
    rowPlace(source.db, source.scope.engine, { limit: 1 }, rowId);

  beforeAll(async () => {
    source = await clientSource({
      name: "row_place",
      // No statistics but the ones taken here.
      tables: (role) => [
        "create table parts (id integer primary key, name text) with (autovacuum_enabled = false)",
        "insert into parts select i, 'part ' || i from generate_series(1, 10000) i",
        `grant select on parts to ${role}`,
      ],
      table: "parts",
    });
  }, 120_000);

  afterAll(async () => {
    await source.close();
  });

  it("numbers a table of unknown size once it has counted few rows", async () => {
    expect(await place("376")).toBe(375);
    expect(await place("20000")).toBeNull();
    await source.client.query("insert into parts values (10001, 'one more')");
    expect(await place("376")).toBeUndefined();
  });

  it("asks nothing of a table its statistics say is large", async () => {
    await source.client.query("analyze parts");
    expect(await place("376")).toBeUndefined();
    await source.client.query("delete from parts where id > 400");
    await source.client.query("analyze parts");
    expect(await place("376")).toBe(375);
  });

  it("gives up at the source's limit", async () => {
    await withAudit(source.db, { userId: source.actor, source: "web" }, (tx) =>
      tx
        .updateTable("sources")
        .set({ queryTimeoutMs: 1_000, updatedAt: new Date() })
        .where("id", "=", source.sourceId)
        .execute(),
    );
    await source.client.query("begin; lock table parts");
    try {
      expect(await place("376")).toBeUndefined();
    } finally {
      await source.client.query("rollback");
    }
    expect(await place("376")).toBe(375);
  });
});
