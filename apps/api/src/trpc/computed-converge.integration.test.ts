/**
 * Formula, lookup and rollup after a sequence of writes, links and
 * deletions, against a real database: the values a page shows equal a
 * recompute written here from the stored cells and the links, apart from
 * the read engine. A failure prints its seed and the smallest sequence
 * found; `FC_SEED` replays it, `FC_NUM_RUNS` runs more.
 */
import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseWorld, type BaseWorld } from "./base-world.test-helpers.js";

const SEED = Number(process.env.FC_SEED ?? 20_261_204);
const RUNS = Number(process.env.FC_NUM_RUNS ?? 40);
const BENCH = process.env.FC_NUM_RUNS !== undefined;
const TIMEOUT = BENCH ? 3_600_000 : 180_000;

const RUN = {
  seed: Number.isSafeInteger(SEED) ? SEED : 20_261_204,
  numRuns: Number.isSafeInteger(RUNS) && RUNS > 0 ? RUNS : 40,
};

type Person = { id: string; pay: string };
type Order = { id: string; qty: string; client: string | null };

type Step =
  | { kind: "person"; pay: number }
  | { kind: "order"; qty: number; who: number | null }
  | { kind: "pay"; who: number; pay: number }
  | { kind: "qty"; which: number; qty: number }
  | { kind: "link"; which: number; who: number | null }
  | { kind: "dropPerson"; who: number }
  | { kind: "dropOrder"; which: number };

const pay = fc.integer({ min: 0, max: 20 });
const qty = fc.integer({ min: 0, max: 20 });
const index = fc.nat({ max: 12 });

const step: fc.Arbitrary<Step> = fc.oneof(
  pay.map((value) => ({ kind: "person" as const, pay: value })),
  fc
    .tuple(qty, fc.option(index, { nil: null }))
    .map(([value, who]) => ({ kind: "order" as const, qty: value, who })),
  fc
    .tuple(index, pay)
    .map(([who, value]) => ({ kind: "pay" as const, who, pay: value })),
  fc
    .tuple(index, qty)
    .map(([which, value]) => ({ kind: "qty" as const, which, qty: value })),
  fc
    .tuple(index, fc.option(index, { nil: null }))
    .map(([which, who]) => ({ kind: "link" as const, which, who })),
  index.map((who) => ({ kind: "dropPerson" as const, who })),
  index.map((which) => ({ kind: "dropOrder" as const, which })),
);

const linksOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap((item) =>
        typeof item === "object" &&
        item !== null &&
        "id" in item &&
        typeof item.id === "string"
          ? [item.id]
          : [],
      )
    : [];

const lookedUp = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((item) => String(item)) : [];

function textOf(value: unknown): string {
  if (typeof value !== "string") throw new Error("expected text");
  return value;
}

