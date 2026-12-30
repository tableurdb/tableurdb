/**
 * A funnel on a dashboard: a line for each step of a list, with the rows
 * that reached it and the part of the step before that they are. Its bars
 * start from one side, so that their lengths compare, each over the bar of
 * the step before: what shows of that one is what stopped there. Being a
 * table, it needs no other to be read without its drawing.
 */
import { TableScroll } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { AGGREGATE_LABELS } from "../../lib/aggregate-labels";
import { formatAggregate, formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { raw } from "../../lib/known-text";
import type { CatalogColumn } from "../../lib/types";
import type { FigureTarget } from "./figure-address";
import { hasRows } from "./figure-opens";
import { funnelSteps } from "./funnel-steps";
import { RowsLink } from "./rows-link";
import { seriesColour } from "./series-colours";

const HEAD = "px-2 py-1 align-bottom font-medium";
/** Six steps stand in a chart of the size it is given at first. */
const FIGURE = "px-2 py-1 text-right align-top";

export function FunnelView(props: {
  /** The steps' names, in their order. */
  names: readonly string[];
  /** The figure of the rows that reached each; none reached it when null. */
  figures: ReadonlyArray<number | null>;
  /** The steps past the ones a chart draws. */
  omitted: number;
  fn: string;
  title: string;
  /** The field it measures, whose format a sum keeps. */
  measured: CatalogColumn | undefined;
  /** Where the rows that reached a step are, by its place. */
  opens?: ((place: number) => FigureTarget | undefined) | undefined;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const { steps, unreached } = funnelSteps(props.figures);
  const measure = t(AGGREGATE_LABELS[props.fn] ?? raw(props.fn));
  const percent = (value: number | null) =>
    value === null
      ? "—"
      : `${formatNumber(value, locale, { maxDecimals: 1 })}\u00a0%`;
  const missed = unreached.map((place) => props.names[place]).join(", ");
  if (steps.length === 0) {
    return (
      <p className="flex h-full items-center text-sm text-muted-foreground">
        {t`No row to count.`}
      </p>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col gap-1">
      <TableScroll label={props.title} both className="min-h-0 flex-1 text-xs">
        <table className="w-full border-collapse text-left tabular-nums">
          <caption className="sr-only">{props.title}</caption>
          <thead className="sticky top-0 z-mark bg-card">
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className={`${HEAD} w-1/2`}>{t`Step`}</th>
              <th scope="col" className={`${HEAD} text-right`}>
                {props.measured
                  ? `${measure} · ${props.measured.label}`
                  : measure}
              </th>
              <th
                scope="col"
                className={`${HEAD} whitespace-nowrap text-right`}
              >
                {t`Of previous`}
              </th>
              <th
                scope="col"
                className={`${HEAD} whitespace-nowrap text-right`}
              >
                {t`Of first`}
              </th>
            </tr>
          </thead>
          <tbody>
            {steps.map((step) => (
              <tr key={step.place}>
                <th scope="row" className="min-w-24 px-2 py-1 font-normal">
                  {props.names[step.place]}
                  <span className="relative mt-0.5 block h-2.5" aria-hidden>
                    <span
                      className="contrast-edge absolute inset-y-0 left-0 rounded-r opacity-20"
                      style={{
                        width: `${String(step.lengthBefore)}%`,
                        backgroundColor: seriesColour(0),
                      }}
                    />
                    <span
                      className="contrast-fill absolute inset-y-0 left-0 rounded-r"
                      style={{
                        width: `${String(step.length)}%`,
                        backgroundColor: seriesColour(0),
                      }}
                    />
                  </span>
                </th>
                <td className={`${FIGURE} font-medium`}>
                  <RowsLink
                    target={
                      hasRows(props.fn, step.value)
                        ? props.opens?.(step.place)
                        : undefined
                    }
                    className="-mx-2 -my-1 block px-2 py-1"
                  >
                    {formatAggregate(
                      step.value,
                      props.fn,
                      props.measured,
                      locale,
                      2,
                    )}
                  </RowsLink>
                </td>
                <td className={FIGURE}>{percent(step.ofBefore)}</td>
                <td className={`${FIGURE} text-muted-foreground`}>
                  {percent(step.ofFirst)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {unreached.length > 0 ? (
          <span>{t`Not reached yet: ${missed}.`}</span>
        ) : null}
        {props.omitted > 0 ? (
          <span>
            {plural(props.omitted, {
              one: "# more step is not shown.",
              other: "# more steps are not shown.",
            })}
          </span>
        ) : null}
      </div>
    </div>
  );
}
