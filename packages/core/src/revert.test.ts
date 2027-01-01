import { describe, expect, it } from "vitest";
import type { ColumnConfig } from "./field-config";
import type { FieldType } from "./field-types";
import {
  asPayload,
  cellFromAudit,
  earlierChanges,
  payloadId,
  withExactNumbers,
} from "./revert";

const base = (name: string) => ({ id: "base", name, description: null });

describe("earlierChanges", () => {
  it("names what differs inside a document, and not the whole of it", () => {
    const actions = (subject: string, users: string[]) => [
      { type: "send_email", to: "ada@example.com", subject },
      { type: "notify", users, message: "Seen" },
    ];
    const listed = earlierChanges({
      kind: "automation",
      oldValue: { name: "Mail", actions: actions("New row", ["a"]) },
      newValue: { name: "Mail", actions: actions("A new row", ["a", "b"]) },
    });
    expect(listed.changes).toHaveLength(1);
    expect(listed.changes[0]).toMatchObject({
      field: "actions",
      parts: [
        { path: ["1", "subject"], before: "New row", after: "A new row" },
        { path: ["2", "users", "2"], before: "", after: "b" },
      ],
    });
    expect(listed.changes[0]).not.toHaveProperty("partsLeft");
  });

  it("says which table what differs is about, where its settings name one", () => {
    const actions = (owner: string, days: number) => [
      { type: "update_record", values: { owner } },
      { type: "create_record", tableId: "journal", values: { owner } },
      {
        type: "for_each",
        tableId: "lines",
        actions: [{ type: "create_form_link", viewId: "asked", days }],
      },
    ];
    const listed = earlierChanges({
      kind: "automation",
      oldValue: { name: "Log", actions: actions("Ada", 1) },
      newValue: { name: "Log", actions: actions("Bea", 2) },
    });
    expect(listed.changes[0]?.parts).toEqual([
      { path: ["1", "values", "owner"], before: "Ada", after: "Bea" },
      {
        path: ["2", "values", "owner"],
        before: "Ada",
        after: "Bea",
        table: "journal",
      },
      {
        path: ["3", "actions", "1", "days"],
        before: "1",
        after: "2",
        table: "lines",
      },
    ]);
  });

  it("counts the differences it leaves out, and gives a plain value none", () => {
    const listed = earlierChanges({
      kind: "automation",
      oldValue: { name: "Mail", actions: [] },
      newValue: {
        name: "Post",
        actions: Array.from({ length: 10 }, () => ({ type: "delete_record" })),
      },
    });
    const [name, actions] = listed.changes;
    expect(name).toMatchObject({ field: "name", before: "Mail" });
    expect(name).not.toHaveProperty("parts");
    expect(actions?.parts).toHaveLength(8);
    expect(actions?.partsLeft).toBe(2);
  });

  it("tells a formula by its text, told apart past what a list shows", () => {
    const col = (name: string) => ({ op: "col", name });
    const less = (left: unknown, value: number) => ({
      op: "lt",
      left,
      right: { op: "num", value },
    });
    const changes = (before: unknown, after: unknown) =>
      earlierChanges({
        kind: "column",
        oldValue: { label: "Low", config: { expr: before } },
        newValue: { label: "Low", config: { expr: after } },
      }).changes.map((change) => change.parts);
    expect(changes(less(col("cash"), 100), less(col("due"), 100))).toEqual([
      [{ path: ["expr"], before: "{cash} < 100", after: "{due} < 100" }],
    ]);
    const text = (end: string) => ({ op: "str", value: "a".repeat(400) + end });
    const [parts] = changes(text("b"), text("c"));
    expect(parts).toHaveLength(1);
    // A later version's own, which does not read here, is told as it is.
    expect(changes({ op: "later" }, { op: "sooner" })).toEqual([
      [{ path: ["expr", "op"], before: "later", after: "sooner" }],
    ]);
  });

  it("leaves out an item's own name unless it alone differs", () => {
    const parts = (before: unknown[], after: unknown[]) =>
      earlierChanges({
        kind: "view",
        oldValue: { name: "Ask", config: { form: { fields: before } } },
        newValue: { name: "Ask", config: { form: { fields: after } } },
      }).changes[0]?.parts;
    expect(parts([], [{ section: "ab12", title: "Who" }])).toEqual([
      { path: ["form", "fields", "1", "title"], before: "", after: "Who" },
    ]);
    expect(parts([], [{ section: "ab12" }])).toEqual([
      { path: ["form", "fields", "1", "section"], before: "", after: "ab12" },
    ]);
    // A setting of that name which is no item's is told.
    const filters = [{ id: "ab12", label: "City", fields: [] }];
    expect(
      earlierChanges({
        kind: "dashboard",
        oldValue: { name: "Sales", filters: [] },
        newValue: { name: "Sales", filters },
      }).changes[0]?.parts,
    ).toEqual([{ path: ["1", "label"], before: "", after: "City" }]);
  });

  it("leaves out settings that hold nothing", () => {
    const made = (config: Record<string, unknown>) =>
      earlierChanges({
        kind: "column",
        oldValue: null,
        newValue: { label: "Price", config },
      }).changes.map((change) => change.field);
    expect(made({ options: [] })).toEqual(["label"]);
    expect(made({ precision: 2 })).toEqual(["label", "config"]);
  });

  it("offers the name a base had before an edit", () => {
    const listed = earlierChanges({
      kind: "base",
      oldValue: base("Ledger"),
      newValue: base("Ledger 2"),
    });
    expect(listed.changes).toEqual([
      {
        field: "name",
        before: "Ledger",
        after: "Ledger 2",
        canRevert: true,
      },
    ]);
    expect(listed.canRevertAll).toBe(true);
  });

  it("offers nothing once a field's type is no longer the one in the event", () => {
    const listed = earlierChanges({
      kind: "column",
      oldValue: { id: "col", label: "Title", field_type: "text" },
      newValue: { id: "col", label: "Title", field_type: "long_text" },
      closed: true,
    });
    expect(listed.changes.every((change) => !change.canRevert)).toBe(true);
    expect(listed.canRevertAll).toBe(false);
  });
});

