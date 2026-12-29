import { describe, expect, it } from "vitest";
import { LOCALES } from "./locales";
import {
  acceptedLocale,
  copyName,
  madeNames,
  restoredBaseName,
} from "./made-names";
import { labelSchema, NAME_CHARS } from "./names";

describe("made names", () => {
  it("names a grid, a copy, and an automation's reason per language", () => {
    expect(madeNames().grid).toBe("Grid");
    expect(madeNames("fr").grid).toBe("Grille");
    expect(madeNames("en").copy("Sales")).toBe("Sales (copy)");
    expect(madeNames("en").copy("Sales", 2)).toBe("Sales (copy 2)");
    expect(madeNames("fr").copy("Ventes", 3)).toBe("Ventes (copie 3)");
    expect(madeNames("fr").automation("Relance")).toBe(
      "Automatisation «\u00a0Relance\u00a0»",
    );
  });

  it("names a copy as nothing there is named, in a name's length", () => {
    const en = madeNames("en");
    expect(copyName(en, "Sales")).toBe("Sales (copy)");
    expect(
      copyName(en, "Sales", new Set(["Sales (copy)", "Sales (copy 2)"])),
    ).toBe("Sales (copy 3)");
    for (const locale of LOCALES) {
      const names = madeNames(locale);
      const taken = new Set<string>();
      // A dozen copies of the longest name there is, each its own.
      for (let copies = 0; copies < 12; copies += 1) {
        const made = copyName(names, "é".repeat(NAME_CHARS), taken);
        expect(labelSchema.parse(made), locale).toBe(made);
        expect(made).toHaveLength(NAME_CHARS);
        taken.add(made);
      }
      expect(taken.size).toBe(12);
      const restored = restoredBaseName(names, "é".repeat(NAME_CHARS));
      expect(labelSchema.parse(restored), locale).toBe(restored);
      expect(restored.endsWith(names.restored(""))).toBe(true);
    }
    // Cut at a space, the name leaves one before the words, not two.
    expect(copyName(en, `${"a".repeat(72)} bcdefgh`)).toBe(
      `${"a".repeat(72)} (copy)`,
    );
  });

  it("takes the first language an Accept-Language header prefers", () => {
    expect(acceptedLocale("fr")).toBe("fr");
    expect(acceptedLocale("fr-CH,fr;q=0.9,en;q=0.8")).toBe("fr");
    expect(acceptedLocale("de-DE,de;q=0.9,en;q=0.8,fr;q=0.7")).toBe("de");
    expect(acceptedLocale("de-AT")).toBe("de");
    expect(acceptedLocale("es-MX,en;q=0.5")).toBe("es");
    expect(acceptedLocale("pt-BR,en;q=0.8")).toBe("pt");
    expect(acceptedLocale("en;q=0.5, fr;q=0.8")).toBe("fr");
    expect(acceptedLocale("EN-gb")).toBe("en");
    expect(acceptedLocale("fr;q=0, en")).toBe("en");
  });

  it("says nothing when no language it writes is accepted", () => {
    expect(acceptedLocale(undefined)).toBeUndefined();
    expect(acceptedLocale("")).toBeUndefined();
    expect(acceptedLocale("*")).toBeUndefined();
    expect(acceptedLocale("it, ja;q=0.5")).toBeUndefined();
    expect(acceptedLocale("xx")).toBeUndefined();
  });
});

