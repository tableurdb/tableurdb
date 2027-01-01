/**
 * What a grid page costs the database, on generated rows: the same
 * statements whether the table holds two pages or four, one bound read
 * of the rows, and a plan whose loops follow the page rather than the
 * table. A bound is a regression gate on a small set, not an estimate
 * of production.
 */
import { CompiledQuery } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { opensSession } from "../sent-statements.test-helpers.js";
import { baseWorld, type BaseWorld } from "./base-world.test-helpers.js";

type Sent = { text: string; values: unknown[] };

/**
 * What a call sends, but for the instance's settings: they are kept a few
 * seconds, and whichever call comes after reads them again.
 */
async function sentBy(call: () => Promise<unknown>): Promise<Sent[]> {
  const spy = vi.spyOn(pg.Client.prototype, "query");
  try {
    await call();
    const sent = spy.mock.calls.map(([first, second]) => {
      if (typeof first === "string") {
        return {
          text: first,
          values: Array.isArray(second) ? (second as unknown[]) : [],
        };
      }
      const asked = first as { text?: string; values?: unknown[] };
      return { text: asked.text ?? "", values: asked.values ?? [] };
    });
    return sent.filter(
      ({ text }) =>
        !text.includes('"instance_settings"') && !opensSession(text),
    );
  } finally {
    spy.mockRestore();
  }
}

function pageOf(sent: Sent[]): Sent {
  const pages = sent.filter(
    (one) =>
      /limit /i.test(one.text) &&
      (/"t_[0-9a-f]+"/.test(one.text) || /tableurdb_page/.test(one.text)) &&
      !/count\(\*\)/.test(one.text),
  );
  const page = pages[0];
  if (!page || pages.length !== 1) {
    throw new Error(`expected one page read, got ${String(pages.length)}`);
  }
  return page;
}

type PlanNode = {
  "Actual Loops"?: number;
  Plans?: PlanNode[];
};

function loopsOf(node: PlanNode): number {
  let loops = node["Actual Loops"] ?? 0;
  for (const child of node.Plans ?? []) {
    loops = Math.max(loops, loopsOf(child));
  }
  return loops;
}

function nodesOf(node: PlanNode): number {
  return 1 + (node.Plans ?? []).reduce((sum, child) => sum + nodesOf(child), 0);
}

describe("the cost of a grid page", () => {
  let world: BaseWorld;
  let plainId = "";
  let ordersId = "";
  let peopleId = "";
  let peopleIds: string[] = [];

  const fill = async (
    tableId: string,
    from: number,
    to: number,
    row: (index: number) => Record<string, string | string[]>,
  ) => {
    const rows = [];
    for (let index = from; index < to; index += 1) rows.push(row(index));
    await world.owner.call().rows.insertMany({ tableId, rows });
  };

  const read = (tableId: string) =>
    world.viewer.call().rows.read({ tableId, limit: 100, withTotal: true });

  async function planOf(page: Sent) {
    const result = await world.db
      .withoutPlugins()
      .executeQuery<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>(
        CompiledQuery.raw(
          `explain (analyze, format json) ${page.text}`,
          page.values,
        ),
      );
    const plan = result.rows[0]?.["QUERY PLAN"]?.[0]?.Plan;
    if (!plan) throw new Error("no plan");
    return { nodes: nodesOf(plan), loops: loopsOf(plan) };
  }

  const order = (index: number) => ({
    title: `o${String(index)}`,
    qty: String(index % 9),
    client: [peopleIds[index % peopleIds.length] ?? ""],
  });

  beforeAll(async () => {
    world = await baseWorld("page_cost", "Ledger");
    const call = world.owner.call();
    plainId = (
      await call.catalog.createTable({
        baseId: world.baseId,
        name: "Entries",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    peopleId = (
      await call.catalog.createTable({
        baseId: world.baseId,
        name: "People",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "pay", label: "Pay", fieldType: "number" },
        ],
      })
    ).id;
    ordersId = (
      await call.catalog.createTable({
        baseId: world.baseId,
        name: "Orders",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "qty", label: "Qty", fieldType: "number" },
        ],
      })
    ).id;
    await call.catalog.addRelation({
      tableId: ordersId,
      name: "client",
      label: "Client",
      kind: "one_to_many",
      targetTableId: peopleId,
    });
    await call.catalog.addLookup({
      tableId: ordersId,
      name: "client_pay",
      label: "Client pay",
      relation: "client",
      target: "pay",
    });
    await call.catalog.addRelation({
      tableId: peopleId,
      name: "orders",
      label: "Orders",
      kind: "one_to_many",
      targetTableId: ordersId,
    });
    await call.catalog.addRollup({
      tableId: peopleId,
      name: "qty_total",
      label: "Qty total",
      relation: "orders",
      target: "qty",
      fn: "sum",
    });
    await call.catalog.addColumn({
      tableId: peopleId,
      name: "score",
      label: "Score",
      fieldType: "formula",
      formulaSource: "{Pay} + {Qty total}",
    });
    peopleIds = (
      await call.rows.insertMany({
        tableId: peopleId,
        rows: Array.from({ length: 50 }, (_, index) => ({
          title: `p${String(index)}`,
          pay: String(index),
        })),
      })
    ).ids;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("sends a plain page in the same statements as the table grows", async () => {
    await fill(plainId, 0, 200, (index) => ({
      title: `entry ${String(index)}`,
    }));
    const first = await sentBy(() => read(plainId));
    await fill(plainId, 200, 400, (index) => ({
      title: `entry ${String(index)}`,
    }));
    const second = await sentBy(() => read(plainId));
    expect(first).toHaveLength(10);
    expect(second).toHaveLength(first.length);
    pageOf(first);
    const plan = await planOf(pageOf(second));
    expect(plan.nodes).toBeLessThanOrEqual(8);
    expect(plan.loops).toBeLessThanOrEqual(4);
  });

  it("sends a page of a link and a lookup in the same statements as the table grows", async () => {
    await fill(ordersId, 0, 200, order);
    const first = await sentBy(() => read(ordersId));
    await fill(ordersId, 200, 400, order);
    const second = await sentBy(() => read(ordersId));
    expect(first).toHaveLength(14);
    expect(second).toHaveLength(first.length);
    pageOf(first);
    const plan = await planOf(pageOf(second));
    expect(plan.nodes).toBeLessThanOrEqual(20);
    expect(plan.loops).toBeLessThanOrEqual(200);
  });

  it("sends a page of a rollup and a formula in the same statements as the table grows", async () => {
    await fill(peopleId, 50, 200, (index) => ({
      title: `p${String(index)}`,
      pay: String(index),
    }));
    const first = await sentBy(() => read(peopleId));
    await fill(peopleId, 200, 400, (index) => ({
      title: `p${String(index)}`,
      pay: String(index),
    }));
    const second = await sentBy(() => read(peopleId));
    expect(first).toHaveLength(14);
    expect(second).toHaveLength(first.length);
    pageOf(first);
    const plan = await planOf(pageOf(second));
    expect(plan.nodes).toBeLessThanOrEqual(32);
    expect(plan.loops).toBeLessThanOrEqual(200);
  });
});
