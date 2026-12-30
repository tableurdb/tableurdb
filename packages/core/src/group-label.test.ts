import { describe, expect, it } from "vitest";
import { groupLabel, type GroupVoice } from "./group-label";

const voice: GroupVoice = {
  locale: "en",
  people: new Map([
    ["u1", { displayName: "Ada" }],
    ["u2", { displayName: "Grace" }],
  ]),
  state: (key) => `state ${key}`,
  none: "No value",
  quarter: (place, year) => `Q${String(place)} ${year}`,
};
const label = (
  key: string | null,
  group: Parameters<typeof groupLabel>[1],
  more: Partial<GroupVoice> = {},
) => groupLabel(key, group, { ...voice, ...more });

describe("a group's key, as people read it", () => {
  it("names the rows that hold nothing, whatever the field", () => {
    for (const fieldType of ["user", "date", "boolean", null]) {
      expect(label(null, { fieldType })).toBe("No value");
    }
  });

  it("names people, and a state by its circuit", () => {
    expect(label("u1", { fieldType: "user" })).toBe("Ada");
    expect(label("u1,u2", { fieldType: "user" })).toBe("Ada, Grace");
    expect(label("gone", { fieldType: "user" })).toBe("?");
    expect(label("sent", { fieldType: "row_state" })).toBe("state sent");
  });

  it("reads a box as yes or no, a formula's as well", () => {
    expect(label("true", { fieldType: "boolean" })).toBe("Yes");
    expect(
      label("false", {
        fieldType: "formula",
        column: { kind: "boolean", config: {} },
      }),
    ).toBe("No");
    expect(label("1", { fieldType: "boolean" })).toBe("1");
  });

  it("writes a day out, and a period by its name", () => {
    expect(label("2026-05-04", { fieldType: "date" })).toBe("4 May 2026");
    expect(label("2026-05-01", { fieldType: "date", span: "month" })).toBe(
      "May 2026",
    );
    expect(
      label("2026-04-01", { fieldType: "datetime", span: "quarter" }),
    ).toBe("Q2 2026");
    // A text that looks like one is a text.
    expect(label("2026-05-04", { fieldType: "single_line_text" })).toBe(
      "2026-05-04",
    );
    expect(label("soon", { fieldType: "date" })).toBe("soon");
  });

  it("writes a number as its field does", () => {
    const column = {
      kind: "number",
      config: { number: { style: "currency", currency: "EUR" } },
    } as const;
    expect(label("1200.5", { fieldType: "number", column })).toBe("€1,200.50");
    expect(label("1200.5", { fieldType: "single_line_text" })).toBe("1200.5");
  });
});
