import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { sayAndReport } from "../../lib/act";
import { useErrorText } from "../../lib/errors";
import { trpc, useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { whileUnsent } from "../../lib/unsent-changes";

/**
 * Adds options to a list, from a cell or a paste, and gives the field with
 * those it then has: the page reads its fields again meanwhile. Null once a
 * refusal was said.
 */
export function useAddOptions(tableId: string) {
  const api = useTRPC();
  const queryClient = useQueryClient();
  const errorText = useErrorText();
  return useCallback(
    async (
      column: CatalogColumn,
      names: readonly string[],
    ): Promise<CatalogColumn | null> => {
      try {
        const { options } = await whileUnsent(() =>
          trpc.catalog.addOptions.mutate({
            tableId,
            name: column.name,
            options: [...names],
          }),
        );
        await queryClient.invalidateQueries({
          queryKey: api.catalog.list.queryKey(),
        });
        return { ...column, config: { ...column.config, options } };
      } catch (cause) {
        sayAndReport(cause, errorText);
        return null;
      }
    },
    [api, queryClient, errorText, tableId],
  );
}
