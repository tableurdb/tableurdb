import type { RowPlace } from "../../lib/row-place";
import type { RowItem } from "../../lib/types";
import type { CarriedCard } from "./carried-cards";
import { linkAbove, listLines, rowAbove } from "./list-lines";

/** The row another is under. */
export type Holder = {
  id: string;
  /** What the link to it calls it, for one the view has not read. */
  label?: string;
};

/**
 * Where a row of a list goes: under another or under none, and beside which
 * of the rows there. Without a neighbour the view's own order places it.
 */
export type ListPlace = {
  under: Holder | undefined;
  beside: RowPlace | undefined;
};

/** What moves a row by one place, without carrying it. */
export type ListWay = "up" | "down" | "in" | "out";

/** Where on a line a row is held over it: before it, after it, or under it. */
export type LineSide = "before" | "under" | "after";

/** The rows of a list by what they are under. */
export type ListTree = {
  /**
   * The rows drawn straight under one, or those under none, in the view's
   * order. Those of a row that is not read are drawn under none.
   */
  under: (rowId: string | undefined) => readonly RowItem[];
  /** The row one is drawn under. */
  above: (rowId: string) => RowItem | undefined;
  /** The one it is under without being drawn there: it is not read. */
  unread: (rowId: string) => Holder | undefined;
  /**
   * The row its link names: the one it is drawn under, but for one that is
   * not read, and for the rows of a loop, which are drawn under none.
   */
  named: (rowId: string) => string | undefined;
  /** Whether a row is `of`, or lies anywhere under it by those links. */
  within: (rowId: string, of: string) => boolean;
};

const NO_FOLDS: ReadonlySet<string> = new Set();

/** The tree a list draws of its rows, whatever is folded. */
export function listTree(
  rows: readonly RowItem[],
  parent: string | undefined,
): ListTree {
  const read = new Map(rows.map((row) => [row.id, row]));
  const named = (rowId: string) => {
    const row = read.get(rowId);
    return row && linkAbove(row, parent);
  };
  const above = new Map<string, RowItem>();
  const under = new Map<string | undefined, RowItem[]>();
  /** The rows down to the line at hand, one a level. */
  const path: RowItem[] = [];
  for (const { row, level } of listLines(rows, parent, NO_FOLDS)) {
    path.length = level - 1;
    const holder = path.at(-1);
    if (holder) above.set(row.id, holder);
    const beside = under.get(holder?.id);
    if (beside) beside.push(row);
    else under.set(holder?.id, [row]);
    path.push(row);
  }
  return {
    under: (rowId) =>
      under.get(rowId !== undefined && read.has(rowId) ? rowId : undefined) ??
      [],
    above: (rowId) => above.get(rowId),
    unread: (rowId) => {
      const row = read.get(rowId);
      const holder = row && rowAbove(row, parent);
      return holder && !read.has(holder.id) ? holder : undefined;
    },
    named,
    within: (rowId, of) => {
      const seen = new Set<string>();
      let at: string | undefined = rowId;
      while (at !== undefined && at !== of && !seen.has(at)) {
        seen.add(at);
        at = named(at);
      }
      return at === of;
    },
  };
}

/** As far up as rows the view has not read are asked for, one by one. */
const LEVELS_ASKED = 100;

/**
 * Whether a row lies anywhere under another by the links they hold, through
 * rows the view may not have read: one it filters out, or past its ceiling.
 * `above` says the row that one names.
 */
export async function liesUnder(
  rowId: string,
  of: string,
  above: (rowId: string) => string | undefined | Promise<string | undefined>,
): Promise<boolean> {
  const seen = new Set<string>();
  let at: string | undefined = rowId;
  while (at !== undefined && !seen.has(at) && seen.size < LEVELS_ASKED) {
    if (at === of) return true;
    seen.add(at);
    at = await above(at);
  }
  return false;
}

/** Last under a row, or under none, as if `moved` were not there yet. */
export function lastUnder(
  tree: ListTree,
  under: RowItem | undefined,
  moved: string,
): ListPlace {
  const last = tree.under(under?.id).findLast(({ id }) => id !== moved);
  return {
    under: under && { id: under.id },
    beside: last && { after: last.id },
  };
}

/**
 * Last of the list and under none, but for one that is under a row the view
 * has not read: it stays there. Null where the row already is.
 */
export function placeAtEnd(tree: ListTree, moved: string): ListPlace | null {
  const { beside } = lastUnder(tree, undefined, moved);
  const place = { under: tree.unread(moved), beside };
  return isThere(tree, moved, place) ? null : place;
}

/**
 * What a row beside another is under: what that one is, though it is drawn
 * under none because the view has not read it. Beside one that is under none,
 * a row keeps what it is under unseen: nothing told of leaving it.
 */
const besideOne = (tree: ListTree, moved: string, one: string) => {
  const above = tree.above(one);
  return above ? { id: above.id } : (tree.unread(one) ?? tree.unread(moved));
};

