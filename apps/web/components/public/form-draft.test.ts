import { describe, expect, it } from "vitest";
import { UNREADABLE_DATE } from "../../lib/typed-date";
import type { CatalogColumn } from "../../lib/types";
import {
  draftKey,
  draftSent,
  DRAFT_DAYS,
  type DraftStore,
  dropOldDrafts,
  forgetDraft,
  keepDraft,
  keyDraft,
  openDraft,
  type OpenedForm,
  readDraft,
  TAB_DRAFT_MINUTES,
} from "./form-draft";

const DAY = 86_400_000;
const MINUTE = 60_000;
/** Where a draft is: on the device, or in the tab. */
const DEVICE = true;
const TAB = false;
const NOW = Date.UTC(2026, 11, 27, 9);
const TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789";

function memory(): DraftStore & { texts: Map<string, string> } {
  const texts = new Map<string, string>();
  return {
    texts,
    get length() {
      return texts.size;
    },
    key: (at) => [...texts.keys()][at] ?? null,
    getItem: (key) => texts.get(key) ?? null,
    setItem: (key, value) => void texts.set(key, value),
    removeItem: (key) => void texts.delete(key),
  };
}

const refusing: DraftStore = {
  get length(): number {
    throw new Error("refused");
  },
  key: () => null,
  getItem: () => {
    throw new Error("refused");
  },
  setItem: () => {
    throw new Error("full");
  },
  removeItem: () => {
    throw new Error("refused");
  },
};

const column = (name: string, fieldType: string, config: object = {}) =>
  ({ name, label: name, fieldType, config }) as CatalogColumn;
const options = (...names: string[]) => ({
  options: names.map((name) => ({ name, color: "gray" })),
});

const columns = [
  column("name", "text"),
  column("due", "date"),
  column("agreed", "boolean"),
  column("size", "single_select", options("S", "M")),
  column("tags", "multi_select", options("red", "blue")),
  column("files", "attachment"),
];
const form: OpenedForm = { token: TOKEN, locale: "en", given: {}, columns };
const answers = {
  name: "Ada",
  agreed: true,
  size: "M",
  tags: ["red", "blue"],
};

