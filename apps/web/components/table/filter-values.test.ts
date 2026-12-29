import type { FilterCondition, FilterGroup } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  appliedFilter,
  carriedValue,
  countApplied,
  draftAfter,
  filterNumberText,
  lookedUpOptions,
  rowContext,
  sameFilter,
  shownFilterValue,
  typedFilterNumber,
  typedLines,
  unreadValue,
  withPeriod,
} from "./filter-values";

function column(
  partial: Partial<CatalogColumn> & Pick<CatalogColumn, "kind" | "name">,
): CatalogColumn {
  return {
    id: "c1",
    label: partial.name,
    fieldType: partial.kind === "number" ? "number" : "text",
    config: {},
    ...partial,
  } as CatalogColumn;
}

const cost = column({ name: "cost", kind: "number" });
const spent = column({ name: "spent", kind: "number", fieldType: "duration" });
const title = column({ name: "title", kind: "text" });

describe("typedFilterNumber", () => {
  it("reads a number as the reader's language writes it", () => {
    expect(typedFilterNumber("11,5", cost, "fr")).toBe("11.5");
    expect(typedFilterNumber("1 234,50", cost, "fr")).toBe("1234.5");
    expect(typedFilterNumber("11.5", cost, "fr")).toBe("11.5");
    expect(typedFilterNumber("11,", cost, "fr")).toBe("11");
    expect(typedFilterNumber("1,234", cost, "en")).toBe("1234");
    expect(typedFilterNumber("1,234", cost, "de")).toBe("1.234");
  });

  it("reads a duration as its cell does, kept in seconds", () => {
    expect(typedFilterNumber("1:30", spent, "en")).toBe("5400");
    expect(typedFilterNumber("90", spent, "en")).toBe("90");
  });

  it("reads nothing in a text that is no number, or reads two ways", () => {
    expect(typedFilterNumber("ten", cost, "en")).toBeUndefined();
    expect(typedFilterNumber("1.234", cost, "fr")).toBeUndefined();
    expect(typedFilterNumber("1:30", cost, "en")).toBeUndefined();
  });
});

describe("a condition's number as it is shown", () => {
  it("is written as its field and the language write it", () => {
    expect(filterNumberText("11.5", cost, "fr")).toBe("11,5");
    expect(filterNumberText("11.5", cost, "en")).toBe("11.5");
    expect(filterNumberText("5400", spent, "fr")).toBe("1:30");
    expect(shownFilterValue(["1.5", ""], cost, "fr")).toEqual(["1,5", ""]);
  });

  it("stays as it is where it is no number, or its field holds none", () => {
    expect(filterNumberText("ten", cost, "fr")).toBe("ten");
    expect(shownFilterValue("1.5", title, "fr")).toBe("1.5");
    expect(shownFilterValue("1.5", undefined, "fr")).toBe("1.5");
  });
});

