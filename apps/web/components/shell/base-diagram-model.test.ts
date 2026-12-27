import { describe, expect, it } from "vitest";
import {
  BOX,
  boxOf,
  type DrawnColumn,
  type DrawnTable,
  linesOf,
  linksOf,
  pathOf,
  scaleBeside,
  scaleFor,
  tablesAround,
} from "./base-diagram-model";

const field = (id: string): DrawnColumn => ({
  id,
  name: id,
  label: id,
  fieldType: "text",
  relation: null,
});
const link = (
  id: string,
  targetTableId: string,
  more: Partial<NonNullable<DrawnColumn["relation"]>> = {},
): DrawnColumn => ({
  ...field(id),
  relation: {
    kind: "one_to_many",
    direction: "forward",
    targetTableId,
    inverseColumnId: null,
    ...more,
  },
});
const table = (id: string, ...columns: DrawnColumn[]): DrawnTable => ({
  id,
  name: id,
  columns,
});

const clients = table(
  "clients",
  field("name"),
  link("orders-back", "orders", {
    direction: "inverse",
    inverseColumnId: "client",
  }),
);
const orders = table(
  "orders",
  field("ref"),
  link("client", "clients", { inverseColumnId: "orders-back" }),
  link("products", "products", { kind: "many_to_many" }),
);
const products = table("products", field("title"));
const notes = table("notes", field("text"));

describe("a base's links", () => {
  it("are told once, with the field that shows each on both sides", () => {
    expect(linksOf([clients, orders, products, notes])).toEqual([
      {
        id: "client",
        from: { tableId: "orders", columnId: "client" },
        to: { tableId: "clients", columnId: "orders-back" },
        many: false,
      },
      {
        id: "products",
        from: { tableId: "orders", columnId: "products" },
        to: { tableId: "products", columnId: undefined },
        many: true,
      },
    ]);
  });

  it("are told from the other side where the field that made one is not shown", () => {
    const kept = table("orders", field("ref"));
    expect(linksOf([clients, kept])).toEqual([
      {
        id: "orders-back",
        from: { tableId: "orders", columnId: undefined },
        to: { tableId: "clients", columnId: "orders-back" },
        many: false,
      },
    ]);
  });

  it("leave out one that leads to a table its reader does not see", () => {
    expect(linksOf([orders])).toEqual([]);
  });

  it("set a table that others name before them, and one that names several first", () => {
    expect(linesOf(linksOf([clients, orders, products]))).toEqual([
      { from: "clients", to: "orders" },
      { from: "orders", to: "products" },
    ]);
  });
});

describe("the tables shown", () => {
  const all = [clients, orders, products, notes];
  const ids = (about: string | undefined) =>
    tablesAround(all, linksOf(all), about).map(({ id }) => id);

  it("are the one asked for and those it is linked to, either way", () => {
    expect(ids("clients")).toEqual(["clients", "orders"]);
    expect(ids("orders")).toEqual(["clients", "orders", "products"]);
    expect(ids("notes")).toEqual(["notes"]);
  });

  it("are all of them without one, or for one that is not there", () => {
    expect(ids(undefined)).toHaveLength(4);
    expect(ids("gone")).toHaveLength(4);
  });
});

describe("a table's box", () => {
  const links = linksOf([clients, orders, products]);

  it("lists the fields that link it, and counts the others", () => {
    const box = boxOf(orders, links, false);
    expect(box.fields.map(({ id }) => id)).toEqual(["client", "products"]);
    expect(box.more).toBe(1);
    expect(box.height).toBe(BOX.head + 2 * BOX.field + BOX.foot + 2);
  });

  it("lists them all when asked, with nothing left to count", () => {
    const box = boxOf(orders, links, true);
    expect(box.fields).toHaveLength(3);
    expect(box.more).toBe(0);
    expect(box.height).toBe(BOX.head + 3 * BOX.field + 2);
  });
});

describe("a link's line", () => {
  const all = [clients, orders, products];
  const links = linksOf(all);
  const boxes = new Map(
    all.map((item) => [item.id, boxOf(item, links, false)]),
  );
  const [client, product] = links;
  if (!client || !product) throw new Error("two links");
  const draw = (one: typeof client, places: Record<string, [number, number]>) =>
    pathOf(
      one,
      boxes,
      new Map(Object.entries(places).map(([id, [x, y]]) => [id, { x, y }])),
    );

  it("goes from a field's own line to the other's, by the sides that face", () => {
    const line = BOX.head + BOX.field / 2;
    const path = draw(client, { clients: [0, 0], orders: [400, 100] });
    // From the left of the orders to the right of the clients.
    expect(path).toContain(`M400 ${100 + line}C`);
    expect(path).toContain(` ${BOX.width} ${line}M`);
    // Three toes on the orders, one stroke on the client.
    expect(path).toContain(`L391 ${100 + line}L`);
    expect(path?.endsWith(`M${BOX.width + 7} ${line - 4}V${line + 4}`)).toBe(
      true,
    );
  });

  it("goes to the name of a table without a field for it, three toes on both", () => {
    const path = draw(product, { orders: [0, 0], products: [400, 0] });
    expect(path).toContain(` 400 ${BOX.head / 2}M`);
    expect(path?.match(/L/g)).toHaveLength(4);
  });

  it("turns by the right between two boxes of a column", () => {
    const path = draw(client, { clients: [0, 0], orders: [0, 300] });
    expect(path?.startsWith(`M${BOX.width} `)).toBe(true);
    expect(path).toContain(` ${BOX.width} ${BOX.head + BOX.field / 2}M`);
  });

  it("is not drawn to a box that is not there", () => {
    expect(draw(client, { orders: [0, 0] })).toBeUndefined();
  });
});

describe("the size it is drawn at", () => {
  it("shows the whole width, never larger than life nor too small to read", () => {
    expect(scaleFor(1000, 800)).toBe(1);
    expect(scaleFor(600, 800)).toBe(0.75);
    expect(scaleFor(300, 3000)).toBe(0.67);
    expect(scaleFor(300, 0)).toBe(1);
  });

  it("goes step by step from any size, and stops at each end", () => {
    expect(scaleBeside(0.75, 1)).toBe(0.8);
    expect(scaleBeside(0.75, -1)).toBe(0.67);
    expect(scaleBeside(1.5, 1)).toBeUndefined();
    expect(scaleBeside(0.4, -1)).toBeUndefined();
  });
});
