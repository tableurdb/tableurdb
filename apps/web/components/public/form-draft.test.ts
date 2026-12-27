import { describe, expect, it } from "vitest";
import { UNREADABLE_DATE } from "../../lib/typed-date";
import type { CatalogColumn } from "../../lib/types";
import {
  draftKey,
  DRAFT_DAYS,
  type DraftStore,
  dropOldDrafts,
  keepDraft,
  openDraft,
  type OpenedForm,
  readDraft,
} from "./form-draft";

const DAY = 86_400_000;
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
    expect(readDraft(store, form, NOW + DAY)).toEqual({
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
    expect(readDraft(store, form, NOW + DAY)?.at).toEqual(new Date(NOW));
    keepDraft(store, form, { ...answers, name: "Bo" }, NOW + DAY);
    expect(readDraft(store, form, NOW + DAY)?.at).toEqual(new Date(NOW + DAY));
  });

  it("belongs to the link it was begun from, and to its language", () => {
    const store = memory();
    const first = { ...form, given: { name: "Customer A" } };
    const second = { ...form, given: { name: "Customer B" } };
    keepDraft(store, first, { name: "Customer A", size: "S" }, NOW);
    expect(readDraft(store, second, NOW)).toBeUndefined();
    expect(readDraft(store, { ...first, locale: "fr" }, NOW)).toBeUndefined();
    // Opened and left as it was, the other link takes nothing away.
    keepDraft(store, second, second.given, NOW);
    expect(readDraft(store, first, NOW)?.answers).toEqual({ size: "S" });
  });

  it("holds what the link filled and the visitor emptied", () => {
    const store = memory();
    const filled = { ...form, given: { name: "Ada" } };
    keepDraft(store, filled, { name: "" }, NOW);
    expect(readDraft(store, filled, NOW)?.answers).toEqual({ name: "" });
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
    expect(readDraft(store, { ...form, columns: changed }, NOW)).toEqual({
      at: new Date(NOW),
      answers: { agreed: true, tags: ["blue"] },
      files: false,
    });
    const none = [column("size", "single_select", options("L"))];
    expect(readDraft(store, { ...form, columns: none }, NOW)).toBeUndefined();
  });

  it("asks the answers for a field, whatever its name", () => {
    const store = memory();
    const odd = { ...form, columns: [column("constructor", "text")] };
    keepDraft(store, odd, {}, NOW);
    expect(store.texts.size).toBe(0);
    keepDraft(store, form, answers, NOW);
    expect(readDraft(store, odd, NOW)).toBeUndefined();
  });

  it("goes after its days, and one from another time is not read", () => {
    const store = memory();
    keepDraft(store, form, answers, NOW);
    expect(readDraft(store, form, NOW + DRAFT_DAYS * DAY)).toBeDefined();
    expect(readDraft(store, form, NOW + DRAFT_DAYS * DAY + 1)).toBeUndefined();
    expect(readDraft(store, form, NOW - 1)).toBeUndefined();
  });

  it("is nothing when what is kept is not one", () => {
    const store = memory();
    for (const text of ["", "{", "null", "[]", '{"at":1}']) {
      store.setItem(draftKey(TOKEN), text);
      expect(readDraft(store, form, NOW), text).toBeUndefined();
    }
  });

  it("does without a store that refuses", () => {
    for (const store of [refusing, undefined]) {
      expect(() => keepDraft(store, form, answers, NOW)).not.toThrow();
      expect(readDraft(store, form, NOW)).toBeUndefined();
      expect(() => dropOldDrafts(store, NOW)).not.toThrow();
      expect(openDraft(form, true, () => store)).toBeUndefined();
    }
  });
});

describe("dropOldDrafts", () => {
  it("takes away the drafts of any form past their days, and no more", () => {
    const store = memory();
    const other = { ...form, token: "zyxwvutsrqponm" };
    keepDraft(store, other, answers, NOW - 8 * DAY);
    keepDraft(store, form, answers, NOW);
    store.setItem(draftKey("broken-token"), "{");
    store.setItem("tableurdb-theme", "dark");
    dropOldDrafts(store, NOW);
    expect([...store.texts.keys()]).toEqual([
      draftKey(TOKEN),
      "tableurdb-theme",
    ]);
  });
});

describe("openDraft", () => {
  const stores = () => {
    const tab = memory();
    const device = memory();
    return { tab, device, of: (on: boolean) => (on ? device : tab) };
  };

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
