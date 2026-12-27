import type { GridItem } from "../grid/group-layout";

type GroupItem = Extract<GridItem, { type: "group" }>;

/** A line of a gallery: a group's header, cards side by side, or a word. */
export type GalleryLine =
  | { type: "group"; group: GroupItem }
  /** The places of its rows in the view; `adds`, the card that adds one. */
  | { type: "cards"; places: readonly number[]; adds: boolean }
  /** The view has more groups than a read counts. */
  | { type: "limit" };

/** A gallery's lines, each found without laying out the ones before it. */
export type GalleryLines = {
  count: number;
  at: (line: number) => GalleryLine | undefined;
  /** What a line's height is kept by: it moves when a group above folds. */
  keyOf: (line: number) => string | number;
  /** The line that holds a row, or the next one shown when it is folded. */
  lineOf: (row: number) => number;
  /** The first row at a line or after it. */
  rowFrom: (line: number) => number;
};

/**
 * `total` cards set `lanes` to a line, then the card that adds one: every
 * row has its place, however many there are.
 */
export function plainLines(
  total: number,
  lanes: number,
  adds: boolean,
): GalleryLines {
  const count = Math.ceil((total + (adds ? 1 : 0)) / lanes);
  return {
    count,
    at: (line) => {
      if (line < 0 || line >= count) return undefined;
      const first = line * lanes;
      const end = Math.min(total, first + lanes);
      return {
        type: "cards",
        places: Array.from(
          { length: Math.max(0, end - first) },
          (_, at) => first + at,
        ),
        adds: adds && line === count - 1,
      };
    },
    keyOf: (line) => line,
    lineOf: (row) => Math.max(0, Math.min(count - 1, Math.floor(row / lanes))),
    rowFrom: (line) => line * lanes,
  };
}

/**
 * The lines of a grouped gallery (`viewItems`): each header on a line of
 * its own, and the cards of a group on lines that hold no other's. The card
 * that adds a row is of no group: it has its line, at the end.
 */
export function groupedLines(
  items: readonly GridItem[],
  lanes: number,
): GalleryLines {
  const lines: GalleryLine[] = [];
  let cards: number[] | undefined;
  for (const item of items) {
    if (item.type === "row") {
      if (!cards || cards.length === lanes) {
        cards = [];
        lines.push({ type: "cards", places: cards, adds: false });
      }
      cards.push(item.index);
      continue;
    }
    cards = undefined;
    if (item.type === "group") lines.push({ type: "group", group: item });
    else if (item.type === "limit") lines.push({ type: "limit" });
    else lines.push({ type: "cards", places: [], adds: true });
  }
  return {
    count: lines.length,
    at: (line) => lines[line],
    keyOf: (line) => {
      const found = lines[line];
      if (found?.type === "group") return `group:${found.group.key}`;
      if (found?.type === "cards" && !found.adds) {
        return `cards:${String(found.places[0])}`;
      }
      return found?.type ?? line;
    },
    lineOf: (row) => {
      const at = lines.findIndex(
        (line) => line.type === "cards" && (line.places.at(-1) ?? -1) >= row,
      );
      return at < 0 ? Math.max(0, lines.length - 1) : at;
    },
    rowFrom: (line) => {
      for (let at = Math.max(0, line); at < lines.length; at += 1) {
        const found = lines[at];
        const first = found?.type === "cards" ? found.places[0] : undefined;
        if (first !== undefined) return first;
      }
      return 0;
    },
  };
}