describe("what an earlier change offers back", () => {
  const widget = (title: string, kind: string, config: unknown) => ({
    id: "w",
    title,
    kind,
    config,
  });

  it("offers a widget's kind only with all of it, and a blocked field never", () => {
    const listed = earlierChanges({
      kind: "widget",
      oldValue: widget("Sales", "bar", { by: "month" }),
      newValue: widget("Revenue", "line", { by: "week" }),
      blocked: new Set(["config"]),
    });
    expect(
      listed.changes.map(({ field, canRevert }) => [field, canRevert]),
    ).toEqual([
      ["title", true],
      ["kind", false],
      ["config", false],
    ]);
    expect(listed.canRevertAll).toBe(true);
    // A blocked field alone leaves nothing to put back.
    const blocked = earlierChanges({
      kind: "widget",
      oldValue: widget("Sales", "bar", { by: "month" }),
      newValue: widget("Sales", "bar", { by: "week" }),
      blocked: new Set(["config"]),
    });
    expect(blocked.changes).toHaveLength(1);
    expect(blocked.canRevertAll).toBe(false);
    // Nor does a change of which one field is blocked and another is not
    // all of it: what can come back is offered.
    const some = earlierChanges({
      kind: "base",
      oldValue: { id: "b", name: "Ledger", description: "old" },
      newValue: { id: "b", name: "Ledger 2", description: "new" },
      blocked: new Set(["description"]),
    });
    expect(some.changes.map((change) => change.canRevert)).toEqual([
      true,
      false,
    ]);
    expect(some.canRevertAll).toBe(true);
  });

  it("offers nothing of a change that had no before", () => {
    const made = earlierChanges({
      kind: "base",
      oldValue: null,
      newValue: base("Ledger"),
    });
    expect(made.changes).toEqual([
      { field: "name", before: "", after: "Ledger", canRevert: false },
    ]);
    expect(made.canRevertAll).toBe(false);
    // Nor of a widget made with its kind, nor of what is no object.
    expect(
      earlierChanges({
        kind: "widget",
        oldValue: null,
        newValue: widget("Sales", "bar", {}),
      }).canRevertAll,
    ).toBe(false);
    expect(
      earlierChanges({
        kind: "base",
        oldValue: ["Ledger"],
        newValue: base("Ledger"),
      }).canRevertAll,
    ).toBe(false);
  });

  it("puts a widget back whole when only its kind changed", () => {
    const listed = earlierChanges({
      kind: "widget",
      oldValue: widget("Sales", "bar", {}),
      newValue: widget("Sales", "line", {}),
    });
    expect(
      listed.changes.map(({ field, canRevert }) => [field, canRevert]),
    ).toEqual([["kind", false]]);
    expect(listed.canRevertAll).toBe(true);
  });

  it("takes keys in another order for the same document", () => {
    const same = earlierChanges({
      kind: "view",
      oldValue: {
        id: "v",
        name: "All",
        config: { a: 1, b: [1, { c: 2, d: 3 }] },
      },
      newValue: {
        id: "v",
        name: "All",
        config: { b: [1, { d: 3, c: 2 }], a: 1 },
      },
    });
    expect(same.changes).toEqual([]);
    const moved = earlierChanges({
      kind: "view",
      oldValue: { id: "v", name: "All", config: { b: [1, 2] } },
      newValue: { id: "v", name: "All", config: { b: [2, 1] } },
    });
    expect(moved.changes).toEqual([
      {
        field: "config",
        before: '{"b":[1,2]}',
        after: '{"b":[2,1]}',
        parts: [
          { path: ["b", "1"], before: "1", after: "2" },
          { path: ["b", "2"], before: "2", after: "1" },
        ],
        canRevert: true,
      },
    ]);
  });

  it("shows no value as nothing", () => {
    expect(
      earlierChanges({
        kind: "base",
        oldValue: { id: "b", name: "Ledger", description: null },
        newValue: { id: "b", name: "Ledger", description: "Books" },
      }).changes,
    ).toEqual([
      { field: "description", before: "", after: "Books", canRevert: true },
    ]);
  });

  it("shows enough of a value to recognise it", () => {
    const listed = earlierChanges({
      kind: "webhook",
      oldValue: { id: "h", active: true, name: "x".repeat(281) },
      newValue: { id: "h", active: false, name: "x".repeat(280) },
    });
    expect(listed.changes).toEqual([
      {
        field: "name",
        before: `${"x".repeat(280)}…`,
        after: "x".repeat(280),
        canRevert: true,
      },
      { field: "active", before: "true", after: "false", canRevert: true },
    ]);
  });
});

