import { describe, expect, it } from "vitest";
import {
  announcedTotal,
  carriedTotal,
  countedFor,
  createBodySchema,
  recordIds,
  updateBodySchema,
} from "./operations.js";
import { fieldTerms, listQuerySchema, queryOfBody, sortTerm } from "./types.js";

describe("recordIds", () => {
  it("parses a comma list and rejects an empty one", () => {
    const a = "11111111-1111-4111-8111-111111111111";
    const b = "22222222-2222-4222-8222-222222222222";
    expect(recordIds(`${a},${b}`)).toEqual([a, b]);
    expect(recordIds("")).toBeNull();
  });
});

describe("listQuerySchema", () => {
  it("defaults limit and rejects above 1000", () => {
    expect(listQuerySchema.parse({}).limit).toBe(100);
    expect(listQuerySchema.safeParse({ limit: 1001 }).success).toBe(false);
  });

  it("reads a whole number written in digits, and no other writing of one", () => {
    expect(listQuerySchema.parse({ limit: "10", offset: "0" })).toMatchObject({
      limit: 10,
      offset: 0,
    });
    // A tool sends numbers, not their text.
    expect(listQuerySchema.parse({ limit: 10 }).limit).toBe(10);
    // `Number` reads these too: the document calls none an integer.
    for (const limit of ["0x10", "1e3", " 1", "1.0", "+1", "", "ten", 1.5]) {
      expect(listQuerySchema.safeParse({ limit }).success).toBe(false);
      expect(listQuerySchema.safeParse({ offset: limit }).success).toBe(false);
    }
  });

  it("refuses an empty sort, filter, list of fields, or search", () => {
    for (const name of ["sort", "filter", "fields", "search"]) {
      expect(listQuerySchema.safeParse({ [name]: "" }).success).toBe(false);
      expect(listQuerySchema.safeParse({ [name]: "x" }).success).toBe(true);
    }
  });
});

describe("a comma list of fields", () => {
  it("reads a label between double quotes whole", () => {
    expect(fieldTerms("title, due ,,amount")).toEqual([
      "title",
      "due",
      "amount",
    ]);
    expect(fieldTerms(undefined)).toEqual([]);
    expect(fieldTerms('"Amount, net","sum:5"" pipe, cut",Title')).toEqual([
      "Amount, net",
      'sum:5" pipe, cut',
      "Title",
    ]);
    // Any other sign is a label's own.
    expect(fieldTerms('a;b,5" pipe')).toEqual(["a;b", '5" pipe']);
  });

  it("orders by what a sign stands before, or by a label that starts with one", () => {
    const fields = new Set(["Due", "-Net", "Net", "-5"]);
    const read = (term: string) => sortTerm(term, (key) => fields.has(key));
    expect(read("Due")).toEqual({ key: "Due", direction: "asc" });
    expect(read("-Due")).toEqual({ key: "Due", direction: "desc" });
    expect(read("-5")).toEqual({ key: "-5", direction: "asc" });
    expect(read("--5")).toEqual({ key: "-5", direction: "desc" });
    // Two fields could be meant: the sign keeps its sense.
    expect(read("-Net")).toEqual({ key: "Net", direction: "desc" });
    expect(read("-Gone")).toEqual({ key: "Gone", direction: "desc" });
  });
});

describe("a query sent in a body", () => {
  it("says that its filter is at fault, as its route refuses a body", () => {
    const refused = (code?: "invalid_body") => {
      try {
        return queryOfBody({ filter: 3 }, code);
      } catch (error) {
        return error;
      }
    };
    expect(refused()).toMatchObject({
      code: "invalid_query",
      detail: "filter",
    });
    expect(refused("invalid_body")).toMatchObject({
      code: "invalid_body",
      detail: "filter",
    });
    expect(queryOfBody({ limit: 2, filter: { conjunction: "and" } })).toEqual({
      limit: 2,
      filter: '{"conjunction":"and"}',
    });
  });
});

