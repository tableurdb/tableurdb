import { ownValue } from "@tableurdb/core";
import { isLinkArray } from "../../lib/format";
import type { CatalogColumn, ViewConfig } from "../../lib/types";
import { type DatedRow, daysOf, type DayField, onlyEnds } from "./view-days";

/** A day, in milliseconds. */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * The fields a timeline may draw its rows' dependencies by (ROADMAP 10): a
 * link of the table to itself, to one row or several, read from the side
 * that names the rows a row comes after.
 */
export function dependencyColumns(
  columns: readonly CatalogColumn[],
  tableId: string,
): CatalogColumn[] {
  return columns.filter(
    (column) =>
      (column.fieldType === "relation_one_to_many" ||
        column.fieldType === "relation_many_to_many") &&
      column.relation?.targetTableId === tableId &&
      column.relation.direction !== "inverse",
  );
}

/**
 * The link a timeline draws dependencies by: only the one its view chose,
 * never one by default, since a link to the same table may say anything
 * else of two rows.
 */
export function dependencyColumn(
  config: Pick<ViewConfig, "dependencyColumn">,
  candidates: readonly CatalogColumn[],
): string | undefined {
  return candidates.find((column) => column.name === config.dependencyColumn)
    ?.name;
}

/**
 * The rows a row comes after: as the page names them, by the field it chose
 * (`named`), and as its link does one that was not read, of another period.
 */
export function predecessorsOf(
  row: DatedRow,
  column: string | undefined,
  named?: (id: string) => string | undefined,
): Array<{ id: string; label: string }> {
  if (!column) return [];
  const value = ownValue(row, column);
  if (!isLinkArray(value)) return [];
  return value.map(({ id, label }) => ({ id, label: named?.(id) ?? label }));
}

/** Where a row's bar lies: its first day, and the day after its last. */
export type BarSpan = { from: number; until: number };

/** Where a day stands on the timeline's axis, which counts days alone. */
const placeOf = (day: string) => Date.parse(`${day}T00:00:00Z`);

/**
 * A row's bar, as the timeline draws it: whole days, a date and time on the
 * day its cell shows. None without a date.
 */
export function barSpan(
  row: DatedRow,
  start: DayField,
  end: DayField | undefined,
): BarSpan | null {
  const days = daysOf(row, start, end);
  if (!days) return null;
  const [from, last] = [placeOf(days.from), placeOf(days.to)];
  return Number.isNaN(from) ? null : { from, until: last + DAY };
}

/** An instant a row holds, in milliseconds; none where it holds no date. */
function instantOf(row: DatedRow, field: DayField | undefined): number | null {
  const value = field && ownValue(row, field.name);
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) ? null : at;
}

/**
 * How long before a row it comes after has ended a row starts, in
 * milliseconds: to the minute where both dates keep one, by whole days
 * otherwise, as the bars are drawn. Nothing or less where it is after it.
 */
function overlap(
  row: DatedRow,
  after: DatedRow,
  start: DayField,
  end: DayField | undefined,
): number {
  const own = barSpan(row, start, end);
  const earlier = barSpan(after, start, end);
  if (!own || !earlier) return 0;
  // Of one that only ends, it is sure when it is over first.
  if (onlyEnds(row, start, end)) return earlier.until - own.until;
  const starts = instantOf(row, start);
  const started = instantOf(after, start);
  if (!start.withTime || end?.withTime === false || starts === null) {
    return earlier.until - own.from;
  }
  // One that ends before it starts, or has no end, is over once it started.
  return Math.max(started ?? starts, instantOf(after, end) ?? starts) - starts;
}

/** Whether a row starts before a row it comes after has ended. */
export function startsEarly(
  row: DatedRow,
  after: DatedRow,
  start: DayField,
  end: DayField | undefined,
): boolean {
  return overlap(row, after, start, end) > 0;
}

/** Whether a row ends later than it did, to the minute where it keeps one. */
export function endsLater(
  row: DatedRow,
  was: DatedRow,
  start: DayField,
  end: DayField | undefined,
): boolean {
  return overlap(was, row, start, end) > overlap(was, was, start, end);
}

