import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import type { RowStateChoice } from "../fields/use-row-states";
import {
  mayPropose,
  proposalAnswer,
  proposalFields,
  proposesOnly,
} from "./row-proposal-model";

const column = (name: string, fieldType: string, more: object = {}) =>
  ({
    name,
    label: name,
    fieldType,
    config: {},
    access: "read",
    ...more,
  }) as unknown as CatalogColumn;

const COLUMNS = [
  column("title", "text"),
  column("effort", "number"),
  column("done", "boolean"),
  column("who", "user"),
  column("doc", "attachment"),
  column("sum", "formula"),
  column("site", "relation_many_to_many"),
  column("made", "created_at"),
  column("broken", "text", { error: "gone" }),
];

describe("the fields a change may be proposed for", () => {
  it("are those a form can ask, written or not by their reader", () => {
    const row = { id: "r" } as unknown as RowItem;
    expect(proposalFields(COLUMNS, row).map(({ name }) => name)).toEqual([
      "title",
      "effort",
      "done",
      "who",
    ]);
  });

  it("leave out a field hidden on this row", () => {
    const row = {
      id: "r",
      tableurdb_hidden: { effort: "hidden" },
    } as unknown as RowItem;
    expect(proposalFields(COLUMNS, row).map(({ name }) => name)).toEqual([
      "title",
      "done",
      "who",
    ]);
  });
});

describe("who proposes", () => {
  const own = { external: null };
  const copied = {
    external: { synced: true },
  } as unknown as Parameters<typeof mayPropose>[1];

  it("is whoever may comment, on a table that takes changes", () => {
    expect(mayPropose("commenter", own)).toBe(true);
    expect(mayPropose("editor", own)).toBe(true);
    expect(mayPropose("viewer", own)).toBe(false);
    expect(mayPropose(null, own)).toBe(false);
    expect(mayPropose("commenter", copied)).toBe(false);
  });

  it("is offered it beside a cell only when they cannot write", () => {
    expect(proposesOnly("commenter", own)).toBe(true);
    expect(proposesOnly("editor", own)).toBe(false);
    expect(proposesOnly("viewer", own)).toBe(false);
    expect(proposesOnly("commenter", copied)).toBe(false);
  });
});

describe("what a waiting proposal's reader may answer", () => {
  const written = (name: string, more: object = {}) =>
    column(name, "text", { access: "write", error: null, ...more });
  const columns = [
    written("title"),
    written("notes"),
    written("fixed", { access: "read" }),
  ];
  const states = [
    {
      key: "open",
      rules: { rowWritable: true, writableFields: null, allowDelete: true },
    },
    {
      key: "review",
      rules: {
        rowWritable: true,
        writableFields: ["notes"],
        allowDelete: false,
      },
    },
    {
      key: "locked",
      rules: { rowWritable: false, writableFields: null, allowDelete: false },
    },
  ] as unknown as RowStateChoice[];
  const answer = (
    names: string[],
    values: Record<string, unknown> = {},
    more: { role?: "editor" | "commenter"; partial?: boolean } = {},
  ) =>
    proposalAnswer({
      role: more.role ?? "editor",
      partial: more.partial ?? false,
      names,
      columns,
      row: { id: "r1", ...values } as unknown as RowItem,
      states,
    });

  it("is to accept or decline, when every field is theirs to change now", () => {
    expect(answer(["title", "notes"])).toBe("both");
    expect(answer(["title"], { tableurdb_status: "open" })).toBe("both");
    expect(answer(["notes"], { tableurdb_status: "review" })).toBe("both");
  });

  it("is to decline alone, while the row's state holds a field of it", () => {
    expect(answer(["title"], { tableurdb_status: "locked" })).toBe("decline");
    expect(answer(["title", "notes"], { tableurdb_status: "review" })).toBe(
      "decline",
    );
  });

  it("is nothing for who may not write, a field not theirs, or one unseen", () => {
    expect(answer(["title"], {}, { role: "commenter" })).toBe("none");
    expect(answer(["title"], {}, { partial: true })).toBe("none");
    expect(answer(["title", "fixed"])).toBe("none");
    expect(answer(["title", "unknown"])).toBe("none");
    expect(answer(["title"], { tableurdb_hidden: { title: "hidden" } })).toBe(
      "none",
    );
    // Held by the state and not theirs either: someone else's to answer.
    expect(answer(["fixed"], { tableurdb_status: "locked" })).toBe("none");
  });
});
