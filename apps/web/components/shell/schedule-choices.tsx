import type { BackupSchedule } from "@tableurdb/core";
import { Input, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { intlLocale } from "../../lib/format";

/** What a first schedule starts from: the middle of the reader's night. */
const FIRST_HOUR = "02:00";

/** One line of a settings list: what it is, and the control that sets it. */
export function Choice(props: {
  label: string;
  htmlFor: string;
  hint?: string | undefined;
  children: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <label htmlFor={props.htmlFor}>
        {props.label}
        {props.hint ? (
          <span className="block text-xs text-muted-foreground">
            {props.hint}
          </span>
        ) : null}
      </label>
      {props.children}
    </li>
  );
}

/**
 * When something is made by itself, as lines of a settings list: every day
 * or every week, the day, and the time in the clock of whoever set it.
 */
export function ScheduleChoices({
  id,
  label,
  schedule,
  onChange,
}: {
  /** The first control's; the others' begin with it. */
  id: string;
  label: string;
  schedule: BackupSchedule | null;
  onChange: (schedule: BackupSchedule | null) => void;
}) {
  const { t, i18n } = useLingui();
  const change = (part: Partial<BackupSchedule>) => {
    onChange({
      every: "day",
      at: FIRST_HOUR,
      weekday: 0,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...schedule,
      ...part,
    });
  };
  // The 4th of January 1970 was a Sunday, day 0.
  const days = Array.from({ length: 7 }, (_, day) =>
    new Date(Date.UTC(1970, 0, 4 + day)).toLocaleDateString(
      intlLocale(i18n.locale),
      { weekday: "long", timeZone: "UTC" },
    ),
  );
  return (
    <>
      <Choice label={label} htmlFor={id}>
        <Select
          id={id}
          className="w-auto max-w-full min-w-44"
          value={schedule?.every ?? "never"}
          onChange={(event) => {
            const every = event.target.value;
            if (every === "day" || every === "week") change({ every });
            else onChange(null);
          }}
        >
          <option value="never">{t`Only when asked`}</option>
          <option value="day">{t`Every day`}</option>
          <option value="week">{t`Every week`}</option>
        </Select>
      </Choice>
      {schedule?.every === "week" ? (
        <Choice label={t`Day`} htmlFor={`${id}-weekday`}>
          <Select
            id={`${id}-weekday`}
            className="w-auto max-w-full min-w-44"
            value={schedule.weekday}
            onChange={(event) =>
              change({ weekday: Number(event.target.value) })
            }
          >
            {days.map((day, index) => (
              <option key={day} value={index}>
                {day}
              </option>
            ))}
          </Select>
        </Choice>
      ) : null}
      {schedule ? (
        <Choice label={t`Time`} htmlFor={`${id}-at`} hint={schedule.timeZone}>
          <Input
            key={schedule.at}
            id={`${id}-at`}
            type="time"
            required
            className="w-44"
            defaultValue={schedule.at}
            onBlur={(event) => {
              const at = event.target.value;
              if (at && at !== schedule.at) change({ at });
            }}
          />
        </Choice>
      ) : null}
    </>
  );
}
