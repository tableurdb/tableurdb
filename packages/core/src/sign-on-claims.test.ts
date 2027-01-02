import { describe, expect, it } from "vitest";
import {
  claimValues,
  plainLowerCase,
  providedAddress,
  signOnClaimSchema,
} from "./sign-on-claims";

describe("plainLowerCase", () => {
  it("lowers A to Z, and leaves every other letter itself", () => {
    expect(plainLowerCase("Kate.ZOE@Example.ORG")).toBe("kate.zoe@example.org");
    // U+212A and U+0130, whose lower case may be a k and an i.
    expect(plainLowerCase("\u212aATE \u0130 É")).toBe("\u212aate \u0130 É");
  });
});

describe("providedAddress", () => {
  it("reads an address in lower case, the spaces around it left out", () => {
    expect(providedAddress(" Kate@Example.org ")).toBe("kate@example.org");
    const long = `${"k".repeat(64)}@${"a".repeat(176)}.example.org`;
    expect(long).toHaveLength(253);
    expect(providedAddress(long)).toBe(long);
  });

  it("is none for a text a sign-up would refuse, read as it came", () => {
    for (const raw of [
      "",
      "kate",
      "kate x@example.org",
      "kate@example",
      `${"k".repeat(64)}@${"a".repeat(178)}.example.org`,
      // U+212A, whose lower case is a k.
      "\u212aate@example.org",
    ]) {
      expect(providedAddress(raw), raw).toBeNull();
    }
  });
});

describe("signOnClaimSchema", () => {
  it("takes a short name and a provider's URI", () => {
    for (const name of [
      "department",
      "https://example.org/claims/ward",
      "urn:oid:2.5.4.11",
      "x".repeat(200),
    ]) {
      expect(signOnClaimSchema.safeParse(name).success).toBe(true);
    }
  });

  it("refuses an empty name, a space, a control character, a long one", () => {
    for (const name of [
      "",
      "two words",
      "ward\n",
      "sérvice",
      "x".repeat(201),
    ]) {
      expect(signOnClaimSchema.safeParse(name).success).toBe(false);
    }
  });
});

describe("claimValues", () => {
  it("reads a text, a number, and a list of them", () => {
    expect(claimValues(" North ")).toEqual(["North"]);
    expect(claimValues(42)).toEqual(["42"]);
    expect(claimValues(["North", "South", 7])).toEqual(["North", "South", "7"]);
  });

  it("keeps each value once, in the provider's order", () => {
    expect(claimValues(["South", "North", "South", " North "])).toEqual([
      "South",
      "North",
    ]);
  });

  it("reads nothing from what is no text", () => {
    for (const said of [
      undefined,
      null,
      true,
      "",
      "   ",
      { ward: "North" },
      Number.NaN,
      [["North"]],
      [null, {}, false],
    ]) {
      expect(claimValues(said)).toEqual([]);
    }
  });

  it("leaves out a value too long to keep, never its beginning", () => {
    expect(claimValues(["x".repeat(201), "North"])).toEqual(["North"]);
    expect(claimValues("x".repeat(200))).toEqual(["x".repeat(200)]);
  });

  it("stops at what an account holds", () => {
    const many = Array.from({ length: 25 }, (_, index) => `ward-${index}`);
    expect(claimValues(many)).toEqual(many.slice(0, 20));
    // Twenty of the longest are what an account's values hold together.
    const long = Array.from({ length: 21 }, (_, index) =>
      `${index}`.padStart(2, "0").padEnd(200, "x"),
    );
    expect(claimValues(long)).toEqual(long.slice(0, 20));
    expect(claimValues(long).join("")).toHaveLength(4_000);
  });
});
