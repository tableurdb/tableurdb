/** What becomes of an automation when one of its actions fails: it stops, or goes on. */
import { type AutomationAction, goesOn, mayGoOn } from "@tableurdb/core";
import { Checkbox } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";

/** An action that stops the run when it fails, or lets what comes after go on. */
export function withGoOn<Action extends AutomationAction>(
  action: Action,
  goOn: boolean,
): Action {
  return { ...action, goOn: goOn || undefined };
}

/** Asked of an action that something follows, and of a loop, whose next row does. */
export function GoOnField<Action extends AutomationAction>(props: {
  action: Action;
  /** Whether it is the last of the automation: nothing is left to go on with. */
  last?: boolean;
  onChange: (action: Action) => void;
}) {
  const { t } = useLingui();
  const { action } = props;
  const asked = goesOn(action);
  if (!mayGoOn(action.type)) return null;
  if (props.last && action.type !== "for_each" && !asked) return null;
  return (
    <label className="flex min-h-6 items-center gap-2 self-start text-xs">
      <Checkbox
        checked={asked}
        onChange={(event) =>
          props.onChange(withGoOn(action, event.target.checked))
        }
      />
      {action.type === "for_each"
        ? t`If a row fails, leave it there and go on with the next`
        : action.type === "branch"
          ? t`If one of its actions fails, go on after the condition`
          : t`If it fails, go on with what follows`}
    </label>
  );
}
