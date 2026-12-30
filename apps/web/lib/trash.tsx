import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { toast } from "sonner";
import { trpc, useTRPC } from "./trpc";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../lib/errors";
import { sayAndReport } from "./act";

type TrashKind = "base" | "table" | "column" | "view" | "dashboard";

/**
 * Days an item waits in the trash before the API purges it: the
 * instance's choice, a month until it is known.
 */
export function useTrashDays(): number {
  const api = useTRPC();
  return useQuery(api.auth.instance.queryOptions()).data?.trashDays ?? 30;
}

/** Restoring from the trash, and the "undo" toast shown after a delete. */
export function useTrashActions() {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const days = useTrashDays();

  const refresh = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: api.catalog.list.queryKey(),
        }),
        // A workspace's page lists the bases it holds, or counts them.
        queryClient.invalidateQueries({
          queryKey: api.catalog.workspace.pathKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: api.catalog.trash.queryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: api.catalog.trashedBases.queryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: api.catalog.views.queryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: api.dashboards.list.queryKey(),
        }),
      ]),
    [api, queryClient],
  );

  const restore = useCallback(
    async (kind: TrashKind, id: string) => {
      try {
        const restored = await trpc.catalog.restore.mutate({ kind, id });
        await refresh();
        toast.success(t`Restored from the trash`);
        return restored;
      } catch (cause) {
        sayAndReport(cause, errorText);
        return null;
      }
    },
    [refresh, t, errorText],
  );

  /**
   * Confirms a delete and offers to take it back at once. `undone` puts
   * back what the return from the trash alone does not.
   */
  const trashed = useCallback(
    (
      message: string,
      kind: TrashKind,
      id: string,
      undone?: () => Promise<unknown>,
    ) => {
      void refresh();
      toast.success(message, {
        description: t`It stays in the trash for ${{ days }} days.`,
        action: {
          label: t`Undo`,
          onClick: () =>
            void restore(kind, id).then((back) => (back ? undone?.() : null)),
        },
      });
    },
    [refresh, restore, t, days],
  );

  return { refresh, restore, trashed };
}
