/**
 * A dashboard written as a text (ADR 0307): its figures, and the first lines
 * of its charts and its tables, as a mail, a chat and a notification take
 * them. Lines and dashes, which each of them shows alike.
 */
import {
  formatAggregate,
  type MeasuredColumn,
  sharesOf,
} from "./aggregate-display";
import { formatNumber, type NamesOfPeople } from "./cell-display";
import type { DaysCovered } from "./compared-periods";
import { formatDays, groupsDates } from "./date-spans";
import { type FigureChange, figureChange } from "./figure-change";
import { goalOf, goalReach, goalWritten } from "./figure-goal";
import { groupLabel, type GroupVoice } from "./group-label";
import { binLabels } from "./histogram-bins";
import type { Locale } from "./locales";
import { onOneLine } from "./names";
import { cutBetween, cutTo } from "./plain-text";
import type { DateSpan } from "./query/dialect";

/** The lines of a chart or a table that are written, the others counted. */
const LINES = 12;
/** What a line says beside its name: a chart's series, a table's columns. */
const BESIDE = 8;
/** A label, which a field may hold a page of. */
const LABEL_CHARS = 80;
/** A text of its own, which a dashboard may hold several pages of. */
const TEXT_CHARS = 1_000;
/** The whole, the longest a message goes on for. */
export const DASHBOARD_TEXT_CHARS = 10_000;

type Key = string | null;

/** What a widget was worked out to, as the server answers a page. */
type FigureRead =
  | {
      kind: "metric";
      value: unknown;
      fn: string;
      compared?: {
        days: DaysCovered;
        before: { days: DaysCovered; value: unknown } | null;
      };
    }
  | {
      kind: "chart";
      fn: string;
      keyTypes: { category: string | null; series: string | null };
      period: DateSpan | null;
      bounds: { lo: number; hi: number } | null;
      categories: readonly Key[];
      series: ReadonlyArray<{
        name: Key;
        others?: true;
        values: ReadonlyArray<number | null>;
        bare?: readonly number[];
      }>;
      omitted: { categories: number; series: number; between?: true };
      second?: { fn: string; values: ReadonlyArray<number | null> };
    }
  | {
      kind: "pivot";
      fn: string;
      keyTypes: { row: string | null; column: string | null };
      periods: { row: DateSpan | null; column: DateSpan | null };
      rows: readonly Key[];
      columns: readonly Key[];
      cells: ReadonlyArray<readonly unknown[]>;
      rowTotals: readonly unknown[];
      total: unknown;
      omitted: { rows: number; columns: number; more: boolean };
    };

/** A choice made in one of its filters, in words: `Region`: `North`, `South`. */
export type ChoiceSaid = { filter: string; chosen: readonly string[] };

/** A widget as it is written: a figure, a text, or why it is neither. */
export type WidgetToSay = { title: string } & (
  | { is: "text"; text: string }
  /** The rows of a view, or an extension: read where they are drawn. */
  | { is: "elsewhere" }
  | { is: "withheld" }
  | { is: "unread" }
  | {
      is: "figure";
      data: FigureRead;
      /** The filters chosen that say nothing of its table, by their names. */
      apart: readonly string[];
      config: Readonly<Record<string, unknown>>;
      /** Its table's fields, as its reader is shown them. */
      columns: readonly MeasuredField[];
      people: NamesOfPeople;
      state: (key: string) => string;
      /** A value of the field it measures, as a message says it. */
      value: (value: unknown) => string;
    }
);

type MeasuredField = MeasuredColumn & { name: string };

/** The figures that are one of the field's values: a text, a date, a person. */
const VALUES = new Set(["last", "earliest", "latest"]);

type Words = {
  /** Between a name and what is said of it. */
  colon: string;
  none: string;
  quarter: (place: number, year: string) => string;
  others: string;
  total: string;
  more: (count: string) => string;
  earlier: (count: string) => string;
  before: string;
  goal: string;
  points: string;
  withheld: string;
  unread: string;
  elsewhere: string;
  /** The series past those drawn, and the dates no row stands at. */
  series: string;
  between: string;
  /** What is past the longest text. */
  rest: string;
  /** Before the filters a widget does not follow. */
  apart: string;
};

