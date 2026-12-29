import { randomBytes } from "node:crypto";
import type { EngineCatalog, EngineColumn } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { errorCode } from "../trpc/caller.test-helpers.js";
import {
  type ChangesPlace,
  openPlace,
  placeFor,
  rowsTold,
  sealPlace,
} from "./changes.js";
import { sealNextPage } from "./next-page.js";

const keys = keyRing(randomBytes(32));
const place: ChangesPlace = {
  xact: "18446744073709551615",
  id: "01a2a9bf-92b7-7edd-a0c7-28e1f6641bb7",
  at: 1_798_144_234,
  of: "7d656fff6fb0a985",
};
const opening = (text: string, ring = keys) =>
  errorCode(Promise.resolve().then(() => openPlace(ring, text)));

describe("the place a table's changes are read from", () => {
  it("is read back as it was given", () => {
    expect(openPlace(keys, sealPlace(keys, place))).toEqual(place);
  });

  it("is refused when anyone else wrote it", async () => {
    const text = sealPlace(keys, place);
    const [payload = "", mac = ""] = text.split(".");
    const other = Buffer.from(
      `1;${place.id};${String(place.at)};${place.of}`,
    ).toString("base64url");
    expect(await opening(text)).toBe("ok");
    expect(await opening(`${other}.${mac}`)).toBe("invalid_query");
    expect(await opening(`${payload}.${mac.slice(0, -2)}`)).toBe(
      "invalid_query",
    );
    expect(await opening(`${payload}.${mac}=`)).toBe("invalid_query");
    expect(await opening(payload)).toBe("invalid_query");
    expect(await opening("")).toBe("invalid_query");
    // Another instance's key, and another use of this one's.
    expect(await opening(text, keyRing(randomBytes(32)))).toBe("invalid_query");
    expect(
      await opening(sealNextPage(keys, { given: 3, order: "0".repeat(16) })),
    ).toBe("invalid_query");
  });
});

describe("the rows a page of events tells of", () => {
  const row = (recordId: string, changed: string[] | null = null) => ({
    recordId,
    action: changed ? "update" : "insert",
    changed,
  });

  it("names each row once, in the order first met", () => {
    expect(
      rowsTold([row("b"), row("a"), row("b", ["n"]), row("a")], new Set()),
    ).toEqual(["b", "a"]);
  });

  it("leaves out an update of hidden fields alone", () => {
    const hidden = new Set(["cost", "margin"]);
    const stamps = ["tableurdb_updated_at", "tableurdb_updated_by"];
    expect(
      rowsTold(
        [
          row("only-hidden", ["cost", ...stamps]),
          row("both-hidden", ["cost", "margin"]),
          // What keeps its last change says no more of it (ADR 0274).
          row("stamped", ["cost", "tableurdb_at_raised", "tableurdb_by_x_2"]),
          row("seen-too", ["cost", "n"]),
          row("state", ["cost", "tableurdb_status"]),
          row("stamps", stamps),
          row("nothing", []),
          row("added"),
          { recordId: "deleted", action: "delete", changed: null },
          { recordId: "step", action: "lock", changed: null },
        ],
        hidden,
      ),
    ).toEqual([
      "seen-too",
      "state",
      "stamps",
      "nothing",
      "added",
      "deleted",
      "step",
    ]);
    // With nothing hidden, every change is told.
    expect(rowsTold([row("only-hidden", ["cost"])], new Set())).toEqual([
      "only-hidden",
    ]);
  });
});

describe("what a place is given for", () => {
  const column = (
    name: string,
    more: Partial<EngineColumn> = {},
  ): EngineColumn => ({
    id: name,
    name,
    label: name,
    fieldType: "text",
    config: {},
    ...more,
  });
  const engine = (
    columns: EngineColumn[],
    more: Partial<EngineCatalog> = {},
  ): EngineCatalog => ({
    table: { id: "t", storage: "native", physicalName: "t_1", columns },
    tables: new Map(),
    readable: () => true,
    ...more,
  });
  const hiding = (name: string) => ({
    access: {
      hidden: (_table: string, column: string) => column === name,
      readOnly: () => false,
      rowFilter: () => undefined,
    },
  });
  const number = column("n", { fieldType: "number" });
  const base = [column("title"), number];
  const given = placeFor("t", "1:2", engine(base));

  it("stays the same while the caller reads the same of each record", () => {
    expect(placeFor("t", "1:2", engine([...base]))).toBe(given);
    // A field the caller never saw may change as it will.
    const unseen = column("cost", { fieldType: "number" });
    const withHidden = placeFor(
      "t",
      "1:2",
      engine([...base, unseen], hiding("cost")),
    );
    expect(
      placeFor(
        "t",
        "1:2",
        engine([...base, { ...unseen, label: "Price" }], hiding("cost")),
      ),
    ).toBe(withHidden);
    expect(withHidden).toBe(given);
  });

  it("changes with the table, the database, a field, and what is hidden", () => {
    const others = [
      placeFor("u", "1:2", engine(base)),
      placeFor("t", "1:3", engine(base)),
      placeFor("t", "1:2", engine([...base, column("colour")])),
      placeFor("t", "1:2", engine([column("title")])),
      placeFor(
        "t",
        "1:2",
        engine([column("title", { label: "Name" }), number]),
      ),
      placeFor("t", "1:2", engine([column("title"), column("n")])),
      placeFor(
        "t",
        "1:2",
        engine([
          column("title"),
          column("n", {
            fieldType: "number",
            config: { decimals: 2 } as never,
          }),
        ]),
      ),
      placeFor("t", "1:2", engine(base, hiding("title"))),
    ];
    expect(new Set([given, ...others]).size).toBe(others.length + 1);
  });

  it("changes when a linked table stops being read", () => {
    const link = column("owner", {
      fieldType: "relation" as never,
      relation: {
        kind: "many_to_many",
        direction: "forward",
        targetTableId: "people",
      },
    });
    expect(placeFor("t", "1:2", engine([link]))).not.toBe(
      placeFor("t", "1:2", engine([link], { readable: () => false })),
    );
  });
});
