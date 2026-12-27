/**
 * A dashboard chart drawn with Apache ECharts (ADR 0035), loaded with the
 * dashboards only. Colours come from the theme's validated series tokens,
 * read again when the theme changes; marks follow fixed specs (bars at
 * most 24 px with a rounded data end, 2 px lines, a 2 px surface gap
 * between stacked segments); every value is also in a table view.
 */
import { aggregateAddsUp, type ChartType } from "@tableurdb/core";
import { TableScroll } from "@tableurdb/ui";
import { BarChart, LineChart } from "echarts/charts";
import {
  AriaComponent,
  GridComponent,
  TooltipComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsCoreOption } from "echarts/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { watched } from "../../lib/narrow-screen";
import { sortRows } from "../../lib/sort-rows";
import { SortHeader, useColumnSort } from "../sort-header";
import { axisFormat, durationAxis } from "./axis-format";
import type { DateSpan } from "./span-label";
import { ChartLegend } from "./chart-legend";
import { FunnelView } from "./funnel-view";
import { SERIES_COLOURS } from "./series-colours";
import { type RowStateName, useKeyLabel } from "./key-label";
import { binLabels } from "./histogram-bins";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  aggregateKeepsFormat,
  durationFormatOf,
  formatDuration,
  formatNumber,
  intlLocale,
  numberFormatOf,
} from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import type { CatalogColumn, Collaborator } from "../../lib/types";

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  TooltipComponent,
  AriaComponent,
  SVGRenderer,
]);

type ChartData = {
  chartType: ChartType;
  fn: string;
  /** The grouped fields' types: their keys read in the reader's language. */
  keyTypes: { category: string | null; series: string | null };
  /** The groups' keys, `null` for the rows that hold nothing. */
  categories: Array<string | null>;
  series: Array<{
    name: string | null;
    /** Those past the first ones, added up in one. */
    others?: true;
    values: Array<number | null>;
  }>;
  omitted: {
    categories: number;
    series: number;
    /** Those categories are the dates before the ones drawn. */
    earlier?: true;
  };
  /** The figure of every category, drawn or not, when it adds up. */
  total: number | null;
  /** A histogram's least and greatest value: its bins lie between them. */
  bounds?: { lo: number; hi: number } | null;
  /** Series side by side, where they would stand one on another. */
  sideBySide?: boolean;
  /** What a category of dates covers past a day: named by its first day. */
  period?: DateSpan | null;
  /** The circuit's states, when it groups by them: their names. */
  states?: readonly RowStateName[] | null;
};

/** The same, its groups named in the reader's language. */
export type NamedChart = Omit<ChartData, "categories" | "series"> & {
  categories: string[];
  series: Array<{ name: string; values: Array<number | null> }>;
};

const PERCENT = new Set([
  "percent_empty",
  "percent_filled",
  "percent_unique",
  "percent_checked",
  "percent_unchecked",
]);

/** A contrast theme of the system, which draws the page in its colours. */
const contrastTheme = watched("(forced-colors: active)");

/**
 * The theme, as the root element says it, or the system's contrast theme
 * over it: charts read their colours again.
 */
function useThemeName(): string {
  return useSyncExternalStore(
    (notify) => {
      const observer = new MutationObserver(notify);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
      const leave = contrastTheme.subscribe(notify);
      return () => {
        observer.disconnect();
        leave();
      };
    },
    () =>
      contrastTheme.matches()
        ? "contrast"
        : (document.documentElement.dataset.theme ?? "light"),
  );
}

function tokens() {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(name).trim();
  // A contrast theme leaves a drawing the colours it was given: its ink is
  // the page's, as the browser draws it, or names stood dark on black.
  const page = getComputedStyle(document.body);
  const inked = contrastTheme.matches() ? page.color : null;
  return {
    surface: inked ? page.backgroundColor : read("--tdb-card"),
    text: inked ?? read("--tdb-foreground"),
    muted: inked ?? read("--tdb-muted-foreground"),
    // Drawn behind the values: in full ink its lines struck them through.
    grid:
      inked?.replace(/^rgb\((.*)\)$/, "rgba($1, 0.35)") ?? read("--tdb-border"),
    series: SERIES_COLOURS.map((colour) => read(colour.slice(4, -1))),
    // By its name: the library measures each text on a canvas, which does
    // not know "inherit" and would measure another font than the one drawn.
    font: page.fontFamily,
  };
}

