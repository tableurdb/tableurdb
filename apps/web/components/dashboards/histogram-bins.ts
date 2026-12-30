/**
 * The names of a histogram's bins, from the least and the greatest value
 * the server found: each bin by its two bounds, written as `column` writes
 * its values, with as many decimals as tell two neighbouring bounds apart.
 * One bin, when every value is the same, is named by that value.
 */
import {
  durationFormatOf,
  formatDuration,
  formatNumber,
  numberFormatOf,
} from "../../lib/format";
import type { Locale } from "../../lib/i18n";
import type { CatalogColumn } from "../../lib/types";

export function binLabels(
  bounds: { lo: number; hi: number },
  bins: number,
  column: CatalogColumn | undefined,
  locale: Locale,
): string[] {
  const { lo, hi } = bounds;
  const one = bins <= 1 || lo === hi;
  const width = (hi - lo) / bins;
  const write = boundWriter(column, locale, one ? undefined : width);
  if (one) return [write(lo)];
  return Array.from(
    { length: bins },
    (_, index) =>
      `${write(lo + width * index)} – ${write(
        // The last bin ends on the greatest value itself, not a sum
        // that may miss it by a rounding.
        index === bins - 1 ? hi : lo + width * (index + 1),
      )}`,
  );
}

/** How a bound is written, between two others `width` away when it has some. */
function boundWriter(
  column: CatalogColumn | undefined,
  locale: Locale,
  width: number | undefined,
): (value: number) => string {
  const duration = durationFormatOf(column);
  if (duration) {
    // Less than a minute apart, two bounds would read the same without it.
    const format =
      width !== undefined && width < 60 && duration === "h:mm"
        ? "h:mm:ss"
        : duration;
    return (value) => formatDuration(value, locale, format);
  }
  const { precision: _whole, ...format } = numberFormatOf(column) ?? {};
  const maxDecimals =
    width === undefined
      ? 3
      : Math.min(6, Math.max(0, Math.ceil(-Math.log10(width)) + 1));
  return (value) => formatNumber(value, locale, { ...format, maxDecimals });
}
