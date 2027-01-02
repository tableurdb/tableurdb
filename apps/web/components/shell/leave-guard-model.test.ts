import { describe, expect, it } from "vitest";
import { leavesPage, typedOver } from "./leave-guard-model";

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
