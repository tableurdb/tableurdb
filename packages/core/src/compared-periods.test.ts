import { describe, expect, it } from "vitest";
import { type ComparedWith, periodsCompared } from "./compared-periods";
import type { PeriodChoice } from "./dashboard-filters";
import { filterInputSchema } from "./filter";

type Period = Parameters<typeof periodsCompared>[0]["period"];

const compared = (
  now: string,
  period: Period,
  input: {
    against?: ComparedWith;
    chosen?: PeriodChoice;
    kind?: "date" | "datetime";
    zone?: string;
    weekStart?: "monday" | "sunday" | "saturday";
  } = {},
) =>
  periodsCompared(
    { period, against: input.against },
    { name: "sold", kind: input.kind ?? "date", zone: input.zone },
    input.chosen,
    {
      now: new Date(now),
      timeZone: "Europe/Paris",
      weekStart: input.weekStart,
    },
  );
/** The days of both, as "from until / from until". */
const days = (...asked: Parameters<typeof compared>) => {
  const { now, before } = compared(...asked) ?? {};
  return [now, before]
    .map((of) => (of ? `${of.days.from ?? ""} ${of.days.until ?? ""}` : "none"))
    .join(" / ");
};
/** The hour the one before stops at, as so many hours ago. */
const hours = (...asked: Parameters<typeof compared>) => {
  const [, last] = compared(...asked)?.before?.filter.conditions ?? [];
  return last && "value" in last ? last.value : undefined;
};

// A Wednesday, late in the day.
const MIDWEEK = "2026-12-30T21:15:00Z";

