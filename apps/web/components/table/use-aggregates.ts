import {
  aggregatesByGroup,
  type AggregateFn,
  type AggregateItem,
} from "@tableurdb/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTRPC, WHILE_SHOWN } from "../../lib/trpc";
import type { CatalogColumn, ViewConfig } from "../../lib/types";
import { groupPath } from "../grid/group-layout";
import type { RowsQuery } from "../grid/use-rows";

/** The figures of rows taken together, by the field each is of. */
type FiguresOf = ReadonlyMap<string, unknown>;

/** What a view tells of its rows: a figure under each field named. */
export type Figures = {
  /** The figure each field shows, by its name. */
  asked: ReadonlyMap<string, AggregateFn>;
  /** Over every row of the view; none before they are read. */
  values: FiguresOf | undefined;
  failed: boolean;
  /**
   * The same of each group of rows, by its path (`groupPath`): a stack of a
   * kanban, a group of a grid at any level.
   */
  groups: {
    asked: ReadonlyMap<string, AggregateFn>;
    values: ReadonlyMap<string, FiguresOf> | undefined;
    failed: boolean;
  };
};

/**
 * The figures to ask of the server: those of the fields shown. A setting may
 * still name one hidden or deleted since, which shows none. Groups take what
 * can be told group by group: a median cannot.
 */
export function figuresAsked(
  config: ViewConfig,
  columns: readonly CatalogColumn[],
  byGroup: boolean,
): AggregateItem[] {
  const fields = new Map(columns.map((column) => [column.name, column]));
  return Object.entries(config.aggregations ?? {}).flatMap(([column, fn]) => {
    const field = fields.get(column);
    if (!field || (byGroup && !aggregatesByGroup(field).includes(fn))) {
      return [];
    }
    return [{ column, fn }];
  });
}

/** The figure of each field asked, by its name. */
function byField(
  items: readonly AggregateItem[],
  values: readonly unknown[],
): FiguresOf {
  return new Map(
    items.map(({ column }, index) => [column, values[index] ?? null]),
  );
}

/**
 * The summaries a view shows of its rows: a grid under its fields and, when
 * it groups them, at the head of each group; a kanban at the head of each
 * stack. Over every row of the view rather than the rows read: asked of the
 * server, and asked again when the rows change. They are of the rows on the
 * screen: `query` is what these were read with, a filter not stored yet and a
 * person's own on a view they may not change included.
 */
export function useAggregates(input: {
  tableId: string;
  query: RowsQuery;
  config: ViewConfig;
  /** The fields that may show a figure. */
  columns: readonly CatalogColumn[];
  /** Whether the view tells of every row together. */
  ofEveryRow: boolean;
  /** The fields that make the groups it tells of, the outermost first. */
  groupBy: NonNullable<ViewConfig["groupBy"]>;
  /** Changes whenever a loaded row does (`RowsState.version`). */
  version: number;
}): Figures {
  const { config, columns, groupBy } = input;
  const items = figuresAsked(config, columns, false);
  const grouped = figuresAsked(config, columns, true);
  const every = useFigures(input, items, undefined, input.ofEveryRow);
  const each = useFigures(input, grouped, groupBy, groupBy.length > 0);
  return {
    asked: askedOf(items),
    values: every.data && byField(items, every.data.values),
    failed: every.isError,
    groups: {
      asked: askedOf(grouped),
      values:
        each.data &&
        new Map(
          each.data.groups.map(({ keys, values }) => [
            groupPath(keys),
            byField(grouped, values),
          ]),
        ),
      failed: each.isError,
    },
  };
}

function askedOf(
  items: readonly AggregateItem[],
): ReadonlyMap<string, AggregateFn> {
  return new Map(items.map(({ column, fn }) => [column, fn]));
}

/** One read of figures, made again whenever the rows change. */
function useFigures(
  {
    tableId,
    query,
    version,
  }: { tableId: string; query: RowsQuery; version: number },
  items: AggregateItem[],
  by: NonNullable<ViewConfig["groupBy"]> | undefined,
  wanted: boolean,
) {
  const api = useTRPC();
  const enabled = wanted && items.length > 0 && query.viewId !== undefined;
  const read = useQuery({
    ...api.rows.aggregate.queryOptions(
      {
        tableId,
        viewId: query.viewId,
        search: query.search,
        filter: query.filter,
        ignoreViewFilter: query.ignoreViewFilter,
        linkedFrom: query.linkedFrom,
        behind: query.behind,
        ...(by ? { by } : {}),
        items,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      WHILE_SHOWN,
    ),
    enabled,
  });
  const refetch = read.refetch;
  useEffect(() => {
    if (enabled) void refetch();
  }, [version, enabled, refetch]);
  return read;
}
