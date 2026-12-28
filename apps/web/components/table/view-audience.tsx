import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import type { ViewTrial } from "./use-view-settings";

/**
 * Whom a view's setting is for, under the tool that changes it: everyone
 * the view is shared with, unless its reader sets it for themselves alone.
 */
export function ViewAudience(props: { trial: ViewTrial | undefined }) {
  const { t } = useLingui();
  const { trial } = props;
  if (!trial) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border pt-2">
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {trial.alone
          ? t`Shown to you alone, until you save the view for everyone.`
          : t`Everyone sees this view as you set it.`}
      </p>
      {trial.alone ? null : (
        <Button size="xs" variant="outline" onClick={trial.start}>
          {t`Set it for me alone`}
        </Button>
      )}
    </div>
  );
}
