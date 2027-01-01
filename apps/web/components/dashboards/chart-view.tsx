/**
 * A dashboard chart drawn with Apache ECharts (ADR 0035), loaded with the
 * dashboards only. Colours come from the theme's validated series tokens,
 * read again when the theme changes; marks follow fixed specs (bars at
 * most 24 px with a rounded data end, 2 px lines, a 2 px surface gap
 * between stacked segments); every value is also in a table view. Two
 * figures of different units are drawn one above the other, each on its own
 * scale: on one drawing, two scales show a likeness that is only theirs.
 */
import {
  aggregateAddsUp,
  type ChartType,
  type FigurePlace,
} from "@tableurdb/core";
import { TableScroll } from "@tableurdb/ui";
import { BarChart, LineChart } from "echarts/charts";
import {
  AriaComponent,
  GridComponent,
  MarkLineComponent,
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
import { durationAxis } from "./axis-format";
import { type FigureWords, figureWords, sameScale } from "./chart-figures";
import type { DateSpan } from "@tableurdb/core";
import { ChartLegend } from "./chart-legend";
import { listenToPresses } from "./chart-press";
import type { FigureOpens } from "./figure-address";
import { type Goal, goalWritten } from "@tableurdb/core";
import { hasRows } from "./figure-opens";
import { type FigurePicks, lineKeys } from "./figure-picks";
import { FunnelView } from "./funnel-view";
import { GroupName } from "./group-name";
import { MarkMenu, type NamedPick } from "./mark-menu";
import { RowsLink, useOpenRows } from "./rows-link";
import { SERIES_COLOURS } from "./series-colours";
import { type RowStateName, useKeyLabel } from "./key-label";
import { binLabels } from "@tableurdb/core";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AGGREGATE_LABELS } from "../../lib/aggregate-labels";
import { raw } from "../../lib/known-text";
import { useLocale } from "../../lib/i18n";
import type { CatalogColumn } from "../../lib/types";
import type { People } from "../../lib/people";

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  TooltipComponent,
  MarkLineComponent,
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
    /** By place, what those values are too long to say whole. */
    exact?: Record<number, string>;
    /** The places no row stands at, whatever is drawn there. */
    bare?: number[];
  }>;
  omitted: {
    categories: number;
    series: number;
    /** Those categories are the dates before the ones drawn. */
    earlier?: true;
    /** Dates without a row are missing among the ones drawn. */
    between?: true;
  };
  /** The figure of every category, drawn or not, when it adds up. */
  total: number | null;
  /** A second figure of the same categories. */
  second?: {
    fn: string;
    values: Array<number | null>;
    exact?: Record<number, string>;
  };
  /** A histogram's least and greatest value: its bins lie between them. */
  bounds?: { lo: number; hi: number } | null;
  /** Series side by side, where they would stand one on another. */
  sideBySide?: boolean;
  /** What a category of dates covers past a day: named by its first day. */
  period?: DateSpan | null;
  /** The circuit's states, when it groups by them: their names. */
  states?: readonly RowStateName[] | null;
};

/**
 * The same, its groups named in the reader's language. A second figure is
 * its second series, each named by what it measures.
 */
export type NamedChart = Omit<ChartData, "categories" | "series" | "second"> & {
  categories: string[];
  /** The keys behind those names; none for what is left put together. */
  keys?: ReadonlyArray<string | null | undefined>;
  series: Array<{
    name: string;
    values: Array<number | null>;
    exact?: Record<number, string> | undefined;
  }>;
};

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

/** Why a chart asked for shares draws its figures as they are. */
type NoShares = "measure" | "negative";

/**
 * What keeps figures from being parts of one whole, or null for those that
 * are. Three means of 80, 90 and 100 are not thirds of anything, and a refund
 * takes from a total rather than being a part of it.
 */
export function noShares(
  data: Pick<ChartData, "fn" | "total"> & {
    series: ReadonlyArray<{ values: ReadonlyArray<number | null> }>;
  },
): NoShares | null {
  if (!aggregateAddsUp(data.fn)) return "measure";
  const values = data.series.flatMap((item) => item.values);
  if (values.some((value) => (value ?? 0) < 0)) return "negative";
  // Those not drawn are told by what is left of the total.
  const drawn = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return data.total !== null && below(data.total, drawn) ? "negative" : null;
}

