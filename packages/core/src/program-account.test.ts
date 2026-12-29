import { describe, expect, it } from "vitest";
import {
  assertPersonAddress,
  isProgramAddress,
  programAddress,
} from "./program-account";

describe("a program's address", () => {
  it("says its name, and tells it from another of the same name", () => {
    expect(programAddress("Stock sync", "1a2b3c")).toBe(
      "stock-sync-1a2b3c@programs.invalid",
    );
    expect(programAddress("  Élan & Cie : reçus ", "1a2b3c")).toBe(
      "elan-cie-recus-1a2b3c@programs.invalid",
    );
  });

  it("holds for a name with none of an address's letters, and a long one", () => {
    expect(programAddress("在庫", "1a2b3c")).toBe(
      "program-1a2b3c@programs.invalid",
    );
    const long = programAddress(`${"a".repeat(39)} b`, "1a2b3c");
    expect(long).toBe(`${"a".repeat(39)}-1a2b3c@programs.invalid`);
  });

  it("is told from a person's", () => {
    expect(isProgramAddress(programAddress("Stock", "1"))).toBe(true);
    expect(isProgramAddress(" STOCK-1@Programs.Invalid ")).toBe(true);
    expect(isProgramAddress("ada@example.org")).toBe(false);
    expect(isProgramAddress("programs.invalid@example.org")).toBe(false);
    expect(isProgramAddress("ada@notprograms.invalid")).toBe(false);
  });

  it("is refused to a person, and any other address is not", () => {
    expect(() => assertPersonAddress("ada@programs.invalid")).toThrow(
      expect.objectContaining({ code: "program_account" }),
    );
    expect(() => assertPersonAddress("ada@example.org")).not.toThrow();
  });
});
