import { madeNames } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { copyName } from "./copy-name";

describe("copyName", () => {
  const names = madeNames("en");

  it("takes a name none of those beside it has", () => {
    expect(copyName("Tell sales", ["Tell sales"], names, 100)).toBe(
      "Tell sales (copy)",
    );
    expect(
      copyName(
        "Tell sales",
        ["Tell sales", "Tell sales (copy)", "Tell sales (copy 2)"],
        names,
        100,
      ),
    ).toBe("Tell sales (copy 3)");
    expect(copyName("Prévenir", [], madeNames("fr"), 100)).toBe(
      "Prévenir (copie)",
    );
  });

  it("keeps to the longest name, and still says it is a copy", () => {
    const long = "a".repeat(100);
    const first = copyName(long, [long], names, 80);
    expect(first).toHaveLength(80);
    expect(first.endsWith("a (copy)")).toBe(true);
    const second = copyName(long, [long, first], names, 80);
    expect(second).toHaveLength(80);
    expect(second.endsWith("a (copy 2)")).toBe(true);
  });
});
