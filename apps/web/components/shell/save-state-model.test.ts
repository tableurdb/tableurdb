import { describe, expect, it } from "vitest";
import {
  begun,
  dropped,
  ended,
  saves,
  type SaveMark,
  type SaveMarks,
} from "./save-state-model";

const none: SaveMarks = new Map();
const mark = (key: string, status: SaveMark["status"]): SaveMark => ({
  key,
  status,
  at: status === "saved" ? new Date("2026-03-02T09:30:00Z") : null,
  refusal: status === "error" ? "Refused" : null,
});
const said = (marks: SaveMarks) =>
  Object.fromEntries([...marks].map(([key, { status }]) => [key, status]));

describe("where a settings page says it saved", () => {
  it("says it beside the controls that asked, and nowhere else", () => {
    const from = mark("banner", "saving");
    const during = begun(none, from);
    expect(said(during)).toEqual({ banner: "saving" });
    expect(saves(during)).toBe(true);
    const after = ended(during, from, mark("banner", "saved"));
    expect(said(after)).toEqual({ banner: "saved" });
    expect(saves(after)).toBe(false);
    expect(saves(none)).toBe(false);
  });

  it("no longer says how the one before went once another begins", () => {
    for (const status of ["saved", "error"] as const) {
      const before = new Map([["banner", mark("banner", status)]]);
      const next = begun(before, mark("locale", "saving"));
      expect(said(next)).toEqual({ locale: "saving" });
    }
  });

  it("keeps a refusal when a slower save begun before it goes through", () => {
    const slow = mark("trail", "saving");
    const refused = mark("addresses", "saving");
    let marks = begun(begun(none, slow), refused);
    marks = ended(marks, refused, mark("addresses", "error"));
    marks = ended(marks, slow, mark("trail", "saved"));
    expect(said(marks)).toEqual({ trail: "saved", addresses: "error" });
  });

  it("keeps the refusal of either of two saves of the same controls", () => {
    const first = mark("sessions", "saving");
    const second = mark("sessions", "saving");
    const both = begun(begun(none, first), second);
    const error = mark("sessions", "error");
    const saved = mark("sessions", "saved");
    // The first is refused, then the second goes through; and the reverse.
    expect(said(ended(ended(both, first, error), second, saved))).toEqual({
      sessions: "error",
    });
    expect(said(ended(ended(both, second, error), first, saved))).toEqual({
      sessions: "error",
    });
    // The first alone has gone through: the second is still on its way.
    expect(said(ended(both, first, saved))).toEqual({ sessions: "saving" });
  });

  it("says no more of what was refused once it is dropped", () => {
    const marks = new Map([
      ["banner", mark("banner", "error")],
      ["locale", mark("locale", "saving")],
    ]);
    expect(said(dropped(marks, "banner"))).toEqual({ locale: "saving" });
    expect(said(dropped(marks, "other"))).toEqual(said(marks));
  });
});
