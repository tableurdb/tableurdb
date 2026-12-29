import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { accentPattern, folded } from "./accents";

const finds = (typed: string, text: string) =>
  new RegExp(accentPattern(typed), "iu").test(text);

describe("accentPattern", () => {
  it.each([
    ["societe", "Société Générale"],
    ["SOCIÉTÉ", "societe"],
    ["muller", "Müller"],
    ["lodz", "Łódź"],
    ["kobenhavn", "København"],
    ["ankara", "ANKARA"],
    ["nguyen", "Nguyễn"],
    ["oeuvre", "Œuvre"],
    ["œuvre", "oeuvre"],
    ["strasse", "Straße"],
    ["straße", "STRASSE"],
    ["massstab", "Maßstab"],
    ["sß", "SSS"],
    ["\u{2f800}", "\u{2f800}"],
    ["laetitia", "Lætitia"],
    ["a.b (c) [d]", "A.B (C) [D]"],
    ["東京", "東京都"],
    ["й", "Йод"],
    ["οδοσ", "οδος"],
    ["οδος", "ΟΔΟΣ"],
    ["ǆ", "ǅ"],
    ["ǅ", "Ǆ"],
    ["10 kΩ", "10 k\u2126"],
    ["10 k\u2126", "10 kω"],
    ["å", "5 \u212b"],
    ["300 k", "300 \u212a"],
    ["ϑ", "ϑ"],
  ])("finds, for %s, %s", (typed, text) => {
    expect(finds(typed, text)).toBe(true);
    // Accents may be written apart from their letters, on either side.
  });

  it("reads an accent written apart from its Latin letter, on either side", () => {
    expect(finds("société".normalize("NFD"), "Societe")).toBe(true);
    expect(finds("masstab".normalize("NFD"), "Maßtab")).toBe(true);
    expect(finds("société", "Société".normalize("NFD"))).toBe(true);
    expect(finds("nguyen", "Nguyễn".normalize("NFD"))).toBe(true);
  });

  it.each([
    ["societe", "Societal"],
    ["os", "œs"],
    ["и", "й"],
    ["か", "が"],
    ["a.b", "axb"],
    ["s", "ß"],
    ["e", "œ"],
  ])("does not find, for %s, %s", (typed, text) => {
    expect(finds(typed, text)).toBe(false);
  });

  it("finds any text by itself, its accents or its case changed", async () => {
    await fc.assert(
      fc.property(fc.string({ unit: "grapheme", minLength: 1 }), (text) => {
        expect(finds(text, text)).toBe(true);
      }),
    );
    const letters = fc.string({
      unit: fc.constantFrom(...Array.from("abcdeéèêiîoôöuüycçnñsß œæł'-.")),
      minLength: 1,
    });
    await fc.assert(
      fc.property(letters, (text) => {
        expect(finds(text, text.toUpperCase())).toBe(true);
        expect(finds(folded(text), text)).toBe(true);
        expect(finds(text, folded(text))).toBe(true);
      }),
    );
  });

  it("reads the accents of two letters it joins, typed apart from them", () => {
    for (const name of ["Chloé", "Noël", "Raphaël", "Gaëlle", "Søren"]) {
      const apart = name.normalize("NFD");
      expect(finds(apart, name), name).toBe(true);
      expect(finds(apart, folded(name)), name).toBe(true);
      expect(finds(name, apart), name).toBe(true);
    }
  });

  it("reads an accent on two letters written as one", () => {
    for (const typed of ["ǽ", "ae", "æ", "ǽ".normalize("NFD")]) {
      for (const text of ["Ǽ", "Ǽ".normalize("NFD"), "ǣ", "Æ", "áe"]) {
        expect(finds(typed, text), `${typed}, ${text}`).toBe(true);
      }
    }
  });

  it("stays short enough to be sent for each word", () => {
    expect(accentPattern("anticonstitutionnellement").length).toBeLessThan(
      6_000,
    );
  });
});

describe("folded", () => {
  it("puts case and accents aside", () => {
    expect(folded("Sécurité ÇA")).toBe("securite ca");
  });
});
