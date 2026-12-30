import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "../../lib/trpc";
import type { CatalogTable } from "../../lib/types";
import type { FigureSearch } from "../dashboards/figure-address";
import { useTableCircuit } from "../record/use-table-circuit";
import { type FigureScope, figureScope } from "./figure-scope";

/**
 * The rows of a figure the address names: its dashboard is read as its reader
 * may read it, and one they may not read is told as one that is not there.
 */
export function useFigureScope(input: {
  address: FigureSearch;
  table: CatalogTable | undefined;
  tableId: string;
  states: ReadonlyArray<{ key: string }>;
}): FigureScope {
  const { table, tableId, states } = input;
  const address = input.address === "unreadable" ? undefined : input.address;
  const api = useTRPC();
  const circuit = useTableCircuit(tableId);
  const board = useQuery({
    ...api.dashboards.get.queryOptions({
      dashboardId: address?.dashboard ?? "",
    }),
    enabled: address !== undefined,
  });
  return figureScope({
    address: input.address,
    dashboard: board.data && {
      widgets: board.data.widgets,
      filters: board.data.dashboard.filters,
    },
    refused: board.isError && board.data === undefined,
    table,
    states:
      circuit.data || circuit.isError
        ? states.map(({ key }) => key)
        : undefined,
  });
}
