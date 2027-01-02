import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AppError,
  ERROR_CODES,
  ERRORS,
  invalidInputFromZod,
  isErrorCode,
  namedRefusal,
  aboutField,
  ofField,
  eachRecord,
  ofRecord,
  publicError,
  SIGN_ON_REFUSALS,
  signOnRefusal,
} from "./errors";

describe("public errors", () => {
  it("joins the detail to the English message, and keeps the cause", () => {
    const cause = new Error("pg: relation missing");
    const error = new AppError("unknown_column", "prix", { cause });
    expect(error.message).toBe("Unknown column: prix");
    expect(error.status).toBe(400);
    expect(error.cause).toBe(cause);
    expect(new AppError("invalid_import", { cause }).message).toBe(
      "Invalid import",
    );
    expect(new AppError("row_locked").status).toBe(409);
  });

  it("tells a client the code and detail, and nothing of an internal error", () => {
    expect(publicError(new AppError("unknown_field", "Prix"))).toEqual({
      code: "unknown_field",
      detail: "Prix",
      message: "Unknown field: Prix",
    });
    expect(publicError(new Error("ECONNREFUSED 10.0.0.3:5432"))).toEqual({
      code: "internal_error",
      message: "Internal error",
    });
  });

  it("gives every code one message and a status a client can act on", () => {
    const messages = ERROR_CODES.map((code) => ERRORS[code][1]);
    expect(new Set(messages).size).toBe(messages.length);
    for (const code of ERROR_CODES) {
      expect(code).toMatch(/^[a-z]+(?:_[a-z]+)*$/);
      // 499 is for the logs alone: its client has gone and reads nothing.
      // 507: a disk with no room left, which waits for its operator.
      // 410: a place that tells nothing any more, to be taken again.
      // 422: a key named twice, for two requests that differ.
      expect([
        400, 401, 403, 404, 409, 410, 412, 413, 422, 429, 499, 500, 503, 507,
      ]).toContain(ERRORS[code][0]);
    }
    expect(isErrorCode("unknown_table")).toBe(true);
    expect(isErrorCode("toString")).toBe(false);
  });
});

describe("signOnRefusal", () => {
  it("names what a person can act on", () => {
    for (const code of SIGN_ON_REFUSALS) {
      expect(signOnRefusal(new AppError(code))).toBe(code);
    }
  });

  it("says nothing more of any other failure", () => {
    expect(signOnRefusal(new AppError("invalid_credentials"))).toBe(
      "sso_refused",
    );
    expect(signOnRefusal(new Error("a provider's own words"))).toBe(
      "sso_refused",
    );
    expect(signOnRefusal(undefined)).toBe("sso_refused");
  });
});

describe("a schema's refusal that names its error", () => {
  it("is told as that error, and one that names none or a code unknown as nothing", () => {
    const refusal = (params?: unknown) =>
      Object.assign(new Error("refused"), {
        issues: [{ code: "custom", message: "", params }],
      });
    expect(namedRefusal(refusal({ code: "invalid_filter" }))?.code).toBe(
      "invalid_filter",
    );
    expect(namedRefusal(refusal())).toBeUndefined();
    expect(namedRefusal(refusal({ code: "no_such_code" }))).toBeUndefined();
    expect(namedRefusal("invalid_filter")).toBeUndefined();
  });
});

describe("invalidInputFromZod", () => {
  it("names the first issue's path, and stays bare without one", () => {
    const withPath = Object.assign(new Error("refused"), {
      issues: [{ path: ["items", 0, "fn"], message: "too big" }],
    });
    expect(invalidInputFromZod(withPath)).toMatchObject({
      code: "invalid_input",
      detail: "items.0.fn",
    });
    expect(invalidInputFromZod(withPath).message).toBe(
      "Invalid input: items.0.fn",
    );
    expect(invalidInputFromZod(new Error("plain"))).toMatchObject({
      code: "invalid_input",
      detail: undefined,
    });
    expect(
      invalidInputFromZod(
        Object.assign(new Error("refused"), { issues: [{ path: [] }] }),
      ).detail,
    ).toBeUndefined();
  });

  it("names a key the input does not take", () => {
    const schema = z.strictObject({
      name: z.string(),
      items: z.array(z.strictObject({ fn: z.string() })).optional(),
    });
    const refused = (value: unknown) =>
      invalidInputFromZod(schema.safeParse(value).error).detail;
    expect(refused({ name: "a", Name: "b" })).toBe("Name");
    expect(refused({ name: "a", items: [{ fn: "sum", as: 1 }] })).toBe(
      "items.0.as",
    );
    // What was sent comes before what is missing beside it, and there alone.
    expect(refused({ Name: "b" })).toBe("Name");
    expect(refused({ name: "a", items: [{ Fn: "sum" }] })).toBe("items.0.Fn");
    expect(refused({ items: [{ Fn: "sum" }] })).toBe("name");
    expect(refused({ name: "a", items: [{ fn: 1 }], Name: "b" })).toBe(
      "items.0.fn",
    );
    expect(
      refused({ name: "a", items: [{ fn: 1 }, { fn: "sum", Fn: "b" }] }),
    ).toBe("items.0.fn");
    // Text that is no key is not said back.
    expect(refused({ name: "a", "my secret": 1 })).toBeUndefined();
    expect(refused({ "my secret": 1 })).toBe("name");
  });

  it("stops before a step that is the caller's own text", () => {
    const refused = (path: unknown[]) =>
      invalidInputFromZod(
        Object.assign(new Error("refused"), { issues: [{ path }] }),
      ).detail;
    expect(refused(["values", "line\nforged", "x"])).toBe("values");
    expect(refused(["values", "a".repeat(65)])).toBe("values");
    expect(refused(["<script>"])).toBeUndefined();
    expect(refused(["values", "amount_2", 3])).toBe("values.amount_2.3");
  });
});

