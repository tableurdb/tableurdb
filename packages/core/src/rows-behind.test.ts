import { describe, expect, it } from "vitest";
import { rowsBehindSchema } from "./rows-behind";

const reads = (value: unknown) => rowsBehindSchema.safeParse(value).success;

describe("rowsBehindSchema", () => {
  it("takes two groups, a bin and a filter", () => {
    expect(reads({})).toBe(true);
    expect(
      reads({
        filter: {
          conjunction: "and",
          conditions: [{ column: "region", op: "is", value: "north" }],
        },
        groups: [
          { column: "sold", span: "month", keys: ["2026-06-01"] },
          { column: "region", keys: ["north", null] },
        ],
        bin: { column: "amount", lo: 0, hi: 1, bins: 2, at: 1 },
      }),
    ).toBe(true);
  });

  it("refuses a third group, a group of nothing, and an unknown span", () => {
    const group = { column: "region", keys: ["north"] };
    expect(reads({ groups: [group, group, group] })).toBe(false);
    expect(reads({ groups: [{ column: "region", keys: [] }] })).toBe(false);
    expect(reads({ groups: [{ ...group, span: "decade" }] })).toBe(false);
    expect(reads({ groups: [{ ...group, keys: [3] }] })).toBe(false);
    expect(reads({ groups: [group], more: 1 })).toBe(false);
  });

  it("refuses a bin past its histogram, and bounds that are none", () => {
    const bin = { column: "amount", lo: 0, hi: 1, bins: 2, at: 1 };
    expect(reads({ bin: { ...bin, at: 2 } })).toBe(false);
    expect(reads({ bin: { ...bin, at: -1 } })).toBe(false);
    expect(reads({ bin: { ...bin, lo: 2 } })).toBe(false);
    expect(reads({ bin: { ...bin, hi: Infinity } })).toBe(false);
    expect(reads({ bin: { ...bin, bins: 0, at: 0 } })).toBe(false);
  });
});
