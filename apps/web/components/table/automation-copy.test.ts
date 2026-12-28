import { madeNames } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { copyName } from "./automation-copy";

describe("copyName", () => {
  const names = madeNames("en");

  it("takes a name none of the table's automations has", () => {
    expect(copyName("Tell sales", ["Tell sales"], names)).toBe(
      "Tell sales (copy)",
    );
    expect(
      copyName(
        "Tell sales",
        ["Tell sales", "Tell sales (copy)", "Tell sales (copy 2)"],
        names,
      ),
    ).toBe("Tell sales (copy 3)");
    expect(copyName("Prévenir", [], madeNames("fr"))).toBe("Prévenir (copie)");
  });

  it("keeps to the longest name, and still says it is a copy", () => {
    const long = "a".repeat(100);
    const first = copyName(long, [long], names);
    expect(first).toHaveLength(100);
    expect(first.endsWith("a (copy)")).toBe(true);
    const second = copyName(long, [long, first], names);
    expect(second).toHaveLength(100);
    expect(second.endsWith("a (copy 2)")).toBe(true);
  });
});
