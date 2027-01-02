import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import type { ParameterizedSql } from "./params";
import {
  buildCountDuplicates,
  buildCountLocked,
  buildDelete,
  buildExistingIds,
  buildNextRowNumber,
  buildInsert,
  buildInsertLinks,
  buildInsertMany,
  buildInserts,
  buildMatchKeys,
  buildReadStatuses,
  buildNonNullValues,
  buildReadCells,
  buildFindLaterWrite,
  buildFindOthersMoves,
  buildFindOthersWork,
  buildReadHeldCells,
  buildReadWrites,
  buildReadCellsHeld,
  buildReadFileHolders,
  buildReadFilesHeld,
  buildReadHolders,
  buildReadJunction,
  buildReadJunctionRows,
  buildReadReferencing,
  buildReadReferencingIds,
  buildReadStatus,
  buildRemoveLinks,
  buildRenameOptions,
  buildRestoreRow,
  buildSetForeignKeys,
  buildSetLink,
  buildSetStatus,
  buildUpdate,
  type NamedBy,
} from "./write";

const columns = [
  { name: "title", fieldType: "text" as const, config: {} },
  { name: "price", fieldType: "number" as const, config: {} },
  {
    name: "tags",
    fieldType: "multi_select" as const,
    config: { options: [{ name: "vip", color: "red" as const }] },
  },
  { name: "total", fieldType: "formula" as const, config: {} },
];