/**
 * The days a row is moved by to start once a row it comes after has ended. An
 * hour over whole days is not counted for one more: the clocks may go back on
 * the way. Moved so far, what is left is asked again.
 */
export function daysEarly(
  row: DatedRow,
  after: DatedRow,
  start: DayField,
  end: DayField | undefined,
): number {
  const early = overlap(row, after, start, end);
  return early > 0 ? Math.max(1, Math.ceil((early - HOUR) / DAY)) : 0;
}

/** A line of the timeline as the arrows read it. */
export type ArrowLine = {
  rowId: string;
  /** The line's middle, in the axis's pixels. */
  middle: number;
  span: BarSpan | null;
  /** The rows it comes after. */
  after: readonly string[];
  /** Those of them it starts before the end of. */
  early: ReadonlySet<string>;
};

/**
 * The lines on screen as their arrows are drawn from: what each row comes
 * after, and which of those it starts before the end of. `rowOf` gives an
 * earlier row wherever it is; one it does not know draws no warning.
 */
export function arrowLines(input: {
  lines: ReadonlyArray<{ row: DatedRow; middle: number }>;
  dependency: string | undefined;
  start: DayField;
  end: DayField | undefined;
  rowOf: (id: string) => DatedRow | undefined;
}): ArrowLine[] {
  const { dependency, start, end } = input;
  return input.lines.map(({ row, middle }) => {
    const rowId = String(row.id);
    const after = predecessorsOf(row, dependency).map((item) => item.id);
    const early = after.filter((id) => {
      const earlier = id === rowId ? undefined : input.rowOf(id);
      return earlier && startsEarly(row, earlier, start, end);
    });
    return {
      rowId,
      middle,
      span: barSpan(row, start, end),
      after,
      early: new Set(early),
    };
  });
}

/** An arrow from the end of a row's bar to the start of a row after it. */
export type Arrow = {
  key: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  /** The later row starts before the earlier one ends. */
  early: boolean;
};

/**
 * The arrows between the lines on screen: from each bar a row comes after
 * to that row's bar, each end held to the period shown. A row whose
 * earlier row is not on screen, or has no bar, draws no arrow for it.
 */
export function arrowsBetween(input: {
  lines: readonly ArrowLine[];
  min: number;
  max: number;
  perDay: number;
}): Arrow[] {
  const x = (time: number) =>
    ((Math.min(Math.max(time, input.min), input.max) - input.min) / DAY) *
    input.perDay;
  const byRow = new Map(input.lines.map((line) => [line.rowId, line]));
  return input.lines.flatMap((line) => {
    const span = line.span;
    if (!span) return [];
    return line.after.flatMap((id) => {
      const earlier = byRow.get(id);
      if (!earlier?.span || earlier.rowId === line.rowId) return [];
      return [
        {
          key: `${id}>${line.rowId}`,
          from: { x: x(earlier.span.until), y: earlier.middle },
          to: { x: x(span.from), y: line.middle },
          early: line.early.has(id),
        },
      ];
    });
  });
}

/**
 * An arrow's path: out of the earlier bar's end, down or up to the later
 * row's line, and into its bar's start, with square corners. `line` is the
 * height of a line.
 */
export function arrowPath(arrow: Arrow, line: number, gap = 6): string {
  const out = arrow.from.x + gap;
  const into = arrow.to.x - gap;
  if (into >= out) {
    return `M ${arrow.from.x} ${arrow.from.y} H ${out} V ${arrow.to.y} H ${arrow.to.x}`;
  }
  // The later bar starts before the earlier ends: around, along the edge of
  // its line. Halfway, the line of another row may stand, and its name.
  const between =
    arrow.to.y - (Math.sign(arrow.to.y - arrow.from.y) * line) / 2;
  return `M ${arrow.from.x} ${arrow.from.y} H ${out} V ${between} H ${into} V ${arrow.to.y} H ${arrow.to.x}`;
}

/** An arrow's head: a small triangle pointing into the later bar's start. */
export function arrowHead(arrow: Arrow, size = 5): string {
  const { x, y } = arrow.to;
  return `M ${x} ${y} L ${x - size} ${y - size * 0.7} L ${x - size} ${y + size * 0.7} Z`;
}
