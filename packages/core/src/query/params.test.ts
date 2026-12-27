import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import {
  quoteExternalIdent,
  quoteIdent,
  rewritePlaceholders,
  SqlParams,
  withoutUnreadValues,
} from "./params";

describe("a text bound again", () => {
  it("keeps the placeholder it has", () => {
    const params = new SqlParams();
    params.bind("first");
    expect(params.bindRepeated("Asia/Tokyo")).toBe("$2");
    expect(params.bindRepeated("Asia/Tokyo")).toBe("$2");
    expect(params.values).toEqual(["first", "Asia/Tokyo"]);
  });

  it("is bound anew once what bound it was left out of the statement", () => {
    const params = new SqlParams();
    params.bindRepeated("UTC");
    const mark = params.values.length;
    params.bindRepeated("Asia/Tokyo");
    params.forgetSince(mark);
    params.bind("another");
    expect(params.bindRepeated("UTC")).toBe("$1");
    expect(params.bindRepeated("Asia/Tokyo")).toBe("$3");
    expect(params.values).toEqual(["UTC", "another", "Asia/Tokyo"]);
  });
});

describe("withoutUnreadValues", () => {
  it("leaves a statement that reads every value as it is", () => {
    const statement = { text: "select $1, $2, $1", values: ["a", "b"] };
    expect(withoutUnreadValues(statement)).toBe(statement);
  });

  it("drops the values nothing reads and numbers the rest again", () => {
    expect(
      withoutUnreadValues({
        text: "select $2 where x = $4 and y = $2 limit $5",
        values: ["dropped", "kept", "dropped too", 7, 10],
        columns: ["x"],
      }),
    ).toEqual({
      text: "select $1 where x = $2 and y = $1 limit $3",
      values: ["kept", 7, 10],
      columns: ["x"],
    });
  });

  it("does not take quoted text or a quoted name for a placeholder", () => {
    expect(
      withoutUnreadValues({
        text: `select '$1 it''s $2', "$1" from t where a = $3`,
        values: ["unread", "unread", "read"],
      }),
    ).toEqual({
      text: `select '$1 it''s $2', "$1" from t where a = $1`,
      values: ["read"],
    });
  });

  it("refuses a placeholder no value stands behind", () => {
    expect(() =>
      withoutUnreadValues({ text: "select $2", values: ["only one"] }),
    ).toThrow("placeholder");
  });
});

describe("SqlParams", () => {
  it("binds one text once, however many places name it", () => {
    const params = new SqlParams();
    expect(params.bindRepeated("secret")).toBe("$1");
    expect(params.bindRepeated("secret")).toBe("$1");
    expect(params.bindRepeated("other")).toBe("$2");
    expect(params.values).toEqual(["secret", "other"]);
  });
});

describe("rewritePlaceholders", () => {
  it("renders each placeholder where it stands", () => {
    const seen: number[] = [];
    const text = rewritePlaceholders(
      "a = $2 or b = $10 or c = '$3'",
      10,
      (n) => {
        seen.push(n);
        return "?";
      },
    );
    expect(text).toBe("a = ? or b = ? or c = '$3'");
    expect(seen).toEqual([2, 10]);
  });
});

describe("a name written into a statement", () => {
  const code = (run: () => unknown): unknown => {
    try {
      run();
    } catch (error) {
      return error instanceof AppError ? error.code : error;
    }
    return "quoted";
  };

  it("takes a name of the application's own up to the 63 characters PostgreSQL keeps", () => {
    expect(quoteIdent("a".repeat(63))).toBe(`"${"a".repeat(63)}"`);
    expect(code(() => quoteIdent("a".repeat(64)))).toBe("invalid_identifier");
    expect(code(() => quoteIdent('a" or "b'))).toBe("invalid_identifier");
  });

  it("quotes a client's name as SQL does, and refuses one no table holds", () => {
    expect(quoteExternalIdent('My "big" table')).toBe('"My ""big"" table"');
    expect(quoteExternalIdent("n".repeat(128))).toBe(`"${"n".repeat(128)}"`);
    for (const name of [
      "",
      "n".repeat(129),
      "a\u0000b",
      "line\nbreak",
      "\u007f",
    ]) {
      expect(code(() => quoteExternalIdent(name))).toBe("invalid_identifier");
    }
  });

  it("refuses $0, which no value stands behind", () => {
    expect(() => rewritePlaceholders("select $0", 1, () => "?")).toThrow(
      "placeholder",
    );
  });
});
