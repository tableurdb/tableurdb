import { useSyncExternalStore } from "react";
import { minuteOf } from "./calendar-hours";
import { todayOf, type DayKept } from "./view-days";

/**
 * Asks the time again each minute, and as soon as the page is seen again: a
 * calendar left open overnight went on showing the day before as today.
 */
function eachMinute(changed: () => void): () => void {
  const timer = setInterval(changed, 60_000);
  document.addEventListener("visibilitychange", changed);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", changed);
  };
}

/** Today, as a field's days are counted. */
export function useToday({ withTime, zone }: DayKept): string {
  return useSyncExternalStore(eachMinute, () => todayOf({ withTime, zone }));
}

const QUARTER_MS = 15 * 60_000;

/**
 * Now, to the quarter of an hour: what a day or an hour of any zone is told
 * by, without drawing a page again each minute. Not watched unless `watched`.
 */
export function useQuarterHour(watched: boolean): Date {
  const quarter = useSyncExternalStore(eachMinute, () =>
    watched ? Math.floor(Date.now() / QUARTER_MS) : 0,
  );
  return new Date(quarter * QUARTER_MS);
}

/** The minute of the day it is, by the clock a field's cells show. */
export function useMinuteNow({ withTime, zone }: DayKept): number {
  return useSyncExternalStore(eachMinute, () =>
    minuteOf(new Date().toISOString(), { withTime, zone }),
  );
}
