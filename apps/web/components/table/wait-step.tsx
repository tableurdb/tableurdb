import { MAX_WAIT_DAYS, WAIT_UNITS, type WaitAction } from "@tableurdb/core";
import { Checkbox, Input, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { PartMissing, usePart } from "./automation-part";

/**
 * How long the actions after it wait, what they read then (ADR 0278), and the
 * condition of the row that ends the wait before its time (ADR 0285).
 */
export function WaitStepEditor(props: {
  at: string;
  action: WaitAction;
  /** Whether the run is about a row, which may meet a condition. */
  onRow: boolean;
  /** Its condition, edited. */
  children: ReactNode;
  onChange: (action: WaitAction) => void;
}) {
  const { t } = useLingui();
  const { action } = props;
  const { id } = usePart(props.at, "after");
  const rowless = usePart(props.at, "until");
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
  const { until, ...unasked } = action;
  return (
    <div className="flex flex-col gap-2">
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
      {props.onRow || until ? (
        <label className="flex min-h-6 items-center gap-2 self-start text-xs">
          <Checkbox
            checked={until !== undefined}
            {...rowless.props}
            onChange={(event) =>
              props.onChange(
                event.target.checked
                  ? { ...action, until: { conjunction: "and", conditions: [] } }
                  : unasked,
              )
            }
          />
          {t`Go on as soon as the row matches`}
        </label>
      ) : null}
      <PartMissing at={props.at} part="until" />
      {props.children}
      <p id={`${id}-said`} className="text-xs text-muted-foreground">
        {until
          ? t`That is the longest it waits: the actions after this one are done as soon as the row matches, or once the time is up. Put a condition after it to tell one from the other. Switched off when the wait ends, the automation does nothing more.`
          : t`The actions after this one are done then, on the row as it will be: put a condition first to act only if nothing has changed. Switched off when the wait ends, the automation does nothing more.`}
      </p>
    </div>
  );
}
