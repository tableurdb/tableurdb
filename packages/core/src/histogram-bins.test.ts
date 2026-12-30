import { describe, expect, it } from "vitest";
import type { MeasuredColumn } from "./aggregate-display";
import { binLabels } from "./histogram-bins";

describe("the names of a histogram's bins", () => {
  it("are each bin's two bounds, the last ending on the greatest value", () => {
    expect(binLabels({ lo: 0, hi: 100 }, 4, undefined, "en")).toEqual([
      "0 – 25",
      "25 – 50",
      "50 – 75",
      "75 – 100",
    ]);
    expect(binLabels({ lo: -10, hi: 10 }, 2, undefined, "en")).toEqual([
      "-10 – 0",
      "0 – 10",
    ]);
    // Thirds do not add up to the greatest value: it is written as it is.
    expect(binLabels({ lo: 0, hi: 1 }, 3, undefined, "en").at(-1)).toBe(
      "0.67 – 1",
    );
  });

  it("keep the decimals that tell two bounds apart, and no more", () => {
    expect(binLabels({ lo: 0, hi: 25 }, 3, undefined, "en")).toEqual([
      "0 – 8.3",
      "8.3 – 16.7",
      "16.7 – 25",
    ]);
    expect(binLabels({ lo: 0.001, hi: 0.002 }, 2, undefined, "en")).toEqual([
      "0.001 – 0.0015",
      "0.0015 – 0.002",
    ]);
    expect(binLabels({ lo: 0, hi: 2_000_000 }, 2, undefined, "en")).toEqual([
      "0 – 1,000,000",
      "1,000,000 – 2,000,000",
    ]);
  });

  it("are written in the reader's language", () => {
    expect(binLabels({ lo: 0, hi: 5 }, 2, undefined, "fr")).toEqual([
      "0 – 2,5",
      "2,5 – 5",
    ]);
  });

  it("are one name when every value is the same", () => {
    expect(binLabels({ lo: 7, hi: 7 }, 12, undefined, "en")).toEqual(["7"]);
    expect(binLabels({ lo: 7.5, hi: 9 }, 1, undefined, "en")).toEqual(["7.5"]);
  });

  const field = (column: Partial<MeasuredColumn>) =>
    ({ config: {}, ...column }) as MeasuredColumn;

  it("are written as the field writes its values", () => {
    const euros = field({
      config: { number: { style: "currency", currency: "EUR", precision: 2 } },
    });
    expect(binLabels({ lo: 0, hi: 3000 }, 2, euros, "en")).toEqual([
      "€0 – €1,500",
      "€1,500 – €3,000",
    ]);
    // Two bounds told apart need more decimals than the field shows.
    const share = field({
      config: { number: { style: "percent", precision: 0 } },
    });
    expect(binLabels({ lo: 0, hi: 1 }, 4, share, "en")[1]).toBe(
      "0.25 % – 0.5 %",
    );
    expect(binLabels({ lo: 12, hi: 12 }, 4, euros, "en")).toEqual(["€12.00"]);
  });

  it("are durations for a field of durations, and for one a lookup brings", () => {
    const took = field({ fieldType: "duration" });
    expect(binLabels({ lo: 0, hi: 10_800 }, 2, took, "en")).toEqual([
      "0:00 – 1:30",
      "1:30 – 3:00",
    ]);
    // Bounds less than a minute apart are told by their seconds.
    expect(binLabels({ lo: 0, hi: 60 }, 2, took, "en")).toEqual([
      "0:00:00 – 0:00:30",
      "0:00:30 – 0:01:00",
    ]);
    const brought = field({ fieldType: "lookup", duration: "h:mm" });
    expect(binLabels({ lo: 3600, hi: 3600 }, 2, brought, "en")).toEqual([
      "1:00",
    ]);
  });
});
