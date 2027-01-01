import { describe, expect, it } from "vitest";
import type { RowItem } from "../../lib/types";
import { listLines } from "./list-lines";
import {
  lastUnder,
  liesUnder,
  lineSide,
  listTree,
  placeAtEnd,
  placeOnLine,
  waysOf,
  withMoved,
  type ListPlace,
  rankOf,
  wayOfKeys,
} from "./list-moves";

/** A row, and the row its `parent` link names. */
const row = (id: string, parent?: string) =>
  ({
    id,
    parent: parent ? [{ id: parent, label: parent }] : [],
  }) as unknown as RowItem;

// site
//   plan
//     draw
//     sign
//   build
// shop
// (gone: under a row that is not read)
const rows = [
  row("site"),
  row("plan", "site"),
  row("draw", "plan"),
  row("sign", "plan"),
  row("build", "site"),
  row("shop"),
  row("gone", "elsewhere"),
];
const UNFOLDED = new Set<string>();
const tree = listTree(rows, "parent");
const find = (id: string) => rows.find((item) => item.id === id) ?? row(id);

/** A place as a sentence: under which row, and beside which. */
const said = (place: ListPlace | null | undefined) => {
  if (!place) return place;
  const beside = Object.entries(place.beside ?? {}).flat();
  return [place.under?.id ?? "none", ...beside].join(" ");
};

describe("listTree", () => {
  it("says what is under a row, above it and within it", () => {
    expect(tree.under(undefined).map(({ id }) => id)).toEqual([
      "site",
      "shop",
      "gone",
    ]);
    expect(tree.under("plan").map(({ id }) => id)).toEqual(["draw", "sign"]);
    expect(tree.above("draw")?.id).toBe("plan");
    expect(tree.above("gone")).toBeUndefined();
    expect(tree.within("draw", "site")).toBe(true);
    expect(tree.within("site", "site")).toBe(true);
    expect(tree.within("site", "draw")).toBe(false);
    expect(tree.within("shop", "site")).toBe(false);
  });

  it("knows a row by its link where a loop is drawn flat", () => {
    const loop = listTree(
      [row("a", "b"), row("b", "a"), row("own", "own"), row("c", "a")],
      "parent",
    );
    expect(loop.under(undefined).map(({ id }) => id)).toEqual([
      "a",
      "b",
      "own",
    ]);
    expect(loop.above("b")).toBeUndefined();
    expect(loop.named("b")).toBe("a");
    expect(loop.within("a", "b")).toBe(true);
    expect(loop.within("c", "own")).toBe(false);
    // Itself is no row to be under.
    expect(loop.named("own")).toBeUndefined();
    expect(loop.unread("b")).toBeUndefined();
    // Not under one another: beside, which takes them out of the loop.
    expect(
      Object.entries(waysOf(loop, "b", true)).map(([way, to]) => [
        way,
        said(to),
      ]),
    ).toEqual([
      ["up", "none before a"],
      ["down", "none after own"],
    ]);
    // Sorted, it goes neither up nor down: no step empties its link.
    expect(waysOf(loop, "b", false)).toEqual({});
    const onA = { row: row("a", "b"), open: false };
    expect(placeOnLine(loop, "b", onA, "under", true)).toBeNull();
    expect(said(placeOnLine(loop, "b", onA, "after", true))).toBe(
      "none after a",
    );
  });
});

describe("a row whose holder the view has not read", () => {
  // (house)
  //   roof
  //     tiles
  // (garden)
  //   shed
  // shop
  const filtered = listTree(
    [
      row("roof", "house"),
      row("tiles", "roof"),
      row("shed", "garden"),
      row("shop"),
    ],
    "parent",
  );
  const drop = (
    moved: string,
    on: string,
    side: "before" | "under" | "after",
  ) =>
    said(
      placeOnLine(filtered, moved, { row: row(on), open: false }, side, true),
    );
  const ways = (id: string) =>
    Object.fromEntries(
      Object.entries(waysOf(filtered, id, true)).map(([way, place]) => [
        way,
        said(place),
      ]),
    );

  it("is drawn under none, and known to be under it", () => {
    expect(filtered.under(undefined).map(({ id }) => id)).toEqual([
      "roof",
      "shed",
      "shop",
    ]);
    expect(filtered.under("house")).toEqual(filtered.under(undefined));
    expect(filtered.above("roof")).toBeUndefined();
    expect(filtered.unread("roof")).toEqual({ id: "house", label: "house" });
    expect(filtered.named("roof")).toBe("house");
    // Read, or none: nothing is out of sight.
    expect(filtered.unread("tiles")).toBeUndefined();
    expect(filtered.unread("shop")).toBeUndefined();
  });

  it("gives it to a row put beside it, or taken out of it", () => {
    expect(drop("shop", "roof", "after")).toBe("house after roof");
    expect(drop("shop", "shed", "before")).toBe("garden before shed");
    expect(ways("tiles").out).toBe("house after roof");
  });

  it("keeps it beside a row that is under none, and last of the list", () => {
    expect(drop("roof", "shop", "after")).toBe("house after shop");
    expect(said(placeAtEnd(filtered, "roof"))).toBe("house after shop");
    expect(ways("shed")).toEqual({
      up: "garden before roof",
      down: "garden after shop",
      in: "roof after tiles",
    });
    // One drawn under another is carried out of it there.
    expect(drop("tiles", "shop", "after")).toBe("none after shop");
    expect(said(placeAtEnd(filtered, "tiles"))).toBe("none after shop");
  });

  it("has its rank among the rows it is drawn with", () => {
    const place = { under: { id: "house" }, beside: { after: "shed" } };
    expect(rankOf(filtered, "roof", place)).toEqual({ nth: 2, count: 3 });
  });
});

