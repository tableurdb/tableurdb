import {
  labelSchema,
  REMOVED_FIELD,
  sourceInputSchema,
  updateWebhookInputSchema,
} from "@tableurdb/core";
import { msg } from "@lingui/core/macro";
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it } from "vitest";
import {
  codeSentBefore,
  errorSaid,
  hasReason,
  passes,
  refusedAs,
  unreached,
  worthAsking,
} from "./errors";
import { SaidNoFault } from "./no-fault";
import { RefusedBeforeCall, Unreached } from "./reach";

describe("hasReason", () => {
  it("knows a failure the server explained", () => {
    expect(
      hasReason({ data: { reason: { code: "unknown_table" } }, message: "x" }),
    ).toBe(true);
    expect(hasReason({ code: "source_timeout", error: "x" })).toBe(true);
  });

  it("knows a call that never reached the server", () => {
    expect(hasReason(new TypeError("Failed to fetch"))).toBe(false);
    expect(
      hasReason({ data: { httpStatus: 502 }, message: "Bad Gateway" }),
    ).toBe(false);
    expect(hasReason({ code: "made_up" })).toBe(false);
    expect(hasReason(undefined)).toBe(false);
  });
});

describe("refusedAs", () => {
  it("knows the server said that the thing is not there", () => {
    expect(
      refusedAs(
        { data: { reason: { code: "unknown_share" } }, message: "x" },
        "unknown_share",
      ),
    ).toBe(true);
    expect(
      refusedAs(
        { data: { reason: { code: "invalid_invitation" } }, message: "x" },
        "unknown_share",
        "invalid_invitation",
      ),
    ).toBe(true);
  });

  it("knows a read that failed another way, which says nothing of the thing", () => {
    // A fault of the server, a refusal of another kind, the network gone.
    expect(
      refusedAs(
        { data: { httpStatus: 500, reason: { code: "internal_error" } } },
        "unknown_share",
      ),
    ).toBe(false);
    expect(
      refusedAs(
        { data: { reason: { code: "request_rejected" } } },
        "unknown_share",
      ),
    ).toBe(false);
    expect(refusedAs(new TypeError("Failed to fetch"), "unknown_share")).toBe(
      false,
    );
    expect(
      refusedAs({ data: { httpStatus: 502 }, message: "x" }, "unknown_share"),
    ).toBe(false);
    expect(refusedAs(undefined, "unknown_share")).toBe(false);
  });
});

describe("codeSentBefore", () => {
  const refused = (code: string) => ({ data: { reason: { code } } });

  it("knows a code is refused because one was sent", () => {
    expect(codeSentBefore(refused("email_otp_rate_limited"))).toBe(true);
    expect(codeSentBefore(refused("email_otp_hour_limit"))).toBe(true);
  });

  it("knows a refusal after which there is no code to type", () => {
    expect(codeSentBefore(refused("email_otp_not_sent"))).toBe(false);
    expect(codeSentBefore(refused("internal_error"))).toBe(false);
    expect(codeSentBefore(new TypeError("Failed to fetch"))).toBe(false);
  });
});

describe("unreached", () => {
  it("knows a call to the server that got no answer of its own", () => {
    // The network gone, or a proxy's page in place of the API's answer.
    expect(
      unreached(TRPCClientError.from(new TypeError("Failed to fetch"))),
    ).toBe(true);
    expect(
      unreached(TRPCClientError.from(new SyntaxError("Unexpected <"))),
    ).toBe(true);
    // A file or an import sent with `reach`.
    expect(unreached(new Unreached())).toBe(true);
  });

  it("leaves what the server refused, and what was no call at all", () => {
    expect(
      unreached(
        TRPCClientError.from({
          error: {
            message: "x",
            code: -32603,
            data: { reason: { code: "access_denied" } },
          },
        }),
      ),
    ).toBe(false);
    expect(unreached(new TypeError("Failed to fetch"))).toBe(false);
    expect(unreached({ code: "source_timeout", error: "x" })).toBe(false);
  });

  it("leaves a call the server refused before its procedure ran", () => {
    // The procedures' client wraps what its request threw.
    const limited = TRPCClientError.from(new RefusedBeforeCall("rate_limited"));
    expect(unreached(limited)).toBe(false);
    expect(hasReason(limited)).toBe(true);
    expect(refusedAs(limited, "rate_limited")).toBe(true);
  });
});

