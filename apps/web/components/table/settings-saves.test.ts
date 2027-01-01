import { applyViewConfigPatch, type ViewConfigPatch } from "@tableurdb/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewConfig } from "../../lib/types";
import { hasUnsentChanges } from "../../lib/unsent-changes";
import { type AroundSaves, SettingsSaves } from "./settings-saves";
import { patchOf } from "./view-patch";
import type { ViewPatch } from "./view-toolbar";

const lost = () => new TypeError("Failed to fetch");
const refusal = () =>
  Object.assign(new Error("no"), {
    data: { reason: { code: "access_denied" } },
  });

/** A view stored on a server, whose answers a test decides. */
function view(stored: ViewConfig = {}) {
  const server = {
    stored,
    /** What the next changes meet, in their order; then all are stored. */
    meets: [] as (() => unknown)[],
    sent: [] as ViewConfigPatch[],
  };
  const told: string[] = [];
  const around: AroundSaves = {
    send: (patch) => {
      server.sent.push(patch);
      const fails = server.meets.shift();
      if (fails) return Promise.reject(fails() as Error);
      server.stored = applyViewConfigPatch(server.stored, patch) as ViewConfig;
      return Promise.resolve();
    },
    readAgain: () => Promise.resolve(),
    saved: (change) => told.push(`saved ${Object.keys(change).join()}`),
    refused: (change) => told.push(`refused ${Object.keys(change).join()}`),
    waits: (change) => told.push(`waits ${Object.keys(change).join()}`),
    done: () => told.push("done"),
  };
  const saves = new SettingsSaves();
  /** A change made over what is stored and the changes given before it. */
  const save = (drawn: ViewPatch, shown: ViewConfig = server.stored) =>
    saves.save("v", around, patchOf(drawn, shown));
  return { server, told, around, saves, save };
}

describe("the saves of a view's settings", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends what was not answered before the next change, and holds the page", async () => {
    const { server, told, save } = view();
    server.meets = [lost];
    await save({ rowHeight: "tall" });
    expect(told).toEqual(["waits rowHeight"]);
    expect(hasUnsentChanges()).toBe(true);
    // Not answered either: both wait, as one.
    server.meets = [lost];
    await save({ hideWeekends: true });
    expect(server.sent).toHaveLength(2);
    expect(told.at(-1)).toBe("waits rowHeight,hideWeekends");
    await save({ calendarScale: "week" });
    expect(server.stored).toEqual({
      rowHeight: "tall",
      hideWeekends: true,
      calendarScale: "week",
    });
    expect(told.at(-1)).toBe("done");
    expect(hasUnsentChanges()).toBe(false);
  });

  it("sends what waits alone when asked again", async () => {
    const { server, told, around, saves, save } = view();
    server.meets = [lost];
    await save({ rowHeight: "tall" });
    await saves.save("v", around);
    expect(server.stored).toEqual({ rowHeight: "tall" });
    expect(told).toEqual(["waits rowHeight", "saved rowHeight", "done"]);
    await saves.save("v", around);
    expect(server.sent).toHaveLength(2);
  });

  it("takes back what is refused, and it alone", async () => {
    const { server, told, save } = view();
    server.meets = [lost];
    await save({ rowHeight: "tall" });
    server.meets = [refusal];
    await save({ hideWeekends: true });
    expect(told).toEqual([
      "waits rowHeight",
      "refused rowHeight",
      "saved hideWeekends",
      "done",
    ]);
    expect(server.stored).toEqual({ hideWeekends: true });
    expect(hasUnsentChanges()).toBe(false);
  });

  it("sends a form's settings one by one, over those set meanwhile", async () => {
    const { server, save } = view({ form: { description: "Old" } });
    server.meets = [lost];
    const title = { form: { description: "Old", title: "Cakes" } };
    await save(title);
    // Someone else sets the form; what is drawn here does not say it.
    server.stored = { form: { submitLabel: "Order", description: "New" } };
    await save({ form: { ...title.form, allowAnother: false } }, title);
    expect(server.stored).toEqual({
      form: {
        submitLabel: "Order",
        description: "New",
        title: "Cakes",
        allowAnother: false,
      },
    });
    // Emptied, a setting goes.
    const shown = server.stored;
    await save({ form: { ...shown.form, title: undefined } });
    expect(server.stored.form?.title).toBeUndefined();
    expect(server.stored.form?.submitLabel).toBe("Order");
  });

  it("forgets what waits once it is given up", async () => {
    const { server, around, saves, save } = view();
    server.meets = [lost];
    await save({ rowHeight: "tall" });
    saves.drop("v");
    expect(hasUnsentChanges()).toBe(false);
    await saves.save("v", around);
    expect(server.sent).toHaveLength(1);
  });
});
