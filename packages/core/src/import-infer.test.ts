import { describe, expect, it } from "vitest";
import { FieldGuess, inferFieldType, isDigitCode } from "./import-infer";

describe("inferFieldType", () => {
  it("recognises numbers, dates, booleans, emails, and repeated choices", () => {
    expect(inferFieldType(["1", "2,5", "", "1 000"]).fieldType).toBe("number");
    expect(inferFieldType(["2026-11-07", "17/11/2026"]).fieldType).toBe("date");
    expect(inferFieldType(["2026-11-07T10:30:00Z"]).fieldType).toBe("datetime");
    expect(inferFieldType(["oui", "non", "oui"]).fieldType).toBe("boolean");
    expect(inferFieldType(["a@example.org", "c@example.com"]).fieldType).toBe(
      "email",
    );
    const status = inferFieldType([
      "Open",
      "Done",
      "Open",
      "Open",
      "Done",
      "Done",
      "Open",
      "Done",
      "Open",
    ]);
    expect(status.fieldType).toBe("single_select");
    expect(status.options?.map((option) => option.name)).toEqual([
      "Open",
      "Done",
    ]);
  });

  it("falls back to text, and long text for long or multi-line values", () => {
    expect(inferFieldType([]).fieldType).toBe("text");
    expect(inferFieldType(["alpha", "beta", "gamma"]).fieldType).toBe("text");
    expect(inferFieldType(["line one\nline two"]).fieldType).toBe("long_text");
    expect(inferFieldType(["12", "douze"]).fieldType).toBe("text");
  });
});

describe("FieldGuess", () => {
  it("guesses from every value it is given, past the first 2,000", () => {
    const values = [
      ...Array.from({ length: 2_500 }, (_, index) => String(index)),
      "not a number",
    ];
    const guess = new FieldGuess();
    for (const value of values) guess.add(value);
    expect(guess.result().fieldType).toBe("text");
    // The sample stops before the text.
    expect(inferFieldType(values).fieldType).toBe("number");
  });

  it("keeps a select only while its values repeat, and stays text otherwise", () => {
    const repeated = new FieldGuess();
    for (let index = 0; index < 1_000; index += 1) {
      repeated.add(index % 2 === 0 ? "Open" : "Done");
    }
    expect(repeated.result()).toMatchObject({
      fieldType: "single_select",
      options: [{ name: "Open" }, { name: "Done" }],
    });
    const varied = new FieldGuess();
    for (let index = 0; index < 1_000; index += 1) varied.add(`Item ${index}`);
    expect(varied.result().fieldType).toBe("text");
    expect(new FieldGuess().result().fieldType).toBe("text");
  });
});

describe("a column of numbers with commas", () => {
  it("is a number when the file's reader will be asked what its comma is", () => {
    expect(inferFieldType(["1,234", "5,678"], true).fieldType).toBe("number");
  });

  it("stays a text when nobody will be asked", () => {
    expect(inferFieldType(["1,234", "5,678"]).fieldType).toBe("text");
  });
});

describe("a column of codes written in digits", () => {
  it("stays a text, so that none loses its first zero", () => {
    for (const codes of [
      ["75001", "01000", "69003"],
      ["0612345678", "0712345678"],
      ["06 12 34 56 78"],
      ["+33612345678"],
      ["+33 6 12 34 56 78"],
      ["001", "002", "003"],
      ["192.168.100", "192.168.101", "192.168.110"],
      ["1.000", "192.168.100"],
    ]) {
      expect(inferFieldType(codes).fieldType, codes.join()).toBe("text");
      expect(inferFieldType(codes, true).fieldType, codes.join()).toBe("text");
    }
    expect(
      inferFieldType(["01", "02", "01", "02", "01", "02"]).options,
    ).toMatchObject([{ name: "01" }, { name: "02" }]);
  });

  it("leaves a quantity a number, and a date a date", () => {
    for (const numbers of [
      ["0", "10", "200"],
      ["0.5", "-0.25", "+3"],
      ["0,5", "12,75"],
      ["1e5", "2E3"],
      ["1,5E+03", "2,25E+04"],
      ["(1,250.50)", "300"],
      ["1.250,50-", "300,00"],
    ]) {
      expect(inferFieldType(numbers).fieldType, numbers.join()).toBe("number");
    }
    // Nothing here says a loss rather than a reference to a note.
    for (const notes of [
      ["(1)", "(2)", "(3)"],
      ["1-", "2-"],
    ]) {
      expect(inferFieldType(notes), notes.join()).toEqual({
        fieldType: "text",
      });
    }
    expect(inferFieldType(["03.04.2026", "25.12.2026"], true).fieldType).toBe(
      "date",
    );
    expect(isDigitCode(" 01000 ")).toBe(true);
    expect(isDigitCode("0")).toBe(false);
    expect(isDigitCode("+12")).toBe(false);
  });
});

