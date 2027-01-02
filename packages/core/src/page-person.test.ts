import { describe, expect, it } from "vitest";
import { personOfSession } from "./page-person";

describe("whose rights a session has", () => {
  it("is its own account, or the person it acts as", () => {
    expect(personOfSession({ id: "a1" })).toBe("a1");
    expect(personOfSession({ id: "a1", actingAs: null })).toBe("a1");
    expect(personOfSession({ id: "a1", actingAs: { id: "b2" } })).toBe("b2");
  });
});
