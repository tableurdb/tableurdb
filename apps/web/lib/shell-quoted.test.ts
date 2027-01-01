import { describe, expect, it } from "vitest";
import { shellQuoted } from "./shell-quoted";
import { argumentsOf } from "./shell.test-helpers";

describe("shellQuoted", () => {
  it("leaves what a shell reads as it is", () => {
    expect(shellQuoted("https://grid.example.org/mcp")).toBe(
      "https://grid.example.org/mcp",
    );
  });

  it("gives a program each text whole, and runs nothing of it", () => {
    const every = String.fromCharCode(
      ...Array.from({ length: 95 }, (_, code) => 32 + code),
    );
    for (const text of [
      "À l'étude",
      "'; ran; '",
      "$(ran)",
      "`ran`",
      '"; ran; "',
      "two  words\nand a line",
      "$HOME ~ * ? [a] {b,c} !! \\",
      "'",
      "",
      "=ran",
      every,
    ]) {
      expect(argumentsOf(`program ${shellQuoted(text)}`), text).toEqual([text]);
    }
  });
});