describe("a column of times", () => {
  it("is a date and time, its zone written or not", () => {
    for (const values of [
      ["2026-07-01 14:30"],
      ["2026-07-01T14:30:05"],
      ["13/07/2026 14:30"],
      ["2026-07-01 2:30 PM"],
    ]) {
      expect(inferFieldType(values).fieldType, values[0]).toBe("datetime");
    }
  });

  it("keeps its times when one of them is midnight, written as a day", () => {
    expect(inferFieldType(["2026-07-01", "2026-07-02 14:30"]).fieldType).toBe(
      "datetime",
    );
    expect(
      inferFieldType(["2026-07-01T14:30:00Z", "2026-07-02T00:00:00Z"])
        .fieldType,
    ).toBe("datetime");
  });

  it("is no time when a value is none, or reads two ways unasked", () => {
    expect(inferFieldType(["2026-07-01 14:30", "soon"]).fieldType).toBe("text");
    expect(inferFieldType(["2026-07-01 25:30"]).fieldType).toBe("text");
    expect(inferFieldType(["03/04/2026 14:30"]).fieldType).toBe("text");
    expect(inferFieldType(["03/04/2026 14:30"], true).fieldType).toBe(
      "datetime",
    );
  });
});

describe("a column of dates that read two ways", () => {
  it("is a date when the file's reader will be asked their order", () => {
    expect(inferFieldType(["03/04/2026", "05/06/2026"], true).fieldType).toBe(
      "date",
    );
  });

  it("stays a text when nobody will be asked", () => {
    expect(inferFieldType(["03/04/2026", "05/06/2026"]).fieldType).toBe("text");
  });
});

describe("a column's guess, at its edges", () => {
  const typeOf = (values: string[], asked?: boolean) =>
    inferFieldType(values, asked).fieldType;
  const times = (values: string[], count: number) =>
    Array.from(
      { length: count },
      (_, index) => values[index % values.length] ?? "",
    );

  it("guesses an address column, and a text once one value is no address", () => {
    expect(typeOf(["https://a.example/x", " http://b.example "])).toBe("url");
    expect(typeOf(["https://a.example/x", "b.example"])).toBe("text");
  });

  it("reads an instant at midnight in UTC, however written, as a day", () => {
    for (const value of [
      "2026-11-07T00:00Z",
      "2026-11-07T00:00:00Z",
      "2026-11-07T00:00:00.000Z",
      "2026-11-07T00:00:00+00:00",
      "2026-11-07T00:00:00-00:00",
    ]) {
      expect(typeOf([value]), value).toBe("date");
    }
    expect(typeOf(["2026-11-07T00:00:00+01:00"])).toBe("datetime");
    expect(typeOf(["2026-11-07T00:00:00.5Z"])).toBe("datetime");
  });

  it("takes up to four spellings of yes and no, whatever their case, and not five", () => {
    expect(typeOf(["Oui", "OUI", "non", "yes", "No"])).toBe("boolean");
    expect(typeOf(["oui", "non", "yes", "no", "true"])).not.toBe("boolean");
    // Empty cells and spaces around a value count for nothing.
    expect(typeOf(["", "  ", " oui ", "non "])).toBe("boolean");
    expect(typeOf(["", "  ", ""])).toBe("text");
    expect(inferFieldType(["A", " A", "A ", " B", "B"])).toEqual({
      fieldType: "single_select",
      options: [
        { name: "A", color: "gray" },
        { name: "B", color: "red" },
      ],
    });
  });

  it("makes a choice of five values and more, half of them repeats at most", () => {
    expect(typeOf(["A", "B", "A", "B"])).toBe("text");
    expect(inferFieldType(["A", "B", "A", "B", "A"])).toEqual({
      fieldType: "single_select",
      options: [
        { name: "A", color: "gray" },
        { name: "B", color: "red" },
      ],
    });
    expect(typeOf(["A", "B", "C", "A", "B", "C"])).toBe("single_select");
    expect(typeOf(["A", "B", "C", "D", "A", "B"])).toBe("text");
  });

  it("makes a choice of 25 options at most, each colour in turn, and of short values only", () => {
    const names = Array.from(
      { length: 25 },
      (_, index) => `Option ${String(index)}`,
    );
    const choice = inferFieldType(times(names, 100));
    expect(choice.fieldType).toBe("single_select");
    expect(choice.options?.map((option) => option.color).slice(0, 12)).toEqual([
      "gray",
      "red",
      "orange",
      "yellow",
      "green",
      "teal",
      "blue",
      "purple",
      "pink",
      "brown",
      "gray",
      "red",
    ]);
    expect(typeOf(times([...names, "Option 25"], 104))).toBe("text");
    expect(typeOf(times(["a".repeat(40), "b"], 10))).toBe("single_select");
    expect(typeOf(times(["a".repeat(41), "b"], 10))).toBe("text");
  });

  it("makes a long text of a value past 255 characters", () => {
    expect(typeOf(["a".repeat(255)])).toBe("text");
    expect(typeOf(["a".repeat(256)])).toBe("long_text");
  });

  it("reads a comma that could be either mark as a number only when the reader will be asked", () => {
    const unasked = new FieldGuess();
    unasked.add("1,234");
    expect(unasked.result().fieldType).toBe("text");
    const asked = new FieldGuess(true);
    asked.add("1,234");
    expect(asked.result().fieldType).toBe("number");
  });
});