describe("an answer begun and not sent", () => {
  it("is taken up again as it was, but for its files", () => {
    const store = memory();
    keepDraft(store, form, { ...answers, files: ["key-1"] }, NOW);
    expect(readDraft(store, form, DEVICE, NOW + DAY)).toEqual({
      at: new Date(NOW),
      answers,
      files: true,
    });
    expect([...store.texts.values()].join()).not.toContain("key-1");
    // The link is what opens the form: no more of it than its beginning.
    expect([...store.texts.keys()].join()).not.toContain(TOKEN);
  });

  it("is not kept while nothing is said", () => {
    const store = memory();
    keepDraft(store, form, {}, NOW);
    keepDraft(store, form, { name: "", tags: [], files: [] }, NOW);
    keepDraft(store, form, { due: UNREADABLE_DATE }, NOW);
    expect(store.texts.size).toBe(0);
    keepDraft(store, form, { name: "Ada" }, NOW);
    keepDraft(store, form, { name: "" }, NOW);
    expect(store.texts.size).toBe(0);
  });

  it("keeps the day it was last changed, however often it is read", () => {
    const store = memory();
    keepDraft(store, form, answers, NOW);
    keepDraft(store, form, { ...answers }, NOW + DAY);
    expect(readDraft(store, form, DEVICE, NOW + DAY)?.at).toEqual(
      new Date(NOW),
    );
    keepDraft(store, form, { ...answers, name: "Bo" }, NOW + DAY);
    expect(readDraft(store, form, DEVICE, NOW + DAY)?.at).toEqual(
      new Date(NOW + DAY),
    );
  });

  it("belongs to the link it was begun from, and to its language", () => {
    const store = memory();
    const first = { ...form, given: { name: "Customer A" } };
    const second = { ...form, given: { name: "Customer B" } };
    keepDraft(store, first, { name: "Customer A", size: "S" }, NOW);
    expect(readDraft(store, second, DEVICE, NOW)).toBeUndefined();
    expect(
      readDraft(store, { ...first, locale: "fr" }, DEVICE, NOW),
    ).toBeUndefined();
    // Opened and left as it was, the other link takes nothing away.
    keepDraft(store, second, second.given, NOW);
    expect(readDraft(store, first, DEVICE, NOW)?.answers).toEqual({
      size: "S",
    });
  });

  it("holds what the link filled and the visitor emptied", () => {
    const store = memory();
    const filled = { ...form, given: { name: "Ada" } };
    keepDraft(store, filled, { name: "" }, NOW);
    expect(readDraft(store, filled, DEVICE, NOW)?.answers).toEqual({
      name: "",
    });
  });

  it("leaves out what the form no longer asks or takes", () => {
    const store = memory();
    keepDraft(store, form, { ...answers, due: "2026-12-31" }, NOW);
    const changed = [
      column("due", "text"),
      column("agreed", "boolean"),
      column("size", "single_select", options("S", "L")),
      column("tags", "multi_select", options("blue")),
    ];
    expect(
      readDraft(store, { ...form, columns: changed }, DEVICE, NOW),
    ).toEqual({
      at: new Date(NOW),
      answers: { agreed: true, tags: ["blue"] },
      files: false,
    });
    const none = [column("size", "single_select", options("L"))];
    expect(
      readDraft(store, { ...form, columns: none }, DEVICE, NOW),
    ).toBeUndefined();
  });

  it("asks the answers for a field, whatever its name", () => {
    const store = memory();
    const odd = { ...form, columns: [column("constructor", "text")] };
    keepDraft(store, odd, {}, NOW);
    expect(store.texts.size).toBe(0);
    keepDraft(store, form, answers, NOW);
    expect(readDraft(store, odd, DEVICE, NOW)).toBeUndefined();
  });

  it("goes after its days, and one from another time is not read", () => {
    const store = memory();
    keepDraft(store, form, answers, NOW);
    expect(
      readDraft(store, form, DEVICE, NOW + DRAFT_DAYS * DAY),
    ).toBeDefined();
    expect(
      readDraft(store, form, DEVICE, NOW + DRAFT_DAYS * DAY + 1),
    ).toBeUndefined();
    expect(readDraft(store, form, DEVICE, NOW - 1)).toBeUndefined();
  });

  it("comes back in a tab for some minutes after its last change", () => {
    const store = memory();
    const life = TAB_DRAFT_MINUTES * MINUTE;
    keepDraft(store, form, answers, NOW);
    expect(readDraft(store, form, TAB, NOW + life)).toBeDefined();
    expect(readDraft(store, form, TAB, NOW + life + 1)).toBeUndefined();
    keepDraft(store, form, { ...answers, name: "Bo" }, NOW + life);
    expect(readDraft(store, form, TAB, NOW + 2 * life)).toBeDefined();
  });

  it("keeps what it was sent under, however it is changed since", () => {
    const store = memory();
    keepDraft(store, form, answers, NOW);
    keyDraft(store, TOKEN, "sent-1");
    expect(readDraft(store, form, DEVICE, NOW)?.key).toBe("sent-1");
    keepDraft(store, form, { ...answers, name: "Bo" }, NOW);
    expect(readDraft(store, form, DEVICE, NOW)?.key).toBe("sent-1");
    // Begun from another link to the form, it is another answer.
    const other = { ...form, given: { name: "Customer B" } };
    keepDraft(store, other, { name: "Cy" }, NOW);
    expect(readDraft(store, other, DEVICE, NOW)?.key).toBeUndefined();
  });

  it("waits no longer than its key once sent, however it is changed since", () => {
    const store = memory();
    const at = (now: number) => readDraft(store, form, DEVICE, now)?.at;
    keepDraft(store, form, answers, NOW);
    keyDraft(store, TOKEN, "key-1");
    keepDraft(store, form, { ...answers, name: "Bo" }, NOW + 5 * DAY);
    expect(at(NOW + 5 * DAY)).toEqual(new Date(NOW));
    expect(at(NOW + DRAFT_DAYS * DAY + 1)).toBeUndefined();
    // Refused, it is an answer begun as any other.
    keyDraft(store, TOKEN, undefined);
    keepDraft(store, form, { ...answers, name: "Cy" }, NOW + 6 * DAY);
    expect(at(NOW + 6 * DAY)).toEqual(new Date(NOW + 6 * DAY));
  });

  it("notes no key where nothing is kept, or can be", () => {
    const store = memory();
    keyDraft(store, TOKEN, "sent-1");
    expect(store.texts.size).toBe(0);
    expect(() => keyDraft(refusing, TOKEN, "sent-1")).not.toThrow();
    expect(() => keyDraft(undefined, TOKEN, "sent-1")).not.toThrow();
  });

  it("asks for its files again until they are chosen", () => {
    const store = memory();
    const missing = (at: number) => readDraft(store, form, TAB, at)?.files;
    keepDraft(store, form, { name: "Ada", files: ["key-1"] }, NOW);
    // Taken up again, as many times as its page is read.
    const { answers: back } = readDraft(store, form, TAB, NOW) ?? {};
    keepDraft(store, form, { ...back }, NOW + 1);
    expect(readDraft(store, form, TAB, NOW + 1)).toEqual({
      at: new Date(NOW),
      answers: { name: "Ada" },
      files: true,
    });
    keepDraft(store, form, { name: "Bo" }, NOW + 2);
    expect(missing(NOW + 2)).toBe(true);
    // Chosen, then taken away: there is none left to choose.
    keepDraft(store, form, { name: "Bo", files: ["key-2"] }, NOW + 3);
    keepDraft(store, form, { name: "Bo", files: [] }, NOW + 4);
    expect(missing(NOW + 4)).toBe(false);
    // Of files alone, it is an answer all the same.
    keepDraft(store, form, { files: ["key-3"] }, NOW + 5);
    keepDraft(store, form, {}, NOW + 6);
    expect(missing(NOW + 6)).toBe(true);
  });

  it("is nothing when what is kept is not one", () => {
    const store = memory();
    for (const text of ["", "{", "null", "[]", '{"at":1}']) {
      store.setItem(draftKey(TOKEN), text);
      expect(readDraft(store, form, DEVICE, NOW), text).toBeUndefined();
    }
  });

  it("does without a store that refuses", () => {
    for (const store of [refusing, undefined]) {
      expect(() => keepDraft(store, form, answers, NOW)).not.toThrow();
      expect(readDraft(store, form, DEVICE, NOW)).toBeUndefined();
      expect(() => dropOldDrafts(() => store, NOW)).not.toThrow();
      expect(() => forgetDraft(TOKEN, () => store)).not.toThrow();
      expect(openDraft(form, true, () => store)).toBeUndefined();
    }
  });
});

