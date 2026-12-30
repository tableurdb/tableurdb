import { cn } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { DaysCovered } from "@tableurdb/core";
import { ArrowDown, ArrowUp } from "lucide-react";
import { formatDays, formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { changeIs, type FigureChange } from "@tableurdb/core";
import type { FigureTarget } from "./figure-address";
import { RowsLink } from "./rows-link";

/** The days a figure is of. */
export function FigureDays({ days }: { days: DaysCovered }) {
  const { locale } = useLocale();
  return (
    <p className="text-xs text-muted-foreground">{formatDays(days, locale)}</p>
  );
}

const NEWS = { better: "text-success", worse: "text-danger" } as const;

/** How far a figure is from the one before, in words: a colour says nothing alone. */
function ChangeSaid({ change, rise }: { change: FigureChange; rise: unknown }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const { way, by, points } = change;
  if (way === "same") {
    return (
      <p className="text-sm text-muted-foreground">{t`About as much as before`}</p>
    );
  }
  const news = changeIs(change, rise);
  const percent = formatNumber(by, locale, { style: "percent" });
  const more = way === "more";
  const said = points
    ? more
      ? plural(by, { one: "# point more", other: "# points more" })
      : plural(by, { one: "# point less", other: "# points less" })
    : more
      ? t`${percent} more`
      : t`${percent} less`;
  const Arrow = more ? ArrowUp : ArrowDown;
  return (
    <p
      className={cn(
        "flex items-center justify-center gap-1 text-sm font-medium",
        news && NEWS[news],
      )}
    >
      <Arrow className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {news === null
        ? said
        : news === "better"
          ? t`${said}: better`
          : t`${said}: worse`}
    </p>
  );
}

/** What a figure was in the period before, and how far it is from it. */
export function FigureBefore({
  days,
  toTheHour,
  figure,
  change,
  rise,
  target,
}: {
  days: DaysCovered;
  /** It stopped at the hour it is now, on its last day. */
  toTheHour: boolean;
  /** As it is written; null where it was worked out from nothing. */
  figure: string | null;
  change: FigureChange | null;
  rise: unknown;
  target: FigureTarget | undefined;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const when = formatDays(days, locale);
  return (
    <>
      {change ? <ChangeSaid change={change} rise={rise} /> : null}
      <p className="text-xs text-muted-foreground tabular-nums">
        {toTheHour && days.from === days.until
          ? t`${when}, by this hour`
          : when}{" "}
        <span className="whitespace-nowrap">
          {"· "}
          <RowsLink target={target} label={t`${figure}: see the rows`}>
            {figure ?? t`nothing`}
          </RowsLink>
        </span>
      </p>
    </>
  );
}
