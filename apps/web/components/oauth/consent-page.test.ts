import { describe, expect, it } from "vitest";
import { answerAddress, returnAddressHost } from "./consent-page";

describe("returnAddressHost", () => {
  const registered = [
    "https://app.example.org/callback",
    "http://127.0.0.1:8123/done",
  ];

  it("gives the host of an address the application registered", () => {
    expect(
      returnAddressHost("https://app.example.org/callback", registered),
    ).toBe("app.example.org");
    expect(returnAddressHost("http://127.0.0.1:8123/done", registered)).toBe(
      "127.0.0.1:8123",
    );
    // A program of this machine takes the port it finds free.
    expect(returnAddressHost("http://127.0.0.1:9000/done", registered)).toBe(
      "127.0.0.1:9000",
    );
  });

  it("refuses any other address, however close", () => {
    expect(
      returnAddressHost("https://elsewhere.example/callback", registered),
    ).toBeNull();
    expect(
      returnAddressHost("https://app.example.org/callback?x=1", registered),
    ).toBeNull();
    expect(returnAddressHost("javascript:alert(1)//", registered)).toBeNull();
    expect(returnAddressHost("", registered)).toBeNull();
  });
});

describe("answerAddress", () => {
  it("carries the answer, the application's state, and whose answer it is", () => {
    const said = { state: "s 1&x", issuer: "https://grid.example.org" };
    const code = new URL(
      answerAddress(
        "https://app.example.org/callback?kept=1",
        { code: "tdbo_a" },
        said,
      ),
    );
    expect(code.origin + code.pathname).toBe(
      "https://app.example.org/callback",
    );
    expect(Object.fromEntries(code.searchParams)).toEqual({
      kept: "1",
      code: "tdbo_a",
      state: "s 1&x",
      iss: "https://grid.example.org",
    });
    expect(
      answerAddress(
        "http://localhost:51234/callback",
        { error: "access_denied" },
        { ...said, state: undefined },
      ),
    ).toBe(
      "http://localhost:51234/callback?error=access_denied&iss=https%3A%2F%2Fgrid.example.org",
    );
  });
});