describe("a column a few values keep from a type", () => {
  const guessed = (values: string[]) => {
    const guess = new FieldGuess();
    for (const value of values) guess.add(value);
    return guess.result();
  };
  const numbers = (count: number) =>
    Array.from({ length: count }, (_, index) => String(index + 1));
  const days = (count: number) =>
    Array.from(
      { length: count },
      (_, index) => `2027-01-${String((index % 28) + 1).padStart(2, "0")}`,
    );

  it("is a text that names the first of them", () => {
    expect(guessed([...numbers(59), "a dozen"])).toEqual({
      fieldType: "text",
      stray: { fieldType: "number", count: 1, of: 60, first: "a dozen" },
    });
    expect(guessed([...days(18), "soon", "", "later"])).toEqual({
      fieldType: "text",
      stray: { fieldType: "date", count: 2, of: 20, first: "soon" },
    });
    expect(guessed([...days(18), "2027-02-01T09:30:00Z", "soon"])).toEqual({
      fieldType: "text",
      stray: { fieldType: "datetime", count: 1, of: 20, first: "soon" },
    });
  });

  it("is never made a list of choices, nor cut short of its long text", () => {
    const amounts = [...numbers(10), ...numbers(10), ...numbers(10), "free"];
    expect(guessed(amounts)).toMatchObject({
      fieldType: "text",
      stray: { count: 1, first: "free" },
    });
    const note = "n".repeat(300);
    expect(guessed([...numbers(30), note])).toEqual({
      fieldType: "long_text",
      stray: {
        fieldType: "number",
        count: 1,
        of: 31,
        first: `${note.slice(0, 40)}…`,
      },
    });
  });

  it("says nothing past one value in ten, past twenty, or among codes", () => {
    expect(guessed([...numbers(9), "x"]).stray).toMatchObject({ count: 1 });
    expect(guessed([...numbers(8), "x"]).stray).toBeUndefined();
    const some = (count: number) =>
      Array.from({ length: count }, (_, index) => `x${String(index)}`);
    expect(guessed([...numbers(400), ...some(20)]).stray).toMatchObject({
      count: 20,
      of: 420,
    });
    expect(guessed([...numbers(400), ...some(21)]).stray).toBeUndefined();
    expect(guessed([...numbers(30), "007", "x"])).toEqual({
      fieldType: "text",
    });
  });

  it("says nothing of a column that has a type", () => {
    expect(guessed(numbers(30))).toEqual({ fieldType: "number" });
    expect(guessed(days(30))).toEqual({ fieldType: "date" });
  });
});
