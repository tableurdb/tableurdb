import { MAX_CELL_FILES } from "@tableurdb/core";
import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vitest";
import {
  FileRefused,
  type RefusedFile,
  type SentFile,
} from "../../lib/send-file";
import { addToCell, refusedLines } from "./cell-files";

const file = (name: string, size = 4) =>
  new File(["x".repeat(size)], name, { type: "text/plain" });

/** A cell that holds `held`, and what becomes of files added to it. */
function cellOf(held: string[]) {
  const said = {
    left: 0,
    refused: [] as string[][],
    written: [] as string[][],
  };
  const cell = {
    held,
    said,
    send: (sent: File): Promise<SentFile> =>
      Promise.resolve({
        key: `key of ${sent.name}`,
        filename: sent.name,
        size: sent.size,
      }),
  };
  const add = (files: File[], most?: number) =>
    addToCell(files, {
      held: () => [...cell.held],
      send: (sent) => cell.send(sent),
      write: (keys) => {
        said.written.push(keys);
        cell.held = keys;
        return Promise.resolve(true);
      },
      left: (count) => {
        said.left = count;
      },
      refused: (files) => said.refused.push(files.map(({ name }) => name)),
      most,
    });
  return { cell, said, add };
}

describe("files added to a cell", () => {
  it("come after those it holds, in one change", async () => {
    const { said, add } = cellOf(["first"]);
    expect(await add([file("a"), file("b")])).toBe(true);
    expect(said.written).toEqual([["first", "key of a", "key of b"]]);
  });

  it("join one that someone else added while they were sent", async () => {
    const { cell, said, add } = cellOf(["first"]);
    const send = cell.send;
    cell.send = (sent) => {
      cell.held = ["first", "theirs"];
      return send(sent);
    };
    await add([file("a")]);
    expect(said.written).toEqual([["first", "theirs", "key of a"]]);
  });

  it("are left out where the cell has no room, and said so", async () => {
    const full = Array.from({ length: MAX_CELL_FILES - 1 }, (_, at) => `${at}`);
    const { said, add } = cellOf(full);
    await add([file("a"), file("b"), file("c")]);
    expect(said.left).toBe(2);
    expect(said.written).toEqual([[...full, "key of a"]]);
    // Full, it is sent nothing and written nothing.
    expect(await add([file("d")])).toBe(false);
    expect(said.left).toBe(1);
    expect(said.written).toHaveLength(1);
  });

  it("are refused one by one, said at once, and the others are kept", async () => {
    const { cell, said, add } = cellOf([]);
    const send = cell.send;
    cell.send = (sent) =>
      sent.name === "b"
        ? Promise.reject(new FileRefused("refused"))
        : send(sent);
    await add([file("a"), file("b"), file("heavy", 50), file("c")], 10);
    expect(said.refused).toEqual([["b", "heavy"]]);
    expect(said.written).toEqual([["key of a", "key of c"]]);
  });

  it("change nothing when none was kept", async () => {
    const { cell, said, add } = cellOf(["first"]);
    cell.send = () => Promise.reject(new FileRefused("busy"));
    expect(await add([file("a")])).toBe(false);
    expect(said.written).toEqual([]);
  });
});

describe("what is said of the files a cell did not keep", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });
  const said = (...files: Array<[name: string, cause: string]>) =>
    refusedLines(
      files.map(([name, cause]): RefusedFile => ({ name, cause })),
      ({ name, cause }) => `${name}: ${String(cause)}`,
    );

  it("is a line for each of a few, in their order", () => {
    expect(
      said(["a", "heavy"], ["b", "heavy"], ["c", "kind"], ["d", "heavy"]),
    ).toEqual(["a: heavy", "b: heavy", "c: kind", "d: heavy"]);
  });

  it("is a few of many, no reason left out, and how many others", () => {
    const heavy = Array.from({ length: 18 }, (_, at): [string, string] => [
      String(at + 1),
      "heavy",
    ]);
    expect(said(...heavy, ["a", "kind"], ["b", "full"])).toEqual([
      "1: heavy",
      "2: heavy",
      "a: kind",
      "b: full",
      "16 other files were not kept",
    ]);
    expect(said(...heavy.slice(0, 5)).at(-1)).toBe("1 other file was not kept");
  });
});
