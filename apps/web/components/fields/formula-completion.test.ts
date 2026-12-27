import { describe, expect, it } from "vitest";
import { completeField, completeFunction } from "./formula-completion";

/** Chooses a completion where `|` stands, over what was typed since `start`. */
function chosen(
  complete: typeof completeField,
  formula: string,
  start: number,
  text: string,
): string {
  const at = formula.indexOf("|");
  const plain = formula.replace("|", "");
  const edit = complete(plain.slice(at), start, at, text);
  const written = plain.slice(0, start) + edit.insert + plain.slice(edit.to);
  return `${written.slice(0, edit.cursor)}|${written.slice(edit.cursor)}`;
}

describe("a completion chosen in a formula", () => {
  it("writes a field, and over the rest of the reference it stands in", () => {
    const field = (formula: string, start: number) =>
      chosen(completeField, formula, start, "{Price}");
    expect(field("{P|", 0)).toBe("{Price}|");
    // The brace the editor closed ahead of the cursor.
    expect(field("{P|}", 0)).toBe("{Price}|");
    expect(field("{P|Name} + 1", 0)).toBe("{Price}| + 1");
    // One left open stops before the next field, and at a text.
    expect(field("{P| + {Quantity}", 0)).toBe("{Price}| + {Quantity}");
    expect(field('{P| & "}"', 0)).toBe('{Price}| & "}"');
  });

  it("writes a function with its parentheses, or before those already there", () => {
    const fn = (formula: string, start: number) =>
      chosen(completeFunction, formula, start, "LEN");
    expect(fn("LE|", 0)).toBe("LEN(|)");
    expect(fn("1 + le| + 2", 4)).toBe("1 + LEN(|) + 2");
    expect(fn("LE|({Name})", 0)).toBe("LEN(|{Name})");
    expect(fn("UPPER(LE|({Name}))", 6)).toBe("UPPER(LEN(|{Name}))");
  });
});
