import { Button, Loading, ScrollArea, Skeleton } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import {
  BarChart3,
  Blocks,
  CloudOff,
  FilterX,
  Grid3x3,
  Hash,
  Table2,
  Type,
} from "lucide-react";
import { lazy, type ReactNode, Suspense, useMemo } from "react";
import { useErrorText } from "../../lib/errors";
import { formatAggregate, sharesOf } from "../../lib/format";
import { useLocale, useWhen } from "../../lib/i18n";
import { peopleOf } from "../../lib/people";
import type { RouterOutputs } from "../../lib/trpc";
import type { ReadTable } from "./dashboard-filter-model";
import { FigureBefore, FigureDays } from "./compared-figure";
import type { FigureOpens, FigureTarget } from "./figure-address";
import { goalDrawn, goalOf, goalReach, goalWritten } from "./figure-goal";
import { GoalLine } from "./goal-line";
import { figureChange } from "./figure-change";
import { hasRows } from "./figure-opens";
import type { FigurePicks } from "./figure-picks";
import { PivotView } from "./pivot-view";
import { RowsLink } from "./rows-link";
import { lastValueText, measuredColumn, settingLabel } from "./widget-view";
// ECharts loads with the dashboards only (ADR 0035).
const ChartView = lazy(() =>
  import("./chart-view").then((module) => ({ default: module.ChartView })),
);

/** What a widget works out of its rows, and never the rows themselves. */
export type Figure = Extract<
  RouterOutputs["dashboards"]["widgetData"],
  { kind: "metric" | "chart" | "pivot" | "withheld" }
>;

/**
 * A metric, a chart or a pivot table, drawn the same on its dashboard and on
 * the dashboard's public link.
 */
