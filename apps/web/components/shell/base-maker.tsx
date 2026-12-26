import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { factorBeforeBases, useSession } from "../../lib/session";
import { EmptyState } from "./notebook-page";

/**
 * What asks for a new base, or for the workspace that will hold some, drawn
 * for whoever may make one. The others are told why, and what to do about
 * it, before they fill anything in: the server would refuse at the end.
 */
export function BaseMaker({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const user = useSession().data;
  if (!user) return null;
  if (!user.canCreateBases) {
    return (
      <EmptyState
        title={t`This page is not open to you.`}
        description={t`Your account may not create bases. An administrator can change that.`}
      />
    );
  }
  if (factorBeforeBases(user)) {
    return (
      <EmptyState
        title={t`Enable a second factor to create and manage bases.`}
        action={
          <Button asChild>
            <Link to="/settings">
              <ShieldAlert className="h-4 w-4" aria-hidden />
              {t`Enable a second factor`}
            </Link>
          </Button>
        }
      />
    );
  }
  return children;
}