describe("the bodies of a write", () => {
  it("accepts one record and rejects more than 100", () => {
    expect(
      createBodySchema.safeParse({
        records: [{ fields: { title: "x" } }],
      }).success,
    ).toBe(true);
    expect(
      createBodySchema.safeParse({
        records: Array.from({ length: 101 }, () => ({ fields: {} })),
      }).success,
    ).toBe(false);
  });

  it("refuses a key they do not know, and an id given to a new record", () => {
    for (const body of [
      { records: [{ fields: { title: "x" } }], junk: 1 },
      { records: [{ fields: { title: "x" }, colour: "red" }] },
      { records: [{ id: "0b5c4f3e-8a5e-4c43-9f61-2d4b8d1c7a10", fields: {} }] },
      { records: [{}] },
    ]) {
      expect(createBodySchema.safeParse(body).success).toBe(false);
    }
  });

  it("takes an update by each record's id, and nothing else", () => {
    const id = "0b5c4f3e-8a5e-4c43-9f61-2d4b8d1c7a10";
    expect(
      updateBodySchema.safeParse({
        records: [{ id, fields: { title: "x" }, expected: { title: "w" } }],
      }).success,
    ).toBe(true);
    for (const body of [
      { records: [{ fields: { title: "x" } }] },
      { records: [{ id, fields: {}, colour: "red" }] },
      { records: [{ id, fields: {} }], junk: 1 },
    ]) {
      expect(updateBodySchema.safeParse(body).success).toBe(false);
    }
  });
});

describe("the total a page announces", () => {
  const rows = (count: number) => Array.from({ length: count }, () => ({}));
  const asked = { offset: 900, limit: 100 };

  it("is the count, where there is one", () => {
    expect(
      announcedTotal(
        { total: 1000, totalEstimated: false, rows: rows(100) },
        asked,
      ),
    ).toBe(1000);
  });

  it("leaves room for a next page after a full one, when it is an estimate", () => {
    const estimated = (total: number, read: number) =>
      announcedTotal({ total, totalEstimated: true, rows: rows(read) }, asked);
    expect(estimated(1000, 100)).toBe(1001);
    expect(estimated(5000, 100)).toBe(5000);
    expect(estimated(1000, 0)).toBe(1000);
  });

  it("adds the records given before to those counted after a place", () => {
    const after = { ...asked, after: "1024:900" };
    const page = { total: 250, rows: rows(100) };
    expect(announcedTotal({ ...page, totalEstimated: false }, after)).toBe(
      1150,
    );
    // Statistics count the whole table, whatever the place.
    expect(
      announcedTotal({ ...page, total: 5000, totalEstimated: true }, after),
    ).toBe(5000);
  });
});

describe("the total a page keeps from the one before", () => {
  const exact = { total: 1000, estimated: false, of: "0123456789abcdef" };

  it("keeps the count through full pages, and says the last one exactly", () => {
    expect(carriedTotal(exact, { given: 300, read: 100, limit: 100 })).toEqual({
      total: 1000,
      totalEstimated: false,
    });
    // Records went meanwhile: the short page is the end, whatever was counted.
    expect(carriedTotal(exact, { given: 900, read: 40, limit: 100 })).toEqual({
      total: 940,
      totalEstimated: false,
    });
    expect(carriedTotal(exact, { given: 900, read: 0, limit: 100 })).toEqual({
      total: 900,
      totalEstimated: false,
    });
  });

  it("leaves room for one more after a full page, when it is an estimate", () => {
    const estimated = { ...exact, estimated: true };
    expect(
      carriedTotal(estimated, { given: 950, read: 100, limit: 100 }),
    ).toEqual({ total: 1051, totalEstimated: true });
    expect(
      carriedTotal(estimated, { given: 300, read: 100, limit: 100 }),
    ).toEqual({ total: 1000, totalEstimated: true });
  });
});

describe("what a total is counted for", () => {
  const query = { filter: '{"conditions":[]}', timeZone: "Europe/Paris" };

  it("is the same for the same request", () => {
    expect(countedFor("table", query)).toBe(countedFor("table", { ...query }));
    expect(countedFor("table", query)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("differs for another table, or anything that changes the count", () => {
    const one = countedFor("table", query);
    for (const other of [
      countedFor("other", query),
      countedFor("table", { ...query, filter: undefined }),
      countedFor("table", { ...query, search: "pump" }),
      countedFor("table", { ...query, view: "view" }),
      countedFor("table", { ...query, timeZone: "UTC" }),
      countedFor("table", { ...query, exactTotal: true }),
    ]) {
      expect(other).not.toBe(one);
    }
  });
});
