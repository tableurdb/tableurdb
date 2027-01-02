import { describe, expect, it } from "vitest";
import { personOfSession, sameAccount } from "./page-person";

const own = personOfSession({ id: "a1" });
const acting = personOfSession({ id: "a1", actingAs: { id: "b2" } });

describe("whose rights a session has", () => {
  it("is its own account's, or those of the person it acts as", () => {
    expect(own).toBe("a1");
    expect(personOfSession({ id: "a1", actingAs: null })).toBe("a1");
    // Not the person's own session, whose writes are theirs alone.
    expect(acting).not.toBe(personOfSession({ id: "b2" }));
    expect(acting).not.toBe(own);
  });

  it("tells one account, whoever it acts as, from another", () => {
    const other = personOfSession({ id: "a1", actingAs: { id: "c3" } });
    expect([sameAccount(own, acting), sameAccount(acting, other)]).toEqual([
      true,
      true,
    ]);
    expect(sameAccount(acting, personOfSession({ id: "b2" }))).toBe(false);
    expect(sameAccount(own, personOfSession({ id: "a12" }))).toBe(false);
  });
});