/** Whether a row already is where it would go. */
function isThere(
  tree: ListTree,
  moved: string,
  { under, beside }: ListPlace,
): boolean {
  if (tree.named(moved) !== under?.id) return false;
  if (!beside) return true;
  const rows = tree.under(under?.id);
  const at = rows.findIndex(({ id }) => id === moved);
  return "before" in beside
    ? rows[at + 1]?.id === beside.before
    : rows[at - 1]?.id === beside.after;
}

/**
 * Where a row dropped on a line goes. Past the end of a line whose rows show
 * under it, first among them: that is what is drawn there. Null where it
 * already is, and under itself or a row it holds, which would leave them all
 * without a top. `placed` says whether rows keep an order by hand here.
 */
export function placeOnLine(
  tree: ListTree,
  moved: string,
  target: { row: RowItem; open: boolean },
  side: LineSide,
  placed: boolean,
): ListPlace | null {
  const { row, open } = target;
  if (row.id === moved) return null;
  let place: ListPlace;
  if (side === "under") place = lastUnder(tree, row, moved);
  else if (side === "after" && open) {
    const first = tree.under(row.id).find(({ id }) => id !== moved);
    place = { under: { id: row.id }, beside: first && { before: first.id } };
  } else {
    place = {
      under: besideOne(tree, moved, row.id),
      beside: side === "before" ? { before: row.id } : { after: row.id },
    };
  }
  if (place.under && tree.within(place.under.id, moved)) return null;
  if (!placed) place = { ...place, beside: undefined };
  return isThere(tree, moved, place) ? null : place;
}

/**
 * Which part of a line a pointer is on: its quarters above and below are the
 * places beside it, and its middle is under it. Where a list only nests, or
 * only orders, the whole line does that.
 */
export function lineSide(
  down: number,
  height: number,
  { nests, places }: { nests: boolean; places: boolean },
): LineSide {
  if (!places) return "under";
  const edge = nests ? height / 4 : height / 2;
  if (down < edge) return "before";
  return down >= height - edge ? "after" : "under";
}

/**
 * The places one step from where a row is: above the row before it, below the
 * one after it, under the one before it, or out of the one it is under, just
 * after that one. Up and down, it stays under the same one. `placed` says
 * whether rows keep an order by hand here: where they do not, none is above or
 * below another.
 */
export function waysOf(
  tree: ListTree,
  rowId: string,
  placed: boolean,
): Partial<Record<ListWay, ListPlace>> {
  const above = tree.above(rowId);
  const under = above ? { id: above.id } : tree.unread(rowId);
  const rows = tree.under(above?.id);
  const at = rows.findIndex(({ id }) => id === rowId);
  if (at < 0) return {};
  const [before, after] = [rows[at - 1], rows[at + 1]];
  return {
    ...(placed && before
      ? { up: { under, beside: { before: before.id } } }
      : {}),
    ...(placed && after
      ? { down: { under, beside: { after: after.id } } }
      : {}),
    ...(before && !tree.within(before.id, rowId)
      ? { in: lastUnder(tree, before, rowId) }
      : {}),
    ...(above
      ? {
          out: {
            under: besideOne(tree, rowId, above.id),
            beside: { after: above.id },
          },
        }
      : {}),
  };
}

/** Which of the rows there it would be, counted from one, and out of how many. */
export function rankOf(
  tree: ListTree,
  moved: string,
  { under, beside }: ListPlace,
): { nth: number; count: number } {
  const others = tree.under(under?.id).filter(({ id }) => id !== moved);
  const count = others.length + 1;
  if (!beside) return { nth: count, count };
  const [next, past] =
    "before" in beside ? [beside.before, 0] : [beside.after, 1];
  const at = others.findIndex(({ id }) => id === next);
  return { nth: at < 0 ? count : at + past + 1, count };
}

/**
 * The step the keys of a line ask: the arrows with Alt and Shift, as a
 * document's outline has them. Alt alone with an arrow is the browser's.
 */
export function wayOfKeys(
  event: Pick<
    KeyboardEvent,
    "key" | "altKey" | "shiftKey" | "ctrlKey" | "metaKey"
  >,
): ListWay | undefined {
  if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) {
    return undefined;
  }
  switch (event.key) {
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "ArrowRight":
      return "in";
    case "ArrowLeft":
      return "out";
    default:
      return undefined;
  }
}

/**
 * The rows of a list while some are on their way: each under the row it was
 * sent to (`to`, empty for none) and beside its neighbour there. Said once
 * more of a row that has arrived, it changes nothing.
 */
export function withMoved(
  rows: readonly RowItem[],
  parent: string | undefined,
  carried: readonly CarriedCard[],
): readonly RowItem[] {
  if (carried.length === 0) return rows;
  const next = [...rows];
  for (const { rowId, to, place } of carried) {
    const from = next.findIndex(({ id }) => id === rowId);
    const row = next[from];
    if (!row) continue;
    const moved = parent
      ? { ...row, [parent]: to ? [{ id: to, label: "" }] : [] }
      : row;
    next.splice(from, 1);
    const beside =
      typeof place === "object"
        ? "before" in place
          ? place.before
          : place.after
        : undefined;
    const at = next.findIndex(({ id }) => id === beside);
    const past = typeof place === "object" && "after" in place ? 1 : 0;
    next.splice(at < 0 ? from : at + past, 0, moved);
  }
  return next;
}
