import { describe, expect, it } from "vitest";
import {
  fitsMask,
  isMask,
  maskExample,
  MAX_MASK_LENGTH,
  maskPattern,
} from "./text-mask";

describe("a text field's mask", () => {
  it("takes digits, letters, either, and characters as themselves", () => {
    expect(fitsMask("AA-####", "fr-0012")).toBe(true);
    expect(fitsMask("AA-####", "FR-0012")).toBe(true);
    expect(fitsMask("***", "a1B")).toBe(true);
    expect(fitsMask("\\#-##", "#-42")).toBe(true);
    expect(fitsMask("Ward #", "Ward 3")).toBe(true);
  });

  it("refuses a value too short, too long, or with a character out of place", () => {
    expect(fitsMask("AA-####", "FR-012")).toBe(false);
    expect(fitsMask("AA-####", "FR-00123")).toBe(false);
    expect(fitsMask("AA-####", "F1-0012")).toBe(false);
    expect(fitsMask("AA-####", "FR_0012")).toBe(false);
    // A letter is one from A to Z: an accented one or a digit in another
    // script is not.
    expect(fitsMask("A", "é")).toBe(false);
    expect(fitsMask("#", "٣")).toBe(false);
    expect(fitsMask("Ward #", "ward 3")).toBe(false);
  });

  it("counts a character beyond the basic plane as one", () => {
    expect(fitsMask("*-🙂", "a-🙂")).toBe(true);
    expect(fitsMask("##", "🙂")).toBe(false);
  });

  it("keeps a mask of one slot at least, with nothing left dangling", () => {
    expect(isMask("AA-####")).toBe(true);
    expect(isMask("\\\\")).toBe(true);
    for (const mask of ["", "AA\\", "A".repeat(MAX_MASK_LENGTH + 1), "A\nB"]) {
      expect(isMask(mask)).toBe(false);
    }
  });

  it("keeps a mask up to its longest, and refuses one past it", () => {
    expect(isMask("A".repeat(MAX_MASK_LENGTH))).toBe(true);
    expect(isMask(`${"#".repeat(MAX_MASK_LENGTH - 1)}-`)).toBe(true);
    expect(isMask(`${"#".repeat(MAX_MASK_LENGTH)}-`)).toBe(false);
  });

  it("refuses a control character, and keeps every printable one", () => {
    for (const mask of ["\u0000", "#\t#", "\u001f#", "#\u007f", "A\rB"]) {
      expect(isMask(mask), JSON.stringify(mask)).toBe(false);
    }
    // The first and the last printable characters of the basic range.
    expect(isMask("# ~#")).toBe(true);
    expect(isMask(" ")).toBe(true);
    expect(isMask("~")).toBe(true);
  });

  it("writes itself as an anchored expression whose literals stay literal", () => {
    expect(maskPattern("AA-##.*")).toBe(
      "^[A-Za-z][A-Za-z]-[0-9][0-9]\\.[0-9A-Za-z]$",
    );
    const pattern = new RegExp(maskPattern("(#)"));
    expect(pattern.test("(4)")).toBe(true);
    expect(pattern.test("44")).toBe(false);
  });

  it("writes every printable character as a pattern a Unicode validator reads", () => {
    for (let code = 0x20; code < 0x7f; code += 1) {
      const character = String.fromCharCode(code);
      const mask = "#A*\\".includes(character) ? `\\${character}` : character;
      const pattern = new RegExp(maskPattern(`#${mask}#`), "u");
      expect(pattern.test(`1${character}2`)).toBe(true);
      expect(pattern.test(`1${character === "x" ? "y" : "x"}2`)).toBe(false);
    }
  });
});

describe("a mask, at its edges", () => {
  it("takes neither a sign nor a space where it asks a digit or a letter", () => {
    for (const value of ["-", " ", "é"]) {
      expect(fitsMask("*", value), value).toBe(false);
    }
  });

  it("fits nothing to a mask left dangling, and gives it a pattern of nothing", () => {
    expect(fitsMask("a\\", "a")).toBe(false);
    expect(fitsMask("a\\", "a\\")).toBe(false);
    expect(maskPattern("a\\")).toBe("^$");
  });
});

describe("maskExample", () => {
  it("shows a value that fits, its digits and its letters in order", () => {
    expect(maskExample("AA-####")).toBe("AB-1234");
    expect(maskExample("\\A*** (\\#)")).toBe("A123 (#)");
    expect(maskExample("############")).toBe("123456789012");
  });

  it("fits every mask a field may keep, the longest included", () => {
    for (const mask of [
      "#",
      "A".repeat(MAX_MASK_LENGTH),
      "*".repeat(MAX_MASK_LENGTH),
      "\\\\#é A",
    ]) {
      expect(isMask(mask)).toBe(true);
      expect(fitsMask(mask, maskExample(mask)), mask).toBe(true);
    }
  });
});
