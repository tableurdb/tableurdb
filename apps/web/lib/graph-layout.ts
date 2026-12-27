/**
 * Boxes joined by lines, placed on a sheet: each group of joined boxes in
 * columns, a line going from one column to a later one, so that lines are
 * short and seldom cross. Boxes joined to nothing come last, side by side.
 * The same boxes and lines are always placed the same.
 */
export type Box = { id: string; width: number; height: number };
/** A line between two boxes, drawn from left to right where it can be. */
export type Line = { from: string; to: string };
export type Place = { x: number; y: number };
export type Placed = {
  places: ReadonlyMap<string, Place>;
  width: number;
  height: number;
};

type Gaps = {
  /** Between two columns: the room lines turn in. */
  across: number;
  /** Between two boxes of a column, and two groups. */
  down: number;
};

/** The boxes of each group, a group being what lines join, in their order. */
export function groupsOf(
  boxes: readonly Box[],
  lines: readonly Line[],
): Box[][] {
  const leader = new Map(boxes.map(({ id }) => [id, id]));
  const of = (id: string): string => {
    let at = id;
    for (let up = leader.get(at); up !== undefined && up !== at;) {
      at = up;
      up = leader.get(at);
    }
    leader.set(id, at);
    return at;
  };
  for (const { from, to } of lines) {
    if (leader.has(from) && leader.has(to)) leader.set(of(to), of(from));
  }
  const groups = new Map<string, Box[]>();
  for (const box of boxes) {
    const held = groups.get(of(box.id));
    if (held) held.push(box);
    else groups.set(of(box.id), [box]);
  }
  return [...groups.values()];
}

type Joined = { before: string[]; after: string[] };
type Graph = ReadonlyMap<string, Joined>;

const NONE: Joined = { before: [], after: [] };
const joined = (graph: Graph, id: string) => graph.get(id) ?? NONE;

/** The lines among these boxes, once each, none back to where it began. */
function graphOf(boxes: readonly Box[], lines: readonly Line[]): Graph {
  const graph = new Map<string, Joined>(
    boxes.map(({ id }) => [id, { before: [], after: [] }]),
  );
  const seen = new Set<string>();
  for (const { from, to } of lines) {
    const [left, right] = [graph.get(from), graph.get(to)];
    const key = `${from} ${to}`;
    if (!left || !right || from === to || seen.has(key)) continue;
    seen.add(key);
    left.after.push(to);
    right.before.push(from);
  }
  return graph;
}

/** The same graph, the lines that close a circle turned round. */
function withoutCircles(boxes: readonly Box[], graph: Graph): Graph {
  const state = new Map<string, "open" | "done">();
  const lines: Line[] = [];
  // Those nothing leads to first: a circle is then opened where it is met.
  const starts = [
    ...boxes.filter(({ id }) => joined(graph, id).before.length === 0),
    ...boxes,
  ];
  for (const { id: start } of starts) {
    if (state.has(start)) continue;
    state.set(start, "open");
    const path = [{ id: start, next: 0 }];
    for (let at = path.at(-1); at; at = path.at(-1)) {
      const to = joined(graph, at.id).after[at.next];
      at.next += 1;
      if (to === undefined) {
        state.set(at.id, "done");
        path.pop();
      } else if (state.get(to) === "open") {
        lines.push({ from: to, to: at.id });
      } else {
        lines.push({ from: at.id, to });
        if (!state.has(to)) {
          state.set(to, "open");
          path.push({ id: to, next: 0 });
        }
      }
    }
  }
  return graphOf(boxes, lines);
}

/** The column of each box: past all that lead to it, and no further. */
function columnsOf(boxes: readonly Box[], graph: Graph): Box[][] {
  const column = new Map<string, number>();
  const waits = new Map(
    boxes.map(({ id }) => [id, joined(graph, id).before.length]),
  );
  const ready = boxes.filter(({ id }) => waits.get(id) === 0);
  for (const { id } of ready) column.set(id, 0);
  const byId = new Map(boxes.map((box) => [box.id, box]));
  for (const { id } of ready) {
    for (const to of joined(graph, id).after) {
      const past = (column.get(id) ?? 0) + 1;
      column.set(to, Math.max(column.get(to) ?? 0, past));
      const left = (waits.get(to) ?? 0) - 1;
      waits.set(to, left);
      const box = byId.get(to);
      if (left === 0 && box) ready.push(box);
    }
  }
  // One that nothing leads to stands beside the first it leads to.
  for (const { id } of boxes) {
    const { before, after } = joined(graph, id);
    if (before.length > 0 || after.length === 0) continue;
    column.set(id, Math.min(...after.map((to) => column.get(to) ?? 1)) - 1);
  }
  const columns: Box[][] = [];
  for (const box of boxes) (columns[column.get(box.id) ?? 0] ??= []).push(box);
  return columns.filter((held) => held.length > 0);
}

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** Each column in the order of what its boxes are joined to: few crossings. */
function untangled(columns: readonly Box[][], graph: Graph): Box[][] {
  let held = columns.map((column) => [...column]);
  const rank = new Map<string, number>();
  const note = (column: readonly Box[]) => {
    for (const [at, { id }] of column.entries()) {
      rank.set(id, (at + 0.5) / column.length);
    }
  };
  for (const column of held) note(column);
  for (const side of ["before", "after", "before", "after"] as const) {
    const order = side === "before" ? held : [...held].reverse();
    const sorted = order.map((column) => {
      const wanted = new Map(
        column.map(({ id }) => {
          const near = joined(graph, id)[side].map((to) => rank.get(to) ?? 0);
          return [id, near.length > 0 ? mean(near) : (rank.get(id) ?? 0)];
        }),
      );
      const next = [...column].sort(
        (a, b) => (wanted.get(a.id) ?? 0) - (wanted.get(b.id) ?? 0),
      );
      note(next);
      return next;
    });
    held = side === "before" ? sorted : sorted.reverse();
  }
  return held;
}