describe("write builders", () => {
  it("binds scalars and arrays with casts", () => {
    const insert = buildInsert({
      table: "t_orders",
      columns,
      values: { title: "A", price: 2, tags: ["vip"] },
    });
    expect(insert.text).toBe(
      `insert into "t_orders" ("title", "price", "tags") values ($1::text, $2::numeric, array(select jsonb_array_elements_text($3::text::jsonb))::text[]) returning "id"`,
    );
    expect(insert.values).toEqual(["A", 2, '["vip"]']);
    const update = buildUpdate({
      table: "t_orders",
      columns,
      id: "11111111-1111-4111-8111-111111111111",
      values: { price: null },
    });
    expect(update.text).toBe(
      `update "t_orders" set "price" = null where "id" = $1::uuid returning "id"`,
    );
  });

  it("writes rows that set the same fields in one statement, in their order", () => {
    const insert = buildInsertMany({
      table: "t_orders",
      columns,
      rows: [
        { title: "A", price: 2, tags: ["vip"] },
        { title: "B", price: null, tags: null },
      ],
    });
    expect(insert.text).toBe(
      `insert into "t_orders" ("title", "price", "tags") select "c0", "c1", "c2" from (values ($1::text, $2::numeric, array(select jsonb_array_elements_text($3::text::jsonb))::text[], 0), ($4::text, null::numeric, null::text[], 1)) as r ("c0", "c1", "c2", "n") order by "n" returning "id"`,
    );
    expect(insert.values).toEqual(["A", 2, '["vip"]', "B"]);
    // The same fields named in another order are the same row shape.
    expect(
      buildInsertMany({
        table: "t_orders",
        columns,
        rows: [
          { title: "A", price: 1 },
          { price: 2, title: "B" },
        ],
      }).values,
    ).toEqual(["A", 1, "B", 2]);
  });

  it("refuses rows of different fields, no rows, and computed columns in one statement", () => {
    expect(() =>
      buildInsertMany({
        table: "t_orders",
        columns,
        rows: [{ title: "A" }, { title: "B", price: 1 }],
      }),
    ).toThrow("Invalid column count");
    expect(() =>
      buildInsertMany({
        table: "t_orders",
        columns,
        rows: [{ title: "A" }, { price: 1 }],
      }),
    ).toThrow("Invalid column count");
    expect(() =>
      buildInsertMany({ table: "t_orders", columns, rows: [] }),
    ).toThrow("Invalid limit");
    expect(() =>
      buildInsertMany({ table: "t_orders", columns, rows: [{}] }),
    ).toThrow();
    expect(() =>
      buildInsertMany({ table: "t_orders", columns, rows: [{ total: "1" }] }),
    ).toThrow("Formula column is computed");
  });

  it("groups the rows that follow each other with the same fields", () => {
    const rows: Array<Record<string, string | number>> = [
      { title: "A" },
      { title: "B" },
      { title: "C", price: 1 },
      {},
      { title: "D" },
    ];
    const statements = buildInserts({ table: "t_orders", columns, rows });
    // Their order is kept: a row of other fields starts a new statement.
    expect(statements.map((item) => item.rows)).toEqual([2, 1, 1, 1]);
    expect(statements.map((item) => item.statement.values)).toEqual([
      ["A", "B"],
      ["C", 1],
      [],
      ["D"],
    ]);
    expect(statements[2]?.statement.text).toBe(
      `insert into "t_orders" default values returning "id"`,
    );
    expect(buildInserts({ table: "t_orders", columns, rows: [] })).toEqual([]);
    // A statement carries a bounded number of values.
    const many = buildInserts({
      table: "t_orders",
      columns,
      rows: Array.from({ length: 1_200 }, (_, index) => ({
        title: `Row ${String(index)}`,
      })),
    });
    expect(many.map((item) => item.rows)).toEqual([500, 500, 200]);
  });

  it("gives each row the place asked for, and refuses a place that is not a number", () => {
    const statements = buildInserts({
      table: "t_orders",
      columns,
      rows: [{ title: "A" }, { title: "B" }, {}],
      positions: ["1.5", "1.75", "-2"],
    });
    expect(statements.map((item) => item.rows)).toEqual([2, 1]);
    expect(statements[0]?.statement.text).toBe(
      `insert into "t_orders" ("title", "tableurdb_position") select "c0", "cp" from (values ($1::text, $2::numeric, 0), ($3::text, $4::numeric, 1)) as r ("c0", "cp", "n") order by "n" returning "id"`,
    );
    expect(statements[0]?.statement.values).toEqual(["A", "1.5", "B", "1.75"]);
    expect(statements[1]?.statement.text).toBe(
      `insert into "t_orders" ("tableurdb_position") values ($1::numeric) returning "id"`,
    );
    expect(statements[1]?.statement.values).toEqual(["-2"]);
    expect(() =>
      buildInserts({
        table: "t_orders",
        columns,
        rows: [{ title: "A" }],
        positions: ["1); drop table t_orders; --"],
      }),
    ).toThrow("Invalid place");
    expect(() =>
      buildInserts({
        table: "t_orders",
        columns,
        rows: [{ title: "A" }, { title: "B" }],
        positions: ["1"],
      }),
    ).toThrow("Invalid place");
    expect(() =>
      buildInsert({ table: "t_orders", columns, values: {}, position: "1e5" }),
    ).toThrow("Invalid place");
  });

  it("keeps each row's sequence number when asked, and refuses one that is not", () => {
    const statements = buildInserts({
      table: "t_orders",
      columns,
      rows: [{ title: "A" }, { title: "B" }, {}],
      positions: ["1.5", "1.75", "-2"],
      seqs: ["7", "9", "12"],
    });
    expect(statements[0]?.statement.text).toBe(
      `insert into "t_orders" ("title", "tableurdb_position", "tableurdb_seq") select "c0", "cp", "cs" from (values ($1::text, $2::numeric, $3::bigint, 0), ($4::text, $5::numeric, $6::bigint, 1)) as r ("c0", "cp", "cs", "n") order by "n" returning "id"`,
    );
    expect(statements[0]?.statement.values).toEqual([
      "A",
      "1.5",
      "7",
      "B",
      "1.75",
      "9",
    ]);
    expect(statements[1]?.statement.text).toBe(
      `insert into "t_orders" ("tableurdb_position", "tableurdb_seq") values ($1::numeric, $2::bigint) returning "id"`,
    );
    expect(statements[1]?.statement.values).toEqual(["-2", "12"]);
    for (const seqs of [["0"], ["-1"], ["1; drop table t_orders"], []]) {
      expect(() =>
        buildInserts({
          table: "t_orders",
          columns,
          rows: [{ title: "A" }],
          seqs,
        }),
      ).toThrow("Invalid");
    }
  });

  it("keeps the last change of chosen fields beside them", () => {
    const at = "2026-01-02T03:04:05.000006Z";
    const by = "0190f0a0-0000-7000-8000-000000000001";
    const kept = (fields: Record<string, string | null>) =>
      buildInserts({
        table: "t_orders",
        columns: [{ name: "title", fieldType: "text", config: {} }],
        rows: [{ title: "A" }],
        stamps: [
          {
            createdAt: at,
            updatedAt: at,
            createdBy: null,
            updatedBy: null,
            fields,
          },
        ],
        followed: [
          { column: "tableurdb_at_moved", keeps: "at", fields: ["title"] },
          { column: "tableurdb_by_mover", keeps: "by", fields: ["title"] },
        ],
      })[0]?.statement;
    const sql = kept({ tableurdb_at_moved: at, tableurdb_by_mover: by });
    expect(sql?.text).toContain(
      '"tableurdb_updated_by", "tableurdb_at_moved", "tableurdb_by_mover") select "c0", "kc", "ku", "kb", "kw", "k0", "k1"',
    );
    expect(sql?.values).toEqual(["A", at, at, at, by]);
    expect(kept({})?.text).toContain("null::timestamptz, null::uuid, 0)");
    expect(() => kept({ tableurdb_at_moved: "yesterday" })).toThrow(
      "Invalid body",
    );
  });

  it("keeps each row's dates and authors when asked, and refuses bad ones", () => {
    const author = "11111111-1111-4111-8111-111111111111";
    const stamp = {
      createdAt: "2026-03-01T08:15:30.123456Z",
      updatedAt: "2026-03-02T09:00:00.000001Z",
      createdBy: author,
      updatedBy: null,
    };
    const statements = buildInserts({
      table: "t_orders",
      columns,
      rows: [{ title: "A" }, {}],
      seqs: ["7", "9"],
      stamps: [stamp, stamp],
    });
    expect(statements[0]?.statement.text).toBe(
      `insert into "t_orders" ("title", "tableurdb_seq", "tableurdb_created_at", "tableurdb_updated_at", "tableurdb_created_by", "tableurdb_updated_by") select "c0", "cs", "kc", "ku", "kb", "kw" from (values ($1::text, $2::bigint, $3::timestamptz, $4::timestamptz, $5::uuid, null::uuid, 0)) as r ("c0", "cs", "kc", "ku", "kb", "kw", "n") order by "n" returning "id"`,
    );
    expect(statements[0]?.statement.values).toEqual([
      "A",
      "7",
      stamp.createdAt,
      stamp.updatedAt,
      author,
    ]);
    expect(statements[1]?.statement.text).toBe(
      `insert into "t_orders" ("tableurdb_seq", "tableurdb_created_at", "tableurdb_updated_at", "tableurdb_created_by", "tableurdb_updated_by") values ($1::bigint, $2::timestamptz, $3::timestamptz, $4::uuid, null::uuid) returning "id"`,
    );
    for (const wrong of [
      { ...stamp, createdAt: "yesterday" },
      { ...stamp, updatedAt: "2026-03-02 09:00:00" },
      { ...stamp, createdBy: "someone" },
    ]) {
      expect(() =>
        buildInserts({
          table: "t_orders",
          columns,
          rows: [{ title: "A" }],
          stamps: [wrong],
        }),
      ).toThrow("Invalid");
    }
    expect(() =>
      buildInserts({
        table: "t_orders",
        columns,
        rows: [{ title: "A" }, { title: "B" }],
        stamps: [stamp],
      }),
    ).toThrow("Invalid");
  });

  it("locks rows together, in the order of their ids", () => {
    const first = "aaaaaaaa-0000-4000-8000-000000000001";
    const second = "aaaaaaaa-0000-4000-8000-000000000002";
    const lock = buildReadStatuses({ table: "t_orders", ids: [second, first] });
    expect(lock.text).toBe(
      `select "id", "tableurdb_status" from "t_orders" where "id" = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[]) order by "id" for update`,
    );
    expect(lock.values).toEqual([JSON.stringify([second, first])]);
    expect(() => buildReadStatuses({ table: "t_orders", ids: [] })).toThrow(
      "Invalid limit",
    );
    expect(() =>
      buildReadStatuses({ table: "t_orders", ids: ["1 or 1=1"] }),
    ).toThrow("Invalid row id");
  });

  it("finds the row that holds each value, compared in the field's own type", () => {
    const column = { name: "size", fieldType: "number" as const, config: {} };
    const match = buildMatchKeys({
      table: "t_orders",
      column,
      values: ["1.50", 2],
    });
    expect(match.text).toBe(
      `select k."n"::int as "n", (min(k."n") over (partition by k."v"))::int as "first", t."id" from (select g."v"::numeric as "v", g."n" from unnest(array(select jsonb_array_elements_text($1::text::jsonb))) with ordinality as g("v", "n")) k left join "t_orders" t on t."size" = k."v" order by k."n"`,
    );
    expect(match.values).toEqual([JSON.stringify(["1.50", "2"])]);
  });

  it("looks for 1 to 1,000 values a field takes, and refuses any other", () => {
    const column = { name: "size", fieldType: "number" as const, config: {} };
    const look = (values: ReadonlyArray<string | number>) => () =>
      buildMatchKeys({ table: "t_orders", column, values });
    expect(look([])).toThrow("Invalid limit");
    expect(look(new Array<number>(1000).fill(1))).not.toThrow();
    expect(look(new Array<number>(1001).fill(1))).toThrow("Invalid limit");
    expect(look([1, "wide"])).toThrow("Invalid cell");
    expect(() =>
      buildMatchKeys({
        table: "t_orders",
        column: { ...column, name: 'size" = 1 or "a' },
        values: [1],
      }),
    ).toThrow("Invalid column name");
    expect(() =>
      buildMatchKeys({ table: 't" or 1', column, values: [1] }),
    ).toThrow("Invalid table name");
  });

  it("takes up to 10,000 ids at once, and refuses more", () => {
    const ids = (count: number) =>
      new Array<string>(count).fill("aaaaaaaa-0000-4000-8000-000000000001");
    const lock = (count: number) => () =>
      buildReadStatuses({ table: "t_orders", ids: ids(count) });
    expect(lock(10_000)().values).toEqual([JSON.stringify(ids(10_000))]);
    expect(lock(10_001)).toThrow("Invalid limit");
  });

  it("writes up to 500 fields of a row, and refuses more", () => {
    const many = Array.from({ length: 501 }, (_, index) => ({
      name: `f${String(index)}`,
      fieldType: "text" as const,
      config: {},
    }));
    const values = (count: number) =>
      Object.fromEntries(
        many.slice(0, count).map((column) => [column.name, "x"]),
      );
    const update = (count: number) => () =>
      buildUpdate({
        table: "t_orders",
        columns: many,
        id: "11111111-1111-4111-8111-111111111111",
        values: values(count),
      });
    expect(update(500)().values).toHaveLength(501);
    expect(update(501)).toThrow("Invalid column count");
  });

  it("writes up to 500 rows in one statement, each with its place, number and stamp", () => {
    const rows = (count: number) =>
      new Array<Record<string, string>>(count).fill({ title: "A" });
    const insert = (count: number) => () =>
      buildInsertMany({ table: "t_orders", columns, rows: rows(count) });
    expect(insert(500)().text).toContain(`, 499)) as r ("c0", "n")`);
    expect(insert(501)).toThrow("Invalid limit");
    const stamp = {
      createdAt: "2026-03-01T08:15:30.123456Z",
      updatedAt: "2026-03-01T08:15:30.123456Z",
      createdBy: null,
      updatedBy: null,
    };
    const two = { table: "t_orders", columns, rows: rows(2) };
    // One per row: as many as the rows, never one more or one less.
    expect(
      buildInsertMany({
        ...two,
        positions: ["1", "2"],
        seqs: ["1", "2"],
        stamps: [stamp, stamp],
      }).values,
    ).toHaveLength(2 * 5);
    for (const [label, extra, code] of [
      ["three places", { positions: ["1", "2", "3"] }, "Invalid place"],
      ["one place", { positions: ["1"] }, "Invalid place"],
      ["three numbers", { seqs: ["1", "2", "3"] }, "Invalid body"],
      ["one number", { seqs: ["1"] }, "Invalid body"],
      ["three stamps", { stamps: [stamp, stamp, stamp] }, "Invalid body"],
      ["one stamp", { stamps: [stamp] }, "Invalid body"],
    ] as const) {
      expect(() => buildInsertMany({ ...two, ...extra }), label).toThrow(code);
    }
  });

  it("rejects computed columns, bad values, and bad ids", () => {
    expect(() =>
      buildInsert({ table: "t_orders", columns, values: { total: 1 } }),
    ).toThrow("Formula column is computed");
    expect(() =>
      buildInsert({ table: "t_orders", columns, values: { tags: ["nope"] } }),
    ).toThrow("Invalid cell");
    expect(() =>
      buildUpdate({
        table: "t_orders",
        columns,
        id: "1",
        values: { title: "x" },
      }),
    ).toThrow("Invalid row id");
    expect(() =>
      buildInsertLinks({
        junction: "j_x",
        leftIds: ["11111111-1111-4111-8111-111111111111"],
        rightIds: [],
      }),
    ).toThrow("Invalid link");
  });

  it("reads a field's values a page at a time along the rows' ids", () => {
    const after = "11111111-1111-4111-8111-111111111111";
    expect(
      buildNonNullValues({ table: "t_orders", column: "files", limit: 1000 }),
    ).toEqual({
      text: 'select "id", "files" as "value" from "t_orders" where "files" is not null order by "id" limit $1',
      values: [1000],
    });
    expect(
      buildNonNullValues({
        table: "t_orders",
        column: "files",
        limit: 1000,
        after,
      }),
    ).toEqual({
      text: 'select "id", "files" as "value" from "t_orders" where "files" is not null and "id" > $2::uuid order by "id" limit $1',
      values: [1000, after],
    });
    expect(() =>
      buildNonNullValues({ table: "t_orders", column: "files", limit: 1001 }),
    ).toThrow("Invalid limit");
  });

  it("restores a row as a draft with its identity, from the event that kept it", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const event = "22222222-2222-4222-8222-222222222222";
    const restore = buildRestoreRow({
      table: "t_orders",
      columns: [{ name: "title", fieldType: "text" }],
      values: { title: "kept" },
      id,
      event,
    });
    expect(restore.text).toContain(
      `("id", "tableurdb_seq", "tableurdb_created_at", "tableurdb_created_by", "title", "tableurdb_position")`,
    );
    // A row deleted before rows had a place comes back at its number.
    const seq = `(s."o" ->> 'tableurdb_seq')`;
    const place = `coalesce((s."o" ->> 'tableurdb_position')::numeric, ${seq}::numeric)`;
    // A number no table can go on from is not given back.
    expect(restore.text).toContain(
      `case when ${seq}::bigint <= 4503599627370496 then ${seq}::bigint else nextval(pg_get_serial_sequence('"t_orders"', 'tableurdb_seq')) end`,
    );
    expect(restore.text).toContain(`lateral (select ${place} as "at") p`);
    expect(restore.text).toContain(
      `case when abs(p."at") > 4503599627370496 then nextval('tableurdb_row_position') when exists (`,
    );
    expect(restore.text).not.toContain("tableurdb_status");
    // Its identity is read where the trail holds it; its fields come as
    // they read now, a number as its exact text.
    expect(restore.text).toContain(`e."old_value" as "o"`);
    expect(restore.text).toContain(`g."v" -> 'title'`);
    // A field's name is written inside a literal there: checked as one.
    expect(() =>
      buildRestoreRow({
        table: "t_orders",
        columns: [{ name: "title' || 'x", fieldType: "text" }],
        values: {},
        id,
        event,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_column_name" }));
    expect(restore.values).toEqual([event, id, '{"title":"kept"}']);
    expect(() =>
      buildRestoreRow({
        table: "t_orders",
        columns: [],
        values: {},
        id: "",
        event,
      }),
    ).toThrow("Invalid row id");
    expect(() =>
      buildRestoreRow({
        table: "t_orders",
        columns: [],
        values: {},
        id,
        event: "1 or 1",
      }),
    ).toThrow("Invalid row id");
  });
});

describe("what a row write is built on", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const hostile = 'x"; drop table t_y; --';
  const code = (run: () => unknown): unknown => {
    try {
      run();
    } catch (error) {
      return error instanceof AppError ? error.code : error;
    }
    return "built";
  };

  it("sets only the fields the table has, by their code", () => {
    const update = (values: Record<string, string>) => () =>
      buildUpdate({ table: "t_orders", columns, id, values });
    expect(code(update({ title: "x" }))).toBe("built");
    expect(code(update({ tableurdb_status: "done" }))).toBe("unknown_column");
    expect(code(update({ Title: "x" }))).toBe("invalid_column_name");
    expect(code(update({}))).toBe("no_columns");
    expect(
      code(() =>
        buildUpdate({ table: hostile, columns, id, values: { title: "x" } }),
      ),
    ).toBe("invalid_table_name");
  });

  it("reads a locked row's fields, one to 500 of them", () => {
    const fields = (count: number) =>
      Array.from({ length: count }, (_, index) => `f${String(index)}`);
    expect(
      buildReadCells({ table: "t_orders", id, columns: ["title", "price"] }),
    ).toEqual({
      text: 'select "title", "price" from "t_orders" where "id" = $1::uuid',
      values: [id],
    });
    expect(
      code(() =>
        buildReadCells({ table: "t_orders", id, columns: fields(500) }),
      ),
    ).toBe("built");
    expect(
      code(() =>
        buildReadCells({ table: "t_orders", id, columns: fields(501) }),
      ),
    ).toBe("invalid_limit");
    expect(
      code(() => buildReadCells({ table: "t_orders", id, columns: [] })),
    ).toBe("invalid_limit");
    expect(
      code(() => buildReadCells({ table: "t_orders", id, columns: [hostile] })),
    ).toBe("invalid_column_name");
    expect(
      code(() => buildReadCells({ table: hostile, id, columns: ["title"] })),
    ).toBe("invalid_table_name");
    expect(
      code(() =>
        buildReadCells({ table: "t_orders", id: "1", columns: ["title"] }),
      ),
    ).toBe("invalid_row_id");
  });

  it("deletes, locks or sets the status of one row named by its id", () => {
    expect(buildDelete({ table: "t_orders", id })).toEqual({
      text: 'delete from "t_orders" where "id" = $1 returning "id"',
      values: [id],
    });
    expect(buildReadStatus({ table: "t_orders", id })).toEqual({
      text: 'select "tableurdb_status" from "t_orders" where "id" = $1 for update',
      values: [id],
    });
    for (const build of [
      (table: string, row: string) => buildDelete({ table, id: row }),
      (table: string, row: string) => buildReadStatus({ table, id: row }),
      (table: string, row: string) =>
        buildSetStatus({ table, id: row, status: "done" }),
    ]) {
      expect(code(() => build("t_orders", `${id}' or '1'='1`))).toBe(
        "invalid_row_id",
      );
      expect(code(() => build(hostile, id))).toBe("invalid_table_name");
    }
  });

  it("writes rows that name the same fields in another order in one statement", () => {
    const statements = buildInserts({
      table: "t_orders",
      columns,
      rows: [
        { title: "A", price: 1 },
        { price: 2, title: "B" },
      ],
    });
    expect(statements.map((item) => item.rows)).toEqual([2]);
    expect(
      code(() =>
        buildInsertMany({
          table: "t_orders",
          columns,
          rows: [
            { title: "A", price: 1 },
            { title: "B", tags: ["vip"] },
          ],
        }),
      ),
    ).toBe("invalid_column_count");
  });

  it("writes each row that sets nothing in its own statement", () => {
    const statements = buildInserts({
      table: "t_orders",
      columns,
      rows: [{}, {}],
    });
    expect(statements.map((item) => item.rows)).toEqual([1, 1]);
  });

  it("refuses more places, numbers or stamps than rows", () => {
    const rows = [{ title: "A" }, { title: "B" }];
    const stamp = {
      createdAt: "2026-03-01T08:15:30.123456Z",
      updatedAt: "2026-03-01T08:15:30.123456Z",
      createdBy: null,
      updatedBy: null,
    };
    expect(
      code(() =>
        buildInserts({
          table: "t_orders",
          columns,
          rows,
          positions: ["1", "2", "3"],
        }),
      ),
    ).toBe("invalid_place");
    expect(
      code(() =>
        buildInserts({
          table: "t_orders",
          columns,
          rows,
          seqs: ["1", "2", "3"],
        }),
      ),
    ).toBe("invalid_body");
    expect(
      code(() =>
        buildInserts({
          table: "t_orders",
          columns,
          rows,
          stamps: [stamp, stamp, stamp],
        }),
      ),
    ).toBe("invalid_body");
  });

  it("binds at most 20,000 values a statement, an empty value none", () => {
    const wide = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        name: `f${String(index)}`,
        fieldType: "text" as const,
        config: {},
      }));
    const rows = (fields: number, value: string | null) =>
      Array.from({ length: 500 }, () =>
        Object.fromEntries(wide(fields).map((column) => [column.name, value])),
      );
    const split = (fields: number, value: string | null) =>
      buildInserts({
        table: "t_orders",
        columns: wide(fields),
        rows: rows(fields, value),
      });
    const exactly = split(40, "x");
    expect(exactly.map((item) => item.rows)).toEqual([500]);
    expect(exactly[0]?.statement.values).toHaveLength(20_000);
    const past = split(41, "x");
    expect(past.map((item) => item.rows)).toEqual([487, 13]);
    expect(past.every((item) => item.statement.values.length <= 20_000)).toBe(
      true,
    );
    expect(split(41, null).map((item) => item.rows)).toEqual([500]);
    // A place, a number and a stamp's four values count with the fields.
    const kept = (count: number) =>
      Array.from({ length: count }, (_, index) => String(index + 1));
    const author = "11111111-1111-4111-8111-111111111111";
    const stamp = {
      createdAt: "2026-03-01T08:15:30.123456Z",
      updatedAt: "2026-03-01T08:15:30.123456Z",
      createdBy: author,
      updatedBy: author,
    };
    const stamps = Array.from({ length: 500 }, () => stamp);
    const sizes = (fields: number, extra: object) =>
      buildInserts({
        table: "t_orders",
        columns: wide(fields),
        rows: rows(fields, "x"),
        ...extra,
      }).map((item) => item.rows);
    expect(sizes(40, { positions: kept(500) })).toEqual([487, 13]);
    expect(sizes(40, { seqs: kept(500) })).toEqual([487, 13]);
    expect(sizes(36, { stamps })).toEqual([500]);
    expect(sizes(37, { stamps })).toEqual([487, 13]);
  });
});