describe("made names, each language whole", () => {
  it("writes every name in English, and every one in French", () => {
    const en = madeNames("en");
    expect([
      en.locale,
      en.grid,
      en.field,
      en.name,
      en.view,
      en.account,
    ]).toEqual(["en", "Grid", "Field", "Name", "View", "Account"]);
    expect([en.copy("Plan"), en.copy("Plan", 2), en.restored("Plan")]).toEqual([
      "Plan (copy)",
      "Plan (copy 2)",
      "Plan (restored)",
    ]);
    expect(en.automation("Close")).toBe("Automation “Close”");
    const fr = madeNames("fr");
    expect([
      fr.locale,
      fr.grid,
      fr.field,
      fr.name,
      fr.view,
      fr.account,
    ]).toEqual(["fr", "Grille", "Champ", "Nom", "Vue", "Compte"]);
    expect([fr.copy("Plan"), fr.copy("Plan", 2), fr.restored("Plan")]).toEqual([
      "Plan (copie)",
      "Plan (copie 2)",
      "Plan (restaurée)",
    ]);
    expect(fr.automation("Clore")).toBe("Automatisation «\u00a0Clore\u00a0»");
    const de = madeNames("de");
    expect([
      de.locale,
      de.grid,
      de.field,
      de.name,
      de.view,
      de.account,
    ]).toEqual(["de", "Raster", "Feld", "Name", "Ansicht", "Konto"]);
    expect([de.copy("Plan"), de.copy("Plan", 2), de.restored("Plan")]).toEqual([
      "Plan (Kopie)",
      "Plan (Kopie 2)",
      "Plan (wiederhergestellt)",
    ]);
    expect(de.automation("Schließen")).toBe("Automatisierung „Schließen“");
    const es = madeNames("es");
    expect([
      es.locale,
      es.grid,
      es.field,
      es.name,
      es.view,
      es.account,
    ]).toEqual(["es", "Cuadrícula", "Campo", "Nombre", "Vista", "Cuenta"]);
    expect(es.copy("Plan", 2)).toBe("Plan (copia 2)");
    expect(es.automation("Cerrar")).toBe("Automatización «Cerrar»");
    const pt = madeNames("pt");
    expect([
      pt.locale,
      pt.grid,
      pt.field,
      pt.name,
      pt.view,
      pt.account,
    ]).toEqual(["pt", "Grelha", "Campo", "Nome", "Vista", "Conta"]);
    expect(pt.copy("Plano")).toBe("Plano (cópia)");
    expect(pt.restored("Plano")).toBe("Plano (restaurada)");
    expect(pt.automation("Fechar")).toBe("Automatização «Fechar»");
  });
});

describe("the language a header prefers, at its edges", () => {
  it("keeps the header's order between equal weights", () => {
    expect(acceptedLocale("en,fr")).toBe("en");
    expect(acceptedLocale("fr,en")).toBe("fr");
    expect(acceptedLocale("de,fr,en")).toBe("de");
    expect(acceptedLocale("it,en,fr")).toBe("en");
    expect(acceptedLocale("it,fr,en")).toBe("fr");
  });

  it("leaves out a language of weight 0", () => {
    expect(acceptedLocale("fr;q=0")).toBeUndefined();
    expect(acceptedLocale("fr;q=0,en;q=0.1")).toBe("en");
  });

  it("reads a weight with spaces around its parts, and nothing else as one", () => {
    for (const header of [
      "fr; q=0.1,en;q=0.5",
      "fr;q =0.1,en;q=0.5",
      "fr;q= 0.1,en;q=0.5",
      "fr;q=0.1 ;level=1,en;q=0.5",
      "fr;level=1;q=0.1,en;q=0.5",
    ]) {
      expect(acceptedLocale(header), header).toBe("en");
    }
    // Not a weight: the language keeps weight 1.
    for (const header of [
      "fr;xq=0.1,en;q=0.5",
      "fr;q=0.1x,en;q=0.5",
      "fr;level=1,en;q=0.5",
    ]) {
      expect(acceptedLocale(header), header).toBe("fr");
    }
    expect(acceptedLocale("en;q=0.1, fr ;q=0.9")).toBe("fr");
  });

  it("reads the first 20 languages a header names, no more", () => {
    const others = Array.from({ length: 19 }, () => "it");
    expect(acceptedLocale([...others, "fr"].join(","))).toBe("fr");
    expect(acceptedLocale([...others, "it", "fr"].join(","))).toBeUndefined();
  });
});