describe("liesUnder", () => {
  /** What is above each row, of a table the view reads in part. */
  const above =
    (links: Record<string, string>, asked: string[] = []) =>
    (id: string) => {
      asked.push(id);
      return Promise.resolve(links[id]);
    };

  it("goes up through the rows the view leaves out", async () => {
    const links = { tiles: "roof", roof: "house" };
    expect(await liesUnder("tiles", "house", above(links))).toBe(true);
    expect(await liesUnder("house", "tiles", above(links))).toBe(false);
    expect(await liesUnder("tiles", "tiles", above(links))).toBe(true);
  });

  it("ends in a loop it is not in, and on a line without end", async () => {
    expect(await liesUnder("c", "z", above({ c: "a", a: "b", b: "a" }))).toBe(
      false,
    );
    const asked: string[] = [];
    const line = Object.fromEntries(
      Array.from({ length: 5000 }, (_, at) => [String(at), String(at + 1)]),
    );
    expect(await liesUnder("0", "4000", above(line, asked))).toBe(false);
    expect(asked).toHaveLength(100);
  });
});

describe("placeAtEnd", () => {
  it("is last under none, and nowhere for the row that is there", () => {
    expect(said(placeAtEnd(tree, "shop"))).toBe("none after gone");
    expect(said(placeAtEnd(tree, "sign"))).toBe("none after gone");
    expect(placeAtEnd(tree, "gone")).toBeNull();
    expect(placeAtEnd(listTree([row("one")], "parent"), "one")).toBeNull();
  });
});

describe("placeOnLine", () => {
  const drop = (
    moved: string,
    on: string,
    side: "before" | "under" | "after",
    { open = false, placed = true } = {},
  ) => said(placeOnLine(tree, moved, { row: find(on), open }, side, placed));

  it("puts a row beside another, under what that one is under", () => {
    expect(drop("shop", "sign", "before")).toBe("plan before sign");
    expect(drop("draw", "shop", "after")).toBe("none after shop");
  });

  it("puts it last under another", () => {
    expect(drop("shop", "plan", "under")).toBe("plan after sign");
    expect(drop("shop", "build", "under")).toBe("build");
  });

  it("puts it first under one whose rows show below its line", () => {
    expect(drop("shop", "plan", "after", { open: true })).toBe(
      "plan before draw",
    );
    // Folded, what is below is the next row.
    expect(drop("shop", "plan", "after")).toBe("site after plan");
  });

  it("refuses itself, what it holds, and where it already is", () => {
    expect(drop("site", "site", "under")).toBeNull();
    expect(drop("site", "draw", "under")).toBeNull();
    expect(drop("site", "build", "after")).toBeNull();
    expect(drop("build", "site", "under")).toBeNull();
    expect(drop("build", "plan", "after")).toBeNull();
    expect(drop("draw", "plan", "after", { open: true })).toBeNull();
    expect(drop("draw", "sign", "before")).toBeNull();
  });

  it("names no neighbour where the view sorts, and stays under the same row", () => {
    expect(drop("shop", "plan", "under", { placed: false })).toBe("plan");
    expect(drop("draw", "plan", "under", { placed: false })).toBeNull();
    expect(drop("draw", "sign", "after", { placed: false })).toBeNull();
  });
});

describe("lineSide", () => {
  const over = (nests: boolean, places: boolean) =>
    [0, 9, 10, 29, 30, 40].map((down) => lineSide(down, 40, { nests, places }));

  it("is beside a line at its edges, and under it in the middle", () => {
    expect(over(true, true)).toEqual([
      "before",
      "before",
      "under",
      "under",
      "after",
      "after",
    ]);
  });

  it("is the one thing a list does, where it only orders or only nests", () => {
    expect(new Set(over(true, false))).toEqual(new Set(["under"]));
    expect(over(false, true)).toEqual([
      "before",
      "before",
      "before",
      "after",
      "after",
      "after",
    ]);
  });
});

