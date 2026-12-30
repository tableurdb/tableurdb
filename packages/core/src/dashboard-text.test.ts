import { describe, expect, it } from "vitest";
import {
  DASHBOARD_TEXT_CHARS,
  dashboardText,
  type WidgetToSay,
  withShortAddresses,
} from "./dashboard-text";
import type { Locale } from "./locales";

type Figure = Extract<WidgetToSay, { is: "figure" }>;

const AMOUNT = {
  name: "amount",
  fieldType: "number",
  kind: "number",
  config: { number: { style: "currency", currency: "EUR" } },
} as const;
const RATE = {
  name: "rate",
  fieldType: "number",
  kind: "number",
  config: { number: { style: "percent" } },
} as const;
const STAGE = {
  name: "stage",
  fieldType: "single_select",
  kind: "text",
  config: {},
} as const;

const figure = (
  title: string,
  data: Figure["data"],
  config: Figure["config"] = {},
  more: Partial<Figure> = {},
): Figure => ({
  is: "figure",
  title,
  data,
  apart: [],
  config,
  columns: [AMOUNT, RATE, STAGE],
  people: new Map([["u1", { displayName: "Ada" }]]),
  state: (key) => (key === "sent" ? "Sent off" : key),
  value: (value) => (typeof value === "string" ? value : ""),
  ...more,
});

const chart = (more: object = {}): Figure["data"] => ({
  kind: "chart",
  fn: "sum",
  keyTypes: { category: "single_select", series: null },
  period: null,
  bounds: null,
  categories: ["Won", null],
  series: [{ name: "", values: [1200, 300.5] }],
  omitted: { categories: 0, series: 0 },
  ...more,
});

const pivot = (more: object = {}): Figure["data"] => ({
  kind: "pivot",
  fn: "sum",
  keyTypes: { row: "single_select", column: "single_select" },
  periods: { row: null, column: null },
  rows: ["North", "South"],
  columns: ["Web", "Shop"],
  cells: [
    ["10", "20"],
    [null, "5"],
  ],
  rowTotals: ["30", "5"],
  total: "35",
  omitted: { rows: 0, columns: 0, more: false },
  ...more,
});

const HERE = "https://example.org/b/1";

/** The text of these widgets, past the dashboard's own line. */
const said = (widgets: readonly WidgetToSay[], locale: Locale = "en") =>
  dashboardText(
    { name: "Sales", address: HERE, search: "", chosen: [], widgets },
    locale,
  )
    .replaceAll(/[\u00a0\u2009\u202f]/g, " ")
    .split("\n\n")
    .slice(1)
    .join("\n\n");

