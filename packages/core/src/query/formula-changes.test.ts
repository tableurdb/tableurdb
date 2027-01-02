import { describe, expect, it } from "vitest";
import type { EngineCatalog } from "./engine";
import { orders } from "./fixtures.test-helpers";
import { buildFormulasChanged } from "./formula-changes";

const catalog: EngineCatalog = {
  table: orders,
  tables: new Map([[orders.id, orders]]),
  readable: () => true,
};
const row = { before: { price: 2, qty: 3 }, after: { price: 2, qty: 4 } };

describe("the formulas a change moved", () => {
  it("are worked out on both sides of it, from what the trail kept", () => {
    const { text, values } = buildFormulasChanged(
      catalog,
      ["total"],
      row,
      "Europe/Paris",
    );
    expect(text).toMatch(
      /^select \(.*b\."price".*b\."qty".*\) is distinct from \(.*a\."price".*a\."qty".*\) as "total" from jsonb_populate_record\(null::"t_orders", \$1::text::jsonb\) b, jsonb_populate_record\(null::"t_orders", \$2::text::jsonb\) a$/,
    );
    // No zone is bound: nothing here reads one.
    expect(values).toEqual([
      JSON.stringify(row.before),
      JSON.stringify(row.after),
    ]);
  });

  it("names the formulas asked alone", () => {
    const { text } = buildFormulasChanged(catalog, ["total"], row, "UTC");
    expect(text).not.toContain('"title"');
  });
});