describe("passes", () => {
  const refused = (code: string) =>
    TRPCClientError.from({
      error: { message: "x", code: -32603, data: { reason: { code } } },
    });

  it("knows what a moment settles: no answer, or a server or a database busy or away", () => {
    expect(passes(new Unreached())).toBe(true);
    for (const code of [
      "database_busy",
      "reads_busy",
      "source_unreachable",
      "source_timeout",
    ])
      expect(passes(refused(code))).toBe(true);
  });

  it("leaves what takes the rows away, and what it cannot name", () => {
    for (const code of ["access_denied", "source_schema_changed", "not_found"])
      expect(passes(refused(code))).toBe(false);
    expect(passes(new Error("x"))).toBe(false);
  });
});

describe("worthAsking", () => {
  const refused = (code: string) =>
    TRPCClientError.from({
      error: { message: "x", code: -32603, data: { reason: { code } } },
    });

  it("asks again what got no answer, or one of the moment", () => {
    expect(worthAsking(new Unreached())).toBe(true);
    expect(worthAsking(new Error("x"))).toBe(true);
    for (const code of [
      "source_unreachable",
      "reads_busy",
      "database_unreachable",
      "storage_unavailable",
    ])
      expect(worthAsking(refused(code))).toBe(true);
  });

  it("leaves what the server refuses, and would refuse again", () => {
    for (const code of [
      "unknown_workspace",
      "access_denied",
      "mfa_enrollment_required",
      "rate_limited",
    ])
      expect(worthAsking(refused(code))).toBe(false);
  });
});

