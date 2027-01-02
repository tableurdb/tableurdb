import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vitest";
import { exportLacks, type Job } from "./jobs";

const told = (result: Record<string, unknown>) =>
  exportLacks({ result } as unknown as Job);

describe("what an export could not keep", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("is nothing for a file that is whole", () => {
    expect(told({ rows: 12 })).toBeUndefined();
    expect(told({ files: 3, missing: 0 })).toBeUndefined();
  });

  it("is the files gone from storage, or the texts a workbook cut", () => {
    expect(told({ files: 3, missing: 1 })).toBe(
      "1 file is no longer in storage",
    );
    expect(told({ rows: 12, cut: 1 })).toBe(
      "1 text was cut at 32,767 characters, the most a workbook's cell holds",
    );
    expect(told({ rows: 12, cut: 2 })).toMatch(/^2 texts were cut at /);
  });
});
