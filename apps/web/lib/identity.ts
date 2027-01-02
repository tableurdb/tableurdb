import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { forgetPage } from "../components/shell/forget-page";

/**
 * What follows a session that changes whose eyes it has: an administrator
 * starts acting as someone, or stops. Everything read until then is forgotten,
 * who asks included: the bases of one person were listed to the other. The
 * home page opens, and reads it all for who it now is.
 */
export function useChangedIdentity(): () => Promise<void> {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return async () => {
    forgetPage(queryClient);
    await navigate({ to: "/" });
  };
}