const WORDS: Record<Locale, Words> = {
  en: {
    colon: ": ",
    none: "No value",
    quarter: (place, year) => `Q${String(place)} ${year}`,
    others: "Others",
    total: "Total",
    more: (count) => `… and ${count} more`,
    earlier: (count) => `… and ${count} earlier`,
    before: "before",
    goal: "Goal",
    points: "pts",
    withheld: "not shown, this automation may not read it",
    unread: "could not be read",
    elsewhere: "to be seen on the dashboard",
    series: "Series not shown",
    between: "The dates without a row are left out.",
    rest: "… The rest is on the dashboard.",
    apart: "Not filtered by",
  },
  fr: {
    colon: "\u00a0: ",
    none: "Sans valeur",
    quarter: (place, year) => `T${String(place)} ${year}`,
    others: "Autres",
    total: "Total",
    more: (count) => `… et ${count} de plus`,
    earlier: (count) => `… et ${count} plus tôt`,
    before: "avant",
    goal: "Objectif",
    points: "pts",
    withheld: "non affiché, cette automatisation ne peut pas le lire",
    unread: "n’a pas pu être lu",
    elsewhere: "à voir sur le tableau de bord",
    series: "Séries non montrées",
    between: "Les dates sans ligne ne sont pas montrées.",
    rest: "… La suite est sur le tableau de bord.",
    apart: "Non filtré par",
  },
  de: {
    colon: ": ",
    none: "Kein Wert",
    quarter: (place, year) => `Q${String(place)} ${year}`,
    others: "Andere",
    total: "Gesamt",
    more: (count) => `… und ${count} weitere`,
    earlier: (count) => `… und ${count} frühere`,
    before: "davor",
    goal: "Ziel",
    points: "Pkt.",
    withheld: "nicht angezeigt, diese Automatisierung darf es nicht lesen",
    unread: "konnte nicht gelesen werden",
    elsewhere: "auf dem Dashboard zu sehen",
    series: "Nicht gezeigte Reihen",
    between: "Die Daten ohne Zeile werden nicht gezeigt.",
    rest: "… Der Rest steht auf dem Dashboard.",
    apart: "Nicht gefiltert nach",
  },
  es: {
    colon: ": ",
    none: "Sin valor",
    quarter: (place, year) => `T${String(place)} ${year}`,
    others: "Otros",
    total: "Total",
    more: (count) => `… y ${count} más`,
    earlier: (count) => `… y ${count} anteriores`,
    before: "antes",
    goal: "Objetivo",
    points: "pts",
    withheld: "no se muestra, esta automatización no puede leerlo",
    unread: "no se ha podido leer",
    elsewhere: "se ve en el panel",
    series: "Series no mostradas",
    between: "Las fechas sin fila no se muestran.",
    rest: "… El resto está en el panel.",
    apart: "Sin filtrar por",
  },
  pt: {
    colon: ": ",
    none: "Sem valor",
    quarter: (place, year) => `T${String(place)} ${year}`,
    others: "Outros",
    total: "Total",
    more: (count) => `… e mais ${count}`,
    earlier: (count) => `… e ${count} anteriores`,
    before: "antes",
    goal: "Objetivo",
    points: "pts",
    withheld: "não mostrado, esta automatização não o pode ler",
    unread: "não foi possível ler",
    elsewhere: "a ver no painel",
    series: "Séries não mostradas",
    between: "As datas sem linha não são mostradas.",
    rest: "… O resto está no painel.",
    apart: "Não filtrado por",
  },
};

const short = (text: string) => cutTo(onOneLine(text), LABEL_CHARS);

/** The most of the names chosen in one filter, and how many more there are. */
const CHOSEN_CHARS = 200;

function chosenSaid(names: readonly string[]): string {
  let said = short(names[0] ?? "");
  for (const [at, name] of names.entries()) {
    if (at === 0) continue;
    const longer = `${said}, ${short(name)}`;
    if (longer.length > CHOSEN_CHARS) return `${said} +${names.length - at}`;
    said = longer;
  }
  return said;
}

/** The longest address that carries what is chosen: not all open a longer. */
const ADDRESS_CHARS = 2_000;

/** What follows a dashboard's address to open it by what is chosen. */
const CHOSEN_IN_ADDRESS = /(\/dashboards\/[0-9a-f-]{36})\?filters=[^\s]+/g;

/**
 * A text for a place of `length` characters: one it does not fit in gives its
 * dashboards' addresses without what is chosen, which the text says besides.
 * They would leave no room for a figure, and one cut in two opens nothing.
 */
export function withShortAddresses(text: string, length: number): string {
  return text.length > length ? text.replace(CHOSEN_IN_ADDRESS, "$1") : text;
}

/** The parts of a line that have something to say, one after another. */
const beside = (parts: ReadonlyArray<string | null>) =>
  parts.filter((part) => part !== null).join(" · ");

const percent = (of: number, locale: Locale) =>
  formatNumber(of, locale, { style: "percent" });

