import { isTimeZone } from "@tableurdb/core";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "../../lib/trpc";
import type { CatalogTable } from "../../lib/types";
import type { FigureSearch } from "../dashboards/figure-address";
import { useWeekStart } from "../../lib/week";
import { useTableCircuit } from "../record/use-table-circuit";
import { useQuarterHour } from "../views/use-clock";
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
  const weekStart = useWeekStart();
  const now = useQuarterHour(address !== undefined);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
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
    at: {
      now,
      // One the browser cannot tell is read in UTC, as the server reads it.
      timeZone: isTimeZone(zone) ? zone : "UTC",
      weekStart,
    },
  });
}
