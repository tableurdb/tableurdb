import { describe, expect, it } from "vitest";
import { commandScore, foundInAbout } from "./command";

describe("commandScore", () => {
  it("keeps an option whose text holds what was typed", () => {
    expect(commandScore("Invoices Sales", "inv")).toBeGreaterThan(0);
  });

  it("leaves out an option whose text does not hold it", () => {
    expect(commandScore("Invoices Sales", "zzz")).toBe(0);
  });

  it("leaves out letters that are only scattered through the text", () => {
    expect(
      commandScore("a bc de fgh ij klm no pqr st uvw xy z", "acfiknqtwz"),
    ).toBe(0);
    expect(
      commandScore(
        "administration admin Security Policy password session timeout",
        "Martin",
      ),
    ).toBe(0);
  });

  it("sets case and accents aside", () => {
    expect(commandScore("Inès Martin", "ines")).toBeGreaterThan(0);
  });

  it("takes several words in any order, each the start of one", () => {
    const apart = commandScore("Sales CRM Contacts", "contacts sal");
    expect(apart).toBeGreaterThan(0);
    expect(apart).toBeLessThan(commandScore("Sales CRM Contacts", "sales crm"));
    expect(commandScore("Sales CRM Contacts", "sales tacts")).toBe(0);
  });

  it("ranks a start above a word inside the text", () => {
    expect(commandScore("Invoices", "inv")).toBeGreaterThan(
      commandScore("Sales invoices", "inv"),
    );
  });

  it("keeps an option found elsewhere, after the poorest match", () => {
    const found = commandScore("row 1", "zzz", ["tdb:found"]);
    expect(found).toBeGreaterThan(0);
    const poor = commandScore("Sales invoices", "inv");
    expect(poor).toBeGreaterThan(0);
    expect(found).toBeLessThan(poor);
  });

  it("keeps an option by its description, after every name and before a row", () => {
    const about = ["tdb:about:What the auditors read each quarter, à relire"];
    const by = commandScore("Invoices Paid", "auditors", about);
    expect(by).toBeGreaterThan(0);
    expect(by).toBeGreaterThan(commandScore("row 1", "x", ["tdb:found"]));
    // The poorest match of a name: several words, each the start of one.
    expect(by).toBeLessThan(commandScore("Sales CRM Contacts", "contacts sal"));
    expect(commandScore("Invoices Paid", "quarter audit", about)).toBe(by);
    expect(commandScore("Invoices Paid", "A relire", about)).toBe(by);
    // In a long text, letters inside a word are chance.
    expect(commandScore("Invoices Paid", "uditors", about)).toBe(0);
    expect(commandScore("Invoices Paid", "auditors zzz", about)).toBe(0);
    // Its mark is no word of it.
    expect(commandScore("Invoices Paid", "tdb", about)).toBe(0);
  });

  it("gives other keywords their usual weight", () => {
    expect(commandScore("Settings", "zzz", ["zzz"])).toBeGreaterThan(0);
  });
});

describe("foundInAbout", () => {
  const about =
    "What is billed and not paid yet, by customer.\nThe accountant chases these on Mondays.";

  it("shows a description from a little before the word found", () => {
    expect(foundInAbout("Invoices Late", about, "chases")).toBe(
      "… The accountant chases these on Mondays.",
    );
    expect(foundInAbout("Invoices Late", about, "Mond")).toBe(
      "… chases these on Mondays.",
    );
  });

  it("shows it whole when the word is near its start, on one line", () => {
    expect(foundInAbout("Invoices Late", about, "billed")).toBe(
      "What is billed and not paid yet, by customer. The accountant chases these on Mondays.",
    );
    // Of several words, the first of the text says where.
    expect(foundInAbout("Invoices Late", about, "mondays billed")).toMatch(
      /^What is billed/,
    );
  });

  it("says nothing where the name was found, or nothing was", () => {
    expect(foundInAbout("Invoices Late", about, "late")).toBeUndefined();
    expect(foundInAbout("Invoices Late", about, "zzz")).toBeUndefined();
    expect(foundInAbout("Invoices Late", about, " ")).toBeUndefined();
    expect(foundInAbout("Invoices Late", about, "…")).toBeUndefined();
  });
});
