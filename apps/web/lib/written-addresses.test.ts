import { describe, expect, it } from "vitest";
import { writtenParts } from "./written-addresses";

/** The text with its addresses between marks, and where each one leads. */
function read(text: string) {
  const parts = writtenParts(text);
  expect(parts.map((part) => part.text).join("")).toBe(text);
  return {
    marked: parts
      .map((part) => (part.href ? `{${part.text}}` : part.text))
      .join(""),
    leads: parts.flatMap(({ href }) => href ?? []),
  };
}

describe("the addresses written in a text", () => {
  it("are found where they stand, less what ends the sentence", () => {
    expect(
      read("See https://example.org/a?b=c#d, then\nhttp://example.com."),
    ).toEqual({
      marked: "See {https://example.org/a?b=c#d}, then\n{http://example.com}.",
      leads: ["https://example.org/a?b=c#d", "http://example.com"],
    });
    expect(read("(https://example.org/wiki/A_(b))").marked).toBe(
      "({https://example.org/wiki/A_(b)})",
    );
    expect(read("<https://example.org>?").marked).toBe(
      "<{https://example.org}>?",
    );
    expect(read("here:https://example.org/").marked).toBe(
      "here:{https://example.org/}",
    );
  });

  it("are mailboxes too, with or without their word", () => {
    expect(read("Ask “ada@example.org”, or mailto:bob@example.org!")).toEqual({
      marked: "Ask “{ada@example.org}”, or {mailto:bob@example.org}!",
      leads: ["mailto:ada@example.org", "mailto:bob@example.org"],
    });
  });

  it("are nothing that would run, hide who it is for, or open no page", () => {
    for (const text of [
      "javascript:alert(1)",
      "data:text/html,hello",
      "file:///etc/hosts",
      "ftp://example.org",
      "https://",
      "https://ada:secret@example.org",
      "mailto:ada@example.org?body=hello",
      "@ada 3@4 a@b",
      "  \n",
      "",
    ]) {
      expect(read(text).leads, text).toEqual([]);
    }
  });

  it("are read in a moment in the longest of comments", () => {
    const began = performance.now();
    for (const piece of ["https://", "a@", "(", ")", "@", "mailto:", "h"]) {
      read(piece.repeat(20_000 / piece.length));
      read(`https://example.org/${piece.repeat(20_000 / piece.length)}`);
    }
    expect(performance.now() - began).toBeLessThan(1_000);
  });
});
