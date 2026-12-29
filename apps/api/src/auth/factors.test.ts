import { describe, expect, it } from "vitest";
import { factorsIn } from "./factors.js";

const none = {
  factorTotp: false,
  factorWebauthn: false,
  factorEmail: false,
  factorAdministration: false,
  factorProgram: false,
};

describe("the factors a row holds", () => {
  it("names the account's own factors, in the order a sign-in offers them", () => {
    expect(
      factorsIn({ ...none, factorTotp: true, factorWebauthn: true }),
    ).toEqual({
      own: ["totp", "webauthn"],
      email: false,
      administration: false,
      program: false,
    });
    expect(factorsIn({ ...none, factorWebauthn: true }).own).toEqual([
      "webauthn",
    ]);
  });

  it("keeps a code by email and a role of Administration apart from them", () => {
    expect(
      factorsIn({ ...none, factorEmail: true, factorAdministration: true }),
    ).toEqual({ own: [], email: true, administration: true, program: false });
    expect(factorsIn({ ...none, factorEmail: true })).toEqual({
      own: [],
      email: true,
      administration: false,
      program: false,
    });
  });

  it("says a program's account is one", () => {
    expect(factorsIn({ ...none, factorProgram: true }).program).toBe(true);
  });

  it("gives an account that was not found no factor at all", () => {
    expect(factorsIn(undefined)).toEqual({
      own: [],
      email: false,
      administration: false,
      program: false,
    });
    expect(factorsIn(none)).toEqual({
      own: [],
      email: false,
      administration: false,
      program: false,
    });
  });
});
