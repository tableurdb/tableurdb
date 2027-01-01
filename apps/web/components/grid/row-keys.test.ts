import { describe, expect, it } from "vitest";
import { isAgain, rowKeys } from "./row-keys";

const rows = (...ids: string[]) => ids.map((id) => ({ id }));

describe("rowKeys", () => {
  /** The keys of every place, as a view draws them. */
  const keysOf = (read: readonly { id: string }[], known = true) => {
    const keyOf = rowKeys(
      read,
      known ? (rowId) => read.findIndex(({ id }) => id === rowId) : undefined,
    );
    return read.map(keyOf);
  };

  it("tells a row by itself, wherever it goes", () => {
    const [, birch] = keysOf(rows("ash", "birch", "cedar"));
    expect(keysOf(rows("birch", "cedar"))[0]).toBe(birch);
  });

  it("gives no key twice while two pages hold the same row", () => {
    const read = rows("ash", "birch", "birch", "cedar", "ash");
    const keys = keysOf(read);
    expect(new Set(keys).size).toBe(read.length);
    // One of its places has it still: what is open on it stays there.
    expect(keys.slice(0, 2)).toEqual(keysOf(rows("ash", "birch")));
    expect(keys.map((key, place) => isAgain(key, place))).toEqual([
      false,
      false,
      true,
      false,
      true,
    ]);
  });

  it("gives none twice where the places of the rows are not told", () => {
    expect(new Set(keysOf(rows("ash", "ash", "birch"), false)).size).toBe(3);
  });
});