/** How far a figure is from the one before it: `−11 %`, `+3 pts`. */
function changeSaid(
  change: FigureChange,
  words: Words,
  locale: Locale,
): string {
  if (change.way === "same") return "=";
  const sign = change.way === "more" ? "+" : "−";
  return change.points
    ? `${sign}${formatNumber(change.by, locale)} ${words.points}`
    : `${sign}${percent(change.by, locale)}`;
}

type Figure = Extract<WidgetToSay, { is: "figure" }>;
type Read<Kind extends FigureRead["kind"]> = Extract<
  FigureRead,
  { kind: Kind }
>;

/** The field a widget's setting names, as its reader is shown it. */
const fieldOf = ({ columns, config }: Figure, setting: string) =>
  columns.find(({ name }) => name === config[setting]);

/** One figure of a widget, with two decimals at most, as its page draws it. */
function figureSaid(
  widget: Figure,
  fn: string,
  value: unknown,
  locale: Locale,
  setting = "column",
): string {
  if (value === null || value === undefined) return "—";
  if (VALUES.has(fn)) return short(widget.value(value)) || "—";
  return formatAggregate(value, fn, fieldOf(widget, setting), locale, 2);
}

function metricSaid(
  widget: Figure,
  data: Read<"metric">,
  locale: Locale,
): string {
  const measured = fieldOf(widget, "column");
  const words = WORDS[locale];
  const written = (value: unknown) =>
    figureSaid(widget, data.fn, value, locale);
  const { compared } = data;
  const before = compared?.before ?? null;
  const shares = sharesOf(data.fn, measured);
  const change = before && figureChange(data.value, before.value, shares);
  const goal = goalOf(widget.config);
  const reach = goal && goalReach(data.value, goal.value, shares);
  return beside([
    written(data.value),
    compared ? formatDays(compared.days, locale) : null,
    before
      ? `${words.before}${words.colon}${written(before.value)}${
          change ? ` (${changeSaid(change, words, locale)})` : ""
        }`
      : null,
    goal
      ? `${goal.name ? short(goal.name) : words.goal}${words.colon}${goalWritten(
          goal.value,
          data.fn,
          measured,
          locale,
        )}${
          reach && reach.percent !== null
            ? ` (${percent(reach.percent, locale)})`
            : ""
        }`
      : null,
  ]);
}

/** The lines written of so many, and among them how many others there are. */
function linesKept(
  lines: readonly string[],
  /** Those the figure left out itself, and whether it counted them all. */
  left: { count: number; more?: boolean },
  /** Dates in their order: the latest are written, those before counted. */
  latest: boolean,
  locale: Locale,
): string[] {
  const kept = latest ? lines.slice(-LINES) : lines.slice(0, LINES);
  const others = left.count + lines.length - kept.length;
  if (others === 0) return kept;
  const count = `${formatNumber(others, locale)}${left.more ? "+" : ""}`;
  const words = WORDS[locale];
  return latest
    ? [words.earlier(count), ...kept]
    : [...kept, words.more(count)];
}

function chartSaid(
  widget: Figure,
  data: Read<"chart">,
  voice: GroupVoice,
): string[] {
  const { locale } = voice;
  const words = WORDS[locale];
  const written = (value: number | null) =>
    figureSaid(widget, data.fn, value, locale);
  const bins = data.bounds
    ? binLabels(
        data.bounds,
        data.categories.length,
        fieldOf(widget, "column"),
        locale,
      )
    : null;
  const grouped = fieldOf(widget, "groupBy");
  const parted = fieldOf(widget, "seriesBy");
  // A pie is always drawn by value.
  const dated =
    groupsDates(data.keyTypes.category) &&
    widget.config.order !== "value" &&
    widget.config.chartType !== "pie";
  const single = data.keyTypes.series === null;
  const lines = data.categories.map((key, at) => {
    const name =
      bins?.[at] ??
      groupLabel(
        key,
        {
          fieldType: data.keyTypes.category,
          span: data.period,
          column: grouped,
        },
        voice,
      );
    const said = single
      ? beside([
          written(data.series[0]?.values[at] ?? null),
          data.second
            ? figureSaid(
                widget,
                data.second.fn,
                data.second.values[at],
                locale,
                "secondColumn",
              )
            : null,
        ])
      : data.series
          // No row stands there: its zero is a drawing's.
          .filter((series) => !series.bare?.includes(at))
          .map((series) => {
            const label = series.others
              ? words.others
              : groupLabel(
                  series.name,
                  {
                    fieldType: data.keyTypes.series,
                    column: parted,
                  },
                  voice,
                );
            return `${short(label)} ${written(series.values[at] ?? null)}`;
          })
          .join(", ");
    return `${short(name)}${words.colon}${said === "" ? "—" : said}`;
  });
  const { categories, series, between } = data.omitted;
  return [
    ...linesKept(lines, { count: categories }, dated, locale),
    ...(between ? [words.between] : []),
    ...(series > 0
      ? [`${words.series}${words.colon}${formatNumber(series, locale)}`]
      : []),
  ];
}

