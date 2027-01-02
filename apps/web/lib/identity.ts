import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { forgetDoings } from "../components/shell/forget-page";
import { leaveGuards } from "../components/shell/leave-guard-model";
import { pagePerson } from "./page-person";
import { sessionRead } from "./session";
import { useTRPC } from "./trpc";

/**
 * Gives the session other eyes: an administrator starts acting as someone, or
 * stops. Everything read until then is forgotten: the bases of one person were
 * listed to the other. Who asks goes first, so that no call says it comes from
 * the page of the one before, and nothing is drawn until the home page opens
 * and reads it all again: what the page holds unsaved is asked about before,
 * while it is there to ask, and nothing changes unless it may go.
 */
export function useChangeIdentity(): (
  change: () => Promise<unknown>,
) => Promise<void> {
  const api = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return async (change) => {
    if (!(await leaveGuards.letGo())) return;
    await pagePerson.change(async () => {
      await change();
      const { queryKey } = sessionRead(api);
      queryClient.getQueryCache().find({ queryKey })?.reset();
    });
    forgetDoings();
    await navigate({ to: "/", ignoreBlocker: true });
    // What stays on the screen is asked again with the rest: cleared, a list
    // drawn on the home page already would keep what it showed.
    await queryClient.resetQueries();
  };
}
