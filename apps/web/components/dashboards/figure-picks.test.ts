import type { DashboardChoice, DashboardFilter } from "@tableurdb/core";
import { describe, expect, it, vi } from "vitest";
import { figurePicks, lineKeys } from "./figure-picks";

const column = (name: string, kind: string, fieldType = kind) => ({
  name,
  kind,
  fieldType,
});
const tables = [
  {
    id: "orders",
    columns: [
      column("region", "text"),
      column("stage", "text", "single_select"),
      column("due", "date"),
      column("tags", "options", "multi_select"),
    ],
  },
  { id: "visits", columns: [column("region", "text")] },
] as never;
const filter = (id: string, ...fields: Array<[string, string]>) =>
  ({
    id,
    label: `By ${id}`,
    fields: fields.map(([tableId, name]) => ({ tableId, column: name })),
  }) satisfies DashboardFilter;
const picks = (
  config: object,
  filters: DashboardFilter[],
  choices: Record<string, DashboardChoice> = {},
  onChoose = vi.fn(),
) =>
  figurePicks({
    widget: { config: { tableId: "orders", ...config } },
    tables,
    filters,
    choices,
    today: "2026-04-15",
    weekStart: "monday",
    onChoose,
  });

describe("what a group of a figure chooses in its dashboard's filters", () => {
  const stage = filter("stage", ["orders", "stage"]);
  const region = filter("region", ["visits", "region"], ["orders", "region"]);

  it("is the group, in the filter that reads its field, and off again", () => {
    const onChoose = vi.fn();
    const config = { groupBy: "stage", seriesBy: "region" };
    const pick = picks(config, [stage, region], {}, onChoose);
    const won = pick?.("stage", "Won");
    expect(won).toMatchObject({ filter: "By stage", chosen: false });
    won?.toggle();
    expect(onChoose).toHaveBeenLastCalledWith("stage", { values: ["Won"] });
    pick?.("region", "North")?.toggle();
    expect(onChoose).toHaveBeenLastCalledWith("region", {
      text: "North",
      whole: true,
    });
    const held = { stage: { values: ["Won"] }, region: { text: "North" } };
    const after = picks(config, [stage, region], held, onChoose);
    // A part of the text is not the group: it is chosen in its place.
    expect(after?.("region", "North")?.chosen).toBe(false);
    expect(after?.("stage", "Lost")?.chosen).toBe(false);
    const again = after?.("stage", "Won");
    expect(again?.chosen).toBe(true);
    again?.toggle();
    expect(onChoose).toHaveBeenLastCalledWith("stage", undefined);
  });

  it("is the days a group of dates covers, as the figure groups them", () => {
    const onChoose = vi.fn();
    const due = filter("due", ["orders", "due"]);
    const pick = picks({ rowsBy: "due" }, [due], {}, onChoose);
    pick?.("due", "2026-04-01", "month")?.toggle();
    expect(onChoose).toHaveBeenLastCalledWith("due", {
      from: "2026-04-01",
      until: "2026-04-30",
    });
    pick?.("due", "2026-04-01", null)?.toggle();
    expect(onChoose).toHaveBeenLastCalledWith("due", {
      from: "2026-04-01",
      until: "2026-04-01",
    });
  });

  it("never brings back the days a period had left out", () => {
    const onChoose = vi.fn();
    const due = filter("due", ["orders", "due"]);
    const month = { due: { period: "this_month" as const } };
    const pick = picks({ groupBy: "due" }, [due], month, onChoose);
    pick?.("due", "2026-03-30", "week")?.toggle();
    expect(onChoose).toHaveBeenLastCalledWith("due", {
      from: "2026-04-01",
      until: "2026-04-05",
    });
    expect(pick?.("due", "2026-04-01", "month")?.chosen).toBe(true);
  });

  it("is nothing where no filter reads what the widget groups by", () => {
    expect(picks({ groupBy: "region" }, [stage])).toBeUndefined();
    expect(
      picks({ column: "stage", fn: "count_all" }, [stage]),
    ).toBeUndefined();
    expect(picks({ groupBy: "gone" }, [stage])).toBeUndefined();
    // The filter reads the field of that name in another table.
    expect(
      picks({ groupBy: "region" }, [filter("region", ["visits", "region"])]),
    ).toBeUndefined();
    const pick = picks({ groupBy: "stage", seriesBy: "region" }, [stage]);
    expect(pick?.("region", "North")).toBeUndefined();
    expect(pick?.("stage", null)).toBeUndefined();
    // What is left put together is no group.
    expect(pick?.("stage", undefined)).toBeUndefined();
    // Nor is a list, chosen by one of its values.
    const tags = picks({ groupBy: "tags" }, [
      filter("tags", ["orders", "tags"]),
    ]);
    expect(tags?.("tags", "a, b")).toBeUndefined();
  });

  it("chooses in the first filter that takes it", () => {
    const pick = picks({ groupBy: "region" }, [
      // Read with a date, nothing is chosen in it.
      filter("none", ["orders", "region"], ["orders", "due"]),
      region,
    ]);
    expect(pick?.("region", "North")?.filter).toBe("By region");
  });
});

describe("the lines of a table of groups", () => {
  it("are told apart by their keys, two of one name included", () => {
    expect(lineKeys(["Ada", null, "null", "Ada", undefined])).toEqual([
      '"Ada"',
      "null",
      '"null"',
      '"Ada" 1',
      "others",
    ]);
  });
});
