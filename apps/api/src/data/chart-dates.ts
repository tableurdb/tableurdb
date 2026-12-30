/** The dates between those a chart found rows on (ADR 0294). */
import { type ChartPeriod, ceilingOf } from "@tableurdb/core";

/** The dates a chart draws once those without a row are among them, at most. */
export const MAX_CHART_DATES = ceilingOf("chart.dates");

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The first day of the period `places` after the one `day` begins. */
function after(day: Date, period: ChartPeriod, places: number): Date {
  const next = new Date(day);
  switch (period) {
    case "day":
    case "week":
      next.setUTCDate(day.getUTCDate() + places * (period === "week" ? 7 : 1));
      return next;
    case "month":
    case "quarter":
      next.setUTCMonth(
        day.getUTCMonth() + places * (period === "quarter" ? 3 : 1),
      );
      return next;
    case "year":
      next.setUTCFullYear(day.getUTCFullYear() + places);
      return next;
  }
}

/**
 * Every day, week, month, quarter or year from the first of `keys` to the
 * last, each by its first day as the keys are: a month without a row stands
 * between the two that have some. Null when that would be more dates than a
 * chart draws, or when a key is not one of them.
 */
export function everyDate(
  keys: readonly string[],
  period: ChartPeriod,
): string[] | null {
  const [first, ...others] = [...keys].sort((a, b) => a.localeCompare(b));
  if (first === undefined || !keys.every((key) => DAY.test(key))) return null;
  const last = others.at(-1) ?? first;
  const from = new Date(`${first}T00:00:00Z`);
  const every: string[] = [];
  for (let place = 0; every.at(-1) !== last; place += 1) {
    if (place === MAX_CHART_DATES) return null;
    every.push(after(from, period, place).toISOString().slice(0, 10));
  }
  const among = new Set(every);
  return keys.every((key) => among.has(key)) ? every : null;
}
