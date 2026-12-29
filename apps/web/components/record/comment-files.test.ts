import { describe, expect, it } from "vitest";
import { filesPasted } from "./comment-files";

const shot = new File(["made up"], "image.png", { type: "image/png" });

describe("what a paste gives a comment", () => {
  it("is the picture of a screen, or the files copied", () => {
    expect(filesPasted({ types: ["Files"], files: [shot] })).toEqual([shot]);
  });

  it("is the words where there are some, and nothing of ours", () => {
    expect(
      filesPasted({
        types: ["text/plain", "text/html", "Files"],
        files: [shot],
      }),
    ).toEqual([]);
    expect(filesPasted({ types: ["text/plain"], files: [] })).toEqual([]);
  });
});