/** A column too tall is cut in several, one beside the other. */
function cutTo(columns: readonly Box[][], tall: number, down: number): Box[][] {
  return columns.flatMap((column) => {
    const parts: Box[][] = [];
    let height = Infinity;
    for (const box of column) {
      if (height + box.height > tall) {
        parts.push([]);
        height = 0;
      }
      parts.at(-1)?.push(box);
      height += box.height + down;
    }
    return parts;
  });
}

/**
 * The places nearest to those wanted that keep an order and a room between
 * them: neighbours that want the same place share the way between them.
 */
export function spread(
  wanted: ReadonlyArray<{ at: number; room: number }>,
): number[] {
  const held: Array<{ sum: number; count: number }> = [];
  let taken = 0;
  for (const { at, room } of wanted) {
    let block = { sum: at - taken, count: 1 };
    for (
      let last = held.at(-1);
      last && last.sum / last.count > block.sum / block.count;
      last = held.at(-1)
    ) {
      block = { sum: last.sum + block.sum, count: last.count + block.count };
      held.pop();
    }
    held.push(block);
    taken += room;
  }
  const starts = held.flatMap(({ sum, count }) =>
    Array.from({ length: count }, () => sum / count),
  );
  let before = 0;
  return wanted.map(({ room }, at) => {
    const place = (starts[at] ?? 0) + before;
    before += room;
    return place;
  });
}

/** One group of joined boxes, from the corner of its own sheet. */
function groupPlaced(
  boxes: readonly Box[],
  lines: readonly Line[],
  { across, down }: Gaps,
): Placed {
  const graph = withoutCircles(boxes, graphOf(boxes, lines));
  const area = boxes.reduce(
    (sum, box) => sum + (box.width + across) * (box.height + down),
    0,
  );
  const tallest = Math.max(...boxes.map((box) => box.height));
  const columns = cutTo(
    untangled(columnsOf(boxes, graph), graph),
    Math.max(tallest, Math.sqrt(area)),
    down,
  );
  const top = new Map<string, number>();
  for (const column of columns) {
    let y = 0;
    for (const box of column) {
      top.set(box.id, y);
      y += box.height + down;
    }
  }
  const height = new Map(boxes.map((box) => [box.id, box.height]));
  const middle = (id: string) => (top.get(id) ?? 0) + (height.get(id) ?? 0) / 2;
  // Each box is drawn towards the middle of those it is joined to.
  for (const order of [columns, [...columns].reverse(), columns]) {
    for (const column of order) {
      const places = spread(
        column.map((box) => {
          const { before, after } = joined(graph, box.id);
          const near = [...before, ...after].map(middle);
          return {
            at: near.length > 0 ? mean(near) - box.height / 2 : 0,
            room: box.height + down,
          };
        }),
      );
      for (const [at, box] of column.entries()) {
        top.set(box.id, places[at] ?? 0);
      }
    }
  }
  const highest = Math.min(...top.values());
  const places = new Map<string, Place>();
  let x = 0;
  for (const column of columns) {
    for (const box of column) {
      places.set(box.id, {
        x,
        y: Math.round((top.get(box.id) ?? 0) - highest),
      });
    }
    x += Math.max(...column.map((box) => box.width)) + across;
  }
  return {
    places,
    width: x - across,
    height: Math.max(
      ...boxes.map((box) => (places.get(box.id)?.y ?? 0) + box.height),
    ),
  };
}

/** Every box on one sheet, `width` wide where no group needs more. */
export function placed(
  boxes: readonly Box[],
  lines: readonly Line[],
  width: number,
  gaps: Gaps,
): Placed {
  const groups = groupsOf(boxes, lines);
  const joinedGroups = groups
    .filter((group) => group.length > 1)
    .sort((a, b) => b.length - a.length);
  const alone = groups.filter((group) => group.length === 1);
  const sheets = [joinedGroups, alone].map((held) =>
    held.map((group) => groupPlaced(group, lines, gaps)),
  );
  const widest = Math.max(width, ...sheets.flat().map((sheet) => sheet.width));
  const places = new Map<string, Place>();
  let used = 0;
  let y = 0;
  for (const held of sheets) {
    let x = 0;
    let shelf = 0;
    for (const sheet of held) {
      if (x > 0 && x + sheet.width > widest) {
        x = 0;
        y += shelf + gaps.down;
        shelf = 0;
      }
      for (const [id, place] of sheet.places) {
        places.set(id, { x: x + place.x, y: y + place.y });
      }
      used = Math.max(used, x + sheet.width);
      x += sheet.width + gaps.down;
      shelf = Math.max(shelf, sheet.height);
    }
    if (held.length > 0) y += shelf + gaps.down;
  }
  return { places, width: used, height: Math.max(0, y - gaps.down) };
}
