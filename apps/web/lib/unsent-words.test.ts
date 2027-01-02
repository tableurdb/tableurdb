import { beforeEach, describe, expect, it } from "vitest";
import { saysSomething, sentAs, UnsentWords } from "./unsent-words";

const file = { key: "att1", filename: "screen.png", size: 7 };
const none = { body: "", files: [], replyTo: null, field: null };
const draft = { ...none, body: "Half a thought", field: "price" };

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
    words.keepComment("other", { ...none, replyTo: "comment" });
    words.keepComment("shown", { ...none, files: [file] });
    words.signedIn("ada");
    expect(words.commentsOf("ada")).toEqual({
      row: draft,
      other: { ...none, replyTo: "comment" },
      shown: { ...none, files: [file] },
    });
    expect(words.holdsComments()).toBe(true);
    words.keepComment("row", none);
    words.keepComment("shown", none);
    expect(words.commentsOf("ada")).toEqual({
      other: { ...none, replyTo: "comment" },
    });
    expect(words.commentsOf(undefined)).toEqual({});
    words.keepComment("other", none);
    expect(words.holdsComments()).toBe(false);
  });

  it("finds a form again as it was, for who was filling it alone", () => {
    const words = new UnsentWords();
    words.keepForm("proposal:row", { note: "nobody's" });
    expect(words.signedIn("ada")).toEqual([]);
    expect(words.formOf("ada", "proposal:row")).toBeUndefined();
    words.keepForm("proposal:row", { note: "Too low" });
    words.signedIn("ada");
    expect(words.formOf("ada", "proposal:row")).toEqual({ note: "Too low" });
    expect(words.formOf("ada", "proposal:other")).toBeUndefined();
    expect(words.formOf("grace", "proposal:row")).toBeUndefined();
    expect(words.formOf(undefined, "proposal:row")).toBeUndefined();
    // Open again, it holds the rest itself.
    words.formOpened("proposal:row");
    expect(words.formOf("ada", "proposal:row")).toBeUndefined();
    words.keepForm("proposal:row", { note: "Too low" });
    words.signedIn("grace");
    expect(words.formOf("grace", "proposal:row")).toBeUndefined();
    words.signedIn("ada");
    expect(words.formOf("ada", "proposal:row")).toBeUndefined();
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
    words.keepForm("proposal:row", { note: "typed" });
    words.forget();
    words.keepText("after");
    expect(words.signedIn("ada")).toEqual([]);
    expect(words.commentsOf("ada")).toEqual({});
    expect(words.formOf("ada", "proposal:row")).toBeUndefined();
  });
});

describe("the page while words wait on it", () => {
  const held = { now: 0 };
  const words = () =>
    new UnsentWords(() => {
      held.now += 1;
      return () => {
        held.now -= 1;
      };
    });
  beforeEach(() => {
    held.now = 0;
  });

  it("is held once by what is begun, until the last of it is sent", () => {
    const unsent = words();
    unsent.signedIn("ada");
    unsent.keepComment("row", draft);
    unsent.keepComment("row", { ...draft, body: "Half a thought more" });
    unsent.keepComment("other", { ...none, files: [file] });
    expect(held.now).toBe(1);
    unsent.keepComment("row", none);
    expect(held.now).toBe(1);
    unsent.keepComment("other", none);
    expect(held.now).toBe(0);
  });

  it("is not held by a comment that says nothing yet", () => {
    const unsent = words();
    unsent.signedIn("ada");
    unsent.keepComment("row", { ...none, body: " \n" });
    unsent.keepComment("other", { ...none, replyTo: "comment" });
    expect(held.now).toBe(0);
  });

  it("is held past the end of a session, and no more once all is given back", () => {
    const unsent = words();
    unsent.signedIn("ada");
    unsent.keepText("typed");
    expect(held.now).toBe(1);
    unsent.signedIn("ada");
    expect(held.now).toBe(0);
    unsent.keepForm("automation:new", { name: "Tell" });
    unsent.signedIn("ada");
    expect(held.now).toBe(1);
    unsent.formOpened("automation:new");
    expect(held.now).toBe(0);
    unsent.keepComment("row", draft);
    unsent.signedIn("ada");
    expect(held.now).toBe(1);
  });

  it("is let go as one signs out, or as someone else comes in", () => {
    const unsent = words();
    unsent.signedIn("ada");
    unsent.keepComment("row", draft);
    unsent.forget();
    expect(held.now).toBe(0);
    unsent.signedIn("ada");
    unsent.keepComment("row", draft);
    unsent.signedIn("grace");
    expect(held.now).toBe(0);
  });
});

describe("a comment that says something", () => {
  it("holds words, or a file, and more than blanks", () => {
    expect(saysSomething(draft)).toBe(true);
    expect(saysSomething({ body: " ", files: [file] })).toBe(true);
    expect(saysSomething({ body: " \n", files: [] })).toBe(false);
  });
});

describe("the id a comment is sent under", () => {
  it("is the same for the same words in the same place", () => {
    const sent = sentAs(draft);
    expect(sentAs({ ...draft, sent })).toBe(sent);
    expect(sentAs({ ...draft, body: " Half a thought ", sent })).toBe(sent);
  });

  it("is another for other words, files, or another place", () => {
    const sent = sentAs(draft);
    for (const change of [
      { body: "A whole thought" },
      { files: [file] },
      { replyTo: "comment" },
      { field: "name" },
    ]) {
      expect(sentAs({ ...draft, ...change, sent }).id).not.toBe(sent.id);
    }
  });
});
