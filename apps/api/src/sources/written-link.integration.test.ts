/**
 * A client's link is the key its column holds. A write that says what it read
 * there goes through while the column still holds it, and is refused once it
 * holds another, or none.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadRowScope, type RowScope, updateRows } from "../services/rows.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";
import { exposeTables } from "./expose.js";

describe("a client's link written over the one that was read", () => {
  let source: ClientSource;
  let scope: RowScope;
  let customer = "";

  beforeAll(async () => {
    source = await clientSource({
      name: "written_link",
      table: "orders",
      tables: (role) => [
        "create table customers (id int primary key, name text not null)",
        "insert into customers values (1, 'Ada'), (2, 'Ben'), (3, 'Cleo')",
        "create table orders (id int primary key, customer_id int references customers)",
        `grant select, update on orders, customers to ${role}`,
      ],
      writes: { update: true, insert: false, delete: false },
    });
    await exposeTables(source.deps, source.actor, {
      sourceId: source.sourceId,
      baseId: source.baseId,
      tables: [{ schema: "public", name: "customers" }],
    });
    scope = await loadRowScope(
      source.db,
      {
        userId: source.actor,
        bindings: [{ role: "owner", scope: "base", scopeId: source.baseId }],
      },
      source.scope.table,
    );
    customer =
      scope.engine.table.columns.find(({ relation }) => relation)?.name ?? "";
  }, 120_000);

  afterAll(async () => {
    await source.close();
  });

  const holds = async (key: number | null) => {
    await source.client.query("delete from orders");
    await source.client.query("insert into orders values (1, $1)", [key]);
  };
  const held = async () =>
    (
      await source.client.query<{ customer_id: number | null }>(
        "select customer_id from orders",
      )
    ).rows[0]?.customer_id;
  const write = (expected: string[], to: string[]) =>
    updateRows(
      source.services(),
      scope,
      [
        {
          rowId: "1",
          values: { [customer]: to },
          expected: { [customer]: expected },
        },
      ],
      { source: "web" },
    );

  it("is written while the column holds it, or is empty still", async () => {
    await holds(2);
    await write(["2"], ["3"]);
    expect(await held()).toBe(3);
    await write(["3"], []);
    expect(await held()).toBeNull();
    await write([], ["1"]);
    expect(await held()).toBe(1);
  });

  it("is refused once the column holds another, or none", async () => {
    for (const [now, read] of [
      [1, ["2"]],
      [null, ["2"]],
      [1, []],
    ] as const) {
      await holds(now);
      await expect(write([...read], ["3"])).rejects.toMatchObject({
        code: "source_conflict",
      });
      expect(await held()).toBe(now);
    }
  });
});
