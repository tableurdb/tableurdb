import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepNoticeFocus } from "./notice-focus";

/** What the page holds, as far as the keyboard meets it. */
class FakeElement extends EventTarget {
  isConnected = true;
  readonly parts: FakeElement[] = [];
  readonly focus = vi.fn(() => {
    page.activeElement = this;
  });

  contains(other: unknown): boolean {
    return other === this || this.parts.some((part) => part.contains(other));
  }
}

let page: { activeElement: FakeElement | null; body: FakeElement };
let notices: FakeElement;
let changed: () => void;

/** An event of the notices goes no further. */
const kept = vi.fn();
const cell = new FakeElement();
const link = new FakeElement();

/** The keyboard goes from what has it to another, or nowhere. */
function goes(to: FakeElement | null): void {
  const from = page.activeElement;
  page.activeElement = to ?? page.body;
  const say = (type: string, target: FakeElement, relatedTarget: unknown) => {
    const event = new Event(type);
    Object.defineProperties(event, {
      target: { value: target },
      relatedTarget: { value: relatedTarget },
    });
    vi.spyOn(event, "stopPropagation").mockImplementation(kept);
    notices.dispatchEvent(event);
  };
  if (from && notices.contains(from)) say("focusout", from, to);
  if (to && notices.contains(to)) say("focusin", to, from);
}

/** A notice's button, in the page. */
function button(): FakeElement {
  const made = new FakeElement();
  notices.parts.push(made);
  return made;
}

/** A notice goes away with its button, which says nothing of the keyboard. */
function closes(gone: FakeElement): void {
  gone.isConnected = false;
  notices.parts.splice(notices.parts.indexOf(gone), 1);
  if (page.activeElement === gone) page.activeElement = page.body;
  changed();
}

beforeEach(() => {
  vi.clearAllMocks();
  notices = new FakeElement();
  page = { activeElement: link, body: new FakeElement() };
  vi.stubGlobal("document", page);
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("Node", FakeElement);
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(told: () => void) {
        changed = told;
      }
      observe() {}
      disconnect() {
        changed = () => undefined;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const keep = () => keepNoticeFocus(notices as unknown as HTMLElement);

describe("the keyboard in the notices", () => {
  it("goes back to what had it once its notice is gone", () => {
    keep();
    const undo = button();
    const close = button();
    goes(undo);
    goes(close);
    closes(close);
    expect(link.focus).toHaveBeenCalledTimes(1);
    expect(page.activeElement).toBe(link);
  });

  it("goes back past the last of them, but not for another window", () => {
    keep();
    const undo = button();
    goes(undo);
    const event = new Event("focusout");
    Object.defineProperty(event, "relatedTarget", { value: null });
    notices.dispatchEvent(event);
    expect(link.focus).not.toHaveBeenCalled();
    goes(null);
    expect(page.activeElement).toBe(link);
  });

  it("stays where one goes on to, as the others go away too", () => {
    keep();
    const undo = button();
    const other = button();
    goes(undo);
    goes(cell);
    closes(undo);
    closes(other);
    expect(link.focus).not.toHaveBeenCalled();
    expect(page.activeElement).toBe(cell);
  });

  it("is not told to what draws them, and is left alone once stopped", () => {
    const stop = keep();
    const undo = button();
    goes(undo);
    expect(kept).toHaveBeenCalledTimes(1);
    stop();
    closes(undo);
    expect(link.focus).not.toHaveBeenCalled();
  });
});