describe("unreadValue", () => {
  const group = (...conditions: FilterGroup["conditions"]): FilterGroup => ({
    conjunction: "and",
    conditions,
  });
  const columns = [cost, title];

  it("names the field whose number does not read, at any depth", () => {
    const bad = group({ column: "cost", op: "gt", value: "ten" });
    expect(unreadValue(bad, columns)).toBe("cost");
    expect(unreadValue(group(bad), columns)).toBe("cost");
    expect(
      unreadValue(
        group({ column: "cost", op: "is_between", value: ["1", "x"] }),
        columns,
      ),
    ).toBe("cost");
  });

  it("passes a number, a blank one, and a text", () => {
    expect(
      unreadValue(
        group(
          { column: "cost", op: "gt", value: "11.5" },
          { column: "cost", op: "gt", value: "" },
          { column: "cost", op: "is_between", value: ["1", ""] },
          { column: "title", op: "is", value: "ten" },
        ),
        columns,
      ),
    ).toBeUndefined();
  });

  it("passes a number asked to be empty, which compares with nothing", () => {
    for (const op of ["is_empty", "is_not_empty"] as const) {
      expect(unreadValue(group({ column: "cost", op }), columns)).toBe(
        undefined,
      );
      expect(
        unreadValue(group({ column: "cost", op, value: undefined }), columns),
      ).toBeUndefined();
    }
  });

  it("names a date counted in more days than a condition takes, or in part of one", () => {
    const inDays = (days?: number) =>
      unreadValue(
        group({
          column: "due",
          op: "is",
          value: {
            mode: "days_from_now",
            ...(days === undefined ? {} : { days }),
          },
        }),
        [column({ name: "due", kind: "date" })],
      );
    expect(inDays(40_000)).toBe("due");
    expect(inDays(1.5)).toBe("due");
    expect(inDays(36_500)).toBeUndefined();
    expect(inDays(0)).toBeUndefined();
    expect(inDays()).toBeUndefined();
  });

  it("names a time counted in no hour, or in too many", () => {
    const inHours = (hours: number) =>
      unreadValue(
        group({
          column: "seen",
          op: "is_within",
          value: { mode: "past_hours", hours },
        }),
        [column({ name: "seen", kind: "datetime" })],
      );
    expect(inHours(0)).toBe("seen");
    expect(inHours(40_000)).toBe("seen");
    expect(inHours(1)).toBeUndefined();
  });

  it("keeps of a period what the next one reads, and nothing it does not", () => {
    expect(withPeriod({ mode: "today" }, "past_hours")).toEqual({
      mode: "past_hours",
      hours: 24,
    });
    expect(withPeriod({ mode: "past_hours", hours: 3 }, "next_hours")).toEqual({
      mode: "next_hours",
      hours: 3,
    });
    // A number refused for hours is not left behind, unseen.
    expect(withPeriod({ mode: "past_hours", hours: 0 }, "past_week")).toEqual({
      mode: "past_week",
    });
    expect(withPeriod({ mode: "days_ago", days: 3 }, "exact")).toEqual({
      mode: "exact",
    });
  });

  it("carries a moment to an operator that takes it, on a field that has one", () => {
    const seen = column({ name: "seen", kind: "datetime" });
    const now = { mode: "now" } as const;
    const from = { column: "seen", op: "is_before", value: now } as const;
    const today = { mode: "today" } as const;
    expect(carriedValue(seen, from, "is_after", today)).toEqual(now);
    expect(carriedValue(seen, from, "is", today)).toBeUndefined();
  });

  it("applies the conditions given a value, and no group left empty", () => {
    const blank = { column: "cost", op: "gt", value: "" } as const;
    const kept = { column: "title", op: "is_empty" } as const;
    expect(appliedFilter(group(blank, group(blank), group(kept)))).toEqual(
      group(group(kept)),
    );
    expect(appliedFilter(group(blank, group(blank)))).toBeNull();
    expect(appliedFilter(group())).toBeNull();
  });

  it("counts the conditions that filter, not those still blank", () => {
    expect(
      countApplied(
        group(
          { column: "cost", op: "gt", value: "" },
          group({ column: "title", op: "is_empty" }),
        ),
      ),
    ).toBe(1);
    expect(countApplied(undefined)).toBe(0);
  });
});

describe("carriedValue", () => {
  const stage = column({
    name: "stage",
    kind: "text",
    fieldType: "single_select",
  });
  const owner = column({ name: "owner", kind: "user", fieldType: "user" });
  const due = column({ name: "due", kind: "date", fieldType: "date" });
  const from = (
    target: CatalogColumn,
    op: FilterCondition["op"],
    value: FilterCondition["value"],
  ): FilterCondition => ({ column: target.name, op, value });

  it("keeps what was typed where the new operator takes it", () => {
    expect(carriedValue(cost, from(cost, "is", "11.5"), "gt", "")).toBe("11.5");
    expect(
      carriedValue(title, from(title, "contains", "ab"), "starts_with", ""),
    ).toBe("ab");
    expect(
      carriedValue(stage, from(stage, "is", "Done"), "is_any_of", []),
    ).toEqual(["Done"]);
    expect(
      carriedValue(stage, from(stage, "is_any_of", ["Done"]), "is", ""),
    ).toBe("Done");
    expect(
      carriedValue(owner, from(owner, "is", ["u1", "u2"]), "is_not", ""),
    ).toEqual(["u1", "u2"]);
    const month = { mode: "this_month" } as const;
    expect(
      carriedValue(due, from(due, "is", month), "is_before", { mode: "today" }),
    ).toEqual(month);
  });

  it("starts again where the new operator takes another kind of value", () => {
    expect(
      carriedValue(cost, from(cost, "is", "1"), "is_between", ["", ""]),
    ).toBeUndefined();
    expect(
      carriedValue(cost, from(cost, "is", "1"), "is_empty", undefined),
    ).toBeUndefined();
    // A part of a text is none of a field's choices, nor the reverse.
    expect(
      carriedValue(stage, from(stage, "contains", "Do"), "is", ""),
    ).toBeUndefined();
    expect(
      carriedValue(stage, from(stage, "is_any_of", ["Done", "Open"]), "is", ""),
    ).toBeUndefined();
    expect(
      carriedValue(due, from(due, "is", { mode: "today" }), "is_within", {
        mode: "past_week",
      }),
    ).toBeUndefined();
  });
});

