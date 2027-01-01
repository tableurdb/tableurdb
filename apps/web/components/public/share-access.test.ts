import { describe, expect, it } from "vitest";
import {
  ASK_LINK,
  keepProof,
  openingOf,
  readProof,
  shareProofKey,
  shutSince,
  tryPassword,
} from "./share-access";

function memory(): Pick<Storage, "getItem" | "setItem"> & {
  dump(): Record<string, string>;
} {
  const kept = new Map<string, string>();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => {
      kept.set(key, value);
    },
    dump: () => Object.fromEntries(kept),
  };
}

const blocked = {
  getItem: (): string | null => {
    throw new Error("blocked");
  },
  setItem: (): void => {
    throw new Error("blocked");
  },
};

describe("a public link's proof", () => {
  it("is kept under the start of the link, and read again from the tab", () => {
    const store = memory();
    const key = shareProofKey("abcdefghijklmnop");
    expect(key).toBe("tableurdb_share_abcdefghijkl");
    expect(readProof(key, store)).toBeUndefined();
    keepProof(key, "proof-of-the-password", store);
    expect(readProof(key, store)).toBe("proof-of-the-password");
    expect(store.dump()).toEqual({
      tableurdb_share_abcdefghijkl: "proof-of-the-password",
    });
  });

  it("reads nothing, and keeps nothing, when the tab's storage is blocked", () => {
    expect(readProof("tableurdb_share_abcdefghijkl", blocked)).toBeUndefined();
    expect(() =>
      keepProof(
        "tableurdb_share_abcdefghijkl",
        "proof-of-the-password",
        blocked,
      ),
    ).not.toThrow();
  });
});

describe("opening a public link", () => {
  it("shows the link once it is open, and asks the password while it is locked", () => {
    expect(
      openingOf({
        isLoading: false,
        isError: false,
        error: null,
        data: { locked: false, access: "proof" },
      }),
    ).toEqual({ step: "open", data: { locked: false, access: "proof" } });
    expect(
      openingOf({
        isLoading: false,
        isError: false,
        error: null,
        data: { locked: true, access: null },
      }),
    ).toEqual({ step: "locked", data: { locked: true, access: null } });
  });

  it("says a failed read is not a link that is gone, and a gone link is not a failed read", () => {
    expect(
      openingOf({
        isLoading: true,
        isError: false,
        error: null,
        data: undefined,
      }),
    ).toEqual({ step: "loading" });
    const failed = { data: { httpStatus: 500 } };
    expect(
      openingOf({
        isLoading: false,
        isError: true,
        error: failed,
        data: undefined,
      }),
    ).toEqual({ step: "failed", error: failed });
    expect(
      openingOf({
        isLoading: false,
        isError: true,
        error: { data: { reason: { code: "unknown_share" } } },
        data: undefined,
      }),
    ).toEqual({ step: "unknown" });
    // A page left open keeps what it shows while the server is away, and
    // stops as soon as it says that the link is gone.
    const data = { locked: false };
    expect(
      openingOf({ isLoading: false, isError: true, error: failed, data }),
    ).toEqual({ step: "open", data });
    expect(
      openingOf({
        isLoading: false,
        isError: true,
        error: { data: { reason: { code: "unknown_share" } } },
        data,
      }),
    ).toEqual({ step: "unknown" });
    // One kept to signed-in people is there, for whoever signs in.
    expect(
      openingOf({
        isLoading: false,
        isError: true,
        error: { data: { reason: { code: "share_signed_out" } } },
        data: undefined,
      }),
    ).toEqual({ step: "signed_out" });
    // A link cut short when it was copied holds no link at all.
    expect(
      openingOf({
        isLoading: false,
        isError: true,
        error: { data: { reason: { code: "invalid_input" } } },
        data: undefined,
      }),
    ).toEqual({ step: "unknown" });
  });
});

describe("giving a link's password", () => {
  it("opens the link with the proof the server hands out", async () => {
    expect(
      await tryPassword(() =>
        Promise.resolve({ locked: false, access: "proof" }),
      ),
    ).toEqual({ why: "opened", access: "proof" });
  });

  it("says a password is wrong only when the server judged it so", async () => {
    expect(
      await tryPassword(() => Promise.resolve({ locked: true, access: null })),
    ).toEqual({ why: "wrong" });
    // The link is locked after too many guesses: the right password too.
    const locked = Object.assign(new Error("locked"), {
      data: { reason: { code: "share_locked" } },
    });
    expect(await tryPassword(() => Promise.reject(locked))).toEqual({
      why: "refused",
      error: locked,
    });
  });
});

describe("a link opened", () => {
  it("is asked again by itself after a refusal alone", () => {
    const at = (status: string) => ({ state: { status } });
    for (const again of [
      ASK_LINK.refetchOnWindowFocus,
      ASK_LINK.refetchOnReconnect,
    ]) {
      expect(again(at("error"))).toBe(true);
      // An answer is being written on it.
      expect(again(at("success"))).toBe(false);
    }
  });
});

describe("a link left open", () => {
  it("is asked for again once it wants a password or a session, and for nothing else", () => {
    expect(
      shutSince({ data: { reason: { code: "share_password_asked" } } }),
    ).toBe(true);
    expect(shutSince({ data: { reason: { code: "share_signed_out" } } })).toBe(
      true,
    );
    expect(shutSince({ data: { reason: { code: "unknown_share" } } })).toBe(
      false,
    );
    expect(shutSince(new Error("the network is gone"))).toBe(false);
  });
});
