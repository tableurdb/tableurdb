import { applyViewConfigPatch } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  changed,
  filterAside,
  givenUp,
  left,
  NONE_UNSTORED,
  settled,
  trying,
  unstoredOf,
  waits,
} from "./unstored-settings";

const byName = [{ column: "name", direction: "asc" as const }];
const byDate = [{ column: "date", direction: "desc" as const }];

describe("what a page holds of its views beyond what is stored", () => {
  it("holds a change until it is stored or refused, and one made since", () => {
    let held = changed(NONE_UNSTORED, "v", { sort: byName });
    held = changed(held, "v", { rowHeight: "tall" });
    expect(unstoredOf(held, "v")).toEqual({ sort: byName, rowHeight: "tall" });
    held = changed(held, "v", { sort: byDate });
    expect(unstoredOf(settled(held, "v", { sort: byName }), "v")).toEqual({
      sort: byDate,
      rowHeight: "tall",
    });
    expect(unstoredOf(settled(held, "v", { sort: byDate }), "v")).toEqual({
      rowHeight: "tall",
    });
    // Another view, one named like what every object has included.
    expect(unstoredOf(held, "other")).toEqual({});
    expect(unstoredOf(held, "constructor")).toEqual({});
  });

  it("takes up what someone else stores of a form while a text of it waits", () => {
    let held = changed(NONE_UNSTORED, "v", { form: { title: "Pies" } });
    held = changed(held, "v", { form: { submitLabel: null } });
    expect(
      applyViewConfigPatch(
        { form: { title: "Cakes", submitLabel: "Order", allowAnother: false } },
        unstoredOf(held, "v"),
      ),
    ).toEqual({ form: { title: "Pies", allowAnother: false } });
    held = settled(held, "v", { form: { title: "Pies" } });
    expect(unstoredOf(held, "v")).toEqual({ form: { submitLabel: null } });
  });

  it("sets a view's own filter aside for its reader, who may give that up", () => {
    const held = filterAside(NONE_UNSTORED, "v");
    expect(unstoredOf(held, "v")).toEqual({ filtersDisabled: true });
    // Kept when the page goes to another view: nobody else is changed.
    expect(unstoredOf(left(held, "v"), "v")).toEqual({ filtersDisabled: true });
    expect(unstoredOf(givenUp(held, "v"), "v")).toEqual({});
  });

  it("forgets a view left, unless it was set for its reader alone", () => {
    const held = changed(NONE_UNSTORED, "v", { sort: byName });
    expect(unstoredOf(left(held, "v"), "v")).toEqual({});
    const alone = trying(held, "v", true);
    expect(unstoredOf(left(alone, "v"), "v")).toEqual({ sort: byName });
    // Saved for everyone: from then on, a view like another.
    expect(unstoredOf(left(trying(alone, "v", false), "v"), "v")).toEqual({});
  });

  it("keeps on a view left what waits to be sent again", () => {
    let held = changed(NONE_UNSTORED, "v", { sort: byName, rowHeight: "tall" });
    held = left(waits(held, "v", { sort: byName }), "v");
    expect(unstoredOf(held, "v")).toEqual({ sort: byName });
    // Sent, it is stored; set for oneself alone, it waits no more.
    expect(unstoredOf(settled(held, "v", { sort: byName }), "v")).toEqual({});
    const sent = settled(held, "v", { sort: byName });
    expect(
      unstoredOf(left(changed(sent, "v", { sort: byDate }), "v"), "v"),
    ).toEqual({});
    const alone = trying(held, "v", true);
    expect(unstoredOf(left(trying(alone, "v", false), "v"), "v")).toEqual({});
  });

  it("goes back to what is stored once given up, that view alone", () => {
    let held = trying(NONE_UNSTORED, "v", true);
    held = trying(changed(held, "v", { sort: byName }), "w", true);
    held = givenUp(changed(held, "w", { sort: byDate }), "v");
    expect(unstoredOf(held, "v")).toEqual({});
    expect([...held.tried]).toEqual(["w"]);
    expect(unstoredOf(held, "w")).toEqual({ sort: byDate });
  });
});