function pivotSaid(
  widget: Figure,
  data: Read<"pivot">,
  voice: GroupVoice,
): string[] {
  const { locale } = voice;
  const words = WORDS[locale];
  const written = (value: unknown) =>
    figureSaid(widget, data.fn, value, locale);
  const labels = data.columns.map((key) =>
    short(
      groupLabel(
        key,
        {
          fieldType: data.keyTypes.column,
          span: data.periods.column,
          column: fieldOf(widget, "columnsBy"),
        },
        voice,
      ),
    ),
  );
  const lines = data.rows.map((key, at) => {
    const name = groupLabel(
      key,
      {
        fieldType: data.keyTypes.row,
        span: data.periods.row,
        column: fieldOf(widget, "rowsBy"),
      },
      voice,
    );
    const cells = labels.flatMap((label, place) => {
      const value = data.cells[at]?.[place] ?? null;
      return value === null ? [] : [`${label} ${written(value)}`];
    });
    const total = written(data.rowTotals[at]);
    return `${short(name)}${words.colon}${
      labels.length === 0
        ? total
        : beside([
            cells.length > 0
              ? [
                  ...cells.slice(0, BESIDE),
                  ...(cells.length > BESIDE || data.omitted.columns > 0
                    ? ["…"]
                    : []),
                ].join(", ")
              : null,
            `${words.total} ${total}`,
          ])
    }`;
  });
  const { rows, more } = data.omitted;
  // Its first lines are those it keeps: past them, the latest are not known.
  const latest = groupsDates(data.keyTypes.row) && rows === 0 && !more;
  return [
    ...linesKept(lines, { count: rows, more }, latest, locale),
    `${words.total}${words.colon}${written(data.total)}`,
  ];
}

/** A widget's own lines: its title, and what it says. */
function widgetSaid(widget: WidgetToSay, locale: Locale): string {
  const words = WORDS[locale];
  const title = short(widget.title);
  const line = (said: string) => `${title}${words.colon}${said}`;
  if (widget.is === "text") {
    return [title, cutBetween(widget.text.trim(), TEXT_CHARS)]
      .filter(Boolean)
      .join("\n\n");
  }
  if (widget.is !== "figure") return line(words[widget.is]);
  const { data, people, state } = widget;
  const apart =
    widget.apart.length > 0
      ? `${words.apart}${words.colon}${widget.apart.map(short).join(", ")}`
      : null;
  if (data.kind === "metric") {
    return line(beside([metricSaid(widget, data, locale), apart]));
  }
  const voice = {
    locale,
    people,
    state,
    none: words.none,
    quarter: words.quarter,
  };
  const lines =
    data.kind === "chart"
      ? chartSaid(widget, data, voice)
      : pivotSaid(widget, data, voice);
  // Nothing drawn, where no row stands.
  if (lines.length === 0) return line(beside(["—", apart]));
  return [
    apart ? `${title} (${apart})` : title,
    ...lines.map((said) => `- ${said}`),
  ].join("\n");
}

/**
 * The dashboard's name and address, what is chosen of its filters, then its
 * widgets in the order they are read, apart from one another. Past a length no
 * reader goes to, one that has no room is left out whole, and it says where
 * the rest is.
 */
export function dashboardText(
  board: {
    name: string;
    address: string;
    /** What its address adds to open it by what is chosen. */
    search: string;
    chosen: readonly ChoiceSaid[];
    widgets: readonly WidgetToSay[];
  },
  locale: Locale,
): string {
  const words = WORDS[locale];
  const { address, search } = board;
  const fits = address.length + search.length <= ADDRESS_CHARS;
  let text = [
    `${short(board.name)}${words.colon}${address}${fits ? search : ""}`,
    ...board.chosen.map(
      ({ filter, chosen }) =>
        `${short(filter)}${words.colon}${chosenSaid(chosen)}`,
    ),
  ].join("\n");
  let left = false;
  const room = DASHBOARD_TEXT_CHARS - words.rest.length - 2;
  for (const widget of board.widgets) {
    const said = `${text}\n\n${widgetSaid(widget, locale)}`;
    if (said.length > room) left = true;
    else text = said;
  }
  return left ? `${text}\n\n${words.rest}` : text;
}