/** Names come from people's data: never HTML in a tooltip. */
function escape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Each category's share of the total, largest first: the "pie" chart. The
 * categories past the ones a chart draws are one share, the last, called
 * `others`: without them the ones drawn would add up to a hundred.
 */
export function shares(data: NamedChart, others: string): NamedChart {
  const totals = data.categories.map((_, index) =>
    data.series.reduce((sum, item) => sum + (item.values[index] ?? 0), 0),
  );
  const drawn = totals.reduce((sum, value) => sum + value, 0);
  const left = data.total !== null && data.omitted.categories > 0;
  const all = left ? (data.total ?? 0) : drawn;
  const order = data.categories
    .map((name, index) => ({ name, value: totals[index] ?? 0 }))
    .sort((one, next) => next.value - one.value);
  if (left) order.push({ name: others, value: all - drawn });
  return {
    ...data,
    categories: order.map((item) => item.name),
    series: [
      {
        name: "%",
        values: order.map((item) =>
          all === 0 ? null : Math.round((item.value / all) * 1000) / 10,
        ),
      },
    ],
  };
}

type ChartProps = {
  data: ChartData;
  title: string;
  /** The format of the field the chart measures, if it sets one. */
  measured: CatalogColumn | undefined;
  /** The base's people, who name the groups of a field that holds some. */
  people: ReadonlyMap<string, Collaborator>;
};

/**
 * A chart, or the word that it has nothing to count. The drawing is made
 * when its place is put on the page: it goes with the last row, and comes
 * back whole with the next one.
 */
export function ChartView(props: ChartProps) {
  const { t } = useLingui();
  if (props.data.categories.length === 0) {
    return (
      <p className="flex h-full items-center text-sm text-muted-foreground">
        {t`No row to count.`}
      </p>
    );
  }
  return props.data.chartType === "funnel" ? (
    <DrawnFunnel {...props} />
  ) : (
    <DrawnChart {...props} />
  );
}

/** A funnel, its steps named as their reader reads them. */
function DrawnFunnel({ data, title, measured, people }: ChartProps) {
  const keyLabel = useKeyLabel(people, data.states);
  return (
    <FunnelView
      names={data.categories.map((key) =>
        keyLabel(key, data.keyTypes.category),
      )}
      figures={data.series[0]?.values ?? []}
      omitted={data.omitted.categories}
      fn={data.fn}
      title={title}
      measured={measured}
    />
  );
}

