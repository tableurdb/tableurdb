import type { WeekStart } from "@tableurdb/core";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "./trpc";

/**
 * The day a week starts on, for the whole instance (ADR 0275): Monday until
 * it is known, which is before a page draws.
 */
export function useWeekStart(): WeekStart {
  const api = useTRPC();
  const instance = useQuery({
    ...api.auth.instance.queryOptions(),
    staleTime: 5 * 60_000,
  });
  return instance.data?.weekStart ?? "monday";
}
