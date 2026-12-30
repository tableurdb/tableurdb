/** What an automation, or one of its steps, is there for: words its author leaves to the next. */
import {
  type AutomationAction,
  DESCRIPTION_CHARS,
  goesOn,
  isAside,
  mayGoOn,
} from "@tableurdb/core";
import { Button, Label, Textarea, Tooltip } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { NotebookPen } from "lucide-react";

type Described = Pick<AutomationAction, "description">;

/**
 * An action of another kind in the place of `last`: it is there for the same
 * reason, what comes after goes on without it as before, and it stays set
 * aside if that one was.
 */
export function inPlaceOf<Action extends AutomationAction>(
  next: Action,
  last: AutomationAction,
): Action {
  return {
    ...next,
    ...(last.description === undefined
      ? {}
      : { description: last.description }),
    ...(goesOn(last) && mayGoOn(next.type) ? { goOn: true } : {}),
    ...(isAside(last) ? { aside: true } : {}),
  };
}

/** Opens a step's description, until it has one. */
export function DescribeStep(props: {
  step: Described;
  onChange: (change: Described) => void;
}) {
  const { t } = useLingui();
  if (props.step.description !== undefined) return null;
  return (
    <Tooltip content={t`Add a description`}>
      <Button
        size="icon"
        variant="ghost"
        aria-label={t`Add a description`}
        onClick={() => props.onChange({ description: "" })}
      >
        <NotebookPen className="h-3.5 w-3.5" aria-hidden />
      </Button>
    </Tooltip>
  );
}

/** A step's description, once it is opened: left empty, it is not kept. */
export function StepDescription(props: {
  step: Described;
  onChange: (change: Described) => void;
}) {
  const { t } = useLingui();
  const { description } = props.step;
  if (description === undefined) return null;
  return (
    <Textarea
      aria-label={t`Description of the action`}
      // Only the one just opened is empty when it is drawn.
      autoFocus={description === ""}
      className="field-sizing-content min-h-9 text-xs"
      rows={1}
      maxLength={DESCRIPTION_CHARS}
      placeholder={t`What this action is there for`}
      value={description}
      onChange={(event) => props.onChange({ description: event.target.value })}
    />
  );
}

/** The automation's own description. */
export function DescriptionField(props: {
  description: string;
  onChange: (description: string) => void;
}) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor="automation-description">{t`Description`}</Label>
      <Textarea
        id="automation-description"
        className="field-sizing-content min-h-14"
        maxLength={DESCRIPTION_CHARS}
        value={props.description}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </div>
  );
}
