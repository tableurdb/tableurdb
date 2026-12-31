import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTableChanges } from "../../lib/realtime";
import { useTRPC } from "../../lib/trpc";
import type { RowItem } from "../../lib/types";
import { useTable } from "../table/table-context";

/** As many rows as one read by their identifiers takes. */
const ROWS_AT_MOST = 500;

/**
 * The rows that others come after, by their identifiers: those the view has
 * read, and the others read by themselves. One of another period, or further
 * down than was scrolled, still says that a row starts too soon after it.
 */
export function useEarlierRows(
  read: readonly RowItem[],
  ids: readonly string[],
): (id: string) => RowItem | undefined {
  const api = useTRPC();
  const { table } = useTable();
  const wanted = new Set(ids);
  const held = new Map(
    read.flatMap((row) => (wanted.has(row.id) ? [[row.id, row]] : [])),
  );
  const missing = [...wanted]
    .filter((id) => !held.has(id))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, ROWS_AT_MOST);
  const reads = missing.length > 0;
  const { data, refetch } = useQuery({
    ...api.rows.get.queryOptions({
      tableId: table.id,
      rowIds: missing,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
    enabled: reads,
    placeholderData: keepPreviousData,
  });
  useTableChanges(reads ? table.id : undefined, () => void refetch());
  const others = new Map(data?.rows.map((row) => [row.id, row]));
  return (id) => held.get(id) ?? others.get(id);
}
