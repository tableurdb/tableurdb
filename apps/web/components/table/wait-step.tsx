import { MAX_WAIT_DAYS, WAIT_UNITS, type WaitAction } from "@tableurdb/core";
import { Input, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { usePart } from "./automation-part";

/** How long the actions after it wait, and what they read then (ADR 0278). */
export function WaitStepEditor(props: {
  at: string;
  action: WaitAction;
  onChange: (action: WaitAction) => void;
}) {
  const { t } = useLingui();
  const { action } = props;
  const { id } = usePart(props.at, "after");
  const units: Record<WaitAction["unit"], string> = {
    minutes: t`minutes`,
    hours: t`hours`,
    days: t`days`,
  };
  const change = (amount: number, unit: WaitAction["unit"]) => {
    const most = MAX_WAIT_DAYS * WAIT_UNITS[unit];
    props.onChange({
      ...action,
      unit,
      amount: Math.min(most, Math.max(1, Math.trunc(amount) || 1)),
    });
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="number"
          aria-label={t`How long to wait`}
          aria-describedby={`${id}-said`}
          className="h-8 w-24 text-xs"
          min={1}
          max={MAX_WAIT_DAYS * WAIT_UNITS[action.unit]}
          value={action.amount}
          onChange={(event) => change(Number(event.target.value), action.unit)}
        />
        <Select
          aria-label={t`Unit of the wait`}
          className="h-8 w-32 text-xs"
          value={action.unit}
          onChange={(event) =>
            change(action.amount, event.target.value as WaitAction["unit"])
          }
        >
          {(Object.keys(units) as WaitAction["unit"][]).map((unit) => (
            <option key={unit} value={unit}>
              {units[unit]}
            </option>
          ))}
        </Select>
      </div>
      <p id={`${id}-said`} className="text-xs text-muted-foreground">
        {t`The actions after this one are done then, on the row as it will be: put a condition first to act only if nothing has changed. Switched off when the wait ends, the automation does nothing more.`}
      </p>
    </div>
  );
}