describe("sameFilter", () => {
  const applied: FilterGroup = {
    conjunction: "and",
    conditions: [{ column: "qty", op: "is", value: "2.5" }],
  };

  it("takes the filter a view gives back once stored for the one applied", () => {
    const stored = JSON.parse(
      '{"conditions":[{"value":"2.5","op":"is","column":"qty"}],"conjunction":"and"}',
    ) as FilterGroup;
    expect(sameFilter(applied, stored)).toBe(true);
    expect(sameFilter(undefined, undefined)).toBe(true);
  });

  it("tells a filter that says something else", () => {
    expect(
      sameFilter(applied, {
        conjunction: "and",
        conditions: [{ column: "qty", op: "is", value: "1.234" }],
      }),
    ).toBe(false);
    expect(sameFilter(applied, { ...applied, conjunction: "or" })).toBe(false);
    expect(sameFilter(applied, undefined)).toBe(false);
  });
});

describe("draftAfter", () => {
  const filterOn = (value: string): FilterGroup => ({
    conjunction: "and",
    conditions: [{ column: "qty", op: "is", value }],
  });

  it("keeps what is being written when the filter applied comes back stored", () => {
    const typed = filterOn("1.234");
    expect(draftAfter(typed, filterOn("2.5"), filterOn("2.5"))).toBe(typed);
  });

  it("follows a saved filter that says something else", () => {
    const other = filterOn("7");
    expect(draftAfter(filterOn("1.234"), filterOn("2.5"), other)).toBe(other);
    expect(draftAfter(filterOn("1.234"), filterOn("2.5"), undefined)).toEqual({
      conjunction: "and",
      conditions: [],
    });
  });
});

describe("the choices of a field looked up", () => {
  const status = column({
    id: "status",
    name: "status",
    kind: "text",
    fieldType: "single_select",
    options: ["Open", "Done"],
    computed: null,
  });
  const link = (id: string, to: string) =>
    column({
      id,
      name: "order",
      kind: "links",
      computed: null,
      relation: { targetTableId: to } as CatalogColumn["relation"],
    });
  const lookup = (id: string, target: string) =>
    column({
      id,
      name: "order_status",
      kind: "array",
      computed: { relation: "order", target, fn: null },
    });
  const orders = { id: "orders", columns: [status] };
  const lines = {
    id: "lines",
    columns: [link("l1", "orders"), lookup("s1", "status")],
  };
  const notes = {
    id: "notes",
    columns: [link("l2", "lines"), lookup("s2", "order_status")],
  };

  it("are those of the field it brings, through as many links as it takes", () => {
    const tables = [orders, lines, notes];
    expect(lookedUpOptions(lookup("s1", "status"), tables)).toEqual([
      "Open",
      "Done",
    ]);
    expect(lookedUpOptions(lookup("s2", "order_status"), tables)).toEqual([
      "Open",
      "Done",
    ]);
  });

  it("are none where the reader does not see that field, nor where it has none", () => {
    expect(lookedUpOptions(lookup("s1", "status"), [lines])).toEqual([]);
    expect(lookedUpOptions(lookup("s1", "gone"), [orders, lines])).toEqual([]);
    expect(lookedUpOptions(lookup("s1", "status"), [])).toEqual([]);
    const plain = { id: "orders", columns: [{ ...status, options: null }] };
    expect(lookedUpOptions(lookup("s1", "status"), [plain, lines])).toEqual([]);
  });

  it("are typed one a line otherwise, blank lines left out", () => {
    expect(typedLines("Lyon\n\n  Saint-Étienne \n")).toEqual([
      "Lyon",
      "Saint-Étienne",
    ]);
    expect(typedLines(" \n")).toEqual([]);
  });
});

describe("rowContext", () => {
  it("tells the zone a date and time field keeps for itself", () => {
    const context = rowContext(
      [
        column({
          name: "opens",
          kind: "datetime",
          config: { date: { timeZone: "Asia/Tokyo" } },
        }),
        column({ name: "seen", kind: "datetime" }),
      ],
      "Europe/Paris",
      undefined,
      "monday",
    );
    expect([...(context.zones ?? [])]).toEqual([["opens", "Asia/Tokyo"]]);
  });

  it("tells which fields hold people, looked up or not", () => {
    const context = rowContext(
      [
        column({ name: "owner", kind: "user" }),
        column({ name: "their_owners", kind: "array", holds: "people" }),
        column({ name: "their_files", kind: "array", holds: "files" }),
        title,
      ],
      "UTC",
      "u1",
      "sunday",
    );
    expect([...(context.people ?? [])]).toEqual(["owner", "their_owners"]);
    expect(context.kinds.get("title")).toBe("text");
    expect([...(context.zones ?? [])]).toEqual([]);
    expect(context.me).toBe("u1");
    expect(context.weekStart).toBe("sunday");
  });
});
