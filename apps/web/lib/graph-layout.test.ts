import { describe, expect, it } from "vitest";
import { type Box, groupsOf, type Line, placed, spread } from "./graph-layout";

const GAPS = { across: 80, down: 20 };
const box = (id: string, height = 60): Box => ({ id, width: 200, height });
const line = (pair: string): Line => {
  const [from = "", to = ""] = pair.split(">");
  return { from, to };
};
const sheet = (ids: string, lines: string, width = 1000) => {
  const boxes = ids.split(" ").map((id) => box(id));
  return placed(boxes, lines.split(" ").filter(Boolean).map(line), width, GAPS);
};
const at = (drawn: ReturnType<typeof sheet>, id: string) =>
  drawn.places.get(id) ?? { x: Number.NaN, y: Number.NaN };

/** Whether two boxes of 200 by `heights` lie one over the other. */
function overlaps(drawn: ReturnType<typeof placed>, boxes: readonly Box[]) {
  const held = boxes.map((item) => ({
    ...item,
    ...(drawn.places.get(item.id) ?? { x: 0, y: 0 }),
  }));
  return held.flatMap((a, place) =>
    held
      .slice(place + 1)
      .filter(
        (b) =>
          a.x < b.x + b.width &&
          b.x < a.x + a.width &&
          a.y < b.y + b.height &&
          b.y < a.y + a.height,
      )
      .map((b) => `${a.id} ${b.id}`),
  );
}

describe("boxes joined by lines", () => {
  it("go from left to right along their lines", () => {
    const drawn = sheet("c b a", "a>b b>c a>c");
    expect(at(drawn, "a").x).toBe(0);
    expect(at(drawn, "b").x).toBe(280);
    expect(at(drawn, "c").x).toBe(560);
    expect(drawn.width).toBe(760);
  });

  it("stand beside what they lead to, not a column too far", () => {
    const drawn = sheet("a b c late", "a>b b>c late>c");
    expect(at(drawn, "late").x).toBe(at(drawn, "b").x);
  });

  it("are ordered as those they are joined to, so that no line crosses", () => {
    const drawn = sheet("a b x y", "a>y b>x x>a", 1000);
    // b leads to x, x to a, a to y: one chain, one box a column.
    expect(["b", "x", "a", "y"].map((id) => at(drawn, id).x)).toEqual([
      0, 280, 560, 840,
    ]);
    const pairs = sheet("root a b x y", "root>a root>b a>y b>x");
    expect(at(pairs, "a").y < at(pairs, "b").y).toBe(
      at(pairs, "y").y < at(pairs, "x").y,
    );
  });

  it("face the middle of what they are joined to", () => {
    const drawn = sheet("one a b c", "one>a one>b one>c");
    expect(at(drawn, "one").y).toBe(at(drawn, "b").y);
  });

  it("are placed though their lines close a circle, or lead to themselves", () => {
    const drawn = sheet("a b c", "a>b b>c c>a a>a");
    expect(drawn.places.size).toBe(3);
    expect(new Set([...drawn.places.values()].map(({ x }) => x)).size).toBe(3);
  });

  it("never lie one over the other, however many", () => {
    const boxes = Array.from({ length: 120 }, (_, n) =>
      box(`t${n}`, 40 + (n % 7) * 26),
    );
    // A table forty others name, then chains, circles and lone tables.
    const lines = boxes.flatMap(({ id }, n) =>
      n === 0 || n >= 100
        ? []
        : n <= 40
          ? [{ from: "t0", to: id }]
          : [
              { from: `t${n % 40}`, to: id },
              { from: id, to: `t${(n * 7) % 100}` },
            ],
    );
    const drawn = placed(boxes, lines, 1200, GAPS);
    expect(drawn.places.size).toBe(120);
    expect(overlaps(drawn, boxes)).toEqual([]);
    for (const item of boxes) {
      const { x, y } = at(drawn, item.id);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x + item.width).toBeLessThanOrEqual(drawn.width);
      expect(y + item.height).toBeLessThanOrEqual(drawn.height);
    }
  });

  it("cut a column too tall in several", () => {
    const names = Array.from({ length: 30 }, (_, n) => `t${n}`);
    const drawn = sheet(
      ["one", ...names].join(" "),
      names.map((name) => `one>${name}`).join(" "),
    );
    const columns = new Set(names.map((name) => at(drawn, name).x));
    expect(columns.size).toBeGreaterThan(2);
    expect(drawn.height).toBeLessThan(30 * 80);
  });
});

describe("boxes joined to nothing", () => {
  it("come after the others, side by side, in their order", () => {
    const drawn = sheet("z a b y x", "a>b", 700);
    expect(at(drawn, "z").y).toBeGreaterThan(at(drawn, "a").y);
    expect(["z", "y", "x"].map((id) => at(drawn, id))).toEqual([
      { x: 0, y: 80 },
      { x: 220, y: 80 },
      { x: 440, y: 80 },
    ]);
  });

  it("go to the next line where the sheet ends", () => {
    const drawn = sheet("a b c", "", 450);
    expect(at(drawn, "c")).toEqual({ x: 0, y: 80 });
    expect(drawn.width).toBe(420);
    expect(sheet("a", "", 100).width).toBe(200);
  });

  it("is an empty sheet without any", () => {
    expect(placed([], [], 500, GAPS)).toMatchObject({ width: 0, height: 0 });
  });
});

describe("groupsOf", () => {
  it("holds together what lines join, whatever their way", () => {
    const groups = groupsOf(
      ["a", "b", "c", "d", "e"].map((id) => box(id)),
      ["a>c", "d>c", "gone>b"].map(line),
    );
    expect(groups.map((group) => group.map(({ id }) => id))).toEqual([
      ["a", "c", "d"],
      ["b"],
      ["e"],
    ]);
  });
});

describe("spread", () => {
  it("keeps the places wanted where there is room", () => {
    expect(
      spread([
        { at: 0, room: 10 },
        { at: 50, room: 10 },
      ]),
    ).toEqual([0, 50]);
  });

  it("shares the way between those that want the same", () => {
    expect(
      spread([
        { at: 50, room: 10 },
        { at: 50, room: 10 },
        { at: 50, room: 10 },
      ]),
    ).toEqual([40, 50, 60]);
  });
});
