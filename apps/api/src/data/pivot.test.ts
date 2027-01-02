import { describe, expect, it } from "vitest";
import { pivotTable, type PivotRead } from "./pivot.js";

const columns = [
  {
    name: "stage",
    fieldType: "single_select",
    config: { options: [{ name: "Lead" }, { name: "Won" }, { name: "Lost" }] },
  },
  { name: "region", fieldType: "text", config: {} },
  { name: "year", fieldType: "number", config: {} },
] as unknown as Parameters<typeof pivotTable>[0];

const LIMITS = { cells: 2000, groups: 2000, columns: 50 };

/** What the engine gives for lines by region and columns by stage. */
function read(partial: Partial<PivotRead>): PivotRead {
  return {
    rowTotals: [],
    columnTotals: [],
    cells: [],
    byColumn: false,
    total: null,
    ...partial,
  };
}

describe("a pivot table", () => {
  it("lays the cells out by line and column, with the engine's totals", () => {
    const table = pivotTable(
      columns,
      { rowsBy: "region", columnsBy: "stage" },
      read({
        rowTotals: [
          // As PostgreSQL orders them: what holds nothing last.
          { key: "North", value: "7.50" },
          { key: "South", value: 2 },
          { key: null, value: 1 },
        ],
        columnTotals: [
          { key: "Lost", value: 1 },
          { key: "Won", value: 4 },
          { key: "Lead", value: 3 },
        ],
        cells: [
          { row: "North", column: "Lead", value: "2.50" },
          { row: "North", column: "Won", value: 5 },
          { row: "South", column: "Lost", value: 2 },
          { row: null, column: "Lead", value: 1 },
        ],
        // The engine's total, not the sum of the cells shown.
        total: 9,
      }),
      LIMITS,
    );
    expect(table).toEqual({
      rows: ["North", "South", null],
      // A select's columns in the order of its options.
      columns: ["Lead", "Won", "Lost"],
      cells: [
        ["2.50", 5, null],
        [null, null, 2],
        [1, null, null],
      ],
      rowTotals: ["7.50", 2, 1],
      columnTotals: [3, 4, 1],
      total: 9,
      omitted: { rows: 0, columns: 0, more: false },
      alike: { rows: [], columns: [] },
    });
  });

  it("says which names several of its lines or columns share", () => {
    const of = (label: string, id: string) => [{ id, label }];
    const shared = read({
      rowTotals: [
        { key: of("Ada", "1"), value: 1 },
        { key: of("Ada", "2"), value: 2 },
        { key: of("Bob", "3"), value: 3 },
        // One that has no name, and what holds nothing.
        { key: of("", "4"), value: 4 },
        { key: null, value: 5 },
      ],
      columnTotals: [{ key: "Won", value: 15 }],
      cells: [{ row: of("Ada", "1"), column: "Won", value: 1 }],
      total: 15,
    });
    const by = { rowsBy: "client", columnsBy: "stage" };
    expect(pivotTable(columns, by, shared, LIMITS).alike).toEqual({
      rows: ["Ada", null],
      columns: [],
    });
    // Said of the lines shown alone, though the other is left out.
    const cut = pivotTable(columns, by, shared, { ...LIMITS, cells: 0 });
    expect(cut.rows).toEqual([]);
    expect(cut.alike.rows).toEqual([]);
  });

  it("puts what holds nothing last, wherever the engine puts it", () => {
    const table = pivotTable(
      columns,
      { rowsBy: "year" },
      read({
        // As MySQL orders them: nothing first, then the numbers.
        rowTotals: [
          { key: null, value: 4 },
          { key: 2025, value: 1 },
          { key: 2026, value: 3 },
        ],
        total: 8,
      }),
      LIMITS,
    );
    expect(table.rows).toEqual(["2025", "2026", null]);
    expect(table.rowTotals).toEqual([1, 3, 4]);
    // Lines alone: no column, each line's total is its figure.
    expect(table.columns).toEqual([]);
    expect(table.cells).toEqual([[], [], []]);
    // An empty text and a cell never filled are one line.
    expect(
      pivotTable(
        columns,
        { rowsBy: "region" },
        read({ rowTotals: [{ key: "", value: 1 }] }),
        LIMITS,
      ).rows,
    ).toEqual([null]);
  });

  it("orders its keys alike on every engine, whatever their collation", () => {
    const keys = (rowTotals: PivotRead["rowTotals"], rowsBy = "region") =>
      pivotTable(columns, { rowsBy }, read({ rowTotals }), LIMITS).rows;
    // As two engines' collations give them: the same lines either way.
    const texts = ["o", "é", "Line 10", "Line 9"];
    expect(keys(texts.map((key) => ({ key, value: 1 })))).toEqual(
      keys([...texts].reverse().map((key) => ({ key, value: 1 }))),
    );
    expect(keys(texts.map((key) => ({ key, value: 1 })))).toEqual([
      "é",
      "Line 9",
      "Line 10",
      "o",
    ]);
    // Numbers as numbers, an exact one given as text among them.
    expect(
      keys(
        [3, "-2.5", 0, "10.75"].map((key) => ({ key, value: 1 })),
        "year",
      ),
    ).toEqual(["-2.5", "0", "3", "10.75"]);
    // By their value, which their text would not give: -10 before -2,
    // 2.10 before 2.5.
    expect(
      keys(
        [-2, "2.5", -10, "2.10"].map((key) => ({ key, value: 1 })),
        "year",
      ),
    ).toEqual(["-10", "-2", "2.10", "2.5"]);
    // A checkbox's no, then its yes.
    expect(
      keys(
        [true, false].map((key) => ({ key, value: 1 })),
        "year",
      ),
    ).toEqual(["false", "true"]);
  });

  it("shows only the lines read whole when there are more cells than it reads", () => {
    const rowTotals = ["A", "B", "C", "D"].map((key) => ({ key, value: 3 }));
    const columnTotals = ["Lead", "Won", "Lost"].map((key) => ({
      key,
      value: 4,
    }));
    // Six cells at most: A and B whole, C read in part, D not at all.
    const cells = ["A", "B", "C"].flatMap((row) =>
      ["Lead", "Lost", "Won"].map((column) => ({ row, column, value: 1 })),
    );
    const table = pivotTable(
      columns,
      { rowsBy: "region", columnsBy: "stage" },
      read({ rowTotals, columnTotals, cells: cells.slice(0, 7), total: 12 }),
      { ...LIMITS, cells: 6 },
    );
    expect(table.rows).toEqual(["A", "B"]);
    expect(table.rowTotals).toEqual([3, 3]);
    expect(table.omitted).toEqual({ rows: 2, columns: 0, more: false });
    // The columns' totals still count every line.
    expect(table.columnTotals).toEqual([4, 4, 4]);
    expect(table.total).toBe(12);
    // As many as it reads and no more, every line is whole.
    expect(
      pivotTable(
        columns,
        { rowsBy: "region", columnsBy: "stage" },
        read({ rowTotals: rowTotals.slice(0, 3), columnTotals, cells }),
        { ...LIMITS, cells: 9 },
      ).rows,
    ).toEqual(["A", "B", "C"]);
    // Under the limit too.
    expect(
      pivotTable(
        columns,
        { rowsBy: "region", columnsBy: "stage" },
        read({ rowTotals, columnTotals, cells: cells.slice(0, 7) }),
        LIMITS,
      ).rows,
    ).toEqual(["A", "B", "C", "D"]);
  });

  it("keeps the first columns, and counts the one left out in its lines", () => {
    const table = pivotTable(
      columns,
      { rowsBy: "region", columnsBy: "year" },
      read({
        rowTotals: [
          { key: "North", value: 3 },
          { key: "South", value: 1 },
        ],
        columnTotals: [2024, 2025, 2026].map((key) => ({ key, value: 1 })),
        cells: [
          { row: "North", column: 2024, value: 1 },
          { row: "North", column: 2026, value: 2 },
          { row: "South", column: 2025, value: 1 },
        ],
      }),
      { ...LIMITS, columns: 2 },
    );
    expect(table.columns).toEqual(["2024", "2025"]);
    expect(table.cells).toEqual([
      [1, null],
      [null, 1],
    ]);
    // North's total counts the column left out.
    expect(table.rowTotals).toEqual([3, 1]);
    expect(table.omitted).toEqual({ rows: 0, columns: 1, more: false });
  });

  it("shows as many lines, or columns, of one cell as it reads", () => {
    const codes = ["A", "B", "C", "D"];
    const of = (key: string) => ({ key, value: 1 });
    const limits = { cells: 3, groups: 3, columns: 2 };
    const lines = (keys: string[]) =>
      pivotTable(
        columns,
        { rowsBy: "region", columnsBy: "stage" },
        read({
          rowTotals: keys.map(of),
          columnTotals: [{ key: "Won", value: 9 }],
          cells: keys.map((row) => ({ row, column: "Won", value: 1 })),
        }),
        limits,
      );
    // One past the read says that there may be others, and is not shown.
    expect(lines(codes).rows).toEqual(["A", "B", "C"]);
    expect(lines(codes).cells).toEqual([[1], [1], [1]]);
    expect(lines(codes).omitted).toEqual({ rows: 1, columns: 0, more: true });
    // As many as it reads and no more, they are all of them.
    const all = lines(codes.slice(0, 3));
    expect(all.rows).toEqual(["A", "B", "C"]);
    expect(all.omitted).toEqual({ rows: 0, columns: 0, more: false });
    // Lines without columns, which no cell cuts.
    const alone = pivotTable(
      columns,
      { rowsBy: "region" },
      read({ rowTotals: codes.map(of) }),
      limits,
    );
    expect(alone.rows).toEqual(["A", "B", "C"]);
    expect(alone.omitted).toEqual({ rows: 1, columns: 0, more: true });
    // And the other way round.
    const across = pivotTable(
      columns,
      { rowsBy: "stage", columnsBy: "region" },
      read({
        rowTotals: [{ key: "Won", value: 9 }],
        columnTotals: codes.map(of),
        cells: codes.map((column) => ({ row: "Won", column, value: 1 })),
        byColumn: true,
      }),
      limits,
    );
    expect(across.rows).toEqual(["Won"]);
    expect(across.columns).toEqual(["A", "B"]);
    expect(across.cells).toEqual([[1, 1]]);
    expect(across.omitted).toEqual({ rows: 0, columns: 2, more: true });
  });

  it("shows the latest dates across its top, in the order of time", () => {
    // As the engine gives them: what holds no date, then the latest first.
    const months = [null, "2026-12-01", "2026-11-01", "2026-10-01"];
    const table = pivotTable(
      columns,
      { rowsBy: "region", columnsBy: "month", latestColumns: true },
      read({
        rowTotals: [{ key: "North", value: 4 }],
        columnTotals: months.map((key) => ({ key, value: 1 })),
        cells: months.map((column) => ({ row: "North", column, value: 1 })),
        byColumn: true,
      }),
      { cells: 2000, groups: 2000, columns: 3 },
    );
    expect(table.columns).toEqual(["2026-11-01", "2026-12-01", null]);
    expect(table.cells).toEqual([[1, 1, 1]]);
    expect(table.omitted).toEqual({ rows: 0, columns: 1, more: false });
  });

  it("reads the cells column by column past the columns it shows, and shows every line", () => {
    // Columns by a near-unique title: the read is spent column after
    // column, and the lines are all there, whole for the columns read.
    const rowTotals = [false, true].map((key) => ({ key, value: 3 }));
    const titles = ["a", "b", "c", "d"];
    const cells = titles.flatMap((column) =>
      [false, true].map((row) => ({ row, column, value: 1 })),
    );
    const table = pivotTable(
      columns,
      { rowsBy: "year", columnsBy: "region" },
      read({
        rowTotals,
        columnTotals: titles.map((key) => ({ key, value: 2 })),
        // Four cells at most of eight: a and b whole, c in part.
        cells: cells.slice(0, 5),
        byColumn: true,
        total: 6,
      }),
      { cells: 4, groups: 2000, columns: 3 },
    );
    expect(table.rows).toEqual(["false", "true"]);
    expect(table.columns).toEqual(["a", "b"]);
    expect(table.cells).toEqual([
      [1, 1],
      [1, 1],
    ]);
    expect(table.omitted).toEqual({ rows: 0, columns: 2, more: false });
  });

  it("finds a group spelled otherwise by another statement, and only then", () => {
    // A collation that ignores case and trailing spaces gave "North" to
    // the totals and "north " to the cells: one group.
    const table = pivotTable(
      columns,
      { rowsBy: "region", columnsBy: "stage" },
      read({
        rowTotals: [{ key: "North", value: 2 }],
        columnTotals: [{ key: "Won", value: 2 }],
        cells: [{ row: "north ", column: "WON", value: 2 }],
      }),
      LIMITS,
    );
    expect(table.cells).toEqual([[2]]);
    // An engine that keeps them apart gives each exactly: no mix-up.
    const apart = pivotTable(
      columns,
      { rowsBy: "region", columnsBy: "stage" },
      read({
        rowTotals: [
          { key: "North", value: 1 },
          { key: "north", value: 2 },
        ],
        columnTotals: [{ key: "Won", value: 3 }],
        cells: [
          { row: "North", column: "Won", value: 1 },
          { row: "north", column: "Won", value: 2 },
        ],
      }),
      LIMITS,
    );
    expect(apart.rows).toEqual(["north", "North"]);
    expect(apart.cells).toEqual([[2], [1]]);
    // A full read whose last line the totals do not hold shows none as
    // whole rather than one that might not be.
    expect(
      pivotTable(
        columns,
        { rowsBy: "region", columnsBy: "stage" },
        read({
          rowTotals: [{ key: "North", value: 1 }],
          columnTotals: [{ key: "Won", value: 1 }],
          cells: [{ row: "Elsewhere", column: "Won", value: 1 }],
        }),
        { ...LIMITS, cells: 0 },
      ).omitted.rows,
    ).toBe(1);
  });
});
