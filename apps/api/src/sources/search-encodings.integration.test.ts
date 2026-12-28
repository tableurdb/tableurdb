/**
 * A search in a client's PostgreSQL that does not write its texts in UTF-8:
 * accents are put aside by the numbers of their letters, which are others
 * there. What is typed is found as it is written, and nothing else.
 */
import { afterEach, describe, expect, it } from "vitest";
import { loadEngine } from "../data/engine.js";
import { readPage } from "../data/rows.js";
import {
  clientSource,
  type ClientSource,
} from "./client-source.test-helpers.js";

describe("a search in a database of another encoding", () => {
  let source: ClientSource | undefined;

  afterEach(async () => {
    await source?.close();
    source = undefined;
  });

  const searching = async (encoding: string, names: readonly string[]) => {
    const made = await clientSource({
      name: `search_${encoding.toLowerCase()}`,
      table: "towns",
      encoding,
      tables: (role) => [
        "create table towns (id int primary key, label text)",
        `insert into towns values ${names.map((name, at) => `(${String(at)}, '${name}')`).join(", ")}`,
        `grant select on towns to ${role}`,
      ],
    });
    source = made;
    const { engine } = await loadEngine(made.db, made.tableId, () => true);
    const label = made.field("label");
    return async (search: string) =>
      (
        await readPage(
          made.db,
          engine,
          { limit: 100, timeZone: "UTC", search },
          { total: false },
        )
      ).rows.map((row) => row[label]);
  };

  it("finds what is typed as it is written", async () => {
    const find = await searching("LATIN2", ["Čáslav", "Město", "Ŕ", "Kočka"]);
    expect(await find("ČáSLAV")).toEqual(["Čáslav"]);
    expect(await find("město")).toEqual(["Město"]);
    expect(await find("kočka")).toEqual(["Kočka"]);
    // Its letters are numbered otherwise: no other stands for one typed.
    expect(await find("a")).toEqual(["Čáslav", "Kočka"]);
    expect(await find("o k")).toEqual(["Kočka"]);
    // A sign the search gives a meaning to is itself.
    expect(await find("m.sto")).toEqual([]);
  });

  it("takes no letter of another alphabet for one of the Latin's", async () => {
    const find = await searching("WIN1251", ["Базар", "Bazar"]);
    expect(await find("bazar")).toEqual(["Bazar"]);
    expect(await find("a")).toEqual(["Bazar"]);
  });

  it("puts accents aside where the texts are in UTF-8", async () => {
    const find = await searching("UTF8", ["Čáslav", "Kočka"]);
    expect(await find("caslav")).toEqual(["Čáslav"]);
    expect(await find("kočka")).toEqual(["Kočka"]);
  });
});