describe("a dashboard as a text", () => {
  it("begins with its name and where it is", () => {
    const text = dashboardText(
      {
        name: "Sales\nof May",
        address: HERE,
        search: "",
        chosen: [],
        widgets: [],
      },
      "en",
    );
    expect(text).toBe("Sales of May: https://example.org/b/1");
  });

  it("says what is chosen of its filters, and which widget does not follow", () => {
    const board = {
      name: "Sales",
      address: HERE,
      search: "?filters=1",
      chosen: [
        { filter: "Region", chosen: ["North", "South"] },
        { filter: "Day", chosen: ["Dec 22 – 28, 2026"] },
      ],
      widgets: [
        figure(
          "Orders",
          { kind: "metric", fn: "count_all", value: 3 },
          {},
          { apart: ["Region", "Day"] },
        ),
        figure(
          "By stage",
          chart(),
          { column: "amount" },
          { apart: ["Region"] },
        ),
        figure(
          "By rate",
          chart({ categories: [], series: [] }),
          {},
          { apart: ["Region"] },
        ),
      ],
    };
    const text = dashboardText(board, "en");
    expect(text).toBe(
      [
        "Sales: https://example.org/b/1?filters=1",
        "Region: North, South",
        "Day: Dec 22 – 28, 2026",
        "",
        "Orders: 3 · Not filtered by: Region, Day",
        "",
        "By stage (Not filtered by: Region)",
        "- Won: €1,200.00",
        "- No value: €300.50",
        "",
        "By rate: — · Not filtered by: Region",
      ].join("\n"),
    );
    expect(dashboardText(board, "fr")).toContain(
      "Orders\u00a0: 3 · Non filtré par\u00a0: Region, Day",
    );
  });

  it("says how many more are chosen, past the names it has room for", () => {
    const names = Array.from({ length: 12 }, (_, at) => `Region number ${at}`);
    const lines = (chosen: readonly string[], search = "") =>
      dashboardText(
        {
          name: "N".repeat(60),
          address: HERE,
          search,
          chosen: [{ filter: "Region", chosen }],
          widgets: [],
        },
        "en",
      ).split("\n");
    expect(lines(names)[1]).toBe(`Region: ${names.slice(0, 11).join(", ")} +1`);
    expect(lines(names.slice(0, 2))[1]).toBe(
      "Region: Region number 0, Region number 1",
    );
    // An address too long to open is without what is chosen: never cut.
    const where = `${"N".repeat(60)}: ${HERE}`;
    const room = 2_000 - HERE.length;
    expect(lines(names, "?".repeat(room))[0]).toBe(where + "?".repeat(room));
    expect(lines(names, "?".repeat(room + 1))[0]).toBe(where);
  });

  it("gives its address without what is chosen where that leaves no room", () => {
    const board = "/dashboards/00000000-0000-4000-8000-000000000003";
    const text = (search: string) =>
      `Sales: https://example.org/b/1${board}${search}\nRegion: North\n\nOrders: 3`;
    const long = text("?filters=%7B%22region%22%7D");
    expect(withShortAddresses(long, long.length)).toBe(long);
    expect(withShortAddresses(long, long.length - 1)).toBe(text(""));
    // Another's address is its own.
    const other = "https://example.org/find?filters=1";
    expect(withShortAddresses(other, 5)).toBe(other);
  });

  it("writes a figure as its field is, in the message's language", () => {
    const metric = figure(
      "Turnover",
      { kind: "metric", fn: "sum", value: "48000.504" },
      { column: "amount" },
    );
    expect(said([metric])).toBe("Turnover: €48,000.50");
    expect(said([metric], "fr")).toBe("Turnover : 48 000,50 €");
    expect(
      said([figure("Orders", { kind: "metric", fn: "count_all", value: 3 })]),
    ).toBe("Orders: 3");
    // What no row gives is no zero.
    expect(
      said([
        figure(
          "Mean",
          { kind: "metric", fn: "avg", value: null },
          { column: "amount" },
        ),
      ]),
    ).toBe("Mean: —");
  });

  it("says a value of a row as a message does", () => {
    const last = (value: unknown) =>
      said([
        figure(
          "Last",
          { kind: "metric", fn: "last", value },
          { column: "stage" },
          { value: (kept) => (kept === "" ? "" : `“${String(kept)}”`) },
        ),
      ]);
    expect(last("Won")).toBe("Last: “Won”");
    expect(last("")).toBe("Last: —");
    // A field may hold a page of it.
    expect(last("long ".repeat(200)).length).toBeLessThan(100);
  });

  it("says what a figure was, how far it is from it and from its goal", () => {
    const of = (value: string, before: string | null, config = {}) =>
      said([
        figure(
          "Turnover",
          {
            kind: "metric",
            fn: "sum",
            value,
            compared: {
              days: { from: "2026-05-01", until: "2026-05-31" },
              before: before
                ? {
                    days: { from: "2026-04-01", until: "2026-04-30" },
                    value: before,
                  }
                : null,
            },
          },
          { column: "amount", ...config },
        ),
      ]);
    expect(of("80", "100")).toBe(
      "Turnover: €80.00 · 1 – 31 May 2026 · before: €100.00 (−20 %)",
    );
    expect(of("150", "100")).toContain("(+50 %)");
    expect(of("100", "100")).toContain("(=)");
    // Nothing is a part of nothing.
    expect(of("100", "0")).toMatch(/before: €0\.00$/);
    expect(of("100", null)).toBe("Turnover: €100.00 · 1 – 31 May 2026");
    expect(of("80", null, { goal: "100", goalName: "Break even" })).toMatch(
      /· Break even: €100\.00 \(80 %\)$/,
    );
    expect(of("80", null, { goal: "100" })).toMatch(/· Goal: €100\.00/);
  });

  it("tells a share from another in points", () => {
    expect(
      said([
        figure(
          "Rate",
          {
            kind: "metric",
            fn: "avg",
            value: "20",
            compared: {
              days: { from: "2026-05-01", until: "2026-05-01" },
              before: { days: {}, value: "10" },
            },
          },
          { column: "rate", goal: "40" },
        ),
      ]),
    ).toMatch(/before: 10 % \(\+10 pts\) · Goal: 40 %$/);
  });

  it("writes a chart as a list, its first lines and how many are left", () => {
    const one = figure("Stages", chart(), {
      column: "amount",
      groupBy: "stage",
    });
    expect(said([one])).toBe("Stages\n- Won: €1,200.00\n- No value: €300.50");
    expect(said([one], "de")).toContain("- Kein Wert: 300,50 €");
    const many = figure(
      "Stages",
      chart({
        fn: "count_all",
        categories: Array.from({ length: 20 }, (_, at) => `S${String(at)}`),
        series: [{ name: "", values: Array.from({ length: 20 }, () => 1) }],
        omitted: { categories: 1000, series: 0 },
      }),
    );
    const lines = said([many]).split("\n");
    expect(lines).toHaveLength(14);
    expect(lines[1]).toBe("- S0: 1");
    expect(lines.at(-1)).toBe("- … and 1,008 more");
  });

  it("writes the latest of a chart's dates, by what each covers", () => {
    const days = Array.from(
      { length: 14 },
      (_, at) =>
        `${String(2025 + Math.floor(at / 12))}-${String((at % 12) + 1).padStart(2, "0")}-01`,
    );
    const dated = chart({
      keyTypes: { category: "date", series: null },
      period: "month",
      categories: days,
      series: [{ name: "", values: days.map((_, at) => at) }],
      omitted: { categories: 3, series: 0 },
    });
    const lines = said([figure("By month", dated)]).split("\n");
    expect(lines[1]).toBe("- … and 5 earlier");
    expect(lines[2]).toBe("- Mar 2025: 2");
    expect(lines.at(-1)).toBe("- Feb 2026: 13");
    // Greatest first, the first lines are the ones that tell.
    const byValue = said([figure("By month", dated, { order: "value" })]);
    expect(byValue.split("\n").at(-1)).toBe("- … and 5 more");
    // As a pie always is, which says no order.
    const pie = said([figure("By month", dated, { chartType: "pie" })]);
    expect(pie.split("\n").slice(1, 2)).toEqual(["- Jan 2025: 0"]);
    expect(pie.split("\n").at(-1)).toBe("- … and 5 more");
    expect(
      said(
        [
          figure(
            "By quarter",
            chart({
              keyTypes: { category: "date", series: null },
              period: "quarter",
              categories: ["2026-04-01"],
              series: [{ name: "", values: [1] }],
            }),
          ),
        ],
        "fr",
      ),
    ).toContain("- T2 2026 : 1");
  });

  it("says what a chart itself leaves out", () => {
    const lines = said([
      figure(
        "Means",
        chart({ omitted: { categories: 0, series: 3, between: true } }),
      ),
    ]).split("\n");
    expect(lines.slice(-2)).toEqual([
      "- The dates without a row are left out.",
      "- Series not shown: 3",
    ]);
  });

  it("writes the latest of a table's dates, where it holds them all", () => {
    const rows = Array.from(
      { length: 14 },
      (_, at) => `2026-05-${String(at + 1).padStart(2, "0")}`,
    );
    const byDay = (omitted: object) =>
      said([
        figure(
          "By day",
          pivot({
            keyTypes: { row: "date", column: null },
            periods: { row: "day", column: null },
            rows,
            columns: [],
            cells: rows.map(() => []),
            rowTotals: rows.map((_, at) => String(at)),
            omitted: { rows: 0, columns: 0, more: false, ...omitted },
          }),
        ),
      ]).split("\n");
    const latest = byDay({});
    expect(latest[1]).toBe("- … and 2 earlier");
    expect(latest.at(-2)).toMatch(/14.*: 13$/);
    expect(latest.at(-1)).toBe("- Total: 35");
    // Those it has no room for are its last: the first are written.
    for (const [omitted, more] of [
      [{ rows: 5 }, "7"],
      [{ more: true }, "2+"],
    ] as const) {
      const first = byDay(omitted);
      expect(first[1]).toMatch(/ 1.*: 0$|1 .*: 0$/);
      expect(first.at(-2)).toBe(`- … and ${more} more`);
    }
  });

  it("says each series, and nothing of one where no row stands", () => {
    const parted = chart({
      keyTypes: { category: "single_select", series: "row_state" },
      series: [
        { name: "sent", values: [5, 0], bare: [1] },
        { name: null, values: [2, 0], bare: [1] },
        { name: null, others: true, values: [1, 0], bare: [1] },
      ],
    });
    expect(said([figure("Stages", parted, { column: "amount" })])).toBe(
      "Stages\n- Won: Sent off €5.00, No value €2.00, Others €1.00\n- No value: —",
    );
  });

  it("says a second figure beside the first, by its own field", () => {
    expect(
      said([
        figure(
          "Stages",
          chart({ second: { fn: "avg", values: [12.5, null] } }),
          { column: "amount", secondColumn: "rate" },
        ),
      ]),
    ).toBe("Stages\n- Won: €1,200.00 · 12.5 %\n- No value: €300.50 · —");
  });

  it("names the bins of a histogram, and the people of a group", () => {
    expect(
      said([
        figure(
          "Amounts",
          chart({
            fn: "count_all",
            keyTypes: { category: "number", series: null },
            bounds: { lo: 0, hi: 20 },
            categories: ["0", "1"],
            series: [{ name: "", values: [3, 1] }],
          }),
          { column: "amount" },
        ),
      ]),
    ).toBe("Amounts\n- €0 – €10: 3\n- €10 – €20: 1");
    expect(
      said([
        figure(
          "Owners",
          chart({
            fn: "count_all",
            keyTypes: { category: "user", series: null },
            categories: ["u1"],
            series: [{ name: "", values: [3] }],
          }),
        ),
      ]),
    ).toBe("Owners\n- Ada: 3");
  });

  it("writes a table's lines, each with its columns and its total", () => {
    expect(said([figure("Regions", pivot(), { column: "amount" })])).toBe(
      "Regions\n- North: Web €10.00, Shop €20.00 · Total €30.00\n- South: Shop €5.00 · Total €5.00\n- Total: €35.00",
    );
    // Without columns, a line has its figure alone.
    expect(
      said([
        figure(
          "Regions",
          pivot({
            keyTypes: { row: "single_select", column: null },
            columns: [],
            cells: [[], []],
            omitted: { rows: 4, columns: 0, more: false },
          }),
        ),
      ]),
    ).toBe("Regions\n- North: 30\n- South: 5\n- … and 4 more\n- Total: 35");
    const wide = pivot({
      columns: Array.from({ length: 10 }, (_, at) => `C${String(at)}`),
      cells: [Array.from({ length: 10 }, () => "1"), []],
    });
    expect(said([figure("Regions", wide)])).toMatch(/C7 1, … · Total/);
    expect(
      said([
        figure(
          "Regions",
          pivot({ omitted: { rows: 0, columns: 3, more: false } }),
        ),
      ]),
    ).toContain("Shop 20, … · Total 30");
  });

  it("says why a widget says nothing", () => {
    expect(
      said([
        { is: "withheld", title: "Pay" },
        { is: "unread", title: "Stock" },
        { is: "elsewhere", title: "Open orders" },
        figure("Empty", chart({ categories: [], series: [] })),
      ]),
    ).toBe(
      "Pay: not shown, this automation may not read it\n\nStock: could not be read\n\nOpen orders: to be seen on the dashboard\n\nEmpty: —",
    );
  });

  it("keeps a text's own lines, with its title or without", () => {
    expect(
      said([
        {
          is: "text",
          title: "To know",
          text: " Closed on Monday.\n- Call. \n",
        },
        { is: "text", title: "Alone", text: "" },
      ]),
    ).toBe("To know\n\nClosed on Monday.\n- Call.\n\nAlone");
  });

  it("ends somewhere, and says that there is more", () => {
    const pages: WidgetToSay[] = Array.from({ length: 50 }, () => ({
      is: "text",
      title: "Notes",
      text: "🧾".repeat(2000),
    }));
    const metric = figure("Orders", {
      kind: "metric",
      value: "14",
      fn: "count_all",
    });
    const text = said([...pages, metric]);
    expect(text.length).toBeLessThanOrEqual(DASHBOARD_TEXT_CHARS);
    expect(text).not.toMatch(/\p{Cs}/u);
    // A figure that has room is told, past a text that had none.
    expect(text).toMatch(/\n\nOrders: 14\n\n… The rest is on the dashboard\.$/);
    // The whole message is held to it, the dashboard's own line with it.
    const filled = dashboardText(
      {
        name: "Sales",
        address: HERE,
        search: "",
        chosen: [],
        widgets: Array.from({ length: 2000 }, () => metric),
      },
      "en",
    );
    expect(filled.length).toBeLessThanOrEqual(DASHBOARD_TEXT_CHARS);
    expect(filled.length).toBeGreaterThan(DASHBOARD_TEXT_CHARS - 20);
    // No text takes the place of all the others.
    expect(said([...pages.slice(0, 2), metric])).toMatch(/…\n\nOrders: 14$/);
  });
});
