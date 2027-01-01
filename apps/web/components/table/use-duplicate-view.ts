import type { ViewConfigPatch } from "@tableurdb/core";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useAct } from "../../lib/act";
import { trpc, useTRPC } from "../../lib/trpc";

/** Copies a view, puts on the copy what was changed locally, and opens it. */
async function copyAsShown(
  viewId: string,
  local: ViewConfigPatch,
  open: (copyId: string) => void,
): Promise<void> {
  const copy = await trpc.catalog.duplicateView.mutate({ viewId });
  try {
    if (Object.keys(local).length > 0) {
      await trpc.catalog.updateView.mutate({ viewId: copy.id, patch: local });
    }
  } finally {
    // Made all the same when its settings are refused: it is shown.
    open(copy.id);
  }
}

/**
 * Copies a view as the page shows it, and opens the copy: what its reader
 * changed on a view that is not theirs to change goes with it, where the
 * copy went back to what is stored. The copy belongs to them alone when
 * they may not make shared views.
 */
export function useDuplicateView(input: {
  baseId: string;
  tableId: string;
  /** What the page shows of a view beyond what is stored. */
  localOf: (viewId: string) => ViewConfigPatch;
}) {
  const { baseId, tableId, localOf } = input;
  const api = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { run } = useAct(() =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.views.queryKey({ tableId }),
    }),
  );
  return (viewId: string) =>
    void run(() =>
      copyAsShown(viewId, localOf(viewId), (copyId) => {
        void navigate({
          to: "/b/$baseId/t/$tableId/{-$viewId}",
          params: { baseId, tableId, viewId: copyId },
        });
      }),
    );
}
