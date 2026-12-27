/**
 * The rows a link names on one row, read in their own table: what "open in
 * its table" shows, page, figures, file and print alike.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { withAudit } from "../data/audit-context.js";
import { exportTable } from "../data-transfer.js";
import { baseWorld, type BaseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

describe("the rows a link names, in their own table", () => {
  let world: BaseWorld;
  let clients = "";
  let orders = "";
  let ada = "";
  let bob = "";
  let first = "";

  const owner = () => world.owner.call();
  const viewer = () => world.viewer.call();
  const titles = (rows: ReadonlyArray<Record<string, unknown>>) =>
    rows.map((row) => row.title).sort();
  const of = (rowId: string, column = "orders", tableId = clients) => ({
    linkedFrom: { tableId, column, rowId },
  });

  beforeAll(async () => {
    world = await baseWorld("linked_from", "Shop");
    const table = async (name: string, more: object[] = []) =>
      (
        await owner().catalog.createTable({
          baseId: world.baseId,
          name,
          columns: [
            { name: "title", label: "Title", fieldType: "text" },
            ...(more as []),
          ],
        })
      ).id;
    clients = await table("Clients");
    orders = await table("Orders", [
      { name: "amount", label: "Amount", fieldType: "number" },
      {
        name: "stage",
        label: "Stage",
        fieldType: "single_select",
        options: ["Open", "Paid"],
      },
    ]);
    // Read from the clients alone: the orders name no client.
    await owner().catalog.addRelation({
      tableId: clients,
      name: "orders",
      label: "Orders",
      kind: "many_to_many",
      targetTableId: orders,
    });
    // One order each, which the orders list back.
    await owner().catalog.addRelation({
      tableId: clients,
      name: "last",
      label: "Last order",
      kind: "one_to_many",
      targetTableId: orders,
      twoWay: true,
      inverseLabel: "Last of",
    });
    const made = (
      await owner().rows.insertMany({
        tableId: orders,
        rows: [
          { title: "O1", amount: "10.5", stage: "Open" },
          { title: "O2", amount: "20", stage: "Paid" },
          { title: "O3", amount: "1000", stage: "Paid" },
        ],
      })
    ).ids;
    first = made[0] ?? "";
    [ada = "", bob = ""] = (
      await owner().rows.insertMany({
        tableId: clients,
        rows: [
          { title: "Ada", orders: made.slice(0, 2), last: [first] },
          { title: "Bob" },
        ],
      })
    ).ids;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("reads them and no other, counted, filtered, grouped and summed", async () => {
    const read = (more: object) =>
      owner().rows.read({ tableId: orders, limit: 100, ...more });
    const page = await read(of(ada));
    expect(titles(page.rows)).toEqual(["O1", "O2"]);
    expect([page.total, page.totalEstimated]).toEqual([2, false]);
    // One that names none, in a row that is there or not.
    for (const rowId of [bob, first, "not-a-row"]) {
      expect((await read(of(rowId))).rows).toEqual([]);
    }
    const paid = {
      conjunction: "and" as const,
      conditions: [{ column: "stage", op: "is" as const, value: "Paid" }],
    };
    expect(titles((await read({ ...of(ada), filter: paid })).rows)).toEqual([
      "O2",
    ]);
    expect(titles((await read({ ...of(ada), search: "O1" })).rows)).toEqual([
      "O1",
    ]);
    const grouped = await read({ ...of(ada), groupBy: "stage" });
    expect(grouped.groups.map(({ keys, count }) => [keys, count])).toEqual([
      [["Open"], 1],
      [["Paid"], 1],
    ]);
    const items = [{ column: "amount", fn: "sum" as const }];
    const asked = { tableId: orders, items, ...of(ada) };
    expect(Number((await owner().rows.aggregate(asked)).values[0])).toBe(30.5);
    const { groups } = await owner().rows.aggregate({
      ...asked,
      by: [{ column: "stage", direction: "asc" }],
    });
    expect(groups.map(({ keys, values }) => [keys, Number(values[0])])).toEqual(
      [
        [["Open"], 10.5],
        [["Paid"], 20],
      ],
    );
  });

  it("follows a link of one row, and the list it is read back in", async () => {
    const last = await owner().rows.read({
      tableId: orders,
      limit: 10,
      ...of(ada, "last"),
    });
    expect(titles(last.rows)).toEqual(["O1"]);
    const back = (await owner().catalog.list())
      .flatMap((base) => base.tables)
      .find((table) => table.id === orders)
      ?.columns.find((column) => column.label === "Last of")?.name;
    const whose = await owner().rows.read({
      tableId: clients,
      limit: 10,
      ...of(first, back, orders),
    });
    expect(titles(whose.rows)).toEqual(["Ada"]);
  });

  it("holds for a print and for a file", async () => {
    const print = await owner().rows.print({ tableId: orders, ...of(ada) });
    expect(titles(print.rows)).toEqual(["O1", "O2"]);
    const folder = await mkdtemp(join(tmpdir(), "linked-from-"));
    try {
      const path = join(folder, "orders.csv");
      const { rows } = await exportTable(
        { db: world.db },
        {
          userId: world.ownerId,
          bindings: await loadBindings(world.db, world.ownerId),
        },
        await world.db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", orders)
          .executeTakeFirstOrThrow(),
        { format: "csv", ...of(ada) },
        { path, maxRows: 100 },
      );
      expect(rows).toBe(2);
      expect(await readFile(path, "utf8")).not.toContain("O3");
    } finally {
      await rm(folder, { recursive: true });
    }
  });

  it("refuses a field that does not name rows of the table", async () => {
    const read = (linkedFrom: object) =>
      errorCode(
        owner().rows.read({
          tableId: orders,
          limit: 10,
          linkedFrom: linkedFrom as never,
        }),
      );
    for (const column of ["title", "nothing"]) {
      expect(await read({ tableId: clients, column, rowId: ada })).toBe(
        "unknown_column",
      );
    }
    // A link of the table's own, which leads to another.
    expect(
      await read({ tableId: orders, column: "last_of", rowId: first }),
    ).toBe("unknown_column");
  });

  it("names none past what the reader sees of the row that holds the link", async () => {
    const read = async () =>
      titles(
        (await viewer().rows.read({ tableId: orders, limit: 10, ...of(ada) }))
          .rows,
      );
    expect(await read()).toEqual(["O1", "O2"]);
    const give = (tableId: string) =>
      owner().catalog.setTableRole({
        tableId,
        userId: world.viewerId,
        role: "viewer",
      });
    await give(orders);
    // From here on the viewer holds a role on each table, not on the base.
    await withAudit(world.db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx
        .deleteFrom("attributions")
        .where("userId", "=", world.viewerId)
        .where("scope", "=", "base")
        .execute(),
    );
    expect(await errorCode(read())).toBe("access_denied");
    // Nor is one that does not exist told from one kept from them.
    expect(
      await errorCode(
        viewer().rows.read({
          tableId: orders,
          limit: 10,
          ...of(ada, "orders", randomUUID()),
        }),
      ),
    ).toBe("access_denied");
    await give(clients);
    expect(await read()).toEqual(["O1", "O2"]);
    const rule = (tableId: string, more: object) =>
      owner().catalog.setTableAcl({
        tableId,
        userId: world.viewerId,
        rowFilter: null,
        columns: [],
        ...more,
      });
    // The field hidden, then the row.
    await rule(clients, { columns: [{ column: "orders", access: "hide" }] });
    expect(await read()).toEqual([]);
    const only = (value: string) => ({
      rowFilter: {
        conjunction: "and" as const,
        conditions: [{ column: "title", op: "is" as const, value }],
      },
    });
    await rule(clients, only("Bob"));
    expect(await read()).toEqual([]);
    await rule(clients, only("Ada"));
    expect(await read()).toEqual(["O1", "O2"]);
    // The rules of the table that is read hold as they always do.
    await rule(orders, only("O2"));
    expect(await read()).toEqual(["O2"]);
  });
});
