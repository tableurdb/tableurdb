/**
 * How the figures a chart draws are written, beside its marks and along
 * its axis, and whether two of them are read on one scale.
 */
import {
  aggregateKeepsFormat,
  durationFormatOf,
  formatDuration,
  formatNumber,
  intlLocale,
  numberFormatOf,
} from "../../lib/format";
import type { Locale } from "../../lib/i18n";
import type { CatalogColumn } from "../../lib/types";
import { axisFormat } from "./axis-format";

/** How one figure of a chart is written. */
export type FigureWords = {
  format: (value: number | string | null) => string;
  /** The same on an axis, short where it is long. */
  compact: (value: number) => string;
  /** Whether the values are durations, whose axis goes by hours. */
  durations: boolean;
  /**
   * What the values are counted in, when it is known: two figures of one
   * unit share a scale. A plain number may be anything: it says none.
   */
  unit: string | null;
};

const PERCENT = new Set([
  "percent_empty",
  "percent_filled",
  "percent_unique",
  "percent_checked",
  "percent_unchecked",
]);

const ROWS = new Set([
  "count_all",
  "count_empty",
  "count_filled",
  "checked",
  "unchecked",
]);

/**
 * How the aggregate `fn` of a field is written. A sum or a mean is written
 * as the field is, euros as euros; a count or a share of rows is a number
 * of its own, and so are `shares` of a whole, whatever they are of.
 */
export function figureWords(
  fn: string,
  column: CatalogColumn | undefined,
  locale: Locale,
  shares = false,
): FigureWords {
  const measured = !shares && aggregateKeepsFormat(fn) ? column : undefined;
  const duration = durationFormatOf(measured);
  if (duration) {
    const write = (value: number | string) =>
      formatDuration(Number(value), locale, duration);
    return {
      format: (value) => (value === null ? "—" : write(value)),
      compact: write,
      durations: true,
      unit: "duration",
    };
  }
  const number = numberFormatOf(measured);
  const percent = shares || PERCENT.has(fn);
  return {
    format: (value) =>
      value === null
        ? "—"
        : `${formatNumber(value, locale, { ...number, maxDecimals: 2 })}${percent ? " %" : ""}`,
    compact: axisFormat(intlLocale(locale), number, percent),
    durations: false,
    unit:
      percent || number?.style === "percent"
        ? "percent"
        : number?.style === "currency"
          ? `currency ${number.currency ?? "EUR"}`
          : ROWS.has(fn)
            ? "rows"
            : null,
  };
}

/** Whether two figures are read on one scale: they are of one unit. */
export function sameScale(
  one: Pick<FigureWords, "unit">,
  next: Pick<FigureWords, "unit">,
): boolean {
  return one.unit !== null && one.unit === next.unit;
}
