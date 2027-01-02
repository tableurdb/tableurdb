import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Avatar } from "./badge";

describe("Avatar", () => {
  const initials = (name: string) =>
    /data-initials="([^"]*)"/.exec(
      renderToStaticMarkup(<Avatar name={name} />),
    )?.[1];

  it("draws the first character of the first two words", () => {
    expect(initials("ada  lovelace king")).toBe("AL");
    expect(initials("élise")).toBe("É");
    expect(initials(" ")).toBe("?");
  });

  it("draws whole a character written on two code units", () => {
    expect(initials("Ana \u{1F600} Ruiz")).toBe("A\u{1F600}");
    expect(initials("Ana \u{20BB7}野")).toBe("A\u{20BB7}");
  });
});