describe("what a failure says", () => {
  /** The English of what is said, and what it is about. */
  const said = (cause: unknown) => {
    const what = errorSaid(cause);
    return typeof what === "string"
      ? what
      : [what.message.message, what.detail];
  };

  it("says what the server said, and what it is about", () => {
    expect(
      said({
        data: { reason: { code: "unknown_column", detail: "price" } },
        message: "x",
      }),
    ).toEqual(["Unknown field", "price"]);
    expect(said({ data: { reason: { code: "not_found" } } })).toEqual([
      "Not found",
      undefined,
    ]);
    expect(
      said({
        data: { reason: { code: "unknown_field", detail: "price" } },
        message: "x",
      }),
    ).toEqual(["Unknown field", "price"]);
    // A detail that is no text is not shown.
    expect(said({ code: "unknown_column", detail: 3 })).toEqual([
      "Unknown field",
      undefined,
    ]);
  });

  it("names a field of the page by its label", () => {
    const fields = [{ name: "sales_rep", label: "Sales rep" }];
    const about = (code: string, detail: string, field?: string) => {
      const what = errorSaid(
        { data: { reason: { code, detail, field } } },
        fields,
      );
      return typeof what === "string" ? what : what.detail;
    };
    expect(about("invalid_cell", "sales_rep", "sales_rep")).toBe("Sales rep");
    // One the page does not know, or a detail that is no field's name.
    expect(about("invalid_cell", "price", "price")).toBe("price");
    expect(about("invalid_cell", "sales_rep")).toBe("sales_rep");
  });

  it("says in a sentence of its own what a detail means where it says more", () => {
    const heavy = errorSaid({
      data: { reason: { code: "formula_too_large", detail: "Balance" } },
    });
    expect(heavy).toMatchObject({
      message: {
        message:
          "Formula too long once the fields it reads are written out in it, most of all {detail}",
        values: { detail: "Balance" },
      },
    });
    expect(heavy).not.toHaveProperty("detail");
    // Without one, the message alone.
    expect(said({ code: "formula_too_large" })).toEqual([
      "Formula too long",
      undefined,
    ]);
  });

  it("says what an input takes, by its bounds, and names one it does not know", () => {
    const input = (detail: string) =>
      said({ data: { reason: { code: "invalid_input", detail } } });
    expect(input("port")).toEqual([
      "Port: a whole number from 1 to 65535",
      undefined,
    ]);
    expect(input("trigger.timeZone")).toEqual([
      "Unknown time zone: choose one of the list, such as Europe/Paris",
      undefined,
    ]);
    expect(input("entryPoint")).toEqual([
      "Entry point: a whole address, such as https://idp.example.org/sso",
      undefined,
    ]);
    expect(input("email")).toEqual([
      "Email: a whole address, such as ada@example.org",
      undefined,
    ]);
    expect(input("columns.0.label")).toEqual([
      "Invalid input",
      "columns.0.label",
    ]);
    expect(input("constructor")).toEqual(["Invalid input", "constructor"]);

    // The bounds said are the schema's.
    const source = {
      name: "ERP",
      engine: "postgres",
      host: "db.example.org",
      port: 5432,
      database: "erp",
      username: "reader",
      password: "secret",
    };
    const taken = (patch: Record<string, unknown>) =>
      sourceInputSchema.safeParse({ ...source, ...patch }).success;
    for (const [field, least, most, scale] of [
      ["port", 1, 65_535, 1],
      ["replicaPort", 1, 65_535, 1],
      ["connectionLimit", 1, 50, 1],
      ["queryTimeoutMs", 1, 300, 1_000],
    ] as const) {
      expect(input(field)[0]).toContain(
        `from ${String(least)} to ${String(most)}`,
      );
      expect(taken({ [field]: least * scale })).toBe(true);
      expect(taken({ [field]: most * scale })).toBe(true);
      expect(taken({ [field]: least * scale - 1 })).toBe(false);
      expect(taken({ [field]: most * scale + 1 })).toBe(false);
    }
  });

  it("says what a display name takes, as its schema holds it", () => {
    expect(
      said({
        data: { reason: { code: "invalid_input", detail: "displayName" } },
      }),
    ).toEqual([
      "A display name takes at most 80 characters, with a letter or a digit among them.",
      undefined,
    ]);
    expect(labelSchema.safeParse("x".repeat(80)).success).toBe(true);
    expect(labelSchema.safeParse("x".repeat(81)).success).toBe(false);
    expect(labelSchema.safeParse("!!!").success).toBe(false);
  });

  it("says what a webhook's address takes, as its schema holds it", () => {
    expect(
      said({ data: { reason: { code: "invalid_input", detail: "target" } } }),
    ).toEqual([
      "Target: a whole address, of 500 characters at most",
      undefined,
    ]);
    const hook = (length: number) =>
      updateWebhookInputSchema.safeParse({
        webhookId: "01234567-89ab-4cde-8f01-23456789abcd",
        target: "https://example.org/".padEnd(length, "x"),
      }).success;
    expect(hook(500)).toBe(true);
    expect(hook(501)).toBe(false);
  });

  it("says what stopped with nothing refused, in its own words", () => {
    expect(said(new SaidNoFault(msg`No passkey was given.`))).toEqual([
      "No passkey was given.",
      undefined,
    ]);
  });

  it("reads a job's reason, and a route's body", () => {
    expect(said({ reason: { code: "not_found" }, status: "failed" })).toEqual([
      "Not found",
      undefined,
    ]);
    expect(said({ code: "unknown_column", detail: "price" })).toEqual([
      "Unknown field",
      "price",
    ]);
    // A tRPC answer whose reason is no code falls back on the job's.
    expect(
      said({ data: { reason: "x" }, reason: { code: "not_found" } }),
    ).toEqual(["Not found", undefined]);
  });

  it("says why the server refused a call before its procedure ran", () => {
    expect(
      said(TRPCClientError.from(new RefusedBeforeCall("rate_limited"))),
    ).toEqual([
      "Too many requests came from your network in the last minute. Wait a moment, then try again.",
      undefined,
    ]);
    expect(
      said(
        TRPCClientError.from(new RefusedBeforeCall("file_too_large", "5 MB")),
      ),
    ).toEqual(["File too large", "5 MB"]);
  });

  it("says a call that never reached the server was not refused", () => {
    expect(said(new TRPCClientError("Failed to fetch"))[0]).toMatch(
      /could not be reached/,
    );
    expect(said(new Unreached())[0]).toMatch(/could not be reached/);
  });

  it("says a refusal it cannot name as one", () => {
    expect(said({ code: "made_up" })).toEqual(["Request refused", undefined]);
    expect(said(new Error("boom"))).toEqual(["Request refused", undefined]);
    expect(said(null)).toEqual(["Request refused", undefined]);
  });

  it("knows the text an older record stored, with what it was about", () => {
    expect(said("Unknown column: price")).toEqual(["Unknown field", "price"]);
    expect(said("Unknown column")).toEqual(["Unknown field", undefined]);
    // Its name went with it.
    expect(said(`Unknown column: ${REMOVED_FIELD}`)).toEqual([
      "Deleted field",
      undefined,
    ]);
    // A text no message knows is shown as it was stored.
    expect(said("Something else: price")).toBe("Something else: price");
    expect(said(": price")).toBe(": price");
    expect(said("plain words")).toBe("plain words");
  });

  it("puts a value the server names in the person's language", () => {
    expect(said("Project management")).toEqual([
      "Project management",
      undefined,
    ]);
  });
});