const PERSON = "01970000-0000-7000-8000-000000000001";

describe("cellFromAudit", () => {
  const back = (
    fieldType: FieldType,
    value: unknown,
    config: ColumnConfig = {},
  ) => cellFromAudit({ name: "field", fieldType, config }, value);

  it("puts back each type as its writer takes it, and none as none", () => {
    expect(back("json", null)).toBeNull();
    expect(back("text", undefined)).toBeNull();
    expect(back("json", { ok: true })).toBe('{"ok":true}');
    expect(back("json", '{"ok":true}')).toBe('{"ok":true}');
    expect(back("number", 12.5)).toBe("12.5");
    expect(back("number", "12.50")).toBe("12.50");
    expect(back("rating", 4)).toBe(4);
    expect(back("rating", "4")).toBe(4);
    expect(back("duration", "90")).toBe(90);
    expect(back("boolean", false)).toBe(false);
    expect(back("multi_select", ["a", "b"])).toEqual(["a", "b"]);
    expect(back("user", [PERSON])).toEqual([PERSON]);
    expect(back("text", "Ada")).toBe("Ada");
    expect(back("text", "4")).toBe("4");
  });

  it("names a select's options from a text as the conversion does", () => {
    const options = { options: [{ name: "Red" }, { name: "Blue" }] };
    const colours = options as ColumnConfig;
    expect(back("multi_select", "Red, Blue", colours)).toEqual(["Red", "Blue"]);
    expect(back("multi_select", "red", colours)).toEqual(["Red"]);
    expect(back("single_select", "red", colours)).toBe("Red");
    // An option lost since is left as it was: the write says it is unknown.
    expect(back("single_select", "Green", colours)).toBe("Green");
    expect(back("multi_select", ["Green"], colours)).toEqual(["Green"]);
  });

  it("keeps the decimals of a second its column keeps", () => {
    const seven = "2026-01-02T03:04:05.1234567+00:00";
    const column = { name: "at", fieldType: "datetime" as const, config: {} };
    expect(cellFromAudit({ ...column, instantDigits: 7 }, seven)).toBe(seven);
    expect(cellFromAudit(column, seven)).toBeUndefined();
  });

  it("reads what the field held before it was converted", () => {
    expect(back("multi_select", "a")).toEqual(["a"]);
    expect(back("text", 12.5)).toBe("12.5");
    expect(back("text", ["a", "b"])).toBe("a, b");
    expect(back("boolean", "true")).toBe(true);
    expect(back("number", "1200")).toBe("1200");
  });

  it("has no cell for what the field does not hold, never an empty one", () => {
    expect(back("user", "Ada")).toBeUndefined();
    expect(back("attachment", [1])).toBeUndefined();
    expect(back("attachment", "a file")).toBeUndefined();
    expect(back("number", "not a number")).toBeUndefined();
    expect(back("date", "2026-12-01T10:00:00Z")).toBeUndefined();
  });
});

describe("a trail's payload", () => {
  it("is an object, and its id a text", () => {
    expect(asPayload({ id: "x" })).toEqual({ id: "x" });
    for (const value of [null, undefined, "x", 1, ["x"]]) {
      expect(asPayload(value)).toBeNull();
    }
    expect(payloadId({ id: "x" })).toBe("x");
    expect(payloadId({ id: 1 })).toBeNull();
    expect(payloadId(null)).toBeNull();
  });
});

describe("withExactNumbers", () => {
  it("puts back the digits a float changed, and nothing else", () => {
    expect(
      withExactNumbers(
        { big: 9007199254740992, plain: 12.5, name: "a" },
        { big: "9007199254740993", plain: "12.50" },
      ),
    ).toEqual({ big: "9007199254740993", plain: 12.5, name: "a" });
    // A text is never one of those numbers, whatever its text says.
    expect(
      withExactNumbers({ name: "a", n: 12.5 }, { name: "1", n: "12.50" }),
    ).toEqual({ name: "a", n: 12.5 });
  });

  it("keeps the text of a number too long to be a decimal here", () => {
    const digits = "1".repeat(70);
    expect(withExactNumbers({ big: Number(digits) }, { big: digits })).toEqual({
      big: digits,
    });
  });

  it("leaves what holds no numbers as it is", () => {
    expect(withExactNumbers(null, null)).toBeNull();
    expect(withExactNumbers({ a: 1 }, null)).toEqual({ a: 1 });
  });
});
