import { describe, expect, it } from "vitest";
import { filesPasted } from "./pasted-files";

const shot = new File(["made up"], "image.png", { type: "image/png" });
const plan = new File(["made up"], "north plan.txt", { type: "text/plain" });
const held = (types: string[], files: File[], words = "") => ({
  types,
  files,
  getData: (type: string) => (type === "text/plain" ? words : ""),
});

describe("the files a paste gives", () => {
  it("are the picture of a screen, or the files copied", () => {
    expect(filesPasted(held(["Files"], [shot]))).toEqual([shot]);
    expect(filesPasted(held(["text/html", "Files"], [shot]))).toEqual([shot]);
    expect(filesPasted(held(["text/plain", "Files"], [shot]))).toEqual([shot]);
  });

  it("are those of a folder, whose names come as words", () => {
    const types = ["text/plain", "Files"];
    expect(filesPasted(held(types, [plan], "north plan.txt"))).toEqual([plan]);
    expect(
      filesPasted(
        held(
          types,
          [plan, shot],
          "/home/ada/north plan.txt\n/home/ada/image.png\n",
        ),
      ),
    ).toEqual([plan, shot]);
  });

  it("are none where there are words to read", () => {
    const types = ["text/plain", "Files"];
    expect(filesPasted(held(types, [shot], "a\tb"))).toEqual([]);
    expect(filesPasted(held(types, [shot], "image.png\nAlpha"))).toEqual([]);
    expect(filesPasted(held(["text/plain"], [], "Alpha"))).toEqual([]);
    // A cell that holds a picture's name comes as the table it was in, too.
    expect(
      filesPasted(
        held(["text/plain", "text/html", "Files"], [shot], "image.png"),
      ),
    ).toEqual([]);
  });
});
