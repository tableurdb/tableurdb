import { describe, expect, it } from "vitest";
import {
  hasProvider,
  invitationToken,
  offersSignup,
  signupNeedsMail,
  signOnStart,
  signupView,
  startingAddress,
} from "./auth-page";

describe("invitationToken", () => {
  it("reads the invitation a sign-up comes from", () => {
    const token = "a".repeat(43);
    expect(invitationToken(`/invite/${token}`)).toBe(token);
  });

  it("finds none in any other path", () => {
    expect(invitationToken("/")).toBeUndefined();
    expect(invitationToken("/invite/short")).toBeUndefined();
    expect(invitationToken(`/invite/${"a".repeat(43)}/more`)).toBeUndefined();
    expect(invitationToken(`/b/${"a".repeat(43)}`)).toBeUndefined();
  });
});

describe("signupNeedsMail", () => {
  const token = "a".repeat(43);

  it("tells, before anything is typed, that a sign-up of one's own cannot succeed", () => {
    expect(signupNeedsMail(true, "/")).toBe(true);
    expect(signupNeedsMail(true, "/b/abc")).toBe(true);
  });

  it("lets an invitation's link through, and any sign-up where email works", () => {
    expect(signupNeedsMail(true, `/invite/${token}`)).toBe(false);
    expect(signupNeedsMail(false, "/")).toBe(false);
    expect(signupNeedsMail(undefined, "/")).toBe(false);
  });
});

describe("signupView", () => {
  const read = { ssoOnly: false, needsMail: false };

  it("waits for the policy, then offers the form where it can succeed", () => {
    expect(signupView({ ...read, policy: undefined })).toBe("wait");
    expect(signupView({ ...read, policy: "open" })).toBe("form");
    expect(signupView({ ...read, policy: "invite" })).toBe("form");
  });

  it("shows a notice and no form where nothing typed could succeed", () => {
    expect(signupView({ ...read, policy: "closed" })).toBe("closed");
    expect(signupView({ ...read, policy: "open", ssoOnly: true })).toBe(
      "sso-only",
    );
    expect(signupView({ ...read, policy: "open", needsMail: true })).toBe(
      "needs-mail",
    );
  });
});

describe("offersSignup", () => {
  const read = { ssoOnly: false, needsMail: false };

  it("offers an account once the policy is read and lets one in", () => {
    expect(offersSignup({ ...read, policy: "open" })).toBe(true);
    expect(offersSignup({ ...read, policy: "invite" })).toBe(true);
  });

  it("offers nothing before the policy is read, or where none can be made", () => {
    expect(offersSignup({ ...read, policy: undefined })).toBe(false);
    expect(offersSignup({ ...read, policy: "closed" })).toBe(false);
    expect(offersSignup({ ...read, policy: "open", ssoOnly: true })).toBe(
      false,
    );
    // Without email, only an invitation's link makes an account.
    expect(offersSignup({ ...read, policy: "open", needsMail: true })).toBe(
      false,
    );
  });
});

describe("the address a form starts on", () => {
  it("is the invitation's until something is typed, an emptied field included", () => {
    expect(startingAddress(null, "ada@example.org")).toBe("ada@example.org");
    expect(startingAddress("", "ada@example.org")).toBe("");
    expect(startingAddress("bob@example.org", "ada@example.org")).toBe(
      "bob@example.org",
    );
  });

  it("is empty without an invitation", () => {
    expect(startingAddress(null, undefined)).toBe("");
  });
});

describe("signOnStart", () => {
  it("tells the provider's sign-in the page the person was going to", () => {
    expect(signOnStart("oidc", "/")).toBe("/auth/oidc/start");
    expect(signOnStart("saml", "/t/a?row=1&x=2")).toBe(
      "/auth/saml/start?next=%2Ft%2Fa%3Frow%3D1%26x%3D2",
    );
  });
});

describe("hasProvider", () => {
  const none = { oidc: false, saml: false, github: false };

  it("lets the organization lead when there is one to go to", () => {
    expect(hasProvider({ ...none, saml: true })).toBe(true);
    expect(hasProvider({ ...none, github: true })).toBe(true);
  });

  it("keeps the password form when none answers", () => {
    expect(hasProvider(none)).toBe(false);
    expect(hasProvider(undefined)).toBe(false);
  });
});