describe("what a link is built on", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const hostile = 'x"; drop table t_y; --';
  const code = (run: () => unknown): unknown => {
    try {
      run();
    } catch (error) {
      return error instanceof AppError ? error.code : error;
    }
    return "built";
  };
  const t = { table: "t_orders", column: "client" };
  const j = { junction: "j_orders_clients" };
  const file = "att0123456789abcdefghij";
  const link = "33333333-3333-4333-8333-333333333333";
  const namedBy = (way: NamedBy) =>
    buildFindOthersWork({
      tableId: id,
      rowIds: [id],
      userId: id,
      namedBy: [way],
    });

  it("builds each statement over names and ids it checked, the ids bound", () => {
    const built: Array<[ParameterizedSql, string, readonly string[]]> = [
      [
        buildExistingIds({ table: t.table, ids: [id, other] }),
        t.table,
        [id, other],
      ],
      [
        buildSetLink({ ...t, rowId: id, targetId: other }),
        t.table,
        [id, other],
      ],
      [buildSetLink({ ...t, rowId: id, targetId: null }), t.table, [id]],
      [buildReadReferencing({ ...t, targetId: id }), t.table, [id]],
      [buildReadReferencingIds({ ...t, targetId: id }), t.table, [id]],
      [buildReadHolders({ ...t, ids: [id] }), t.table, [id]],
      [
        buildSetForeignKeys({ ...t, ids: [id], targetId: other }),
        t.table,
        [id, other],
      ],
      [buildSetForeignKeys({ ...t, ids: [id], targetId: null }), t.table, [id]],
      [
        buildRemoveLinks({ ...j, side: "left_id", id, ids: [other] }),
        j.junction,
        [id, other],
      ],
      [
        buildInsertLinks({ ...j, leftIds: [id], rightIds: [other] }),
        j.junction,
        [id, other],
      ],
      [
        buildReadJunctionRows({ ...j, side: "right_id", ids: [id] }),
        j.junction,
        [id],
      ],
      [buildReadJunction({ ...j, side: "left_id", id }), j.junction, [id]],
      [
        buildReadFileHolders({
          table: t.table,
          columns: ["doc"],
          keys: [file],
        }),
        t.table,
        [file],
      ],
      [
        buildReadFilesHeld({
          tableId: other,
          files: [{ rowId: id, field: "doc", key: file }],
        }),
        "audit_events",
        [other, id, file],
      ],
      [
        buildReadCellsHeld({
          tableId: other,
          client: false,
          cells: [{ rowId: id, field: "title" }],
        }),
        "audit_events",
        [other, id, "title"],
      ],
      [
        buildReadCellsHeld({
          tableId: other,
          client: true,
          cells: [{ rowId: "K-1", field: "title" }],
        }),
        "external_writes",
        [other, "K-1", "title"],
      ],
      [
        buildReadHeldCells({ events: [id], columns: ["title"] }),
        "audit_events",
        [id],
      ],
      [
        buildReadWrites({
          tableId: other,
          of: { event: id, row: other },
        }),
        "audit_events",
        [id, other],
      ],
      [
        buildReadWrites({
          tableId: other,
          of: { change: "742", userId: id },
        }),
        "audit_events",
        [id, other, "742"],
      ],
      [
        buildFindLaterWrite({
          tableId: other,
          rowIds: [id],
          change: "742",
          note: "a_note",
        }),
        "audit_events",
        [id, other, "742", "a_note"],
      ],
      [
        buildFindOthersWork({
          tableId: other,
          rowIds: [id],
          userId: file,
          namedBy: [
            { tableId: link, field: "parent", table: t.table },
            { tableId: link, field: "friends", junction: j.junction },
          ],
        }),
        j.junction,
        [id, other, file, link, "parent", "friends"],
      ],
      [
        buildFindLaterWrite({
          tableId: other,
          rowIds: [id],
          change: "742",
          note: "a_note",
          namedBy: [{ tableId: link, field: "parent", table: t.table }],
        }),
        t.table,
        [id, other, link, "parent"],
      ],
      [
        buildFindOthersMoves({
          tableId: other,
          rowIds: [id],
          change: "742",
          userId: file,
        }),
        "audit_events",
        [id, other, "742", file],
      ],
      [buildCountLocked(t.table), t.table, []],
      [buildCountDuplicates(t), t.table, []],
    ];
    for (const [statement, table, ids] of built) {
      expect(statement.text).toContain(`"${table}"`);
      const bound = JSON.stringify(statement.values);
      for (const each of ids) expect(bound).toContain(each);
      if (ids.length === 0) expect(statement.values).toEqual([]);
    }
  });

  it("refuses, by its code, a name or an id it cannot write", () => {
    const refused: Array<[() => unknown, string]> = [
      [
        () => buildExistingIds({ table: hostile, ids: [id] }),
        "invalid_table_name",
      ],
      [() => buildExistingIds({ table: t.table, ids: [] }), "invalid_limit"],
      [
        () =>
          buildReadFileHolders({
            table: t.table,
            columns: [hostile],
            keys: [file],
          }),
        "invalid_column_name",
      ],
      [
        () =>
          buildReadFileHolders({ table: t.table, columns: ["doc"], keys: [] }),
        "invalid_limit",
      ],
      [
        () =>
          buildReadFilesHeld({
            tableId: other,
            files: [{ rowId: "1", field: "doc", key: file }],
          }),
        "invalid_row_id",
      ],
      [
        () =>
          buildReadCellsHeld({
            tableId: other,
            client: false,
            cells: [{ rowId: "K-1", field: "title" }],
          }),
        "invalid_row_id",
      ],
      [
        () => buildReadCellsHeld({ tableId: other, client: true, cells: [] }),
        "invalid_limit",
      ],
      [
        () =>
          buildReadFilesHeld({
            tableId: other,
            files: [{ rowId: id, field: hostile, key: file }],
          }),
        "invalid_column_name",
      ],
      [
        () => buildReadFilesHeld({ tableId: other, files: [] }),
        "invalid_limit",
      ],
      [
        () => buildExistingIds({ table: t.table, ids: [id, "1"] }),
        "invalid_row_id",
      ],
      [
        () => buildSetLink({ ...t, table: hostile, rowId: id, targetId: null }),
        "invalid_table_name",
      ],
      [
        () =>
          buildSetLink({ ...t, column: hostile, rowId: id, targetId: null }),
        "invalid_column_name",
      ],
      [
        () => buildSetLink({ ...t, rowId: "1", targetId: null }),
        "invalid_row_id",
      ],
      [
        () => buildSetLink({ ...t, rowId: id, targetId: "1" }),
        "invalid_row_id",
      ],
      [
        () => buildReadReferencing({ ...t, column: hostile, targetId: id }),
        "invalid_column_name",
      ],
      [() => buildReadReferencing({ ...t, targetId: "1" }), "invalid_row_id"],
      [
        () => buildReadReferencingIds({ ...t, table: hostile, targetId: id }),
        "invalid_table_name",
      ],
      [
        () => buildReadReferencingIds({ ...t, targetId: "1" }),
        "invalid_row_id",
      ],
      [
        () => buildReadHolders({ ...t, column: hostile, ids: [id] }),
        "invalid_column_name",
      ],
      [() => buildReadHolders({ ...t, ids: [] }), "invalid_limit"],
      [
        () => buildSetForeignKeys({ ...t, ids: [id], targetId: "1" }),
        "invalid_row_id",
      ],
      [
        () => buildSetForeignKeys({ ...t, ids: [], targetId: null }),
        "invalid_limit",
      ],
      [
        () =>
          buildRemoveLinks({
            junction: hostile,
            side: "left_id",
            id,
            ids: [other],
          }),
        "invalid_table_name",
      ],
      [
        () =>
          buildRemoveLinks({ ...j, side: "left_id", id: "1", ids: [other] }),
        "invalid_row_id",
      ],
      [
        () => buildRemoveLinks({ ...j, side: "left_id", id, ids: [] }),
        "invalid_limit",
      ],
      [
        () => buildInsertLinks({ ...j, leftIds: [], rightIds: [] }),
        "invalid_limit",
      ],
      [
        () => buildInsertLinks({ ...j, leftIds: [id], rightIds: ["1"] }),
        "invalid_row_id",
      ],
      [
        () => buildInsertLinks({ ...j, leftIds: ["1"], rightIds: [id] }),
        "invalid_row_id",
      ],
      [
        () =>
          buildReadJunctionRows({
            junction: hostile,
            side: "left_id",
            ids: [id],
          }),
        "invalid_table_name",
      ],
      [
        () => buildReadJunctionRows({ ...j, side: "left_id", ids: [] }),
        "invalid_limit",
      ],
      [
        () => buildReadJunction({ ...j, side: "left_id", id: "1" }),
        "invalid_row_id",
      ],
      [
        () => buildReadHeldCells({ events: [], columns: ["title"] }),
        "invalid_limit",
      ],
      [
        () => buildReadHeldCells({ events: [id], columns: [hostile] }),
        "invalid_column_name",
      ],
      [
        () =>
          buildReadWrites({
            tableId: id,
            of: { change: "1; drop", userId: id },
          }),
        "not_found",
      ],
      [
        () =>
          buildFindLaterWrite({
            tableId: id,
            rowIds: [id],
            change: "-1",
            note: "n",
          }),
        "not_found",
      ],
      [
        () =>
          buildFindLaterWrite({
            tableId: id,
            rowIds: [],
            change: "1",
            note: "n",
          }),
        "invalid_limit",
      ],
      [
        () =>
          buildFindOthersMoves({
            tableId: id,
            rowIds: [id],
            change: "-1",
            userId: id,
          }),
        "not_found",
      ],
      [
        () =>
          buildFindOthersMoves({
            tableId: id,
            rowIds: [],
            change: "1",
            userId: id,
          }),
        "invalid_limit",
      ],
      [
        () =>
          buildFindOthersWork({
            tableId: id,
            rowIds: [],
            userId: id,
            namedBy: [],
          }),
        "invalid_limit",
      ],
      [
        () => namedBy({ tableId: id, field: "a", table: hostile }),
        "invalid_table_name",
      ],
      [
        () => namedBy({ tableId: id, field: "a", junction: hostile }),
        "invalid_table_name",
      ],
      [
        () => namedBy({ tableId: id, field: hostile, table: t.table }),
        "invalid_column_name",
      ],
      [() => buildCountLocked(hostile), "invalid_table_name"],
      [
        () => buildCountDuplicates({ ...t, column: hostile }),
        "invalid_column_name",
      ],
      [
        () =>
          buildRenameOptions({
            ...t,
            column: hostile,
            multiple: false,
            renames: [{ from: "a", to: "b" }],
          }),
        "invalid_column_name",
      ],
    ];
    for (const [build, expected] of refused) expect(code(build)).toBe(expected);
  });

  it("binds a link's ends as values, the row's own after its target", () => {
    expect(buildSetLink({ ...t, rowId: id, targetId: other })).toEqual({
      text: 'update "t_orders" set "client" = $1 where "id" = $2 returning "id"',
      values: [other, id],
    });
    expect(buildReadReferencing({ ...t, targetId: id }).values).toEqual([id]);
    expect(
      buildInsertLinks({ ...j, leftIds: [id], rightIds: [other] }).values,
    ).toEqual([JSON.stringify([id]), JSON.stringify([other])]);
    expect(buildExistingIds({ table: t.table, ids: [id] }).values).toEqual([
      JSON.stringify([id]),
    ]);
  });

  it("reads the number the next row would take, and draws none", () => {
    const { text, values } = buildNextRowNumber(t.table);
    expect(text).not.toContain("nextval");
    expect(values).toEqual([`"${t.table}"`]);
    expect(() => buildNextRowNumber('t"; drop table users; --')).toThrow(
      AppError,
    );
  });

  it("removes a row's links from its own side to the far one", () => {
    expect(
      buildRemoveLinks({ ...j, side: "left_id", id, ids: [other] }).text,
    ).toContain('where "left_id" = $1::uuid and "right_id" = any(');
    expect(
      buildRemoveLinks({ ...j, side: "right_id", id, ids: [other] }).text,
    ).toContain('where "right_id" = $1::uuid and "left_id" = any(');
  });

  it("reads a page of a field's values, its limit a whole number, after a row's id", () => {
    const page = (limit: number, after?: string) => () =>
      buildNonNullValues({
        ...t,
        limit,
        ...(after === undefined ? {} : { after }),
      });
    expect(code(page(1))).toBe("built");
    expect(code(page(1, id))).toBe("built");
    for (const limit of [0, 1.5])
      expect(code(page(limit))).toBe("invalid_limit");
    for (const after of ["", "1 or true", `${id}'`])
      expect(code(page(10, after))).toBe("invalid_row_id");
  });

  it("renames a field's options in one statement, their names bound", () => {
    const renames = [
      { from: "a", to: "b" },
      { from: "b", to: "a" },
      { from: "a", to: "c" },
      { from: "d", to: "d" },
    ];
    for (const multiple of [true, false]) {
      const built = buildRenameOptions({ ...t, multiple, renames });
      expect(built?.text).toMatch(/^update "t_orders" set "client" = /);
      expect(built?.values).toEqual([
        '[{"was":"a","now":"b"},{"was":"b","now":"a"}]',
      ]);
    }
  });

  it("writes nothing when no option changes its name", () => {
    const same = [{ from: "a", to: "a" }];
    for (const renames of [[], same]) {
      expect(buildRenameOptions({ ...t, multiple: false, renames })).toBeNull();
    }
  });
});

describe("a row's status", () => {
  const table = "t_0123456789abcdef0123456789abcdef";
  const id = "01a20f78-5b12-7fb3-8b21-57bf427eb4cc";

  it("is any state a circuit may name, bound as a value", () => {
    expect(buildSetStatus({ table, id, status: "in_review" })).toEqual({
      text: `update "${table}" set "tableurdb_status" = $1 where "id" = $2 returning "id"`,
      values: ["in_review", id],
    });
  });

  it("is refused when it is not a state's key", () => {
    for (const status of ["", "In review", "draft; drop", "1st"]) {
      expect(() => buildSetStatus({ table, id, status })).toThrow(
        "Invalid status",
      );
    }
  });
});
