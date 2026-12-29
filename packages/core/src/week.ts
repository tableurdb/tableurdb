/** The days a week may start on, where an instance says so (ADR 0275). */
export const WEEK_STARTS = ["monday", "sunday", "saturday"] as const;
export type WeekStart = (typeof WEEK_STARTS)[number];

/** How many days before Monday each starts. */
const BEFORE_MONDAY = { monday: 0, sunday: 1, saturday: 2 } as const;

/** What to add to a day's place from Monday, 0 to 6, before it is cut at 7. */
export function weekShift(start: WeekStart = "monday"): number {
  return BEFORE_MONDAY[start];
}

/**
 * How many days before a day its week started. `weekday` is JavaScript's:
 * Sunday 0 to Saturday 6.
 */
export function daysIntoWeek(weekday: number, start?: WeekStart): number {
  return (weekday + 6 + weekShift(start)) % 7;
}