function DrawnChart(props: ChartProps) {
  const { t, i18n } = useLingui();
  const { locale } = useLocale();
  const ref = useRef<HTMLDivElement>(null);
  const theme = useThemeName();
  // The same values as a table, in the chart's place: never squeezed.
  const [asTable, setAsTable] = useState(false);
  // The series taken off the chart, by their keys: read again with one
  // more before them, the same ones stay off.
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  // The chart's own width: how much of a name its axis has room for.
  const [width, setWidth] = useState(0);
  const pie = props.data.chartType === "pie";
  const keyLabel = useKeyLabel(props.people, props.data.states);
  const data = useMemo(() => {
    const named: NamedChart = {
      ...props.data,
      // A histogram's bins are named here, by their bounds, in the
      // reader's language: the server gives their places and the bounds.
      categories:
        props.data.chartType === "histogram" && props.data.bounds
          ? binLabels(
              props.data.bounds,
              props.data.categories.length,
              intlLocale(i18n.locale),
            )
          : props.data.categories.map((key) =>
              keyLabel(key, props.data.keyTypes.category, props.data.period),
            ),
      series: props.data.series.map((item) => ({
        values: item.values,
        name: item.others
          ? t`Others`
          : keyLabel(item.name, props.data.keyTypes.series),
      })),
    };
    if (!pie) return named;
    const others = String(props.data.omitted.categories);
    return shares(named, t`Others (${others})`);
  }, [pie, props.data, keyLabel, i18n.locale, t]);
  const percent = pie || PERCENT.has(props.data.fn);
  // A sum or a mean of a field is written as the field is, euros as
  // euros; a count or a share of rows is a number of its own.
  const measured =
    !pie && aggregateKeepsFormat(props.data.fn) ? props.measured : undefined;
  const fieldFormat = numberFormatOf(measured);
  const duration = durationFormatOf(measured);
  const format = useMemo(
    () => (value: number | null) => {
      if (value === null) return "—";
      if (duration) return formatDuration(value, locale, duration);
      return `${formatNumber(value, locale, { ...fieldFormat, maxDecimals: 2 })}${percent ? " %" : ""}`;
    },
    [locale, percent, fieldFormat, duration],
  );
  const compact = useMemo(
    () =>
      duration
        ? (value: number) => formatDuration(value, locale, duration)
        : axisFormat(intlLocale(locale), fieldFormat, percent),
    [locale, percent, fieldFormat, duration],
  );

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const chart = echarts.init(node, null, { renderer: "svg" });
    const resize = new ResizeObserver(() => {
      chart.resize();
      // None while the table stands in its place: it comes back as it was.
      if (node.clientWidth > 0) setWidth(node.clientWidth);
    });
    resize.observe(node);
    return () => {
      resize.disconnect();
      chart.dispose();
    };
  }, []);

  const keys = useMemo(
    () =>
      props.data.series.map((item) =>
        item.others ? "others" : JSON.stringify(item.name),
      ),
    [props.data.series],
  );
  const hidden = useMemo(
    () => new Set(keys.flatMap((key, place) => (off.has(key) ? [place] : []))),
    [off, keys],
  );

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const chart = echarts.getInstanceByDom(node);
    // Drawn once its width is known, not a first time without it.
    if (!chart || width === 0) return;
    chart.setOption(
      chartOption(data, {
        colors: tokens(),
        format,
        compact,
        durations: duration !== undefined,
        // Series that add up stand one on another, unless they are set
        // side by side: money in and money out are compared, not summed.
        stacked: aggregateAddsUp(data.fn) && !pie && !data.sideBySide,
        title: props.title,
        width,
        hidden,
        // A change of theme sets the option again: colours are read anew.
        dark: theme === "dark",
      }),
      true,
    );
  }, [data, format, compact, duration, pie, props.title, theme, width, hidden]);

  const tableSort = useColumnSort<string>();
  const tableRows = sortRows(
    data.categories.map((category, index) => ({
      id: `${String(index)}:${category}`,
      index,
      category,
    })),
    tableSort.sort,
    (row, key) => {
      if (key === "category") return row.category;
      return data.series[Number(key)]?.values[row.index] ?? null;
    },
    (row) => row.id,
  );
  const single = data.series.length === 1;
  // Among shares of the total, what is not drawn is a share of its own.
  const shared = pie && props.data.total !== null;
  return (
    <div className="flex h-full min-h-0 flex-col gap-1">
      {single || asTable ? null : (
        <ChartLegend
          names={data.series.map((item) => item.name)}
          hidden={hidden}
          line={data.chartType === "line" || data.chartType === "area"}
          onToggle={(place) => {
            const key = keys[place] ?? "";
            const next = new Set(off);
            if (!next.delete(key)) next.add(key);
            setOff(next);
          }}
        />
      )}
      <div ref={ref} className={asTable ? "hidden" : "min-h-0 flex-1"} />
      {asTable ? (
        <TableScroll
          label={props.title}
          both
          className="min-h-0 flex-1 text-xs"
        >
          <table className="w-full text-left tabular-nums">
            <thead className="sticky top-0 bg-card">
              <tr>
                {tableSort.header(
                  "category",
                  props.data.chartType === "histogram"
                    ? t`Values`
                    : t`Category`,
                  "py-1 pr-2 font-medium",
                )}
                {/* By their place: two people may share a name. */}
                {data.series.map((item, index) => (
                  <SortHeader
                    key={index}
                    label={single ? props.title : item.name}
                    active={tableSort.sort?.key === String(index)}
                    descending={
                      tableSort.sort?.key === String(index) &&
                      tableSort.sort.dir === "desc"
                    }
                    align="right"
                    className="py-1 pr-2 text-right font-medium"
                    onSort={() => tableSort.toggle(String(index))}
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row) => (
                <tr key={row.id} className="border-t border-border">
                  <th scope="row" className="py-1 pr-2 font-normal">
                    {row.category}
                  </th>
                  {data.series.map((item, index) => (
                    <td key={index} className="py-1 pr-2 text-right">
                      {format(item.values[row.index] ?? null)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      ) : null}
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <button
          type="button"
          className="underline-offset-2 hover:text-foreground hover:underline"
          aria-pressed={asTable}
          onClick={() => setAsTable(!asTable)}
        >
          {asTable ? t`Show the chart` : t`Show the table of values`}
        </button>
        {props.data.omitted.categories > 0 && !shared ? (
          <span>
            {props.data.omitted.earlier
              ? plural(props.data.omitted.categories, {
                  one: "# earlier date is not shown.",
                  other: "# earlier dates are not shown.",
                })
              : plural(props.data.omitted.categories, {
                  one: "# more category is not shown.",
                  other: "# more categories are not shown.",
                })}
          </span>
        ) : null}
        {props.data.omitted.series > 0 ? (
          <span>
            {plural(props.data.omitted.series, {
              one: "# more series is not shown.",
              other: "# more series are not shown.",
            })}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** A name on an axis is never cut below this, in pixels. */
const SHORTEST_NAME = 48;

/**
 * How an axis writes its categories in a chart this wide. Each name under
 * its own bar, cut to the room between two, while there is enough of it
 * to read something; else only some of them, none of them long. Beside
 * horizontal bars, names take two fifths of the width at most: the bars
 * are what the chart is for.
 */
export function namesOnAxis(
  width: number,
  categories: number,
  horizontal: boolean,
): { width: number; overflow: "truncate"; interval?: 0 } {
  if (horizontal) {
    return {
      width: Math.max(SHORTEST_NAME, Math.round(width * 0.4)),
      overflow: "truncate",
    };
  }
  // What the value axis and the margins leave.
  const room = Math.floor((width - 64) / Math.max(1, categories)) - 8;
  return room >= SHORTEST_NAME
    ? { width: room, overflow: "truncate", interval: 0 }
    : { width: 2 * SHORTEST_NAME, overflow: "truncate" };
}

/**
 * How far below and above zero a chart reaches: its values one by one, or
 * stacked. A stack grows away from zero on each side apart, as the charting
 * library draws it: a value below zero takes nothing from those above.
 */
function drawnReach(
  series: ReadonlyArray<{ values: ReadonlyArray<number | null> }>,
  stacked: boolean,
): { least: number; greatest: number } {
  let least = 0;
  let greatest = 0;
  for (const place of series[0]?.values.keys() ?? []) {
    let below = 0;
    let above = 0;
    for (const { values } of series) {
      const value = values[place] ?? 0;
      if (value < 0) below = stacked ? below + value : Math.min(below, value);
      else above = stacked ? above + value : Math.max(above, value);
    }
    least = Math.min(least, below);
    greatest = Math.max(greatest, above);
  }
  return { least, greatest };
}

/** The room a figure takes at a mark's end, in pixels, in its 11 px type. */
function textWidth(text: string): number {
  return Math.ceil(text.length * 6.6);
}

/** The last value a line holds, or none when every point is empty. */
function lastHeld(values: ReadonlyArray<number | null>): number | null {
  for (let place = values.length - 1; place >= 0; place -= 1) {
    const value = values[place];
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

/**
 * The rounded end of a bar: the data end, which is the far end from zero.
 * `[top-left, top-right, bottom-right, bottom-left]`.
 */
function barRadius(
  horizontal: boolean,
  value: number,
): [number, number, number, number] {
  if (horizontal) return value < 0 ? [4, 0, 0, 4] : [0, 4, 4, 0];
  return value < 0 ? [0, 0, 4, 4] : [4, 4, 0, 0];
}

/** What the charting library is asked to draw for these values. */
export function chartOption(
  data: NamedChart,
  context: {
    colors: ReturnType<typeof tokens>;
    format: (value: number | null) => string;
    compact: (value: number) => string;
    /** Whether the values are durations, whose axis goes by hours. */
    durations: boolean;
    stacked: boolean;
    title: string;
    dark: boolean;
    /** The chart's width, in pixels: what its names have room for. */
    width: number;
    /** The places of the series its reader took off it. */
    hidden: ReadonlySet<number>;
  },
): EChartsCoreOption {
  const { colors, format, compact, stacked, hidden } = context;
  const horizontal =
    data.chartType === "bar_horizontal" || data.chartType === "pie";
  const line = data.chartType === "line" || data.chartType === "area";
  const histogram = data.chartType === "histogram";
  const many = data.series.length > 1;
  const text = { color: colors.muted, fontSize: 11 };
  // A value beside its mark is written as its field is, and short only
  // where it would be long.
  const label = (value: number | null) => {
    if (value === null) return "";
    return Math.abs(value) < 10_000 ? format(value) : compact(value);
  };
  const categoryAxis = {
    type: "category" as const,
    data: data.categories,
    axisLine: {
      // A curve whose values cross zero, or stay below it, draws its axis
      // on that line: the sign is then read without the figures.
      ...(line ? { onZero: true } : {}),
      lineStyle: { color: line ? colors.muted : colors.grid },
    },
    axisTick: { show: false },
    axisLabel: {
      ...text,
      hideOverlap: true,
      // A bin's name is two numbers: past a few bins they lean to fit.
      ...(histogram
        ? data.categories.length > 8
          ? { rotate: 35 }
          : {}
        : namesOnAxis(context.width, data.categories.length, horizontal)),
      // The last share may be the others', often the longest: it keeps its
      // name where some of them are left out.
      ...(data.chartType === "pie" ? { showMaxLabel: true } : {}),
    },
    ...(horizontal ? { inverse: true } : {}),
  };
  const figures = Math.min(
    5,
    Math.max(2, Math.floor((context.width * 0.6 - 64) / 50)),
  );
  const drawn = data.series.flatMap((item, place) =>
    hidden.has(place) ? [] : [{ ...item, place }],
  );
  const reach = drawnReach(drawn, stacked);
  const signed = reach.least < 0;
  const valueAxis = {
    type: "value" as const,
    // Beside names that take two fifths of the width, a figure for each 50
    // pixels left to the bars. Shares go to 100 by even steps.
    ...(horizontal ? { splitNumber: figures } : {}),
    ...(data.chartType === "pie"
      ? { max: 100, interval: figures >= 4 ? 25 : 50 }
      : {}),
    ...(context.durations
      ? durationAxis(reach.greatest, horizontal ? figures : 5, reach.least)
      : {}),
    splitLine: { lineStyle: { color: colors.grid, width: 1, type: "solid" } },
    axisLabel: { ...text, formatter: compact },
  };
  const last = drawn.length - 1;
  // Few curves write their last value at their end: one, across its last
  // point; several, past it.
  const ends = !line || data.series.length > 4 ? [] : drawn;
  const written = Math.max(
    0,
    ...ends.map((item) => textWidth(label(lastHeld(item.values)))),
  );
  const beyond = many ? written + 8 : Math.ceil(written / 2);
  return {
    color: colors.series,
    darkMode: context.dark,
    backgroundColor: "transparent",
    textStyle: { fontFamily: colors.font, color: colors.text },
    aria: { enabled: true, label: { description: context.title } },
    animationDuration: 300,
    grid: {
      // Room for the value at a horizontal bar's end, on either side of zero.
      left: horizontal && !many && signed ? 56 : 8,
      right: horizontal && !many ? 56 : Math.max(16, beyond),
      // A single curve writes its last value above or below the point.
      top: line && data.series.length === 1 ? 20 : 12,
      bottom: (!horizontal && !many && signed) || (line && signed) ? 20 : 8,
      containLabel: true,
    },
    tooltip: {
      trigger: line ? "axis" : "item",
      ...(line
        ? { axisPointer: { type: "line", lineStyle: { color: colors.muted } } }
        : {}),
      backgroundColor: colors.surface,
      borderColor: colors.grid,
      textStyle: { color: colors.text, fontSize: 12 },
      // The value leads, the series follows; names are escaped.
      formatter: (raw: unknown) => {
        const items = (Array.isArray(raw) ? raw : [raw]) as Array<{
          name: string;
          seriesName: string;
          value: number | null;
          color: string;
        }>;
        const head = escape(items[0]?.name ?? "");
        const rows = items.map(
          (item) =>
            `<div style="display:flex;align-items:center;gap:6px"><span style="display:inline-block;width:12px;height:2px;background:${item.color}"></span><strong>${escape(format(item.value))}</strong>${many ? `<span style="opacity:.75">${escape(item.seriesName)}</span>` : ""}</div>`,
        );
        return `<div style="opacity:.75;margin-bottom:2px">${head}</div>${rows.join("")}`;
      },
    },
    xAxis: horizontal ? valueAxis : categoryAxis,
    yAxis: horizontal ? categoryAxis : valueAxis,
    series: drawn.map((item, index) => {
      // Its own colour, whichever others are drawn.
      const color = colors.series[item.place % colors.series.length];
      if (line) {
        const labelled = data.series.length <= 4;
        const lastValue = lastHeld(item.values);
        const single = data.series.length === 1;
        return {
          type: "line",
          id: String(item.place),
          name: item.name,
          data: item.values,
          connectNulls: false,
          // The end label follows a line as it appears, from its first
          // point: with no value there, it has no place. Such a line is
          // drawn at once, its label on its last value.
          ...(labelled && (item.values[0] ?? null) === null
            ? { animation: false }
            : {}),
          ...(stacked && many ? { stack: "total" } : {}),
          lineStyle: { width: 2, cap: "round", join: "round", color },
          symbol: "circle",
          symbolSize: 8,
          showSymbol: data.categories.length <= 24,
          itemStyle: { color, borderColor: colors.surface, borderWidth: 2 },
          ...(data.chartType === "area"
            ? { areaStyle: { color, opacity: 0.1, origin: "auto" } }
            : {}),
          // A value at the end of each line, while lines stay few. One
          // line writes it above a point on or above zero, below a point
          // under it.
          endLabel: {
            show: labelled,
            color: colors.text,
            fontSize: 11,
            formatter: (params: { value: number | null }) =>
              label(params.value),
            ...(single && lastValue !== null
              ? {
                  align: "center" as const,
                  verticalAlign:
                    lastValue >= 0 ? ("bottom" as const) : ("top" as const),
                }
              : {}),
          },
        };
      }
      const rounded = !stacked || !many || index === last;
      return {
        type: "bar",
        id: String(item.place),
        name: item.name,
        data: item.values.map((value) =>
          value === null
            ? null
            : {
                value,
                itemStyle: {
                  borderRadius: rounded ? barRadius(horizontal, value) : 0,
                },
              },
        ),
        // A histogram's bins touch, since each ends where the next
        // starts; any other bar is 24 px at most.
        ...(histogram ? { barCategoryGap: "4%" } : { barMaxWidth: 24 }),
        ...(stacked && many ? { stack: "total" } : {}),
        // The 2 px surface gap between touching marks; the data end rounds.
        itemStyle: {
          color,
          borderColor: colors.surface,
          borderWidth: 1,
        },
        emphasis: { focus: "series" },
        // A value at each bar's outer end, for one series of few bars.
        label: {
          show: !many && data.categories.length <= 12,
          position: "outside",
          color: colors.text,
          fontSize: 11,
          formatter: (params: { value: number | null }) => label(params.value),
        },
      };
    }),
  };
}
