import { describe, expect, it } from "vitest";
import { onSignIn, returnPath, safeNext, signInPage } from "./return-path";

describe("safeNext", () => {
  it("keeps an in-app path", () => {
    expect(safeNext("/b/abc")).toBe("/b/abc");
    expect(safeNext("/settings?tab=1")).toBe("/settings?tab=1");
    expect(safeNext("/authors")).toBe("/authors");
  });

  it("rejects open redirects and nested auth pages", () => {
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("https://evil.example")).toBe("/");
    expect(safeNext("/\\evil.example")).toBe("/");
    expect(safeNext("/login")).toBe("/");
    expect(safeNext("/login?next=%2F")).toBe("/");
    expect(safeNext("/login#top")).toBe("/");
    expect(safeNext("/signup")).toBe("/");
    expect(safeNext("/auth/oidc/start?next=%2F")).toBe("/");
    expect(safeNext(undefined)).toBe("/");
  });
});

describe("onSignIn", () => {
  it("knows the sign-in pages, where a redirect must not start again", () => {
    expect(onSignIn("/login")).toBe(true);
    expect(onSignIn("/signup")).toBe(true);
  });

  it("leaves every other page, the deep ones included, to be returned to", () => {
    expect(onSignIn("/admin/security")).toBe(false);
    expect(onSignIn("/signup/abc")).toBe(false);
    expect(onSignIn("/")).toBe(false);
  });
});

describe("returnPath", () => {
  it("keeps a path of the app, written as a header takes it", () => {
    expect(returnPath("/t/abc?row=1#c")).toBe("/t/abc?row=1#c");
    expect(returnPath("/t/abc?q=été→")).toBe("/t/abc?q=%C3%A9t%C3%A9%E2%86%92");
  });

  it("never leads to another site, whatever a browser makes of the dots", () => {
    for (const elsewhere of [
      "//evil.example",
      "/.//evil.example",
      "/a/..//evil.example",
      "/%2e//evil.example",
      "/%2E%2e//evil.example",
      "https://evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "javascript:alert(1)",
    ]) {
      expect(returnPath(elsewhere), elsewhere).toBe("/");
    }
  });

  it("goes home from what no page is", () => {
    expect(returnPath(undefined)).toBe("/");
    expect(returnPath(["/a", "/b"])).toBe("/");
    expect(returnPath("/x/../login")).toBe("/");
    expect(returnPath("/x/../auth/saml/start")).toBe("/");
    expect(returnPath(`/${"a".repeat(2_000)}`)).toBe("/");
  });
});

describe("signInPage", () => {
  it("says the step or the refusal, and where the person was going", () => {
    expect(signInPage({ mfa: 1 }, "/")).toBe("/login?mfa=1");
    expect(signInPage({ mfa: 1 }, "/t/a?row=1&x=2")).toBe(
      "/login?mfa=1&next=%2Ft%2Fa%3Frow%3D1%26x%3D2",
    );
    expect(signInPage({ refused: "sso_refused" }, "/")).toBe(
      "/login?refused=sso_refused",
    );
  });
});
