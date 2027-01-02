import { useQuery } from "@tanstack/react-query";
import { useErrorText } from "../../lib/errors";
import { reach } from "../../lib/reach";

/** Asks for the place of now, which the API answers who may follow the table. */
async function askPlace(tableId: string): Promise<{ refused: unknown }> {
  const response = await reach(`/api/v1/tables/${tableId}/changes`);
  return { refused: response.status === 403 ? await response.json() : null };
}

/**
 * Why the API does not tell its reader what changed in a table, where it
 * refuses: whoever reads some of its rows only. Only the server knows what
 * the rules leave them. A call that failed another way refuses nothing.
 */
export function useChangesRefusal(tableId: string | null): string | undefined {
  const errorText = useErrorText();
  const asked = useQuery({
    queryKey: ["api-changes-refusal", tableId],
    queryFn: () => askPlace(tableId ?? ""),
    enabled: tableId !== null,
    retry: false,
  });
  return asked.data?.refused ? errorText(asked.data.refused) : undefined;
}
