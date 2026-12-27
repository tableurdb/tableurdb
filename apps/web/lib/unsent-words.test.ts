import { describe, expect, it } from "vitest";
import { UnsentWords } from "./unsent-words";

const draft = { body: "Half a thought", replyTo: null, field: "price" };

describe("words not sent when a session ended", () => {
  it("gives a text back to who typed it, once", () => {
    const words = new UnsentWords();
    expect(words.signedIn("ada")).toEqual([]);
    words.keepText("one");
    words.keepText("two");
    expect(words.signedIn("ada")).toEqual(["one", "two"]);
    expect(words.signedIn("ada")).toEqual([]);
  });

  it("gives nothing to someone else, nor back to the first one after", () => {
    const words = new UnsentWords();
    words.signedIn("ada");
    words.keepText("private");
    words.keepComment("row", draft);
    // Read by a page drawn before the shell has said who came in.
    expect(words.commentsOf("grace")).toEqual({});
    expect(words.signedIn("grace")).toEqual([]);
    expect(words.commentsOf("grace")).toEqual({});
    expect(words.signedIn("ada")).toEqual([]);
    expect(words.commentsOf("ada")).toEqual({});
  });

  it("finds a comment again on its row, until it is sent", () => {
    const words = new UnsentWords();
    words.signedIn("ada");
    words.keepComment("row", draft);
    words.keepComment("other", { body: "", replyTo: "comment", field: null });
    words.signedIn("ada");
    expect(words.commentsOf("ada")).toEqual({
      row: draft,
      other: { body: "", replyTo: "comment", field: null },
    });
    words.keepComment("row", { body: "", replyTo: null, field: null });
    expect(words.commentsOf("ada")).toEqual({
      other: { body: "", replyTo: "comment", field: null },
    });
    expect(words.commentsOf(undefined)).toEqual({});
  });

  it("keeps nothing once signed out, nor a blank", () => {
    const words = new UnsentWords();
    words.keepText("nobody's");
    words.keepComment("row", draft);
    expect(words.commentsOf(undefined)).toEqual({});
    expect(words.signedIn("ada")).toEqual([]);
    expect(words.commentsOf("ada")).toEqual({});
    words.keepText(" \n");
    expect(words.signedIn("ada")).toEqual([]);
    words.keepText("typed");
    words.keepComment("row", draft);
    words.forget();
    words.keepText("after");
    expect(words.signedIn("ada")).toEqual([]);
    expect(words.commentsOf("ada")).toEqual({});
  });
});
