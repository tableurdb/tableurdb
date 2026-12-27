import {
  aggregatesByGroup,
  type AggregateFn,
  type AggregateItem,
  MAX_SUMMARY_FIGURES,
} from "@tableurdb/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTRPC, WHILE_SHOWN } from "../../lib/trpc";
import type { CatalogColumn, ViewConfig } from "../../lib/types";
import type { RowsQuery } from "../grid/use-rows";

/** What a view tells of its rows: a figure under each field named. */
export type Figures = {
  /** The figure each field shows, by its name. */
  asked: ReadonlyMap<string, AggregateFn>;
  /** Over every row of the view, by field; none before they are read. */
  values: ReadonlyMap<string, unknown> | undefined;
  /** The same of each stack of a kanban, by its value ("" for none). */
  ofStacks: ReadonlyMap<string, ReadonlyMap<string, unknown>> | undefined;
  failed: boolean;
};

/**
 * The figures to ask of the server: those of the fields shown. A setting may
 * still name one hidden or deleted since, which shows none. The stacks of a
 * kanban take what can be told group by group, and as many as one read gives.
 */
export function figuresAsked(
  config: ViewConfig,
  columns: readonly CatalogColumn[],
  stack: string | undefined,
): AggregateItem[] {
  const fields = new Map(columns.map((column) => [column.name, column]));
  const items = Object.entries(config.aggregations ?? {}).flatMap(
    ([column, fn]) => {
      const field = fields.get(column);
      if (!field) return [];
      if (!stack) return [{ column, fn }];
      return column !== stack && aggregatesByGroup(field).includes(fn)
        ? [{ column, fn }]
        : [];
    },
  );
  return stack ? items.slice(0, MAX_SUMMARY_FIGURES) : items;
}

/**
 * The summaries a grid shows under its fields, and a kanban at the head of
 * each stack, over every row of the view rather than the rows read: asked of
 * the server, and asked again when the rows change. They are of the rows on
 * the screen: `query` is what these were read with, a filter not stored yet
 * and a person's own on a view they may not change included.
 */
export function useAggregates(input: {
  tableId: string;
  query: RowsQuery;
  config: ViewConfig;
  /** The fields the view shows. */
  columns: readonly CatalogColumn[];
  /** The field whose values make a kanban's stacks. */
  stack: string | undefined;
  /** Only a grid and a kanban show summaries. */
  enabled: boolean;
  /** Changes whenever a loaded row does (`RowsState.version`). */
  version: number;
}): Figures {
  const { tableId, query, stack } = input;
  const api = useTRPC();
  const items = figuresAsked(input.config, input.columns, stack);
  const read = useQuery({
    ...api.rows.aggregate.queryOptions(
      {
        tableId,
        viewId: query.viewId,
        search: query.search,
        filter: query.filter,
        ignoreViewFilter: query.ignoreViewFilter,
        linkedFrom: query.linkedFrom,
        ...(stack ? { by: stack } : {}),
        items,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      WHILE_SHOWN,
    ),
    enabled: input.enabled && items.length > 0 && query.viewId !== undefined,
  });
  const refetch = read.refetch;
  useEffect(() => {
    if (items.length > 0) void refetch();
  }, [input.version, items.length, refetch]);
  const byField = (values: readonly unknown[]) =>
    new Map(items.map(({ column }, index) => [column, values[index] ?? null]));
  return {
    asked: new Map(items.map(({ column, fn }) => [column, fn])),
    values: read.data && !stack ? byField(read.data.values) : undefined,
    ofStacks:
      read.data && stack
        ? new Map(
            read.data.groups.map(({ key, values }) => [
              typeof key === "string" ? key : "",
              byField(values),
            ]),
          )
        : undefined,
    failed: read.isError,
  };
}
