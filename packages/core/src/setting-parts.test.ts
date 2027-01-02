import { describe, expect, it } from "vitest";
import {
  namesChanged,
  partsChanged,
  partsJoined,
  partsLeft,
  withNames,
  withParts,
} from "./setting-parts";
import { VIEW_SETTINGS } from "./view-config";

type Ending = { ending: string; successMessage?: string };
const listed = (...items: (string | Ending)[]) => ({
  form: {
    endings: items.map((item) =>
      typeof item === "string" ? { ending: item } : item,
    ),
  },
});
const change = (was: unknown, now: unknown) =>
  partsChanged(VIEW_SETTINGS, was, now);
const made = (stored: unknown, by: unknown) =>
  withParts(VIEW_SETTINGS, stored, by);

describe("a change of a list, item by item", () => {
  it("leads from any list to any other", () => {
    // Names that an object puts before the others, whatever their turn.
    const names = ["b", "2", "1", "a"];
    const lists = names.flatMap((first) =>
      names.flatMap((second) => [
        [first],
        first === second ? [] : [first, second],
        names.filter((name) => name !== first),
        [second, ...names.filter((name) => name !== second)],
      ]),
    );
    for (const was of lists) {
      for (const now of lists) {
        const by = change(listed(...was), listed(...now));
        expect(made(listed(...was), by) ?? listed()).toEqual(
          now.length > 0 ? listed(...now) : listed(),
        );
      }
    }
  });

  it("names the items that differ alone, and their order where it does", () => {
    const was = listed("a", "b", "c");
    expect(
      change(was, listed("a", { ending: "b", successMessage: "Bye" }, "c")),
    ).toEqual({
      form: { endings: { items: { b: { successMessage: "Bye" } } } },
    });
    expect(change(was, listed("a", "c", "d"))).toEqual({
      form: { endings: { items: { b: null, d: { ending: "d" } } } },
    });
    expect(change(was, listed("b", "a", "c"))).toEqual({
      form: { endings: { order: ["b", "a", "c"] } },
    });
    expect(change(was, was)).toEqual({});
  });

  it("keeps what two people do to one list at once", () => {
    const was = listed("a", "b", "c");
    const theirs = listed(
      { ending: "a", successMessage: "Theirs" },
      "new",
      "b",
    );
    for (const [mine, both] of [
      [
        listed("a", "b", { ending: "c", successMessage: "Mine" }),
        ["a", "new", "b"],
      ],
      [listed("c", "b", "a"), ["b", "a", "new"]],
      [listed("c", "a", "b"), ["a", "new", "b"]],
      [listed("a", "b", "c", "d"), ["a", "new", "b", "d"]],
      [listed("b", "c"), ["new", "b"]],
    ] as const) {
      const kept = made(theirs, change(was, mine)) as typeof was;
      expect(kept.form.endings.map(({ ending }) => ending)).toEqual(both);
      expect(kept.form.endings).toEqual(
        both.map(
          (name) =>
            theirs.form.endings.find(({ ending }) => ending === name) ?? {
              ending: name,
            },
        ),
      );
    }
  });

  it("follows another change, and waits, down to what an item is made of", () => {
    const word = (label: string) => ({
      form: { fields: { items: { mail: { label } } } },
    });
    const must = {
      form: {
        fields: { items: { mail: { required: true } }, order: ["mail"] },
      },
    };
    const both = partsJoined(VIEW_SETTINGS, word("Mail"), must);
    expect(both).toEqual({
      form: {
        fields: {
          items: { mail: { label: "Mail", required: true } },
          order: ["mail"],
        },
      },
    });
    expect(partsLeft(VIEW_SETTINGS, both, word("Mail"))).toEqual(must);
    expect(partsLeft(VIEW_SETTINGS, both, word("Older"))).toEqual(both);
    expect(partsLeft(VIEW_SETTINGS, both, both)).toBeUndefined();
  });
});

describe("a change of a set of names", () => {
  it("names those that came and those that went, over what someone else left", () => {
    const change = namesChanged<string>(["a", "b"], ["b", "c"]);
    expect(change).toEqual({ a: null, c: true });
    expect(withNames(["a", "b", "theirs"], change).sort()).toEqual([
      "b",
      "c",
      "theirs",
    ]);
    expect(withNames(["a"], { a: null })).toEqual([]);
    expect(namesChanged(["a", "b"], ["b", "a"])).toEqual({});
  });

  it("takes the whole set of a caller who gives it", () => {
    expect(withNames(["a", "b"], ["c"])).toEqual(["c"]);
    expect(withNames(["a", "b"], [])).toEqual([]);
  });
});
