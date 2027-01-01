import { describe, expect, it } from "vitest";
import { fromOutside, refuseStrayFiles } from "./file-drop";

/** A page that refuses stray files, and what becomes of one let go on it. */
function page() {
  const hears = new Map<string, (event: DragEvent) => void>();
  refuseStrayFiles({
    addEventListener: (name: string, hear: (event: DragEvent) => void) => {
      hears.set(name, hear);
    },
  } as never);
  return (
    name: "dragover" | "drop",
    target: object,
    types: string[] = ["Files"],
    answered = false,
  ) => {
    const event = {
      target,
      defaultPrevented: answered,
      dataTransfer: { types, dropEffect: "copy" },
      preventDefault: () => {
        event.defaultPrevented = true;
      },
    };
    hears.get(name)?.(event as never);
    return {
      stays: event.defaultPrevented,
      effect: event.dataTransfer.dropEffect,
    };
  };
}

describe("a file let go where nothing takes it", () => {
  it("leaves the page where it is, and is said no to", () => {
    const over = page();
    expect(over("dragover", { tagName: "DIV" })).toEqual({
      stays: true,
      effect: "none",
    });
    expect(over("drop", { tagName: "DIV" }).stays).toBe(true);
    expect(over("drop", { tagName: "INPUT", type: "text" }).stays).toBe(true);
  });

  it("is left to what takes it", () => {
    const over = page();
    const chooser = { tagName: "INPUT", type: "file" };
    expect(over("dragover", chooser).stays).toBe(false);
    expect(over("drop", chooser).stays).toBe(false);
    // One that answered keeps its own answer.
    expect(over("dragover", { tagName: "DIV" }, ["Files"], true).effect).toBe(
      "copy",
    );
    const text = { tagName: "DIV", isContentEditable: true };
    expect(over("dragover", text).stays).toBe(false);
    expect(over("drop", text).stays).toBe(true);
  });

  it("is from outside, unless it is a picture of the page", () => {
    const hears = new Map<string, (event: DragEvent) => void>();
    refuseStrayFiles({
      addEventListener: (name: string, hear: (event: DragEvent) => void) => {
        hears.set(name, hear);
      },
    } as never);
    /** What a drag that begins in the page carries, once the page heard it. */
    const begun = (...types: string[]) => {
      const dataTransfer = {
        types,
        setData: (type: string) => types.push(type),
      };
      hears.get("dragstart")?.({ dataTransfer } as never);
      return dataTransfer;
    };
    expect(fromOutside({ types: ["Files"] })).toBe(true);
    expect(fromOutside({ types: ["text/uri-list", "Files"] })).toBe(true);
    expect(fromOutside(begun("text/uri-list", "text/html", "Files"))).toBe(
      false,
    );
    // A row or a word is left as it is.
    expect(begun("text/plain").types).toEqual(["text/plain"]);
    expect(fromOutside({ types: ["text/plain"] })).toBe(false);
  });

  it("is no word nor row of the page", () => {
    const over = page();
    expect(over("dragover", { tagName: "DIV" }, ["text/plain"]).stays).toBe(
      false,
    );
    expect(over("drop", { tagName: "DIV" }, ["text/plain"]).stays).toBe(false);
  });
});
