import { describe, expect, it, vi } from "vitest";
import { LeaveGuards, leavesPage, typedOver } from "./leave-guard-model";

describe("leavesPage", () => {
  it("lets a page move between its own steps", () => {
    expect(leavesPage("/b/1/t/2/import", "/b/1/t/2/import")).toBe(false);
    expect(leavesPage("/b/1/t/2/import/", "/b/1/t/2/import")).toBe(false);
  });

  it("says that another address leaves the page", () => {
    expect(leavesPage("/b/1/t/2/automations/a", "/b/1/t/2/automations/b")).toBe(
      true,
    );
    expect(leavesPage("/b/1/t/2/circuit", "/b/1/t/2")).toBe(true);
  });
});

describe("typedOver", () => {
  it("holds a form where something was typed over what is stored", () => {
    expect(typedOver([null, "mail.example.org"], ["", undefined])).toBe(false);
    expect(typedOver([undefined, "mail.example.org"])).toBe(false);
    expect(typedOver(["587", 587], [true, true])).toBe(false);
    expect(typedOver(["mail", "mail.example.org"])).toBe(true);
    expect(typedOver(["", "mail.example.org"])).toBe(true);
    expect(typedOver([null, "a"], ["a secret", ""])).toBe(true);
  });
});

describe("LeaveGuards", () => {
  /** A form of the page, whose question is answered so. */
  const form = (holds: boolean, leaves = true) => ({
    holds: () => holds,
    ask: vi.fn(() => Promise.resolve(leaves)),
  });

  it("lets a page that holds nothing go without a question", async () => {
    const guards = new LeaveGuards();
    expect([guards.holds(), await guards.letGo()]).toEqual([false, true]);
    const saved = form(false, false);
    guards.add(saved);
    expect([guards.holds(), await guards.letGo()]).toEqual([false, true]);
    expect(saved.ask).not.toHaveBeenCalled();
  });

  it("asks once for all a page holds, and keeps it where they stay", async () => {
    const guards = new LeaveGuards();
    const [first, second] = [form(true, false), form(true)];
    guards.add(form(false));
    const gone = guards.add(first);
    guards.add(second);
    expect([guards.holds(), await guards.letGo()]).toEqual([true, false]);
    expect(second.ask).not.toHaveBeenCalled();
    // A form that left the screen is no longer asked.
    gone();
    expect(await guards.letGo()).toBe(true);
    expect(first.ask).toHaveBeenCalledTimes(1);
  });
});
