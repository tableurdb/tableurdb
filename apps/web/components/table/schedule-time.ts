import { type AutomationTrigger, SCHEDULE_MINUTES } from "@tableurdb/core";

type Schedule = Extract<AutomationTrigger, { type: "schedule" }>;
type Minutes = (typeof SCHEDULE_MINUTES)[number];

/** How often a schedule runs, as its list names it. */
export type Pace = Exclude<Schedule["every"], "minutes"> | `minutes:${Minutes}`;

/** The day that stands for a month's last, whichever it is. */
export const LAST_DAY = 31;

/** The days of a month offered by their number. */
export const MONTH_DAYS = Array.from({ length: 30 }, (_, index) => index + 1);

/** A schedule's time with another minute: an hourly run keeps no other part of it. */
export function atMinute(at: string, minute: number): string {
  const kept = Math.min(59, Math.max(0, Math.trunc(minute) || 0));
  return `${at.slice(0, 3)}${String(kept).padStart(2, "0")}`;
}

export function paceOf(trigger: Schedule): Pace {
  return trigger.every === "minutes"
    ? `minutes:${trigger.minutes ?? SCHEDULE_MINUTES[0]}`
    : trigger.every;
}

/** A schedule at another pace, holding what that pace asks and nothing else. */
export function withPace(trigger: Schedule, pace: Pace): Schedule {
  const { type, at, timeZone } = trigger;
  const same = { type, at, timeZone };
  const minutes = SCHEDULE_MINUTES.find((each) => pace === `minutes:${each}`);
  if (minutes !== undefined) return { ...same, every: "minutes", minutes };
  const every = pace as Exclude<Schedule["every"], "minutes">;
  if (every === "week")
    return { ...same, every, weekday: trigger.weekday ?? 1 };
  if (every === "month") {
    return { ...same, every, monthday: trigger.monthday ?? 1 };
  }
  return { ...same, every };
}