describe("a figure's period, and the one before", () => {
  it("goes as far as today, and as far as the same day of the one before", () => {
    expect(days(MIDWEEK, "day")).toBe(
      "2026-12-30 2026-12-30 / 2026-12-29 2026-12-29",
    );
    expect(days(MIDWEEK, "week")).toBe(
      "2026-12-28 2026-12-30 / 2026-12-21 2026-12-23",
    );
    expect(days(MIDWEEK, "month")).toBe(
      "2026-12-01 2026-12-30 / 2026-11-01 2026-11-30",
    );
    expect(days(MIDWEEK, "quarter")).toBe(
      "2026-10-01 2026-12-30 / 2026-07-01 2026-09-30",
    );
    expect(days("2027-05-04T08:00:00Z", "quarter")).toBe(
      "2027-04-01 2027-05-04 / 2027-01-01 2027-02-04",
    );
    expect(days(MIDWEEK, "year")).toBe(
      "2026-01-01 2026-12-30 / 2025-01-01 2025-12-30",
    );
  });

  it("begins its weeks on the instance's day", () => {
    expect(days(MIDWEEK, "week", { weekStart: "sunday" })).toBe(
      "2026-12-27 2026-12-30 / 2026-12-20 2026-12-23",
    );
  });

  it("stops at the end of a shorter month", () => {
    expect(days("2027-03-31T08:00:00Z", "month")).toBe(
      "2027-03-01 2027-03-31 / 2027-02-01 2027-02-28",
    );
  });

  it("is compared with the same one a year before, on the same days of the week", () => {
    const against = "year_before";
    expect(days(MIDWEEK, "month", { against })).toBe(
      "2026-12-01 2026-12-30 / 2025-12-01 2025-12-30",
    );
    expect(days("2028-02-29T08:00:00Z", "month", { against })).toBe(
      "2028-02-01 2028-02-29 / 2027-02-01 2027-02-28",
    );
    // A Monday to a Wednesday, of a year before.
    expect(days(MIDWEEK, "week", { against })).toBe(
      "2026-12-28 2026-12-30 / 2025-12-29 2025-12-31",
    );
    expect(days(MIDWEEK, "day", { against })).toBe(
      "2026-12-30 2026-12-30 / 2025-12-31 2025-12-31",
    );
  });

  it("is its own, or one its reader chose, as long or not", () => {
    const own = (chosen?: PeriodChoice) =>
      compared(MIDWEEK, "month", chosen ? { chosen } : {})?.own;
    expect(own()).toBe(true);
    expect(own({ period: "last_month" })).toBe(true);
    expect(own({ period: "next_month" })).toBe(true);
    for (const other of [
      { period: "this_year" },
      { period: "today" },
      { from: "2026-11-01", until: "2026-11-30" },
      { until: "2026-11-30" },
    ] as PeriodChoice[]) {
      expect(own(other), JSON.stringify(other)).toBe(false);
    }
  });

  it("is the one its reader chose, in the filters of the dashboard", () => {
    const of = (chosen: PeriodChoice, against?: ComparedWith) =>
      days(MIDWEEK, "year", { chosen, ...(against ? { against } : {}) });
    expect(of({ period: "this_month" })).toBe(
      "2026-12-01 2026-12-30 / 2026-11-01 2026-11-30",
    );
    // One that is over, or has not begun, is whole.
    expect(of({ period: "last_month" })).toBe(
      "2026-11-01 2026-11-30 / 2026-10-01 2026-10-31",
    );
    expect(of({ period: "last_month" }, "year_before")).toBe(
      "2026-11-01 2026-11-30 / 2025-11-01 2025-11-30",
    );
    expect(of({ period: "next_week" })).toBe(
      "2027-01-04 2027-01-10 / 2026-12-28 2027-01-03",
    );
    expect(of({ period: "yesterday" })).toBe(
      "2026-12-29 2026-12-29 / 2026-12-28 2026-12-28",
    );
    // Days that belong to no week or month: as many, just before.
    expect(of({ period: "past_week" })).toBe(
      "2026-12-23 2026-12-30 / 2026-12-15 2026-12-22",
    );
    expect(of({ from: "2026-12-05", until: "2026-12-14" })).toBe(
      "2026-12-05 2026-12-14 / 2026-11-25 2026-12-04",
    );
    expect(of({ from: "2026-12-21", until: "2027-01-10" })).toBe(
      "2026-12-21 2026-12-30 / 2026-11-30 2026-12-09",
    );
    expect(of({ from: "2026-12-21" })).toBe(
      "2026-12-21 2026-12-30 / 2026-12-11 2026-12-20",
    );
  });

  it("keeps each day chosen its own a year before, about a leap year's end of February", () => {
    const of = (from: string, until: string) =>
      days(MIDWEEK, "year", {
        chosen: { from, until },
        against: "year_before",
      });
    // The year before has no 29th: its last day stands for it, not the 27th.
    expect(of("2024-02-01", "2024-02-28")).toBe(
      "2024-02-01 2024-02-28 / 2023-02-01 2023-02-28",
    );
    expect(of("2024-02-28", "2024-02-28")).toBe(
      "2024-02-28 2024-02-28 / 2023-02-28 2023-02-28",
    );
    expect(of("2024-02-29", "2024-02-29")).toBe(
      "2024-02-29 2024-02-29 / 2023-02-28 2023-02-28",
    );
    // A whole month beside a whole one, the 29th included.
    expect(of("2025-02-01", "2025-02-28")).toBe(
      "2025-02-01 2025-02-28 / 2024-02-01 2024-02-29",
    );
  });

  it("has none before it when how long it is is not said", () => {
    const of = (chosen: PeriodChoice) => days(MIDWEEK, "month", { chosen });
    expect(of({ until: "2026-12-14" })).toBe(" 2026-12-14 / none");
    expect(of({ from: "2027-02-01" })).toBe("2027-02-01  / none");
    expect(of({ from: "2026-12-14", until: "2026-12-05" })).toBe(
      "2026-12-14 2026-12-05 / none",
    );
    // Nor before the calendar's first day.
    expect(of({ from: "0001-01-01", until: "2026-12-01" })).toBe(
      "0001-01-01 2026-12-01 / none",
    );
  });

  it("stops at this hour where its dates have one", () => {
    const kind = "datetime";
    const read = compared(MIDWEEK, "week", { kind });
    expect(read?.now.filter).toEqual({
      conjunction: "and",
      conditions: [
        {
          column: "sold",
          op: "is_between",
          value: ["2026-12-28", "2026-12-30"],
        },
        { column: "sold", op: "is_before", value: { mode: "now" } },
      ],
    });
    expect(read?.now.toTheHour).toBe(true);
    expect(read?.before?.toTheHour).toBe(true);
    expect(hours(MIDWEEK, "week", { kind })).toEqual({
      mode: "hours_ago",
      hours: 7 * 24,
    });
    expect(hours(MIDWEEK, "week")).toBeUndefined();
    // By the clock on the wall: summer time began in between.
    expect(hours("2027-03-30T08:00:00Z", "week", { kind })).toEqual({
      mode: "hours_ago",
      hours: 7 * 24 - 1,
    });
    // The 31st is past the end of November, whose last day is whole.
    expect(hours("2026-12-31T08:00:00Z", "month", { kind })).toBeUndefined();
    // And so is a period that is over.
    const chosen = { period: "last_week" } as const;
    expect(hours(MIDWEEK, "week", { kind, chosen })).toBeUndefined();
    expect(compared(MIDWEEK, "week", { kind, chosen })?.now.toTheHour).toBe(
      false,
    );
  });

  it("asks nothing a filter does not take", () => {
    for (const chosen of [
      undefined,
      { from: "2010-01-01" },
      { from: "2026-12-30", until: "2026-12-30" },
    ]) {
      const read = compared(MIDWEEK, "month", { kind: "datetime", chosen });
      for (const of of [read?.now, read?.before]) {
        expect(filterInputSchema.safeParse(of?.filter).success).toBe(true);
      }
    }
  });

  it("reads its days where its field does", () => {
    // Already the 31st there.
    expect(days(MIDWEEK, "day", { kind: "datetime", zone: "Asia/Tokyo" })).toBe(
      "2026-12-31 2026-12-31 / 2026-12-30 2026-12-30",
    );
    // A field turned into days keeps that zone in its settings, and shows
    // nothing of it.
    expect(days(MIDWEEK, "day", { kind: "date", zone: "Asia/Tokyo" })).toBe(
      "2026-12-30 2026-12-30 / 2026-12-29 2026-12-29",
    );
  });

  it("is of no field that holds no date", () => {
    const at = {
      now: new Date(MIDWEEK),
      timeZone: "UTC",
      weekStart: undefined,
    };
    for (const field of [undefined, { name: "city", kind: "text" as const }]) {
      expect(
        periodsCompared({ period: "month" }, field, undefined, at),
      ).toBeUndefined();
    }
  });
});