describe("computed fields after a sequence of writes", () => {
  let world: BaseWorld;
  let peopleId = "";
  let ordersId = "";

  const call = () => world.owner.call();

  beforeAll(async () => {
    world = await baseWorld("computed_converge", "Ledger");
    peopleId = (
      await call().catalog.createTable({
        baseId: world.baseId,
        name: "People",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "pay", label: "Pay", fieldType: "number" },
        ],
      })
    ).id;
    ordersId = (
      await call().catalog.createTable({
        baseId: world.baseId,
        name: "Orders",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "qty", label: "Qty", fieldType: "number" },
        ],
      })
    ).id;
    await call().catalog.addRelation({
      tableId: ordersId,
      name: "client",
      label: "Client",
      kind: "one_to_many",
      targetTableId: peopleId,
      twoWay: true,
      inverseLabel: "Orders",
    });
    await call().catalog.addLookup({
      tableId: ordersId,
      name: "client_pay",
      label: "Client pay",
      relation: "client",
      target: "pay",
    });
    await call().catalog.addColumn({
      tableId: ordersId,
      name: "total",
      label: "Total",
      fieldType: "formula",
      formulaSource: "{Qty} * {Client pay}",
    });
    const inverse =
      (await call().catalog.list())
        .flatMap((base) => base.tables)
        .find((table) => table.id === peopleId)
        ?.columns.find((column) => column.label === "Orders")?.name ?? "";
    if (!inverse) throw new Error("no other side of the link");
    await call().catalog.addRollup({
      tableId: peopleId,
      name: "qty_total",
      label: "Qty total",
      relation: inverse,
      target: "qty",
      fn: "sum",
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  async function pages() {
    const people = (await call().rows.read({ tableId: peopleId, limit: 1000 }))
      .rows;
    const orders = (await call().rows.read({ tableId: ordersId, limit: 1000 }))
      .rows;
    return { people, orders };
  }

  function held(people: Person[], orders: Order[]) {
    const payOf = new Map(people.map((person) => [person.id, person.pay]));
    return {
      order(row: Record<string, unknown>) {
        const client = linksOf(row.client)[0] ?? null;
        const wage = client === null ? undefined : payOf.get(client);
        return {
          client_pay: wage === undefined ? [] : [wage],
          total:
            wage === undefined ? null : String(Number(row.qty) * Number(wage)),
        };
      },
      person(row: Record<string, unknown>) {
        const sum = orders
          .filter((order) => order.client === row.id)
          .reduce((total, order) => total + Number(order.qty), 0);
        return { qty_total: String(sum) };
      },
    };
  }

  async function agrees() {
    const { people, orders } = await pages();
    const storedPeople: Person[] = people.map((row) => ({
      id: row.id,
      pay: textOf(row.pay),
    }));
    const storedOrders: Order[] = orders.map((row) => ({
      id: row.id,
      qty: textOf(row.qty),
      client: linksOf(row.client)[0] ?? null,
    }));
    const model = held(storedPeople, storedOrders);
    for (const row of orders) {
      const want = model.order(row);
      expect(lookedUp(row.client_pay), `lookup of ${row.id}`).toEqual(
        want.client_pay,
      );
      expect(row.total ?? null, `formula of ${row.id}`).toBe(want.total);
    }
    for (const row of people) {
      expect(textOf(row.qty_total), `rollup of ${row.id}`).toBe(
        model.person(row).qty_total,
      );
    }
  }

  async function clear() {
    const { people, orders } = await pages();
    if (orders.length > 0) {
      await call().rows.deleteMany({
        tableId: ordersId,
        rowIds: orders.map((row) => row.id),
      });
    }
    if (people.length > 0) {
      await call().rows.deleteMany({
        tableId: peopleId,
        rowIds: people.map((row) => row.id),
      });
    }
  }

  async function apply(step: Step, serial: { n: number }) {
    const { people, orders } = await pages();
    if (step.kind === "person") {
      if (people.length >= 12) return;
      serial.n += 1;
      await call().rows.insertMany({
        tableId: peopleId,
        rows: [{ title: `p${String(serial.n)}`, pay: String(step.pay) }],
      });
      return;
    }
    if (step.kind === "order") {
      if (orders.length >= 12) return;
      serial.n += 1;
      const who =
        step.who === null || people.length === 0
          ? undefined
          : (people[step.who % people.length]?.id ?? "");
      await call().rows.insertMany({
        tableId: ordersId,
        rows: [
          {
            title: `o${String(serial.n)}`,
            qty: String(step.qty),
            ...(who === undefined ? {} : { client: [who] }),
          },
        ],
      });
      return;
    }
    if (step.kind === "pay") {
      const row = people[step.who % Math.max(people.length, 1)];
      if (!row) return;
      await call().rows.updateMany({
        tableId: peopleId,
        updates: [{ rowId: row.id, values: { pay: String(step.pay) } }],
      });
      return;
    }
    if (step.kind === "qty") {
      const row = orders[step.which % Math.max(orders.length, 1)];
      if (!row) return;
      await call().rows.updateMany({
        tableId: ordersId,
        updates: [{ rowId: row.id, values: { qty: String(step.qty) } }],
      });
      return;
    }
    if (step.kind === "link") {
      const row = orders[step.which % Math.max(orders.length, 1)];
      if (!row) return;
      const who =
        step.who === null || people.length === 0
          ? []
          : [people[step.who % people.length]?.id ?? ""];
      await call().rows.updateMany({
        tableId: ordersId,
        updates: [{ rowId: row.id, values: { client: who } }],
      });
      return;
    }
    if (step.kind === "dropPerson") {
      const row = people[step.who % Math.max(people.length, 1)];
      if (!row) return;
      await call().rows.deleteMany({
        tableId: peopleId,
        rowIds: [row.id],
      });
      return;
    }
    const row = orders[step.which % Math.max(orders.length, 1)];
    if (!row) return;
    await call().rows.deleteMany({
      tableId: ordersId,
      rowIds: [row.id],
    });
  }

  it(
    "still equal a recompute after each write, link or deletion",
    async () => {
      await fc.assert(
        fc.property(
          fc.array(step, { minLength: 1, maxLength: 16 }),
          async (steps) => {
            await clear();
            const serial = { n: 0 };
            for (const one of steps) {
              await apply(one, serial);
              await agrees();
            }
          },
        ),
        RUN,
      );
    },
    TIMEOUT,
  );
});
