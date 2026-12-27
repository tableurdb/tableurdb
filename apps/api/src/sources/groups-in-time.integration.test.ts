/**
 * The groups of a client's table when the client's database stops counting
 * them at its time limit: a reader who can do without them is given the
 * rows and their total, any other is told of the limit.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readPage } from "../data/rows.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";

describe("the groups of a client's table past its time limit", () => {
  let source: ClientSource;

  beforeAll(async () => {
    source = await clientSource({
      name: "slow_groups",
      table: "orders",
      tables: (role) => [
        "create table orders (id int primary key, label text)",
        "insert into orders values (1, 'Open'), (2, 'Open'), (3, 'Paid')",
        `grant select on orders to ${role}`,
      ],
    });
  });

  afterAll(async () => {
    await source.close();
  });

  it("are left out for who does without them, and owed to any other", async () => {
    const read = (groupsInTime: boolean) =>
      readPage(
        source.db,
        source.scope.engine,
        {
          limit: 2,
          timeZone: "UTC",
          groupBy: [{ column: source.field("label"), direction: "desc" }],
        },
        { total: true, countUpTo: Infinity, groups: "starts", groupsInTime },
      );
    const whole = await read(true);
    expect(whole.groups.map((group) => group.count)).toEqual([1, 2]);

    // The groups' place is taken by a statement stopped at 20 ms.
    type Query = (this: pg.Client, ...sent: unknown[]) => unknown;
    const query = Object.getOwnPropertyDescriptor(pg.Client.prototype, "query")
      ?.value as Query;
    const slowing: Query = function (...sent) {
      if (!/ group by /.test(String(sent[0]))) return query.apply(this, sent);
      return (async () => {
        await query.call(this, "set local statement_timeout = '20ms'");
        return query.call(this, "select pg_sleep(2)");
      })();
    };
    const slow = vi
      .spyOn(pg.Client.prototype, "query")
      .mockImplementation(slowing);
    try {
      expect(await read(true)).toEqual({ ...whole, groups: [] });
      expect(whole).toMatchObject({ total: 3, totalEstimated: false });
      await expect(read(false)).rejects.toMatchObject({
        code: "source_timeout",
      });
    } finally {
      slow.mockRestore();
    }
  });
});
