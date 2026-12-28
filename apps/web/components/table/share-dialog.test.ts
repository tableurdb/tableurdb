import { describe, expect, it } from "vitest";
import { embedCode } from "./share-dialog";

describe("embedding a shared link", () => {
  it("writes the frame a site pastes, with the view's name made safe", () => {
    expect(
      embedCode("https://grid.example.org/s/abc", 'Sign up "now" & win'),
    ).toBe(
      '<iframe src="https://grid.example.org/s/abc" title="Sign up &quot;now&quot; &amp; win" loading="lazy" style="width: 100%; height: 600px; border: 0"></iframe>',
    );
  });
});
