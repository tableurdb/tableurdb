import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import {
  arrowHead,
  arrowLines,
  arrowPath,
  arrowsBetween,
  barSpan,
  dependencyColumn,
  dependencyColumns,
  predecessorsOf,
  startsEarly,
} from "./timeline-links";

const DAY = 86_400_000;
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

function link(
  name: string,
  relation: CatalogColumn["relation"],
  fieldType: string,
): CatalogColumn {
  return { name, fieldType, relation } as unknown as CatalogColumn;
}

describe("the links a timeline draws dependencies by", () => {
  const columns = [
    link(
      "after",
      { kind: "many_to_many", targetTableId: "t1" } as never,
      "relation_many_to_many",
    ),
    link(
      "parent",
      {
        kind: "one_to_many",
        targetTableId: "t1",
        direction: "forward",
      } as never,
      "relation_one_to_many",
    ),
    link(
      "children",
      {
        kind: "one_to_many",
        targetTableId: "t1",
        direction: "inverse",
      } as never,
      "relation_one_to_many",
    ),
    link(
      "client",
      {
        kind: "one_to_many",
        targetTableId: "t2",
        direction: "forward",
      } as never,
      "relation_one_to_many",
    ),
    { name: "due", fieldType: "date" } as unknown as CatalogColumn,
  ];

  it("takes a link of the table to itself, read from its forward side", () => {
    expect(
      dependencyColumns(columns, "t1").map((column) => column.name),
    ).toEqual(["after", "parent"]);
  });

  it("draws by the one the view chose, and by none until it chose one", () => {
    const candidates = dependencyColumns(columns, "t1");
    expect(dependencyColumn({ dependencyColumn: "after" }, candidates)).toBe(
      "after",
    );
    expect(dependencyColumn({}, candidates)).toBeUndefined();
    expect(
      dependencyColumn({ dependencyColumn: "client" }, candidates),
    ).toBeUndefined();
  });

  it("reads the rows a row comes after from its link", () => {
    const row = {
      id: "r2",
      after: [{ id: "r1", label: "Design" }],
    } as unknown as RowItem;
    expect(predecessorsOf(row, "after")).toEqual([
      { id: "r1", label: "Design" },
    ]);
    // By the field the page names its rows by, where it has read that row.
    const named = (id: string) => (id === "r1" ? "J-1" : undefined);
    expect(predecessorsOf(row, "after", named)).toEqual([
      { id: "r1", label: "J-1" },
    ]);
    expect(predecessorsOf(row, "after", () => undefined)).toEqual([
      { id: "r1", label: "Design" },
    ]);
    expect(predecessorsOf(row, undefined)).toEqual([]);
    expect(predecessorsOf({ id: "r3" }, "after")).toEqual([]);
  });
});

