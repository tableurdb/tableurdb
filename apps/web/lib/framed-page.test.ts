import { describe, expect, it } from "vitest";
import { frameHeight, framingSite } from "./framed-page";

describe("a page in another site's frame", () => {
  it("is held by the site its browser names, or the one it came from", () => {
    const portal = "https://portal.example.org";
    expect(framingSite([portal, "https://example.com"], "")).toBe(portal);
    expect(framingSite(undefined, `${portal}/join?from=mail`)).toBe(portal);
    // Kept to itself by the site that frames it, or a page of no site.
    expect(framingSite(undefined, "")).toBeNull();
    expect(framingSite([], "")).toBeNull();
    expect(framingSite(["null"], `${portal}/`)).toBeNull();
  });

  it("is never too short for a calendar opened in it", () => {
    expect(frameHeight(1200.2)).toBe(1201);
    expect(frameHeight(90)).toBe(560);
  });
});