describe("public errors, at their edges", () => {
  it("takes a code as a text only, not a value that prints as one", () => {
    expect(isErrorCode("invalid_input")).toBe(true);
    expect(isErrorCode(["invalid_input"])).toBe(false);
    expect(isErrorCode({ toString: () => "invalid_input" })).toBe(false);
  });

  it("is named AppError, and keeps a cause given without a detail", () => {
    const cause = new Error("first");
    const error = new AppError("invalid_input", { cause });
    expect(error.name).toBe("AppError");
    expect(error.cause).toBe(cause);
    expect(error.detail).toBeUndefined();
  });

  it("says no path for a refusal without issues, and stops at a step that is no key or index", () => {
    const refused = (issues: unknown[]) =>
      invalidInputFromZod(Object.assign(new Error("refused"), { issues }));
    expect(refused([]).detail).toBeUndefined();
    expect(refused([{ path: ["rows", 2, "title"] }]).detail).toBe(
      "rows.2.title",
    );
    expect(refused([{ path: ["rows", true, "title"] }]).detail).toBe("rows");
  });

  it("says which record of a batch a refusal is about, and only there", () => {
    const refusedAt = (records: readonly number[]) => {
      try {
        eachRecord(records, (record) => {
          if (record < 0) throw new AppError("invalid_cell", "n");
          return record;
        });
      } catch (error) {
        return publicError(error);
      }
      return undefined;
    };
    expect(refusedAt([1, 2, -3, -4])).toMatchObject({
      code: "invalid_cell",
      detail: "n",
      record: 2,
    });
    expect(refusedAt([1, 2])).toBeUndefined();
    expect(eachRecord([1, 2], (record, at) => record * 10 + at)).toEqual([
      10, 21,
    ]);
    // The innermost batch is the one the caller sent.
    const inner = new AppError("invalid_cell");
    inner.record = 4;
    expect(() =>
      eachRecord([0], () => {
        throw inner;
      }),
    ).toThrow(inner);
    expect(publicError(inner).record).toBe(4);
  });

  it("says which record a check that waits refuses", async () => {
    const refused = (place: number, record?: number) =>
      ofRecord(place, () => {
        const error = new AppError("unknown_row");
        error.record = record;
        return Promise.reject(error);
      }).catch((error: unknown) => publicError(error).record);
    expect(await refused(3)).toBe(3);
    expect(await refused(3, 0)).toBe(0);
    expect(await ofRecord(3, () => Promise.resolve("ok"))).toBe("ok");
  });

  it("says which field a check that waits refuses, the innermost first", async () => {
    const refused = (name: string, field?: string) =>
      ofField(name, () => {
        const error = new AppError("unknown_row");
        error.field = field;
        return Promise.reject(error);
      }).catch((error: unknown) => publicError(error).field);
    expect(await refused("client")).toBe("client");
    expect(await refused("client", "seller")).toBe("seller");
    expect(await ofField("client", () => Promise.resolve("ok"))).toBe("ok");
  });

  it("says which field's rule refuses a value, the innermost first", () => {
    const refusing = (code: "value_out_of_range" | "row_locked") => () => {
      throw new AppError(code, "0 – 130");
    };
    const said = (run: () => void) => {
      try {
        run();
      } catch (error) {
        return publicError(error);
      }
      return undefined;
    };
    expect(
      said(() => aboutField("age", refusing("value_out_of_range"))),
    ).toMatchObject({
      code: "value_out_of_range",
      detail: "0 – 130",
      field: "age",
    });
    expect(
      said(() =>
        aboutField("outer", () => aboutField("age", refusing("row_locked"))),
      )?.field,
    ).toBe("age");
    expect(aboutField("age", () => 12)).toBe(12);
    // A failure that is no refusal stays what it is.
    const other = new Error("lost");
    expect(() =>
      aboutField("age", () => {
        throw other;
      }),
    ).toThrow(other);
  });

  it("sends no detail key for an error without one", () => {
    expect(Object.keys(publicError(new AppError("row_locked")))).toEqual([
      "code",
      "message",
    ]);
  });
});