/** A browser's two stores. */
const stores = () => {
  const tab = memory();
  const device = memory();
  return { tab, device, of: (on: boolean) => (on ? device : tab) };
};

describe("dropOldDrafts", () => {
  it("takes away the drafts of any form past their days, and no more", () => {
    const { device: store, of } = stores();
    const other = { ...form, token: "zyxwvutsrqponm" };
    keepDraft(store, other, answers, NOW - 8 * DAY);
    keepDraft(store, form, answers, NOW);
    store.setItem(draftKey("broken-token"), "{");
    store.setItem("tableurdb-theme", "dark");
    dropOldDrafts(of, NOW);
    expect([...store.texts.keys()]).toEqual([
      draftKey(TOKEN),
      "tableurdb-theme",
    ]);
  });

  it("takes a tab's away past its minutes", () => {
    const { tab, device, of } = stores();
    keepDraft(tab, form, answers, NOW);
    keepDraft(device, form, answers, NOW);
    dropOldDrafts(of, NOW + TAB_DRAFT_MINUTES * MINUTE);
    expect(tab.texts.size).toBe(1);
    dropOldDrafts(of, NOW + TAB_DRAFT_MINUTES * MINUTE + 1);
    expect(tab.texts.size).toBe(0);
    expect(device.texts.size).toBe(1);
  });
});

describe("forgetDraft", () => {
  it("erases a form's wherever it is, and no other", () => {
    const { tab, device, of } = stores();
    const other = { ...form, token: "zyxwvutsrqponm" };
    for (const store of [tab, device]) {
      keepDraft(store, form, answers, NOW);
      keepDraft(store, other, answers, NOW);
    }
    forgetDraft(TOKEN, of);
    for (const store of [tab, device]) {
      expect([...store.texts.keys()]).toEqual([draftKey(other.token)]);
    }
  });
});

describe("openDraft", () => {
  it("reads the tab's, or the device's when the form says so", () => {
    const kept = stores();
    keepDraft(kept.tab, form, { name: "In the tab" });
    keepDraft(kept.device, form, { name: "On the device" });
    expect(openDraft(form, true, kept.of)?.answers).toEqual({
      name: "On the device",
    });
    expect(openDraft(form, false, kept.of)?.answers).toEqual({
      name: "In the tab",
    });
  });

  it("takes off the device what the form no longer keeps there", () => {
    const kept = stores();
    keepDraft(kept.device, form, answers);
    expect(openDraft(form, false, kept.of)).toBeUndefined();
    expect(kept.device.texts.size).toBe(0);
  });
});

describe("draftSent", () => {
  it("knows an answer that left and got no reply, and no other", () => {
    const { tab, of } = stores();
    const sent = (
      now = NOW,
      stored: (onDevice: boolean) => DraftStore | undefined = of,
    ) => draftSent(TOKEN, TAB, stored, now);
    expect(sent()).toBe(false);
    keepDraft(tab, form, answers, NOW);
    // Begun, it went nowhere.
    expect(sent()).toBe(false);
    keyDraft(tab, TOKEN, "key-1");
    expect(sent()).toBe(true);
    // Refused, it is an answer begun as before.
    keyDraft(tab, TOKEN, undefined);
    expect(sent()).toBe(false);
    expect(readDraft(tab, form, TAB, NOW)).toEqual({
      at: new Date(NOW),
      answers,
      files: false,
    });
    keyDraft(tab, TOKEN, "key-2");
    expect(draftSent(TOKEN, DEVICE, of, NOW)).toBe(false);
    expect(sent(NOW + TAB_DRAFT_MINUTES * MINUTE + 1)).toBe(false);
    expect(sent(NOW, () => refusing)).toBe(false);
    expect(sent(NOW, () => undefined)).toBe(false);
  });
});
