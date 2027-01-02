import { describe, expect, it } from "vitest";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import {
  apiBody,
  apiMatching,
  apiMatchingFields,
  apiMethods,
  apiOffers,
  apiSummaryQuery,
} from "./api-offers";

function column(partial: Partial<CatalogColumn>): CatalogColumn {
  return {
    name: "name",
    fieldType: "text",
    kind: "text",
    config: {},
    access: "write",
    insertable: true,
    isUnique: false,
    relation: null,
    ...partial,
  } as CatalogColumn;
}

const table = (
  columns: CatalogColumn[],
  external: CatalogTable["external"] = null,
) => ({ id: "t1", columns, external }) as CatalogTable;

const client = (
  writes: Partial<Record<"update" | "insert" | "delete", boolean>>,
) =>
  ({
    writes: { update: false, insert: false, delete: false, ...writes },
  }) as CatalogTable["external"];

const NAME = column({});
const CODE = column({ name: "code", isUnique: true });
const SEEN = column({ name: "seen", access: "read", insertable: false });
const TOTAL = column({ name: "total", fieldType: "formula" });

describe("apiOffers", () => {
  it("offers an editor every call, a write by key where a field holds each value once", () => {
    expect(apiMethods(apiOffers(table([NAME, CODE]), "editor"))).toEqual([
      "list",
      "summary",
      "get",
      "changes",
      "create",
      "update",
      "save",
      "delete",
    ]);
    expect(apiMethods(apiOffers(table([NAME]), "editor"))).not.toContain(
      "save",
    );
    // One it may not write finds no row.
    const kept = column({ ...CODE, access: "read", insertable: false });
    expect(apiOffers(table([NAME, kept]), "editor").key).toBeUndefined();
  });

  it("offers who only reads no write, and says so of each field", () => {
    for (const role of ["viewer", "commenter"] as const) {
      const offers = apiOffers(table([NAME, CODE]), role);
      expect(apiMethods(offers)).toEqual(["list", "summary", "get", "changes"]);
      expect(offers.writing(NAME)).toBe("no");
    }
    expect(apiMethods(apiOffers(table([NAME]), null))).toEqual([
      "list",
      "summary",
      "get",
      "changes",
    ]);
  });

  it("offers a comment to who may write one, whatever else they do", () => {
    const comments = (role: Parameters<typeof apiOffers>[1]) =>
      apiOffers(table([NAME]), role).comments;
    expect(comments("editor")).toBe(true);
    expect(comments("commenter")).toBe(true);
    expect(comments("viewer")).toBe(false);
    expect(comments(null)).toBe(false);
  });

  it("says which fields a write takes: not one a rule keeps, nor a computed one", () => {
    const offers = apiOffers(table([NAME, SEEN, TOTAL]), "owner");
    expect([NAME, SEEN, TOTAL].map(offers.writing)).toEqual([
      "yes",
      "no",
      "computed",
    ]);
    expect(offers.added).toEqual([NAME]);
  });

  it("offers a client's table the writes its administrator opened, and never its changes", () => {
    const first = column({ access: "read", insertable: true });
    const added = apiOffers(table([first], client({ insert: true })), "owner");
    expect(apiMethods(added)).toEqual(["list", "summary", "get", "create"]);
    expect(added.writing(first)).toBe("yes");
    expect(
      apiMethods(apiOffers(table([SEEN], client({ delete: true })), "owner")),
    ).toEqual(["list", "summary", "get", "delete"]);
    expect(
      apiMethods(
        apiOffers(
          table([CODE], client({ insert: true, update: true })),
          "owner",
        ),
      ),
    ).toEqual(["list", "summary", "get", "create", "update"]);
  });
});

describe("apiBody", () => {
  it("starts each write from a body it takes", () => {
    const five = ["a", "b", "c", "d", "e"].map((name) => column({ name }));
    const offers = apiOffers(table([...five, CODE]), "editor");
    const fields = { a: "Text", b: "Text", c: "Text", d: "Text" };
    expect(apiBody("create", offers, "Text")).toEqual({
      records: [{ fields }],
      typecast: true,
    });
    expect(apiBody("update", offers, "Text")).toEqual({
      records: [{ id: "…", fields }],
      typecast: true,
    });
    // The key is named, and given its value in the record.
    expect(apiBody("save", offers, "Text")).toEqual({
      key: "code",
      records: [{ fields: { ...fields, code: "Text" } }],
      typecast: true,
    });
  });

  it("gives a new row what it must have, and no name of a file or a row that is not there", () => {
    const scan = column({
      name: "scan",
      fieldType: "attachment",
      kind: "files",
    });
    const due = column({ name: "due", required: true });
    const offers = apiOffers(
      table([
        scan,
        ...["a", "b", "c", "d"].map((name) => column({ name })),
        due,
      ]),
      "editor",
    );
    const given = (method: "create" | "update") =>
      Object.keys(
        (apiBody(method, offers, "Text").records as [{ fields: object }])[0]
          .fields,
      );
    expect(given("create")).toEqual(["due", "a", "b", "c"]);
    expect(given("update")).toEqual(["a", "b", "c", "d"]);
  });
});

describe("apiMatching", () => {
  it("names rows by a filter, their number, and one field they may take", () => {
    const columns = [SEEN, TOTAL, NAME, CODE];
    expect(apiMatching(columns)).toEqual({
      filter: {
        conjunction: "and",
        conditions: [{ column: "seen", op: "is_not_empty" }],
      },
      expected: 12,
    });
    const fields = (role: "editor" | "viewer") =>
      apiMatchingFields(apiOffers(table(columns), role), "Text");
    expect(fields("editor")).toEqual({ name: "Text" });
    expect(fields("viewer")).toEqual({});
  });
});

describe("apiSummaryQuery", () => {
  const stage = column({ name: "stage", fieldType: "single_select" });
  const due = column({ name: "due", fieldType: "date", kind: "date" });
  const price = column({ name: "price", fieldType: "number", kind: "number" });

  it("counts by a choice or by month, and adds up the first number", () => {
    expect(apiSummaryQuery([NAME, due, price, stage])).toBe(
      "groupBy=stage&measures=count_all,sum:price",
    );
    expect(apiSummaryQuery([NAME, due])).toBe(
      "groupBy=due:month&measures=count_all",
    );
  });

  it("names no field that makes no group or adds up to nothing", () => {
    const notes = column({ name: "notes", noGroup: true });
    expect(apiSummaryQuery([notes])).toBe("measures=count_all");
    expect(apiSummaryQuery([column({ name: "a&b" })])).toBe(
      "groupBy=a%26b&measures=count_all",
    );
  });
});
