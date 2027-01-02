import { describe, expect, it } from "vitest";
import {
  completeField,
  completeFunction,
  explanationStyle,
} from "./formula-completion";

/** Chooses a completion where `|` stands, over what was typed since `start`. */
function chosen(
  complete: typeof completeField,
  formula: string,
  start: number,
  text: string,
): string {
  const at = formula.indexOf("|");
  const after = formula.slice(at + 1);
  const edit = complete(after, start, at, text);
  const written =
    formula.slice(0, start) + edit.insert + after.slice(edit.to - at);
  return `${written.slice(0, edit.cursor)}|${written.slice(edit.cursor)}`;
}

describe("the explanation of a completion", () => {
  const box = (left: number, top: number, width: number, height: number) => ({
    left,
    top,
    right: left + width,
    bottom: top + height,
  });
  const explanation = box(0, 0, 280, 60);
  const wide = box(0, 0, 1440, 900);
  const phone = box(0, 0, 390, 844);

  it("stands beside the list where there is room, level with its option", () => {
    const list = box(500, 300, 250, 160);
    const option = box(500, 340, 250, 20);
    expect(explanationStyle(list, option, explanation, wide)).toBe(
      "top: 40px; left: 100%",
    );
    const atTheEdge = box(1180, 300, 250, 160);
    expect(explanationStyle(atTheEdge, option, explanation, wide)).toBe(
      "top: 40px; right: 100%",
    );
    // Near the page's foot, it stays on the page.
    const low = box(500, 740, 250, 160);
    const last = box(500, 880, 250, 20);
    expect(explanationStyle(low, last, explanation, wide)).toBe(
      "top: 100px; left: 100%",
    );
  });

  it("covers no option on a phone: under the list, or over it", () => {
    const list = box(40, 300, 250, 160);
    const option = box(40, 300, 250, 20);
    expect(explanationStyle(list, option, explanation, phone)).toBe(
      "top: 100%; left: 0; max-width: 350px",
    );
    const low = box(40, 660, 250, 160);
    expect(explanationStyle(low, option, explanation, phone)).toBe(
      "bottom: 100%; left: 0; max-width: 350px",
    );
  });
});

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
