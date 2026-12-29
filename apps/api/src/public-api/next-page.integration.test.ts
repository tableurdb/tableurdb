/**
 * A table read by a program page after page, each from the `next` of the
 * one before (ADR 0208), against a real database, while others write.
 */
import { randomBytes } from "node:crypto";
import { keyRing } from "../auth/key-ring.js";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadBindings } from "../auth/access.js";
import { withAudit } from "../data/audit-context.js";
import { loadEngine } from "../data/engine.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { createView } from "../data/views.js";
import { createTestDatabase } from "../test-database.js";
import { openNextPage, writeNextPage } from "./next-page.js";
import { listRecords } from "./operations.js";
import type { Actor, PublicApiDeps } from "./types.js";

const suffix = randomBytes(6).toString("hex");

describe("a table read page after page", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let deps: PublicApiDeps;
  let actor: Actor;
  let owner = "";
  let baseId = "";

  /** A table of `count` rows, `n` from 1, and a statement on it. */
  async function numbered(name: string, count: number) {
    const tableId = (
      await insertTable(db, owner, {
        baseId,
        name,
        columns: [{ name: "n", label: "N", fieldType: "number" }],
      })
    ).id;
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const write = (statement: (table: string) => string) =>
      withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
        sql.raw(statement(`"${physicalName}"`)).execute(tx),
      );
    await write(
      (table) =>
        `insert into ${table} ("n") select generate_series(1, ${String(count)})`,
    );
    return { tableId, write };
  }

  type Page = Awaited<ReturnType<typeof listRecords>>;

  /** Every page, as a program reads them; `between` runs after each. */
  async function pages(
    tableId: string,
    query: Record<string, string>,
    between: (page: Page) => Promise<unknown> = () => Promise.resolve(),
  ) {
    const read: Page[] = [];
    let after: string | null = null;
    do {
      const page: Page = await listRecords(deps, actor, tableId, {
        ...query,
        ...(after === null ? {} : { after }),
      });
      read.push(page);
      after = page.next;
      await between(page);
    } while (after !== null);
    return read;
  }

  const numbers = (read: readonly Page[]) =>
    read.flatMap((page) =>
      page.records.map((record) => Number(record.fields.n)),
    );

  beforeAll(async () => {
    const created = await createTestDatabase("next_page");
    db = created.db;
    close = created.close;
    deps = {
      db,
      bus: { publish: () => Promise.resolve() } as never,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    };
    const email = `owner-${suffix}@example.org`;
    owner = (
      await db
        .insertInto("users")
        .values({ email, displayName: "Olive" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, owner, { name: "Stock" })).id;
    actor = {
      user: {
        id: owner,
        email,
        displayName: "Olive",
        isAdmin: false,
        isSupport: false,
        isAuditor: false,
        instanceRoles: [],
      },
      bindings: await loadBindings(db, owner),
    };
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("gives every record it keeps, though some go between two pages", async () => {
    const { tableId, write } = await numbered("Kept", 25);
    const gone = ["2, 17", "5"];
    const read = await pages(tableId, { limit: "10" }, async () => {
      const some = gone.shift();
      if (some) {
        await write((table) => `delete from ${table} where "n" in (${some})`);
      }
    });
    // 2 and 5 were read, then went; 17 went before its page. By a count of
    // records, 11 and 22 would have been passed over.
    expect(numbers(read)).toEqual(
      Array.from({ length: 25 }, (_, index) => index + 1).filter(
        (n) => n !== 17,
      ),
    );
  });

  it("sorts by as many fields as a view does, and refuses more", async () => {
    const names = Array.from({ length: 11 }, (_, index) => `k${String(index)}`);
    const { id: tableId } = await insertTable(db, owner, {
      baseId,
      name: "Eleven fields",
      columns: names.map((name) => ({
        name,
        label: name,
        fieldType: "number" as const,
      })),
    });
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    await withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
      sql
        .raw(
          `insert into "${physicalName}" ("k0", "k9") values (1, 3), (1, 1), (1, 2)`,
        )
        .execute(tx),
    );
    const listed = (sort: string) =>
      listRecords(deps, actor, tableId, { sort }).then(
        ({ records }) => records.map((record) => Number(record.fields.k9)),
        (error: unknown) => error,
      );
    expect(await listed(names.slice(0, 10).join(","))).toEqual([1, 2, 3]);
    expect(await listed(names.slice(0, 9).join(",") + ",-k9")).toEqual([
      3, 2, 1,
    ]);
    expect(await listed(names.join(","))).toMatchObject({
      code: "invalid_query",
      detail: "sort",
    });
    // A key no field has is refused wherever it stands.
    expect(await listed("k0,k1,k2,k3,k4,k5,nobody")).toMatchObject({
      code: "unknown_column",
      detail: "nobody",
    });
  });

  it("says how far it is, and stops at the last record", async () => {
    const { tableId } = await numbered("Counted", 20);
    const said = (await pages(tableId, { limit: "10" })).map(
      ({ records, next, ...rest }) => ({
        read: records.length,
        more: next !== null,
        ...rest,
      }),
    );
    expect(said).toEqual([
      { read: 10, more: true, total: 20, totalEstimated: false, offset: 0 },
      { read: 10, more: false, total: 20, totalEstimated: false, offset: 10 },
    ]);
    // A page asked by its offset goes on the same way.
    const from = await pages(tableId, { limit: "6", offset: "7" }).catch(
      (error: unknown) => error,
    );
    expect(from).toMatchObject({ code: "invalid_query", detail: "offset" });
    const { next } = await listRecords(deps, actor, tableId, {
      limit: "6",
      offset: "7",
    });
    const rest = await listRecords(deps, actor, tableId, {
      limit: "100",
      after: next,
    });
    expect(numbers([rest])).toEqual([14, 15, 16, 17, 18, 19, 20]);
    expect(rest).toMatchObject({ total: 20, offset: 13, next: null });
    // Nothing to read, nothing to go on to.
    const empty = await numbered("Empty", 0);
    expect(await listRecords(deps, actor, empty.tableId, {})).toMatchObject({
      records: [],
      total: 0,
      next: null,
    });
  });

  it("goes on through a filter, and in a sort's order by a count", async () => {
    const { tableId } = await numbered("Sorted", 23);
    const filter = JSON.stringify({
      conjunction: "and",
      conditions: [{ column: "n", op: "gt", value: 4 }],
    });
    const filtered = await pages(tableId, { limit: "5", filter });
    expect(numbers(filtered)).toEqual(
      Array.from({ length: 19 }, (_, index) => index + 5),
    );
    expect(filtered.map((page) => page.total)).toEqual([19, 19, 19, 19]);
    const down = Array.from({ length: 23 }, (_, index) => 23 - index);
    expect(numbers(await pages(tableId, { limit: "5", sort: "-n" }))).toEqual(
      down,
    );
    // A view's own sort counts as one asked.
    const { engine } = await loadEngine(db, tableId, () => true);
    const view = await createView(db, engine, owner, {
      tableId,
      name: "Down",
      viewType: "grid",
      ownerId: null,
      config: { sort: [{ column: "n", direction: "desc" }] },
    });
    expect(
      numbers(await pages(tableId, { limit: "5", view: view.id })),
    ).toEqual(down);
  });

  it("puts the records where a field is empty last, or first where it is asked", async () => {
    const { id: tableId } = await insertTable(db, owner, {
      baseId,
      name: "Some empty",
      columns: [
        { name: "due", label: "due", fieldType: "number" },
        { name: "k", label: "due:empty_first", fieldType: "number" },
      ],
    });
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    await withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
      sql
        .raw(
          `insert into "${physicalName}" ("due", "k") values (2, 1), (null, 2), (1, 3), (null, 4)`,
        )
        .execute(tx),
    );
    const listed = (sort: string, more: object = {}) =>
      listRecords(deps, actor, tableId, { sort, ...more }).then(
        ({ records }) =>
          records.map((record) => Number(Object.values(record.fields)[0])),
        (error: unknown) => error,
      );
    expect(await listed("due", { fields: "k" })).toEqual([3, 1, 2, 4]);
    expect(await listed("due:empty_first", { fields: "k" })).toEqual([
      2, 4, 3, 1,
    ]);
    expect(await listed("-due:empty_first,-k", { fields: "k" })).toEqual([
      4, 2, 1, 3,
    ]);
    // A field whose label ends so is that field.
    expect(
      await listed("-due:empty_first", {
        fieldKey: "label",
        fields: "due:empty_first",
      }),
    ).toEqual([4, 3, 2, 1]);
    expect(await listed("nobody:empty_first")).toMatchObject({
      code: "unknown_column",
      detail: "nobody",
    });
  });

  it("counts on its first page, and again only when it may reach that count", async () => {
    const { tableId, write } = await numbered("Read whole", 50);
    const sent = vi.spyOn(pg.Client.prototype, "query");
    const counts = () =>
      sent.mock.calls.filter(([statement]) =>
        /^select count\(\*\)/.test(
          typeof statement === "string"
            ? statement
            : ((statement as { text?: string }).text ?? ""),
        ),
      ).length;
    try {
      const read = await pages(tableId, { limit: "10" });
      expect(numbers(read)).toHaveLength(50);
      expect(read.map((page) => page.total)).toEqual([50, 50, 50, 50, 50]);
      expect(read.at(-1)?.next).toBeNull();
      // The first page, and the fifth, which may reach the 50 counted.
      expect(counts()).toBe(2);

      // Records added meanwhile are read too: the page that reaches the
      // count counts again, and the total says them.
      sent.mockClear();
      let added = false;
      const grown = await pages(tableId, { limit: "20" }, async () => {
        if (added) return;
        added = true;
        await write(
          (table) =>
            `insert into ${table} ("n") select generate_series(51, 60)`,
        );
      });
      expect(numbers(grown)).toEqual(
        Array.from({ length: 60 }, (_, index) => index + 1),
      );
      expect(grown.map((page) => page.total)).toEqual([50, 50, 60]);
      expect(counts()).toBe(2);
    } finally {
      sent.mockRestore();
    }
  });

  it("counts for itself a page asked otherwise than the page before", async () => {
    const { tableId } = await numbered("Asked otherwise", 60);
    const first = await listRecords(deps, actor, tableId, { limit: "10" });
    expect(first.total).toBe(60);
    // The rest of the query changed: what the first page counted is not
    // this one's total.
    const filter = JSON.stringify({
      conjunction: "and",
      conditions: [{ column: "n", op: "gt", value: 25 }],
    });
    const page = await listRecords(deps, actor, tableId, {
      limit: "10",
      filter,
      after: first.next,
    });
    expect(numbers([page])).toEqual(
      Array.from({ length: 10 }, (_, index) => index + 26),
    );
    // The 10 given before, and the 35 after them that the filter keeps.
    expect(page.total).toBe(45);
  });

  it("refuses a place no page gave, or one of another order", async () => {
    const { tableId } = await numbered("Refused", 9);
    const { next } = await listRecords(deps, actor, tableId, { limit: "4" });
    const coded = (text: string) => Buffer.from(text).toString("base64url");
    for (const query of [
      { after: "4" },
      { after: coded("4:7") },
      { after: coded("4:1:2:3") },
      { after: coded("4:1:99999999999999999999") },
      { after: next ?? "", sort: "n" },
      // A count past what an offset may skip, in either order.
      { after: coded("999999999999") },
      { after: coded("999999999999"), sort: "n" },
    ]) {
      await expect(
        listRecords(deps, actor, tableId, query),
        JSON.stringify(query),
      ).rejects.toMatchObject({ code: "invalid_query", detail: "after" });
    }
  });

  it("refuses a page's text in another order, and in another table", async () => {
    const { tableId } = await numbered("In one order", 9);
    const other = await numbered("Another", 9);
    const next = async (sort?: string) => {
      const page = await listRecords(deps, actor, tableId, {
        limit: "4",
        ...(sort === undefined ? {} : { sort }),
      });
      if (page.next === null) throw new Error("no next page");
      return page.next;
    };
    const plain = await next();
    const sorted = await next("n");
    const read = (table: string, query: Record<string, string>) =>
      listRecords(deps, actor, table, query).then(
        (page) => numbers([page]),
        (error: unknown) => (error as { detail?: string }).detail,
      );
    expect(await read(tableId, { after: plain })).toEqual([5, 6, 7, 8, 9]);
    expect(await read(tableId, { after: sorted, sort: "n" })).toEqual([
      5, 6, 7, 8, 9,
    ]);
    for (const [table, query] of [
      [tableId, { after: sorted }],
      [tableId, { after: sorted, sort: "-n" }],
      [tableId, { after: plain, sort: "n" }],
      [other.tableId, { after: plain }],
      [other.tableId, { after: sorted, sort: "n" }],
    ] as const) {
      expect(await read(table, query), JSON.stringify(query)).toBe("after");
    }
  });

  it("refuses a count changed in a page's own text", async () => {
    const { tableId } = await numbered("Sealed", 6);
    const first = await listRecords(deps, actor, tableId, { limit: "2" });
    const next = first.next;
    if (next === null) throw new Error("the first page named no next");
    const place = openNextPage(deps.keys, next);
    const mac = next.slice(next.lastIndexOf(".") + 1);
    const forged = `${writeNextPage({
      given: 999_999_999_999,
      order: place.order,
      ...(place.after === undefined ? {} : { after: place.after }),
    })}.${mac}`;
    await expect(
      listRecords(deps, actor, tableId, { after: forged, limit: "2" }),
    ).rejects.toMatchObject({ code: "invalid_query", detail: "after" });
    const rest = await listRecords(deps, actor, tableId, {
      after: next,
      limit: "2",
    });
    expect(rest.offset).toBe(2);
    expect(rest.records).toHaveLength(2);
  });
});