export function WidgetFigure({
  data,
  title,
  config,
  tables,
  opens,
  picks,
  awaited,
}: {
  data: Figure;
  title: string;
  config: Record<string, unknown>;
  /** Their fields say how a figure is written. */
  tables: readonly ReadTable[] | undefined;
  /** Where the rows behind its figures are: a public link has none. */
  opens?: FigureOpens | undefined;
  /** What its groups choose in the dashboard's filters. */
  picks?: FigurePicks | undefined;
  /** Another choice was made since: its figures are being read again. */
  awaited: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  // A sum or a mean is written as its field is: euros stay euros.
  const measured = measuredColumn(tables, config);
  // Groups of people come as their accounts, and their names beside them.
  const named = "named" in data ? data.named : null;
  const people = useMemo(() => peopleOf(named ?? []), [named]);
  if (data.kind === "withheld") {
    return (
      <p
        role="status"
        className="flex h-full items-center text-sm text-muted-foreground"
      >
        {t`Not shown to you: a field it is worked out from is hidden from you.`}
      </p>
    );
  }
  if (data.kind === "metric") {
    const written = (value: unknown) =>
      data.fn === "last"
        ? lastValueText(value, measured, locale)
        : formatAggregate(value, data.fn, measured, locale, 2);
    const { compared } = data;
    const before = compared?.before;
    // One set for a month says nothing of the year its reader chose.
    const goal = compared && !compared.own ? null : goalOf(config);
    const shares = sharesOf(data.fn, measured);
    return (
      <FigureText
        target={hasRows(data.fn, data.value) ? opens?.({}) : undefined}
        title={title}
        above={compared ? <FigureDays days={compared.days} /> : null}
        aim={
          goal && (
            <GoalLine
              name={goal.name}
              figure={goalWritten(goal.value, data.fn, measured, locale)}
              reach={goalReach(data.value, goal.value, shares)}
            />
          )
        }
        under={
          before ? (
            <FigureBefore
              days={before.days}
              toTheHour={before.toTheHour}
              figure={before.value === null ? null : written(before.value)}
              change={figureChange(data.value, before.value, shares)}
              rise={config.rise}
              target={
                hasRows(data.fn, before.value)
                  ? opens?.({ before: true })
                  : undefined
              }
            />
          ) : null
        }
      >
        {written(data.value)}
      </FigureText>
    );
  }
  if (data.kind === "chart") {
    return (
      <Suspense fallback={<FigureAwaited />}>
        <ChartView
          data={data}
          title={title}
          measured={measured}
          second={measuredColumn(tables, config, "secondColumn")}
          grouped={measuredColumn(tables, config, "groupBy")}
          parted={measuredColumn(tables, config, "seriesBy")}
          people={people}
          goal={goalDrawn(config, data.period)}
          opens={opens}
          picks={picks}
          awaited={awaited}
        />
      </Suspense>
    );
  }
  return (
    <PivotView
      data={data}
      title={title}
      measured={measured}
      rowsLabel={settingLabel(tables, config, "rowsBy") ?? "—"}
      columnsLabel={settingLabel(tables, config, "columnsBy") ?? "—"}
      rowsBy={measuredColumn(tables, config, "rowsBy")}
      columnsBy={measuredColumn(tables, config, "columnsBy")}
      people={people}
      opens={opens}
      picks={picks}
    />
  );
}

/**
 * A figure as large as its widget has room for: cut on both sides, a number
 * would read as another one. A long text goes on several lines, and scrolls.
 */
function FigureText({
  children: figure,
  title,
  target,
  above,
  aim,
  under,
}: {
  children: string;
  /** The widget's, for whoever reaches what scrolls from the keyboard. */
  title: string;
  target: FigureTarget | undefined;
  /** What a figure of a period says of it: its days, and the one before. */
  above: ReactNode;
  under: ReactNode;
  /** What it is to reach, right under it. */
  aim: ReactNode;
}) {
  const { t } = useLingui();
  // Digits of one width, some three fifths of their height each.
  const fitting = `${String(Math.floor(150 / Math.max(1, figure.length)))}cqi`;
  return (
    <ScrollArea
      label={title}
      className="@container flex h-full flex-col *:my-auto"
    >
      <div className="flex flex-col items-center text-center">
        {above}
        <p
          className="max-w-full font-semibold break-words tabular-nums"
          style={{
            fontSize: `clamp(0.875rem, ${fitting}, var(--text-display))`,
            lineHeight: 1.3,
          }}
        >
          <RowsLink target={target} label={t`${figure}: see the rows`}>
            {figure}
          </RowsLink>
        </p>
        {aim}
        {under}
      </div>
    </ScrollArea>
  );
}

/** A figure's place, until it is there. */
export function FigureAwaited() {
  return (
    <Loading className="h-full">
      <Skeleton className="h-full" />
    </Loading>
  );
}

/** A figure that could not be read this time, and may be the next. */
export function FigureUnread(props: {
  error: unknown;
  trying: boolean;
  onRetry: () => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  return (
    <div className="flex h-full flex-col items-start justify-center gap-2">
      <p className="text-sm text-danger">{errorText(props.error)}</p>
      <Button
        size="xs"
        variant="outline"
        disabled={props.trying}
        onClick={props.onRetry}
      >
        {t`Try again`}
      </Button>
    </div>
  );
}

/** Icon that matches the widget's kind: a figure, a chart, a view, a text. */
export function WidgetKindIcon({ kind }: { kind: string }) {
  const className = "h-3.5 w-3.5 shrink-0 text-muted-foreground";
  if (kind === "metric") return <Hash className={className} aria-hidden />;
  if (kind === "pivot") return <Grid3x3 className={className} aria-hidden />;
  if (kind === "view_embed")
    return <Table2 className={className} aria-hidden />;
  if (kind === "extension") return <Blocks className={className} aria-hidden />;
  if (kind === "text") return <Type className={className} aria-hidden />;
  return <BarChart3 className={className} aria-hidden />;
}

/** What a widget shows was read at that moment, and could not be since. */
export function NotReadSince({ at }: { at: number }) {
  const { t } = useLingui();
  const when = useWhen();
  return (
    <p
      role="status"
      className="flex items-center gap-1.5 border-t border-border px-3 py-1 text-xs text-warning"
    >
      <CloudOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {t`Not read again since ${{ moment: when.instant(at) }}: the server does not answer.`}
    </p>
  );
}

/** The filters chosen that say nothing of a widget's rows (ADR 0253). */
export function NotFilteredBy({
  filters,
}: {
  filters: ReadonlyArray<{ label: string }>;
}) {
  const { t } = useLingui();
  if (filters.length === 0) return null;
  return (
    <p className="flex items-center gap-1.5 border-t border-border px-3 py-1 text-xs text-muted-foreground">
      <FilterX className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">
        {t`Not filtered by: ${{
          filters: filters.map(({ label }) => label).join(", "),
        }}`}
      </span>
    </p>
  );
}
