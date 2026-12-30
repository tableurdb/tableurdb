/** An action set aside: kept as it is, and passed over by the runs until it is put back. */
import { type AutomationAction, isAside, stepsOf } from "@tableurdb/core";
import { Button, Tooltip } from "@tableurdb/ui";
import { Plural, useLingui } from "@lingui/react/macro";
import { CirclePause, CirclePlay } from "lucide-react";
import { PartMissing, usePart } from "./automation-part";

/** The action set aside, or put back where it was. */
export function withAside<Action extends AutomationAction>(
  action: Action,
  aside: boolean,
): Action {
  return { ...action, aside: aside || undefined };
}

/** How many of these actions are set aside, those inside the others included. */
export function countAside(actions: readonly AutomationAction[]): number {
  const inside = actions.filter(
    ({ type }) => type === "branch" || type === "for_each",
  );
  return [...actions, ...stepsOf(inside)].filter((action) => isAside(action))
    .length;
}

/** Sets an action aside, or puts it back. */
export function AsideButton<Action extends AutomationAction>(props: {
  at: string;
  action: Action;
  onChange: (action: Action) => void;
}) {
  const { t } = useLingui();
  const part = usePart(props.at, "aside");
  const aside = isAside(props.action);
  const label = aside ? t`Put the action back` : t`Set the action aside`;
  const Icon = aside ? CirclePlay : CirclePause;
  return (
    <Tooltip content={label}>
      <Button
        {...part.props}
        size="icon"
        variant="ghost"
        aria-label={label}
        onClick={() => props.onChange(withAside(props.action, !aside))}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden />
      </Button>
    </Tooltip>
  );
}

/** What it means for an action, said where it is set aside. */
export function AsideNote(props: { at: string; action: AutomationAction }) {
  const { t } = useLingui();
  if (!isAside(props.action)) return null;
  return (
    <>
      <p className="text-xs text-warning">
        {t`Set aside: the runs pass over this action until it is put back.`}
      </p>
      <PartMissing at={props.at} part="aside" />
    </>
  );
}

/** Said in the list, so that none stays aside forgotten. */
export function AsideCount(props: { count: number }) {
  const { count } = props;
  if (count === 0) return null;
  return (
    <p className="text-xs text-warning">
      <Plural
        value={count}
        one="# action set aside"
        other="# actions set aside"
      />
    </p>
  );
}
