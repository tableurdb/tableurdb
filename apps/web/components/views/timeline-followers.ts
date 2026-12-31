import {
  type CellValue,
  type FilterGroup,
  filterInputSchema,
  MAX_LISTED_VALUES,
} from "@tableurdb/core";
import type { RowItem } from "../../lib/types";
import { barDragValues } from "./timeline-drag";
import { daysEarly, predecessorsOf } from "./timeline-links";
import type { DayField } from "./view-days";

/** As many rows as are moved after another: past it, a plan is no gesture. */
export const FOLLOWERS_AT_MOST = 200;

/** A row moved after those it comes after, and what it held until then. */
export type Follower = {
  row: RowItem;
  values: Record<string, string>;
  seen: Record<string, CellValue>;
};

/** The dates of a row a move writes, by who asks and the row's state. */
export type Movable = { start: DayField; end: DayField | undefined };

/**
 * What finds the rows that come straight after any of these: a filter lists so
 * many values and no more. Null where one of their keys is too long to be
 * listed, as a client's table may have.
 */
export function filtersAfter(
  dependency: string,
  ids: readonly string[],
): FilterGroup[] | null {
  const filters: FilterGroup[] = [];
  for (let from = 0; from < ids.length; from += MAX_LISTED_VALUES) {
    const filter = filterInputSchema.safeParse({
      conjunction: "and",
      conditions: [
        {
          column: dependency,
          op: "has_any_of",
          value: ids.slice(from, from + MAX_LISTED_VALUES),
        },
      ],
    });
    if (!filter.success) return null;
    filters.push(filter.data);
  }
  return filters;
}

/** What a row holds in a date field. */
const heldIn = (row: RowItem, name: string): string | null => {
  const value = row[name as keyof RowItem];
  return typeof value === "string" ? value : null;
};

/** The dates of a row moved by whole days, each keeping its hour. */
function movedBy(
  row: RowItem,
  days: number,
  { start, end }: Movable,
): Record<string, string> | null {
  const dated = (field: DayField) => ({
    ...field,
    value: heldIn(row, field.name),
  });
  return barDragValues({
    grip: "move",
    days,
    start: dated(start),
    end: end && dated(end),
  });
}

/**
 * The rows that start too soon once another has moved, each moved by the
 * fewest days that put it after all it comes after, then those that come
 * after them. A row that may not move stays, and those behind it with it. An
 * end that is worked out, and so not written, is taken to follow its start.
 *
 * Null where rows come after one another in a circle, which no date settles,
 * and where they are too many.
 */
export async function followersOf(input: {
  moved: RowItem;
  dependency: string;
  start: DayField;
  end: DayField | undefined;
  movable: (row: RowItem) => Movable | undefined;
  /** The rows that come straight after any of these; null where too many. */
  read: (ids: readonly string[]) => Promise<readonly RowItem[] | null>;
}): Promise<Follower[] | null> {
  const { moved, dependency, start, end, movable, read } = input;
  /** Each row as it is once moved, and all it now comes after. */
  const now = new Map([[moved.id, moved]]);
  const above = new Map([[moved.id, new Set<string>()]]);
  const followers = new Map<string, Follower>();
  let changed: ReadonlySet<string> = new Set([moved.id]);
  while (changed.size > 0) {
    const next = new Set<string>();
    const after = await read([...changed]);
    if (!after) return null;
    for (const found of after) {
      const fields = movable(found);
      if (!fields) continue;
      for (const { id } of predecessorsOf(found, dependency)) {
        const earlier = now.get(id);
        if (!earlier || id === found.id) continue;
        let row = now.get(found.id) ?? found;
        const behind = above.get(id) ?? new Set();
        // Twice where an hour is lost between the two days (`daysEarly`).
        for (let turn = 0; turn < 2; turn += 1) {
          const days = daysEarly(row, earlier, start, end);
          const values = days > 0 ? movedBy(row, days, fields) : null;
          if (!values) break;
          if (behind.has(found.id) || found.id === moved.id) return null;
          row = { ...row, ...values, ...movedBy(row, days, { start, end }) };
          now.set(found.id, row);
          above.set(
            found.id,
            new Set([...(above.get(found.id) ?? []), ...behind, id]),
          );
          followers.set(found.id, {
            row: found,
            values: { ...followers.get(found.id)?.values, ...values },
            seen: Object.fromEntries(
              Object.keys(values).map((name) => [name, heldIn(found, name)]),
            ),
          });
          next.add(found.id);
        }
      }
    }
    if (followers.size > FOLLOWERS_AT_MOST) return null;
    changed = next;
  }
  return [...followers.values()];
}