describe("waysOf", () => {
  const ways = (id: string, placed = true) =>
    Object.fromEntries(
      Object.entries(waysOf(tree, id, placed)).map(([way, place]) => [
        way,
        said(place),
      ]),
    );

  it("is one step up, down, in and out", () => {
    expect(ways("build")).toEqual({
      up: "site before plan",
      in: "plan after sign",
      out: "none after site",
    });
    expect(ways("draw")).toEqual({
      down: "plan after sign",
      out: "site after plan",
    });
    expect(ways("shop")).toEqual({
      up: "none before site",
      down: "none after gone",
      in: "site after build",
    });
  });

  it("is in and out alone where rows keep no order", () => {
    expect(ways("build", false)).toEqual({
      in: "plan after sign",
      out: "none after site",
    });
  });

  it("is none for a row that is not read", () => {
    expect(ways("nobody")).toEqual({});
  });
});

describe("lastUnder", () => {
  it("is after the last of the others, or alone", () => {
    expect(said(lastUnder(tree, undefined, "shop"))).toBe("none after gone");
    expect(said(lastUnder(tree, undefined, "gone"))).toBe("none after shop");
    expect(said(lastUnder(tree, find("shop"), "gone"))).toBe("shop");
  });
});

describe("withMoved", () => {
  const drawn = (carried: Parameters<typeof withMoved>[2]) =>
    listLines(withMoved(rows, "parent", carried), "parent", UNFOLDED).map(
      ({ row: { id }, level }) => `${"  ".repeat(level - 1)}${id}`,
    );

  it("draws a row where it goes, with what it holds", () => {
    expect(drawn([{ rowId: "plan", to: "shop", place: undefined }])).toEqual([
      "site",
      "  build",
      "shop",
      "  plan",
      "    draw",
      "    sign",
      "gone",
    ]);
    expect(
      drawn([{ rowId: "sign", to: "", place: { before: "site" } }]).slice(0, 4),
    ).toEqual(["sign", "site", "  plan", "    draw"]);
  });

  it("takes each in turn, the next beside the one before it", () => {
    expect(
      drawn([
        { rowId: "draw", to: "", place: { after: "shop" } },
        { rowId: "sign", to: "", place: { after: "draw" } },
      ]),
    ).toEqual(["site", "  plan", "  build", "shop", "draw", "sign", "gone"]);
  });

  it("changes nothing once it has arrived, nor for a row that has gone", () => {
    const sent = { rowId: "sign", to: "", place: { before: "site" } } as const;
    const arrived = withMoved(rows, "parent", [sent]);
    expect(withMoved(arrived, "parent", [sent]).map(({ id }) => id)).toEqual(
      arrived.map(({ id }) => id),
    );
    expect(
      withMoved(rows, "parent", [{ ...sent, rowId: "nobody" }]).map(
        ({ id }) => id,
      ),
    ).toEqual(rows.map(({ id }) => id));
    // Read as it is, the same rows: nothing is drawn again.
    expect(withMoved(rows, "parent", [])).toBe(rows);
  });
});

describe("rankOf", () => {
  it("says which of the rows there a moved one would be", () => {
    const at = (beside: ListPlace["beside"], under?: string) =>
      rankOf(tree, "plan", {
        under: under ? { id: under } : undefined,
        beside,
      });
    expect(at({ before: "site" })).toEqual({ nth: 1, count: 4 });
    expect(at({ after: "site" })).toEqual({ nth: 2, count: 4 });
    expect(at({ after: "gone" })).toEqual({ nth: 4, count: 4 });
    // Among the rows it already is with, it is not counted twice.
    expect(at({ after: "build" }, "site")).toEqual({ nth: 2, count: 2 });
  });

  it("is last where nothing says beside which", () => {
    expect(
      rankOf(tree, "shop", { under: { id: "plan" }, beside: undefined }),
    ).toEqual({
      nth: 3,
      count: 3,
    });
    expect(
      rankOf(tree, "shop", { under: undefined, beside: { after: "left" } }),
    ).toEqual({ nth: 3, count: 3 });
  });
});

describe("wayOfKeys", () => {
  const keys = (key: string, more: object = {}) => ({
    key,
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    ...more,
  });

  it("reads the arrows with Alt and Shift", () => {
    expect(
      ["ArrowUp", "ArrowDown", "ArrowRight", "ArrowLeft"].map((key) =>
        wayOfKeys(keys(key)),
      ),
    ).toEqual(["up", "down", "in", "out"]);
  });

  it("leaves every other key to whoever has it", () => {
    expect(wayOfKeys(keys("Home"))).toBeUndefined();
    // Alt and an arrow go back a page in a browser; the arrows alone move.
    expect(wayOfKeys(keys("ArrowLeft", { shiftKey: false }))).toBeUndefined();
    expect(wayOfKeys(keys("ArrowUp", { altKey: false }))).toBeUndefined();
    expect(wayOfKeys(keys("ArrowUp", { ctrlKey: true }))).toBeUndefined();
    expect(wayOfKeys(keys("ArrowUp", { metaKey: true }))).toBeUndefined();
  });
});
