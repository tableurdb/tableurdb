/**
 * What a group of a figure is in one of its dashboard's filters (ADR 0301): a
 * bar pressed, or the name of a line, chooses there what its reader would have
 * chosen by hand.
 */
import { sameDocument } from "./canonical-json";
import { type DaysCovered, periodDays } from "./compared-periods";
import {
  type DashboardChoice,
  dashboardChoiceSchema,
  type FilteredField,
  type PeriodChoice,
  sharedFamily,
} from "./dashboard-filters";
import type { ChartPeriod } from "./dashboards";
import { compareIsoDates, isIsoDate, plusDays, plusMonths } from "./iso-date";
import type { WeekStart } from "./week";

/** The last day of a span of dates, named as groups are by its first. */
function lastDay(first: string, span: ChartPeriod): string {
  switch (span) {
    case "day":
      return first;
    case "week":
      return plusDays(first, 6);
    case "month":
      return plusDays(plusMonths(first, 1), -1);
    case "quarter":
      return plusDays(plusMonths(first, 3), -1);
    case "year":
      return plusDays(plusMonths(first, 12), -1);
  }
}

/**
 * The choice that keeps the rows of one group of `field`, in a filter that
 * reads all of `fields`. None where the filter would keep others with them: a
 * list is grouped by all it holds and chosen by one of its values, a link by a
 * name two rows may share. None either for the rows that hold nothing.
 */
export function choiceOfGroup(
  fields: readonly FilteredField[],
  field: FilteredField,
  key: string | null,
  span: ChartPeriod = "day",
): DashboardChoice | undefined {
  if (key === null) return undefined;
  const choice = ((): DashboardChoice | undefined => {
    switch (sharedFamily(fields)) {
      case "options":
        return field.kind === "text" ? { values: [key] } : undefined;
      case "people":
        return field.kind === "user" ? { values: [key] } : undefined;
      case "checkbox":
        return { checked: key === "true" };
      case "text":
        // Its ends are cut where it is chosen: with a space there, it is not
        // the same text.
        return field.kind === "text" && !field.noCompare && key === key.trim()
          ? { text: key, whole: true }
          : undefined;
      case "period": {
        const first = key.slice(0, 10);
        return isIsoDate(first)
          ? { from: first, until: lastDay(first, span) }
          : undefined;
      }
      default:
        return undefined;
    }
  })();
  // Too long, or empty: as if it had been typed.
  return dashboardChoiceSchema.safeParse(choice).data;
}

const isPeriod = (
  choice: DashboardChoice | undefined,
): choice is PeriodChoice =>
  choice !== undefined &&
  ("period" in choice || "from" in choice || "until" in choice);

/**
 * What the group's days leave of those chosen already: a chart of ten days of
 * March draws a bar for March, which stands for those ten.
 */
function daysBoth(
  group: { from: string; until: string },
  chosen: DaysCovered,
): { from: string; until: string } {
  const { from = group.from, until = group.until } = chosen;
  const both = {
    from: compareIsoDates(from, group.from) > 0 ? from : group.from,
    until: compareIsoDates(until, group.until) < 0 ? until : group.until,
  };
  // None in common: the figure was drawn before that choice.
  return both.from <= both.until ? both : group;
}

/**
 * What a group pressed makes of its filter's present choice, and whether that
 * is what stands there already: it never keeps a row the figure had left out.
 */
export function choicePressed(
  group: DashboardChoice,
  present: DashboardChoice | undefined,
  field: FilteredField,
  at: { today: string; weekStart?: WeekStart | undefined },
): { choice: DashboardChoice; chosen: boolean } {
  const days = !isPeriod(present)
    ? undefined
    : "period" in present
      ? periodDays(field, present, at.today, at.weekStart)
      : present;
  if (!days || !("from" in group) || !group.from || !group.until) {
    return { choice: group, chosen: sameDocument(present, group) };
  }
  const choice = daysBoth({ from: group.from, until: group.until }, days);
  return { choice, chosen: sameDocument(days, choice) };
}
