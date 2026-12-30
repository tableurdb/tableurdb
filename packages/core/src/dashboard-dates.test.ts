import { describe, expect, it } from "vitest";
import { followsDates, widgetByDates } from "./dashboard-dates";

const fields = [
  { name: "region", kind: "text" },
  { name: "due", kind: "date" },
  { name: "made", kind: "datetime" },
] as const;
const chart = (config: object) => ({ kind: "chart", config });
const pivot = (config: object) => ({ kind: "pivot", config });
const asked = (widget: { kind: string; config: object }) =>
  widgetByDates(widget, "week", fields).config;

describe("a dashboard's dates by what its reader asks", () => {
  it("takes the place of what a chart is set to", () => {
    const set = { chartType: "bar", groupBy: "due", period: "month" };
    expect(asked(chart(set))).toEqual({ ...set, period: "week" });
    expect(asked(chart({ groupBy: "made" }))).toEqual({
      groupBy: "made",
      period: "week",
    });
  });

  it("leaves a widget as it is where it groups no date, or none that way", () => {
    const left = [
      chart({ groupBy: "region" }),
      chart({ groupBy: "region", seriesBy: "due" }),
      // A field gone, or hidden from the reader.
      chart({ groupBy: "gone", period: "month" }),
      chart({ chartType: "funnel", groupBy: "due" }),
      chart({ chartType: "histogram", column: "due" }),
      pivot({ rowsBy: "region" }),
      { kind: "metric", config: { datedBy: "due", period: "month" } },
      { kind: "text", config: { text: "due" } },
    ];
    for (const widget of left) {
      expect(followsDates(widget, fields)).toBe(false);
      expect(widgetByDates(widget, "week", fields)).toBe(widget);
    }
  });

  it("brings a pivot table's lines or columns, and neither when both are dates", () => {
    expect(asked(pivot({ rowsBy: "due", columnsBy: "region" }))).toEqual({
      rowsBy: "due",
      columnsBy: "region",
      rowsPeriod: "week",
    });
    expect(asked(pivot({ rowsBy: "region", columnsBy: "made" }))).toEqual({
      rowsBy: "region",
      columnsBy: "made",
      columnsPeriod: "week",
    });
    const both = pivot({ rowsBy: "due", columnsBy: "made" });
    expect(followsDates(both, fields)).toBe(false);
    expect(widgetByDates(both, "week", fields)).toBe(both);
  });

  it("is the widget itself when nothing is asked, or what it is set to", () => {
    const monthly = chart({ groupBy: "due", period: "month", goal: "5" });
    expect(widgetByDates(monthly, undefined, fields)).toBe(monthly);
    expect(widgetByDates(monthly, "month", fields)).toBe(monthly);
    const daily = chart({ groupBy: "due" });
    expect(widgetByDates(daily, "day", fields)).toBe(daily);
    expect(followsDates(monthly, fields)).toBe(true);
  });

  it("takes away a goal, which is of the detail it was set for", () => {
    const set = { groupBy: "due", period: "month", goal: "5", goalName: "Aim" };
    expect(asked(chart(set))).toEqual({ groupBy: "due", period: "week" });
  });
});
