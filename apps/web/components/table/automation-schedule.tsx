/** The pace of an automation's schedule: how often, which day, what time. */
import { type AutomationTrigger, SCHEDULE_MINUTES } from "@tableurdb/core";
import { Input, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import {
  atMinute,
  LAST_DAY,
  MONTH_DAYS,
  type Pace,
  paceOf,
  withPace,
} from "./schedule-time";

type Schedule = Extract<AutomationTrigger, { type: "schedule" }>;

export function ScheduleEditor(props: {
  trigger: Schedule;
  onChange: (trigger: Schedule) => void;
}) {
  const { t } = useLingui();
  const { trigger } = props;
  const days = [
    t`Sunday`,
    t`Monday`,
    t`Tuesday`,
    t`Wednesday`,
    t`Thursday`,
    t`Friday`,
    t`Saturday`,
  ];
  const monthday = trigger.monthday ?? 1;
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex flex-wrap items-end gap-2">
        <Select
          aria-label={t`Frequency`}
          className="h-8 w-56 text-xs"
          value={paceOf(trigger)}
          onChange={(event) =>
            props.onChange(withPace(trigger, event.target.value as Pace))
          }
        >
          {SCHEDULE_MINUTES.map((minutes) => (
            <option key={minutes} value={`minutes:${String(minutes)}`}>
              {t`Every ${{ minutes }} minutes`}
            </option>
          ))}
          <option value="hour">{t`Every hour`}</option>
          <option value="day">{t`Every day`}</option>
          <option value="workday">{t`Monday to Friday`}</option>
          <option value="week">{t`Every week`}</option>
          <option value="month">{t`Every month`}</option>
        </Select>
        {trigger.every === "week" ? (
          <Select
            aria-label={t`Day`}
            className="h-8 w-32 text-xs"
            value={String(trigger.weekday ?? 1)}
            onChange={(event) =>
              props.onChange({
                ...trigger,
                weekday: Number(event.target.value),
              })
            }
          >
            {days.map((day, index) => (
              <option key={day} value={index}>
                {day}
              </option>
            ))}
          </Select>
        ) : null}
        {trigger.every === "month" ? (
          <Select
            aria-label={t`Day of the month`}
            className="h-8 w-32 text-xs"
            value={String(monthday)}
            onChange={(event) =>
              props.onChange({
                ...trigger,
                monthday: Number(event.target.value),
              })
            }
          >
            {MONTH_DAYS.map((day) => (
              <option key={day} value={day}>
                {day}
              </option>
            ))}
            <option value={LAST_DAY}>{t`Last day`}</option>
          </Select>
        ) : null}
        {trigger.every === "minutes" ? null : trigger.every === "hour" ? (
          <label className="flex items-center gap-1">
            {t`at minute`}
            <Input
              type="number"
              className="h-8 w-20 text-xs"
              min={0}
              max={59}
              value={Number(trigger.at.slice(3))}
              onChange={(event) =>
                props.onChange({
                  ...trigger,
                  at: atMinute(trigger.at, Number(event.target.value)),
                })
              }
            />
          </label>
        ) : (
          <Input
            aria-label={t`Time`}
            type="time"
            className="h-8 w-36 text-xs"
            value={trigger.at}
            onChange={(event) =>
              props.onChange({ ...trigger, at: event.target.value })
            }
          />
        )}
        <span className="text-muted-foreground">{trigger.timeZone}</span>
      </div>
      {trigger.every === "month" && monthday > 28 && monthday < LAST_DAY ? (
        <p className="text-muted-foreground">
          {t`A month without that day runs on its last.`}
        </p>
      ) : null}
    </div>
  );
}
