import { describe, expect, it } from "vitest";
import { SaidNoFault } from "../../lib/no-fault";
import {
  backupCodesFile,
  offersEmailCode,
  ownAccountProof,
  proofNeeded,
  proving,
  totpAction,
} from "./second-factor-model";

describe("proving", () => {
  const refused = (code: string) => ({ data: { reason: { code } } });
  const failing = (cause: unknown) => () => Promise.reject(cause as Error);
  const saidFor = async (asked: "password" | "code" | null, code: string) => {
    const cause = await proving(asked, failing(refused(code))).catch(
      (error: unknown) => error,
    );
    return cause instanceof SaidNoFault ? cause.said.message : cause;
  };

  it("says a wrong proof as what was asked", async () => {
    expect(await saidFor("password", "invalid_credentials")).toBe(
      "This is not your current password.",
    );
    expect(await saidFor("code", "invalid_credentials")).toBe(
      "This code is wrong, has expired or was already used",
    );
  });

  it("leaves any other failure, and an answer, as they are", async () => {
    expect(await saidFor("password", "account_locked")).toEqual(
      refused("account_locked"),
    );
    expect(await saidFor(null, "invalid_credentials")).toEqual(
      refused("invalid_credentials"),
    );
    expect(await proving("password", () => Promise.resolve(8))).toBe(8);
  });
});

describe("offersEmailCode", () => {
  const member = {
    isAdmin: false,
    isSupport: false,
    isAuditor: false,
    instanceRoles: [],
  };

  it("offers it to a member once mail is set up", () => {
    expect(offersEmailCode(true, member)).toBe(true);
  });

  it("offers nothing without mail, or to who holds a role of Administration", () => {
    expect(offersEmailCode(false, member)).toBe(false);
    expect(offersEmailCode(undefined, member)).toBe(false);
    expect(offersEmailCode(true, { ...member, isSupport: true })).toBe(false);
    expect(offersEmailCode(true, null)).toBe(false);
  });
});

describe("totpAction", () => {
  it("offers enable when no authenticator is enrolled", () => {
    expect(totpAction([])).toBe("enable");
    expect(totpAction(["webauthn"])).toBe("enable");
  });

  it("offers replace when TOTP is already enrolled", () => {
    expect(totpAction(["totp"])).toBe("replace");
    expect(totpAction(["totp", "webauthn"])).toBe("replace");
  });
});

describe("proofNeeded", () => {
  it("asks nothing for a first authenticator", () => {
    expect(proofNeeded("totp", { methods: [], hasPassword: true })).toBeNull();
    expect(
      proofNeeded("totp", { methods: ["webauthn"], hasPassword: true }),
    ).toBeNull();
  });

  it("asks the password, or else the current code, for a replacement", () => {
    expect(proofNeeded("totp", { methods: ["totp"], hasPassword: true })).toBe(
      "password",
    );
    expect(proofNeeded("totp", { methods: ["totp"], hasPassword: false })).toBe(
      "code",
    );
  });

  it("asks a proof for a passkey whenever the account has one to give", () => {
    expect(proofNeeded("passkey", { methods: [], hasPassword: true })).toBe(
      "password",
    );
    expect(
      proofNeeded("passkey", { methods: ["totp"], hasPassword: false }),
    ).toBe("code");
    // An account from a provider, with no factor yet: nothing to prove with.
    expect(
      proofNeeded("passkey", { methods: [], hasPassword: false }),
    ).toBeNull();
  });

  it("asks nothing for a code by email as a first factor, and a proof beside another", () => {
    expect(proofNeeded("email", { methods: [], hasPassword: true })).toBeNull();
    expect(
      proofNeeded("email", { methods: [], hasPassword: false }),
    ).toBeNull();
    // Beside an authenticator or a passkey, it is one more way in.
    expect(proofNeeded("email", { methods: ["totp"], hasPassword: true })).toBe(
      "password",
    );
    expect(
      proofNeeded("email", { methods: ["totp"], hasPassword: false }),
    ).toBe("code");
    expect(
      proofNeeded("email", { methods: ["webauthn"], hasPassword: true }),
    ).toBe("password");
  });

  it("asks a proof to turn a code by email off, when there is one to give", () => {
    expect(
      proofNeeded("email_off", { methods: ["email"], hasPassword: true }),
    ).toBe("password");
    expect(
      proofNeeded("email_off", {
        methods: ["email", "totp"],
        hasPassword: false,
      }),
    ).toBe("code");
    expect(
      proofNeeded("email_off", { methods: ["email"], hasPassword: false }),
    ).toBeNull();
  });
});

describe("backupCodesFile", () => {
  it("writes one code per line under the instance and the day", () => {
    expect(
      backupCodesFile(["AAAA", "BBBB"], "grid.example.org", "2026-11-13"),
    ).toBe("TableurDB — grid.example.org\n2026-11-13\n\nAAAA\nBBBB\n");
  });
});

describe("what one's own account asks as a proof", () => {
  const asks = (
    hasPassword: boolean,
    ...mfaMethods: Array<"totp" | "webauthn" | "email">
  ) => ownAccountProof({ hasPassword, mfaMethods });

  it("asks for what the account has", () => {
    expect(asks(true)).toEqual({
      password: true,
      code: false,
      recentSignIn: false,
    });
    expect(asks(true, "totp", "webauthn")).toEqual({
      password: true,
      code: true,
      recentSignIn: false,
    });
  });

  it("asks for a recent sign-in where the rest is not enough", () => {
    for (const methods of [["webauthn"], ["email"]] as const) {
      expect(asks(true, ...methods).recentSignIn).toBe(true);
    }
    expect(asks(false).recentSignIn).toBe(true);
  });
});