/** Whether a total is less than its parts, past what adding them up rounds. */
function below(total: number, parts: number): boolean {
  return parts - total > Math.abs(parts) * 1e-9;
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
    .map((name, index) => ({
      name,
      key: data.keys?.[index],
      value: totals[index] ?? 0,
    }))
    .sort((one, next) => next.value - one.value);
  if (left) order.push({ name: others, key: undefined, value: all - drawn });
  return {
    ...data,
    categories: order.map((item) => item.name),
    keys: order.map((item) => item.key),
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
  /** The same of the field its second figure measures. */
  second: CatalogColumn | undefined;
  /** The fields its categories and its series are of: they write them. */
  grouped: CatalogColumn | undefined;
  parted: CatalogColumn | undefined;
  /** The base's people, who name the groups of a field that holds some. */
  people: People;
  /** What its figures are to reach: a line across them (ADR 0299). */
  goal: Goal | null;
  /** Where the rows behind its marks are. */
  opens?: FigureOpens | undefined;
  /** What its groups choose in the dashboard's filters. */
  picks?: FigurePicks | undefined;
  /** Another choice was made since: its figures are being read again. */
  awaited: boolean;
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
function DrawnFunnel(props: ChartProps) {
  const { data, title, measured, grouped, people, opens } = props;
  const keyLabel = useKeyLabel(people, data.states);
  return (
    <FunnelView
      names={data.categories.map((key) =>
        keyLabel(key, data.keyTypes.category, null, grouped),
      )}
      figures={data.series[0]?.values ?? []}
      omitted={data.omitted.categories}
      fn={data.fn}
      title={title}
      measured={measured}
      opens={(place) => opens?.({ key: data.categories[place] ?? null })}
    />
  );
}

function DrawnChart(props: ChartProps) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const frame = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const theme = useThemeName();
  // The same values as a table, in the chart's place: never squeezed. Null
  // until its reader chooses.
  const [chosen, setChosen] = useState<boolean | null>(null);
  // The series taken off the chart, by their keys: read again with one
  // more before them, the same ones stay off.
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  // The chart's own width: how much of a name its axis has room for. Its
  // height is what its bands share.
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  // The room the widget has, whichever of the two is drawn in it.
  const [room, setRoom] = useState(Infinity);
  const whole =
    props.data.chartType === "pie" ? noShares(props.data) : undefined;
  // Undefined for another chart, and told why where they are no shares.
  const pie = whole === null;
  const keyLabel = useKeyLabel(props.people, props.data.states);
  const { measured, second, grouped, parted } = props;
  const data = useMemo(() => {
    const figure = (fn: string, column: CatalogColumn | undefined) =>
      fn === "count_all"
        ? t`Row count`
        : [t(AGGREGATE_LABELS[fn] ?? raw(fn)), column?.label]
            .filter(Boolean)
            .join(" · ");
    const named: NamedChart = {
      ...props.data,
      ...(whole ? { chartType: "bar_horizontal" as const } : {}),
      keys: props.data.categories,
      // A histogram's bins are named here, by their bounds, in the
      // reader's language: the server gives their places and the bounds.
      categories:
        props.data.chartType === "histogram" && props.data.bounds
          ? binLabels(
              props.data.bounds,
              props.data.categories.length,
              measured,
              locale,
            )
          : props.data.categories.map((key) =>
              keyLabel(
                key,
                props.data.keyTypes.category,
                props.data.period,
                grouped,
              ),
            ),
      series: props.data.second
        ? [
            {
              name: figure(props.data.fn, measured),
              values: props.data.series[0]?.values ?? [],
              exact: props.data.series[0]?.exact,
            },
            {
              name: figure(props.data.second.fn, second),
              values: props.data.second.values,
              exact: props.data.second.exact,
            },
          ]
        : props.data.series.map((item) => ({
            values: item.values,
            exact: item.exact,
            name: item.others
              ? t`Others`
              : keyLabel(item.name, props.data.keyTypes.series, null, parted),
          })),
    };
    if (!pie) return named;
    const others = String(props.data.omitted.categories);
    return shares(named, t`Others (${others})`);
  }, [
    pie,
    whole,
    props.data,
    measured,
    second,
    grouped,
    parted,
    keyLabel,
    locale,
    t,
  ]);
  const { fn } = props.data;
  const secondFn = props.data.second?.fn;
  const figures = useMemo(
    () => [
      figureWords(fn, measured, locale, pie),
      ...(secondFn ? [figureWords(secondFn, second, locale)] : []),
    ],
    [fn, secondFn, measured, second, locale, pie],
  );
  const [figure, beside] = figures;
  // Series of one figure are all written as it is.
  const format = (place: number) => (beside && place === 1 ? beside : figure);
  /** Two figures no scale is common to: a band of the chart for each. */
  const apart =
    figure !== undefined && beside !== undefined && !sameScale(figure, beside);
  const goal = useMemo(() => {
    if (!props.goal) return null;
    const { value, name } = props.goal;
    const called = name ?? t`Goal`;
    const figure = goalWritten(value, fn, measured, locale);
    return { value: Number(value), said: t`${called}: ${figure}` };
  }, [props.goal, fn, measured, locale, t]);
  // Two bands squeezed in a low widget say nothing: its values are read.
  const asTable = chosen ?? (apart && room < BANDS_LEAST);

  useEffect(() => {
    const node = ref.current;
    const around = frame.current;
    if (!node || !around) return;
    const chart = echarts.init(node, null, { renderer: "svg" });
    const resize = new ResizeObserver(() => {
      setRoom(around.clientHeight);
      chart.resize();
      // None while the table stands in its place: it comes back as it was.
      if (node.clientWidth === 0) return;
      setWidth(node.clientWidth);
      setHeight(node.clientHeight);
    });
    resize.observe(node);
    resize.observe(around);
    return () => {
      resize.disconnect();
      chart.dispose();
    };
  }, []);

  const keys = useMemo(
    () =>
      props.data.second
        ? ["first", "second"]
        : props.data.series.map((item) =>
            item.others ? "others" : JSON.stringify(item.name),
          ),
    [props.data.series, props.data.second],
  );
  const hidden = useMemo(
    () =>
      new Set(
        // Bands have no legend to bring one back with.
        apart
          ? []
          : keys.flatMap((key, place) => (off.has(key) ? [place] : [])),
      ),
    [off, keys, apart],
  );

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const chart = echarts.getInstanceByDom(node);
    // Drawn once its width is known, not a first time without it.
    if (!chart || width === 0 || !figure) return;
    chart.setOption(
      chartOption(data, {
        colors: tokens(),
        figure,
        second: beside,
        apart,
        // Series that add up stand one on another, unless they are set
        // side by side: money in and money out are compared, not summed.
        stacked:
          aggregateAddsUp(data.fn) && !pie && !data.sideBySide && !beside,
        title: props.title,
        goal,
        width,
        height,
        hidden,
        // A change of theme sets the option again: colours are read anew.
        dark: theme === "dark",
      }),
      true,
    );
  }, [
    data,
    figure,
    beside,
    apart,
    pie,
    props.title,
    goal,
    theme,
    width,
    height,
    hidden,
  ]);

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
  const lines = lineKeys(data.keys ?? []);
  const placeOf = (at: number, series: number) => {
    const place = markPlace(props.data, data.keys, at, series, pie);
    return pie || rowsAt(props.data, at, series) ? place : undefined;
  };
  const targetOf = (at: number, series: number) => {
    const place = placeOf(at, series);
    return place && props.opens?.(place);
  };
  /** What a mark's category, and its series, choose in the filters. */
  const picksAt = (place: FigurePlace): NamedPick[] => {
    const { category, series } = props.data.keyTypes;
    const span = props.data.period;
    const group = props.picks?.(grouped?.name, place.key, span);
    const part = props.picks?.(parted?.name, place.series);
    return [
      ...(group
        ? [
            {
              name: keyLabel(place.key ?? null, category, span, grouped),
              pick: group,
            },
          ]
        : []),
      // A field that parts the bars it names is chosen in once.
      ...(part && parted?.name !== grouped?.name
        ? [
            {
              name: keyLabel(place.series ?? null, series, null, parted),
              pick: part,
            },
          ]
        : []),
    ];
  };
  const [pressed, setPressed] = useState<{
    place: FigurePlace;
    point: { x: number; y: number };
  } | null>(null);
  const offered = pressed ? picksAt(pressed.place) : [];
  const openRows = useOpenRows();
  const curve = data.chartType === "line" || data.chartType === "area";
  const leads = props.opens !== undefined || props.picks !== undefined;
  useEffect(() => {
    const node = ref.current;
    const chart = node && echarts.getInstanceByDom(node);
    // What is drawn after another choice still counts the rows of before.
    if (!chart || !leads || props.awaited) return;
    return listenToPresses(chart, curve, (at, series, { x, y }) => {
      const place = placeOf(at, series);
      if (!place) return;
      const target = props.opens?.(place);
      const [first, ...others] = picksAt(place);
      if (!first) {
        if (target) openRows(target);
        return;
      }
      if (!target && others.length === 0) {
        first.pick.toggle();
        return;
      }
      const { left, top } = node.getBoundingClientRect();
      setPressed({ place, point: { x: left + x, y: top + y } });
    });
  });
  // Among shares of the total, what is not drawn is a share of its own.
  const shared = pie && props.data.total !== null;
  return (
    <div ref={frame} className="flex h-full min-h-0 flex-col gap-1">
      {/* Bands say their own names. */}
      {single || asTable || apart ? null : (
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
      {/* A browser that translates the page would put its words in a drawing,
          which shows none: the labels stay as they are. */}
      <div
        ref={ref}
        translate="no"
        className={asTable ? "hidden" : "min-h-0 flex-1"}
      />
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
                <tr
                  key={lines[row.index] ?? row.id}
                  className="border-t border-border"
                >
                  <th scope="row" className="py-1 pr-2 font-normal">
                    <GroupName
                      name={row.category}
                      pick={props.picks?.(
                        grouped?.name,
                        data.keys?.[row.index],
                        props.data.period,
                      )}
                    />
                  </th>
                  {data.series.map((item, index) => (
                    <td key={index} className="py-1 pr-2 text-right">
                      <RowsLink
                        target={targetOf(row.index, index)}
                        className="-my-1 -mr-2 block py-1 pr-2"
                      >
                        {format(index)?.format(
                          item.exact?.[row.index] ??
                            item.values[row.index] ??
                            null,
                        )}
                      </RowsLink>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      ) : null}
      <MarkMenu
        point={pressed && offered.length > 0 ? pressed.point : null}
        name={offered.map(({ name }) => name).join(", ")}
        target={pressed ? props.opens?.(pressed.place) : undefined}
        picks={offered}
        onClose={() => setPressed(null)}
      />
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <button
          type="button"
          className="underline-offset-2 hover:text-foreground hover:underline"
          aria-pressed={asTable}
          onClick={() => setChosen(!asTable)}
        >
          {asTable ? t`Show the chart` : t`Show the table of values`}
        </button>
        {goal ? (
          // Beside the drawing and not on it: whole, however narrow it is.
          <span className="min-w-0 break-words">
            {asTable ? null : (
              <span
                aria-hidden
                className="mr-1 inline-block w-5 border-t-2 border-dashed border-foreground align-middle"
              />
            )}
            {goal.said}
          </span>
        ) : null}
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
        {props.data.omitted.between ? (
          <span>{t`The dates without a row are left out.`}</span>
        ) : null}
        {whole ? (
          <span>
            {whole === "measure"
              ? t`Drawn as they are: only a count or a sum has shares.`
              : t`Drawn as they are: with figures below zero, there are no shares.`}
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

/**
 * Whether rows stand where a figure is drawn: none do at a date put between
 * two others, though a sum is drawn there at zero. A series below zero asks it
 * of the whole category.
 */
export function rowsAt(
  data: Pick<ChartData, "fn" | "series" | "second">,
  at: number,
  series: number,
): boolean {
  const stands = (item: ChartData["series"][number] | undefined) =>
    item !== undefined && item.bare?.includes(at) !== true;
  if (data.second && series === 1) {
    return (
      stands(data.series[0]) && hasRows(data.second.fn, data.second.values[at])
    );
  }
  return (
    series < 0 ? data.series : data.series.slice(series, series + 1)
  ).some((item) => stands(item) && hasRows(data.fn, item.values[at]));
}

/**
 * What a mark of a chart stands for: its category and its series, its bin,
 * or the whole of a category where no series is pointed at (`series` below
 * zero) or where a share holds them all. None for what is put together.
 */
export function markPlace(
  data: Pick<ChartData, "chartType" | "bounds" | "keyTypes"> & {
    categories: readonly unknown[];
    series: ReadonlyArray<{ name: string | null; others?: true }>;
    second?: unknown;
  },
  keys: NamedChart["keys"],
  at: number,
  series: number,
  shared: boolean,
): FigurePlace | undefined {
  if (data.chartType === "histogram") {
    return data.bounds
      ? { bin: { at, of: data.categories.length, ...data.bounds } }
      : undefined;
  }
  const key = keys?.[at];
  if (key === undefined) return undefined;
  if (series < 0 || shared) return { key };
  if (data.second) return series === 1 ? { key, second: true } : { key };
  // A chart without a field that parts its bars has one series, of no name.
  if (data.keyTypes.series === null) return { key };
  const parted = data.series[series];
  return parted && !parted.others ? { key, series: parted.name } : undefined;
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

/** The places of the points no line goes through: none beside them has a value. */
export function pointsAlone(
  values: ReadonlyArray<number | null>,
): ReadonlySet<number> {
  const held = (place: number) => (values[place] ?? null) !== null;
  return new Set(
    [...values.keys()].filter(
      (place) => held(place) && !held(place - 1) && !held(place + 1),
    ),
  );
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

/** The least height of a widget whose chart is two bands, in pixels. */
const BANDS_LEAST = 160;
/**
 * The room a band's name takes above it, in pixels: clear of the figure the
 * band before ends on.
 */
const BAND_NAME = 30;
/** The room the categories' names take under the last band, in pixels. */
const BAND_FOOT = 24;

/**
 * Two figures of the same categories, one above the other, each with its
 * own scale and its name. Their edges are set here rather than left to the
 * library, which fits each drawing to its own figures: a category stands at
 * one place in both, and is named once, under the last.
 */
function bandsOf<Category extends { axisLabel: object }>(
  bands: ReadonlyArray<{
    name: string;
    axis: { axisLabel: object };
    reach: { least: number; greatest: number };
    compact: (value: number) => string;
  }>,
  drawing: {
    categoryAxis: Category;
    text: { color: string; fontSize: number };
    width: number;
    height: number;
    right: number;
  },
) {
  const { categoryAxis, text, right } = drawing;
  const height = Math.max(
    0,
    Math.floor((drawing.height - BAND_FOOT) / bands.length) - BAND_NAME,
  );
  // The widest figure of either axis: its ends, or a step of a short one.
  const left =
    12 +
    Math.max(
      ...bands.flatMap(({ reach, compact }) =>
        [reach.greatest, reach.least, reach.greatest / 5].map((value) =>
          textWidth(compact(Number(value.toPrecision(2)))),
        ),
      ),
    );
  const last = bands.length - 1;
  return {
    grid: bands.map((_, index) => ({
      left,
      right,
      top: BAND_NAME + index * (height + BAND_NAME),
      height,
      // Fitted to its figures by the library, each would have its own edges.
      outerBoundsMode: "none",
    })),
    xAxis: bands.map((_, index) => ({
      ...categoryAxis,
      gridIndex: index,
      ...(index === last
        ? {}
        : { axisLabel: { ...categoryAxis.axisLabel, show: false } }),
    })),
    yAxis: bands.map(({ name, axis }, index) => ({
      ...axis,
      gridIndex: index,
      splitNumber: height < 60 ? 2 : 3,
      axisLabel: { ...axis.axisLabel, hideOverlap: true },
      name,
      nameGap: 10,
      nameTextStyle: { ...text, align: "left", padding: [0, 0, 0, 8 - left] },
      nameTruncate: { maxWidth: drawing.width - 16 },
    })),
  };
}

/** How far a drawing goes for its values and a goal that lies past them. */
function reaching(
  { least, greatest }: { least: number; greatest: number },
  goal: number,
): { least: number; greatest: number } {
  return { least: Math.min(least, goal), greatest: Math.max(greatest, goal) };
}

/**
 * A goal, as a line across what is drawn: broken, which no value's line is,
 * so that a colour is not all that tells it. It is named under the drawing.
 */
function goalLine(value: number, horizontal: boolean, color: string) {
  return {
    silent: true,
    animation: false,
    symbol: "none",
    data: [horizontal ? { xAxis: value } : { yAxis: value }],
    lineStyle: { color, width: 1.5, type: "dashed" as const },
    label: { show: false },
  };
}

/** What the charting library is asked to draw for these values. */
export function chartOption(
  data: NamedChart,
  context: {
    colors: ReturnType<typeof tokens>;
    figure: FigureWords;
    /** How the second series is written, when it is another figure. */
    second?: FigureWords | undefined;
    /** Whether each series has a band of its own, with its own scale. */
    apart?: boolean;
    stacked: boolean;
    title: string;
    /** What the first figure is to reach, and how it is said. */
    goal?: { value: number; said: string } | null;
    dark: boolean;
    /** The chart's width, in pixels: what its names have room for. */
    width: number;
    /** Its height, which its bands share. */
    height: number;
    /** The places of the series its reader took off it. */
    hidden: ReadonlySet<number>;
  },
): EChartsCoreOption {
  const { colors, figure, second, stacked, hidden } = context;
  const apart = context.apart === true;
  const wordsOf = (place: number) => (second && place === 1 ? second : figure);
  const horizontal =
    data.chartType === "bar_horizontal" || data.chartType === "pie";
  const line = data.chartType === "line" || data.chartType === "area";
  const histogram = data.chartType === "histogram";
  // Several series in one drawing: a band holds one.
  const many = data.series.length > 1 && !apart;
  const text = { color: colors.muted, fontSize: 11 };
  // A value beside its mark is written as its field is, and short only
  // where it would be long.
  const label = (value: number | null, { format, compact }: FigureWords) => {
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
  // A goal is of the first figure, and goes with it when it is taken off.
  const goal =
    context.goal && drawn.length > 0 && (!second || drawn[0]?.place === 0)
      ? context.goal
      : null;
  const reach = drawnReach(drawn, stacked);
  const signed = reach.least < 0;
  const valueAxisOf = (
    drawnTo: typeof reach,
    { compact, durations }: FigureWords,
    most = horizontal ? figures : 5,
    aim = goal,
  ) => {
    const { least, greatest } = aim ? reaching(drawnTo, aim.value) : drawnTo;
    return {
      type: "value" as const,
      // As far as the goal, by the even steps of the values.
      ...(aim ? { dataMin: least, dataMax: greatest } : {}),
      // Beside names that take two fifths of the width, a figure for each 50
      // pixels left to the bars. Shares go to 100 by even steps.
      ...(horizontal ? { splitNumber: figures } : {}),
      ...(data.chartType === "pie"
        ? { max: 100, interval: figures >= 4 ? 25 : 50 }
        : {}),
      ...(durations ? durationAxis(greatest, most, least) : {}),
      splitLine: {
        lineStyle: { color: colors.grid, width: 1, type: "solid" as const },
      },
      axisLabel: { ...text, formatter: compact },
    };
  };
  const valueAxis = valueAxisOf(reach, figure);
  const last = drawn.length - 1;
  // Each bar writes its value at its end while no two of them touch. Beside
  // horizontal bars there is always room; in a band there is none to spare.
  const room = context.width / Math.max(1, data.categories.length) - 8;
  const valued =
    !many &&
    !apart &&
    data.categories.length <= 12 &&
    (horizontal ||
      drawn.every((item) =>
        item.values.every((value) => textWidth(label(value, figure)) <= room),
      ));
  // Few curves write their last value at their end: one, across its last
  // point; several, past it.
  const ends = !line || data.series.length > 4 ? [] : drawn;
  const written = Math.max(
    0,
    ...ends.map((item) =>
      textWidth(label(lastHeld(item.values), wordsOf(item.place))),
    ),
  );
  const beyond = many ? written + 8 : Math.ceil(written / 2);
  const bands = apart
    ? bandsOf(
        drawn.map((item, index) => {
          const aim = index === 0 ? goal : null;
          const to = drawnReach([item], false);
          return {
            name: item.name,
            axis: valueAxisOf(to, wordsOf(item.place), 3, aim),
            reach: aim ? reaching(to, aim.value) : to,
            compact: wordsOf(item.place).compact,
          };
        }),
        {
          categoryAxis,
          text,
          width: context.width,
          height: context.height,
          right: Math.max(16, beyond),
        },
      )
    : null;
  return {
    color: colors.series,
    darkMode: context.dark,
    backgroundColor: "transparent",
    textStyle: { fontFamily: colors.font, color: colors.text },
    aria: {
      enabled: true,
      label: {
        description: goal ? `${context.title}. ${goal.said}` : context.title,
      },
    },
    animationDuration: 300,
    // A category is pointed at in every band at once.
    ...(bands ? { axisPointer: { link: [{ xAxisIndex: "all" }] } } : {}),
    grid: bands?.grid ?? {
      // Room for the value at a horizontal bar's end, on either side of zero.
      left: horizontal && !many && signed ? 56 : 8,
      right: horizontal && !many ? 56 : Math.max(16, beyond),
      // A single curve writes its last value above or below the point.
      top: line && data.series.length === 1 ? 20 : 12,
      bottom: (!horizontal && !many && signed) || (line && signed) ? 20 : 8,
      outerBoundsMode: "same",
      outerBoundsContain: "axisLabel",
    },
    tooltip: {
      // Two figures of a category are read together.
      trigger: line || second ? "axis" : "item",
      ...(line || second
        ? { axisPointer: { type: "line", lineStyle: { color: colors.muted } } }
        : {}),
      backgroundColor: colors.surface,
      borderColor: colors.grid,
      textStyle: { color: colors.text, fontSize: 12 },
      // The value leads, the series follows; names are escaped.
      formatter: (raw: unknown) => {
        const items = (Array.isArray(raw) ? raw : [raw]) as Array<{
          name: string;
          seriesId: string;
          seriesName: string;
          value: number | null;
          color: string;
        }>;
        const head = escape(items[0]?.name ?? "");
        const rows = items.map(
          (item) =>
            `<div style="display:flex;align-items:center;gap:6px"><span style="display:inline-block;width:12px;height:2px;background:${item.color}"></span><strong>${escape(wordsOf(Number(item.seriesId)).format(item.value))}</strong>${data.series.length > 1 ? `<span style="opacity:.75">${escape(item.seriesName)}</span>` : ""}</div>`,
        );
        return `<div style="opacity:.75;margin-bottom:2px">${head}</div>${rows.join("")}`;
      },
    },
    xAxis: bands?.xAxis ?? (horizontal ? valueAxis : categoryAxis),
    yAxis: bands?.yAxis ?? (horizontal ? categoryAxis : valueAxis),
    series: drawn.map((item, index) => {
      // Its own colour, whichever others are drawn.
      const color = colors.series[item.place % colors.series.length];
      const words = wordsOf(item.place);
      const band = {
        ...(bands ? { xAxisIndex: index, yAxisIndex: index } : {}),
        ...(goal && index === 0
          ? { markLine: goalLine(goal.value, horizontal, colors.text) }
          : {}),
      };
      if (line) {
        const labelled = data.series.length <= 4;
        const lastValue = lastHeld(item.values);
        const single = data.series.length === 1 || apart;
        // Past so many points a line goes without its dots, which leaves
        // nothing of a point that no line goes through.
        const dotted = data.categories.length <= 24;
        const alone = dotted ? new Set<number>() : pointsAlone(item.values);
        return {
          ...band,
          type: "line",
          id: String(item.place),
          name: item.name,
          data:
            alone.size === 0
              ? item.values
              : item.values.map((value, place) => ({
                  value,
                  symbol: alone.has(place) ? "circle" : "none",
                })),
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
          showSymbol: dotted || alone.size > 0,
          ...(alone.size > 0 ? { showAllSymbol: true } : {}),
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
              label(params.value, words),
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
        ...band,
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
          show: valued,
          position: "outside",
          color: colors.text,
          fontSize: 11,
          formatter: (params: { value: number | null }) =>
            label(params.value, words),
        },
      };
    }),
  };
}
