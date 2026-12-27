/** What the demo says it shows: each kind of view more than once, and more. */
import { describe, expect, it } from "vitest";
import { LABORATORY } from "./laboratory.js";
import { OPERATIONS } from "./operations.js";
import { stepsByRow, type DemoIds } from "./uses.js";

const BASES = [...LABORATORY, ...OPERATIONS];
const ids: DemoIds = {
  table: (name) => name,
  view: (table, name) => `${table} ${name}`,
  person: (who) => who,
};

function counted(values: readonly unknown[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) {
    const key = String(value);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

describe("the uses a demo shows", () => {
  it("draws each kind of view more than once", () => {
    const drawn = counted(
      BASES.flatMap(({ template, views = [] }) => [
        ...template.tables.flatMap((table) =>
          (table.views ?? []).map(({ viewType }) => viewType),
        ),
        ...views.map(({ type }) => type),
      ]),
    );
    expect(Object.keys(drawn).sort()).toEqual([
      "calendar",
      "form",
      "gallery",
      "grid",
      "kanban",
      "list",
      "map",
      "timeline",
    ]);
    expect(Object.values(drawn).every((count) => count > 1)).toBe(true);
  });

  it("starts automations in every way but a secret address", () => {
    const started = counted(
      BASES.flatMap(({ automations }) =>
        (automations?.(ids) ?? []).map(({ trigger }) => trigger.type),
      ),
    );
    expect(Object.keys(started).sort()).toEqual([
      "button",
      "enters_filter",
      "form_submitted",
      "row_created",
      "row_deleted",
      "row_updated",
      "schedule",
      "step_taken",
    ]);
  });

  it("draws every chart, and every other kind of widget", () => {
    const widgets = BASES.flatMap(({ dashboards = [] }) =>
      dashboards.flatMap((dashboard) => dashboard.widgets),
    );
    const kinds = counted(
      widgets.map(({ kind, config }) => config?.chartType ?? kind),
    );
    expect(Object.keys(kinds).sort()).toEqual([
      "area",
      "bar",
      "bar_horizontal",
      "funnel",
      "histogram",
      "line",
      "metric",
      "pie",
      "pivot",
      "view_embed",
    ]);
    expect(Object.values(kinds).every((count) => count > 1)).toBe(true);
  });

  it("says the steps of a row it names, and none of another", () => {
    const steps = stepsByRow({ Mockups: [{ key: "submit" }] });
    expect(steps("Mockups")).toEqual([{ key: "submit" }]);
    expect(steps("Integration")).toEqual([]);
    expect(steps("constructor")).toEqual([]);
  });
});
