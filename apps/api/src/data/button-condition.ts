/**
 * A button that acts on some rows alone: its condition is a filter on the
 * fields of its own table, which the page reads to draw the button, and the
 * server before it runs anything. It is read whole, whatever is hidden from
 * whoever presses, who is told that the row does not meet it and no more.
 */
import {
  AppError,
  checkFilter,
  type EngineCatalog,
  filterAttributes,
  filterGap,
  type FilterGroup,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { clientFilter } from "../sources/control-plane-read-filter.js";
import { readPage } from "./rows.js";
import { assertStoredFilter } from "./stored-filter.js";

/** "Me" is whoever presses: any account stands for one while it is checked. */
const ANYONE = "00000000-0000-4000-8000-000000000000";

/**
 * Refuses a condition that does not read on the button's own table, waits for
 * a value, or holds none in one of its groups: one left out would let every
 * row through. An attribute is a rule's to name, not a button's.
 */
export function assertButtonReads(
  engine: EngineCatalog,
  when: FilterGroup | undefined,
): void {
  if (!when) return;
  if (filterGap(when) || filterAttributes(when).length > 0) {
    throw new AppError("invalid_filter");
  }
  // Fields kept in TableurDB filter a client's rows apart (ADR 0046).
  const own = clientFilter(engine, when, { check: "rule", me: ANYONE });
  if (own) checkFilter(engine, own, "rule", ANYONE);
}

/** Who presses, on which row, and the zone their days are in. */
export type Press = { rowId: string; me: string; timeZone: string };

/**
 * Whether a button acts on a row: its condition keeps it. Refused on every
 * row once the condition no longer reads as it was written (`button_unread`):
 * a field it names was deleted, an option was removed.
 */
export async function buttonActs(
  db: Database,
  engine: EngineCatalog,
  when: FilterGroup | undefined,
  { rowId, me, timeZone }: Press,
): Promise<boolean> {
  if (!when) return true;
  try {
    assertStoredFilter(engine, when, me, "rule");
  } catch (error) {
    if (error instanceof AppError && error.code === "invalid_filter") {
      throw new AppError("button_unread", { cause: error });
    }
    throw error;
  }
  const { rows } = await readPage(
    db,
    engine,
    { filter: when, rowIds: [rowId], fields: [], limit: 1, timeZone, me },
    { total: false },
  );
  return rows.length > 0;
}
