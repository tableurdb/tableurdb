/**
 * A filter stored with a view, a webhook or a link field, as a read
 * applies it. It narrows what leaves: read as anything but what it says,
 * it would keep fewer rows out. So it is refused (`invalid_filter`) unless
 * it reads as it was written: it no longer parses, names a field the table
 * no longer has (in the trash, deleted for good), holds a value its field
 * no longer takes (the field changed type, an option it keeps out was
 * removed or merged into another), or names a field that can no longer be read (a
 * lookup whose field went). Whoever may change it is told why: a view's
 * page, a webhook's settings.
 */
import {
  AppError,
  checkFilter,
  type EngineCatalog,
  type FilterCheck,
  type FilterGroup,
  filterNamesGone,
  type ReadSpec,
  ruleOfView,
  storedFilter,
  type ViewConfig,
  viewFilter,
} from "@tableurdb/core";
import { clientFilter } from "../sources/control-plane-read-filter.js";

/** What a read meets when a stored filter does not read as written. */
const UNREAD: ReadonlySet<string> = new Set([
  "unknown_column",
  "invalid_filter",
  "not_comparable",
  "control_plane_filter",
]);

/** Why a view's filter cannot be applied, as its page says it. */
export type FilterFault = "unreadable" | "gone" | "changed";

/** A view's stored filter refused, and why. */
export class StoredFilterRefused extends AppError {
  constructor(readonly fault: FilterFault) {
    super("invalid_filter");
  }
}

/**
 * Refuses a stored filter that does not read as it was written on
 * `engine`. A value a condition still waits for is skipped, as it was when
 * the filter was saved and shown; under the check `rule`, it is refused too.
 */
export function assertStoredFilter(
  engine: EngineCatalog,
  filter: FilterGroup | undefined,
  me?: string,
  check: FilterCheck = "values",
): void {
  if (!filter) return;
  try {
    // Fields kept in TableurDB filter a client's rows apart (ADR 0046).
    const own = clientFilter(engine, filter, { check, me });
    if (own) checkFilter(engine, own, check, me);
  } catch (error) {
    if (error instanceof AppError && UNREAD.has(error.code)) {
      throw new AppError("invalid_filter", { cause: error });
    }
    throw error;
  }
}

/**
 * Why the filter a view's settings apply cannot be: it no longer reads,
 * names a field outside `known` (in the trash, deleted), or holds what its
 * fields no longer take. Nothing when it applies, or when its filters are
 * set aside.
 */
export function viewFilterFault(
  engine: EngineCatalog,
  config: ViewConfig,
  known: ReadonlySet<string>,
  me?: string,
): FilterFault | undefined {
  if (config.filtersDisabled) return undefined;
  if (config.unreadable?.filter !== undefined) return "unreadable";
  if (filterNamesGone(config.filter, known)) return "gone";
  try {
    assertStoredFilter(engine, config.filter, me);
  } catch (error) {
    if (error instanceof AppError && error.code === "invalid_filter") {
      return "changed";
    }
    throw error;
  }
  return undefined;
}

/** The filter a view applies, refused unless it reads as written. */
export function appliedViewFilter(
  engine: EngineCatalog,
  config: ViewConfig,
  me?: string,
): FilterGroup | undefined {
  const filter = viewFilter(config);
  assertStoredFilter(engine, filter, me);
  return filter;
}

/**
 * What a stored filter brings to a read: a filter, or an owner's rule, and
 * who "me" is in it. A read that applies the one applies the other: a
 * filter checked for someone and read for no one takes "me" as a text.
 */
export type ViewScope = Pick<ReadSpec, "filter" | "within" | "me">;

/**
 * What a view brings to a read of its rows, for `me`: whoever reads its
 * page, the creator of its public link, the owner of its feed. Its filter;
 * or, for a reader limited to it (ADR 0215), the same filter as the rule
 * it is to them, read on the values as they are: on a field the view
 * hides, it would otherwise keep every row from the very person it is for.
 * `config` is what is stored, never what a request sent.
 */
export function viewScope(
  engine: EngineCatalog,
  view: { id: string; config: ViewConfig },
  me: string,
): ViewScope {
  if (!limitedToView(engine, view.id)) {
    const filter = appliedViewFilter(engine, view.config, me);
    return filter ? { filter, me } : { me };
  }
  const within = ruleOfView(viewFilter(view.config));
  return within ? { within, me } : { me };
}

/** Whether the view is one its reader is limited to. */
export function limitedToView(engine: EngineCatalog, viewId: string): boolean {
  return engine.access?.limitedTo?.(engine.table.id)?.includes(viewId) === true;
}

/**
 * The filter a view's settings store, its filters set aside or not (a
 * dashboard's widget reads it so), refused unless it reads as written.
 */
export function appliedStoredFilter(
  engine: EngineCatalog,
  config: ViewConfig,
  me?: string,
): FilterGroup | undefined {
  const filter = storedFilter(config);
  assertStoredFilter(engine, filter, me);
  return filter;
}