describe("bars, and the arrows between them", () => {
  const span = (from: string, to?: string) =>
    barSpan(
      { id: "x", start: from, end: to ?? null },
      { name: "start", withTime: false },
      { name: "end", withTime: false },
    );

  it("spans a bar from its first day to the day after its last", () => {
    expect(span("2026-03-02", "2026-03-04")).toEqual({
      from: day("2026-03-02"),
      until: day("2026-03-05"),
    });
    // No end: one day. An end before the start: the start's day.
    expect(span("2026-03-02")).toEqual({
      from: day("2026-03-02"),
      until: day("2026-03-03"),
    });
    expect(span("2026-03-02", "2026-02-01")?.until).toBe(day("2026-03-03"));
    expect(
      barSpan({ id: "x" }, { name: "start", withTime: false }, undefined),
    ).toBeNull();
  });

  it("draws a date and time on the whole day its cell shows", () => {
    const row = { id: "x", at: "2026-03-03T03:30:00Z" } as unknown as RowItem;
    const drawn = (zone: string) =>
      barSpan(row, { name: "at", withTime: true, zone }, undefined);
    expect(drawn("Europe/Paris")).toEqual({
      from: day("2026-03-03"),
      until: day("2026-03-04"),
    });
    expect(drawn("America/New_York")).toEqual({
      from: day("2026-03-02"),
      until: day("2026-03-03"),
    });
  });

  it("says a row starts early when it starts before the row it comes after ends", () => {
    const design = { id: "a", start: "2026-03-02", end: "2026-03-04" };
    const early = (start: string | null) =>
      startsEarly(
        { id: "b", start },
        design,
        { name: "start", withTime: false },
        { name: "end", withTime: false },
      );
    expect(early("2026-03-05")).toBe(false);
    expect(early("2026-03-04")).toBe(true);
    expect(early(null)).toBe(false);
    // One that only ends is sure to when it is over first.
    const over = (end: string) =>
      startsEarly(
        { id: "b", end },
        design,
        { name: "start", withTime: false },
        { name: "end", withTime: false },
      );
    expect(over("2026-03-03")).toBe(true);
    expect(over("2026-03-04")).toBe(false);
  });

  it("compares two rows of one day by their hours, where both dates keep one", () => {
    const early = (
      row: Record<string, string>,
      after: Record<string, string>,
      endKeepsTime = true,
    ) =>
      startsEarly(
        { id: "b", ...row },
        { id: "a", ...after },
        { name: "start", withTime: true, zone: "UTC" },
        { name: "end", withTime: endKeepsTime, zone: "UTC" },
      );
    const morning = {
      start: "2026-03-03T08:00:00Z",
      end: "2026-03-03T10:00:00Z",
    };
    expect(early({ start: "2026-03-03T14:00:00Z" }, morning)).toBe(false);
    expect(early({ start: "2026-03-03T10:00:00Z" }, morning)).toBe(false);
    expect(early({ start: "2026-03-03T09:59:00Z" }, morning)).toBe(true);
    // Without an end, or one before its start, it is over once it started.
    const started = { start: "2026-03-03T08:00:00Z" };
    expect(early({ start: "2026-03-03T09:00:00Z" }, started)).toBe(false);
    expect(early({ start: "2026-03-03T07:00:00Z" }, started)).toBe(true);
    expect(
      early(
        { start: "2026-03-03T07:00:00Z" },
        { ...started, end: "2026-03-01T08:00:00Z" },
      ),
    ).toBe(true);
    // An end that is a day takes the whole of it.
    const day = { start: "2026-03-02T08:00:00Z", end: "2026-03-03" };
    expect(early({ start: "2026-03-03T14:00:00Z" }, day, false)).toBe(true);
    expect(early({ start: "2026-03-04T00:00:00Z" }, day, false)).toBe(false);
  });

  it("reads what each line comes after, and which of those it is early for", () => {
    const row = (id: string, start: string, end: string, after: string[]) => ({
      id,
      start,
      end,
      after: after.map((name) => ({ id: name, label: name })),
    });
    const design = row("design", "2026-03-02", "2026-03-04", []);
    const build = row("build", "2026-03-04", "2026-03-09", [
      "design",
      "build",
      "gone",
    ]);
    const lines = (dependency?: string) =>
      arrowLines({
        lines: [{ row: build, middle: 58 }],
        dependency,
        start: { name: "start", withTime: false },
        end: { name: "end", withTime: false },
        rowOf: (id) => [design, build].find((item) => item.id === id),
      });
    // Neither itself, nor a row nothing is known of, says it is early.
    expect(lines("after")).toEqual([
      {
        rowId: "build",
        middle: 58,
        span: { from: day("2026-03-04"), until: day("2026-03-10") },
        after: ["design", "build", "gone"],
        early: new Set(["design"]),
      },
    ]);
    expect(lines()[0]).toMatchObject({ after: [], early: new Set() });
  });

  it("draws an arrow between two lines on screen, held to the period", () => {
    const min = day("2026-03-01");
    const arrows = arrowsBetween({
      min,
      max: min + 31 * DAY,
      perDay: 10,
      lines: [
        {
          rowId: "design",
          middle: 50,
          span: { from: day("2026-03-02"), until: day("2026-03-05") },
          after: [],
          early: new Set<string>(),
        },
        {
          rowId: "build",
          middle: 86,
          span: { from: day("2026-03-04"), until: day("2026-03-10") },
          after: ["design", "gone", "build"],
          early: new Set(["design"]),
        },
      ],
    });
    // Only the line on screen draws: not one gone, nor the row itself.
    expect(arrows).toEqual([
      {
        key: "design>build",
        from: { x: 40, y: 50 },
        to: { x: 30, y: 86 },
        early: true,
      },
    ]);
    // Late, the arrow goes around between the two lines.
    const late = arrows[0] ?? never();
    expect(arrowPath(late, 36)).toBe("M 40 50 H 46 V 68 H 24 V 86 H 30");
    // So it does further down, or up: at the edge of the later row's line, and
    // not through the bars between.
    expect(arrowPath({ ...late, to: { x: 30, y: 122 } }, 36)).toBe(
      "M 40 50 H 46 V 104 H 24 V 122 H 30",
    );
    expect(arrowPath({ ...late, from: { x: 40, y: 194 } }, 36)).toBe(
      "M 40 194 H 46 V 104 H 24 V 86 H 30",
    );
    expect(
      arrowPath(
        {
          key: "a>b",
          from: { x: 40, y: 50 },
          to: { x: 80, y: 86 },
          early: false,
        },
        36,
      ),
    ).toBe("M 40 50 H 46 V 86 H 80");
    // Its head points into the later bar.
    expect(
      arrowHead({
        key: "a>b",
        from: { x: 40, y: 50 },
        to: { x: 80, y: 86 },
        early: false,
      }),
    ).toBe("M 80 86 L 75 82.5 L 75 89.5 Z");
  });
});

function never(): never {
  throw new Error("no arrow");
}
