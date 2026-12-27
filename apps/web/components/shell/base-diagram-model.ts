/**
 * What the diagram of a base draws: its tables as boxes, its links as the
 * lines between them. All of it from the catalog its reader already holds,
 * which leaves out the tables and the fields they may not see.
 */
import type { Line, Place } from "../../lib/graph-layout";
import type { CatalogColumn, CatalogTable } from "../../lib/types";

export type DrawnColumn = Pick<
  CatalogColumn,
  "id" | "name" | "label" | "fieldType"
> & {
  relation: Pick<
    NonNullable<CatalogColumn["relation"]>,
    "kind" | "direction" | "targetTableId" | "inverseColumnId"
  > | null;
};
export type DrawnTable<C extends DrawnColumn = DrawnColumn> = Pick<
  CatalogTable,
  "id" | "name"
> & { columns: C[] };

/** One end of a link: a table, and the field that shows the link there. */
type End = { tableId: string; columnId?: string | undefined };
export type DrawnLink = {
  id: string;
  /** The table of the field that made the link: each row names one or more. */
  from: End;
  to: End;
  /** Whether a row names several, and not one alone. */
  many: boolean;
};

/**
 * Each link once, though a field on each side may show it. One whose own
 * field is not shown to the reader is drawn from the field they see.
 */
export function linksOf(tables: readonly DrawnTable[]): DrawnLink[] {
  const shown = new Set(tables.map((table) => table.id));
  const columns = new Set(
    tables.flatMap((table) => table.columns.map((column) => column.id)),
  );
  const known = (id: string | null) => (id && columns.has(id) ? id : undefined);
  return tables.flatMap((table) =>
    table.columns.flatMap(({ id, relation }): DrawnLink[] => {
      if (!relation || !shown.has(relation.targetTableId)) return [];
      const here = { tableId: table.id, columnId: id };
      const other = {
        tableId: relation.targetTableId,
        columnId: known(relation.inverseColumnId),
      };
      const many = relation.kind === "many_to_many";
      if (relation.direction === "forward") {
        return [{ id, from: here, to: other, many }];
      }
      return other.columnId ? [] : [{ id, from: other, to: here, many }];
    }),
  );
}

/** The table asked for with those it is linked to; every table without one. */
export function tablesAround<T extends DrawnTable>(
  tables: readonly T[],
  links: readonly DrawnLink[],
  tableId: string | undefined,
): readonly T[] {
  if (!tableId || !tables.some((table) => table.id === tableId)) return tables;
  const near = new Set([tableId]);
  for (const { from, to } of links) {
    if (from.tableId === tableId) near.add(to.tableId);
    if (to.tableId === tableId) near.add(from.tableId);
  }
  return tables.filter((table) => near.has(table.id));
}

/** The measures of a box, in the units it is drawn in. */
export const BOX = { width: 224, head: 40, field: 26, foot: 26 } as const;

export type DrawnBox<T extends DrawnTable> = {
  id: string;
  width: number;
  height: number;
  table: T;
  /** The fields it lists, each on its line. */
  fields: T["columns"];
  /** How many it has besides. */
  more: number;
};

/** A table's box: every field, or those that make its links alone. */
export function boxOf<T extends DrawnTable>(
  table: T,
  links: readonly DrawnLink[],
  every: boolean,
): DrawnBox<T> {
  const ends = new Set(
    links.flatMap(({ from, to }) => [from.columnId, to.columnId]),
  );
  const fields = every
    ? table.columns
    : table.columns.filter((column) => ends.has(column.id));
  const more = table.columns.length - fields.length;
  return {
    id: table.id,
    width: BOX.width,
    height:
      BOX.head + fields.length * BOX.field + (more > 0 ? BOX.foot : 0) + 2,
    table,
    fields,
    more,
  };
}

/** How the boxes are to follow each other: those named before those naming. */
export function linesOf(links: readonly DrawnLink[]): Line[] {
  return links.map(({ from, to, many }) =>
    many
      ? { from: from.tableId, to: to.tableId }
      : { from: to.tableId, to: from.tableId },
  );
}

type Tip = { x: number; y: number; way: 1 | -1 };

/** Three toes where a link holds several rows, one stroke where it is one. */
export function mark({ x, y, way }: Tip, several: boolean): string {
  return several
    ? `M${x} ${y - 5}L${x + way * 9} ${y}L${x} ${y + 5}`
    : `M${x + way * 7} ${y - 4}V${y + 4}`;
}

/**
 * The line of a link, from the line of one field to that of the other, or
 * to the name of a table that has no field for it. It leaves a box by the
 * side the other is on, and by the right between two of the same column.
 */
export function pathOf<T extends DrawnTable>(
  link: DrawnLink,
  boxes: ReadonlyMap<string, DrawnBox<T>>,
  places: ReadonlyMap<string, Place>,
): string | undefined {
  const ends = [link.from, link.to].map((end) => ({
    end,
    box: boxes.get(end.tableId),
    place: places.get(end.tableId),
  }));
  const [one, two] = ends;
  if (!one?.box || !one.place || !two?.box || !two.place) return undefined;
  const past = (a: Place, b: Place) => a.x + BOX.width <= b.x;
  const tip = (
    { end, box, place }: (typeof ends)[number],
    way: 1 | -1,
  ): Tip => {
    const line = box?.fields.findIndex((field) => field.id === end.columnId);
    const { x = 0, y = 0 } = place ?? {};
    return {
      x: way === 1 ? x + BOX.width : x,
      y:
        line === undefined || line < 0
          ? y + BOX.head / 2
          : y + BOX.head + (line + 0.5) * BOX.field,
      way,
    };
  };
  const a = tip(one, past(two.place, one.place) ? -1 : 1);
  const b = tip(two, past(one.place, two.place) ? -1 : 1);
  const reach = a.way === b.way ? 48 : Math.max(40, Math.abs(b.x - a.x) / 2);
  return [
    `M${a.x} ${a.y}C${a.x + a.way * reach} ${a.y} ${b.x + b.way * reach} ${b.y} ${b.x} ${b.y}`,
    mark(a, true),
    mark(b, link.many),
  ].join("");
}

/** The least and the most a diagram is drawn at, and each step between. */
const SCALES = [0.4, 0.5, 0.67, 0.8, 1, 1.25, 1.5] as const;

/** The least that is still read on a phone; the rest is a scroll away. */
const LEAST = 0.67;

/** The scale that shows the whole width, as far as it stays legible. */
export function scaleFor(room: number, width: number): number {
  return width > 0 ? Math.min(1, Math.max(LEAST, room / width)) : 1;
}

/** The next scale up or down from this one; none past the last. */
export function scaleBeside(scale: number, way: 1 | -1): number | undefined {
  return way === 1
    ? SCALES.find((step) => step > scale + 0.01)
    : SCALES.findLast((step) => step < scale - 0.01);
}
