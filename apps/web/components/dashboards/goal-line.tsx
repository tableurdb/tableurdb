import { useLingui } from "@lingui/react/macro";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import type { GoalReach } from "@tableurdb/core";

/** What a figure is to reach, and how far it is along the way (ADR 0299). */
export function GoalLine({
  name,
  figure,
  reach,
}: {
  name: string | null;
  /** The goal, written as the figure is. */
  figure: string;
  reach: GoalReach | null;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const called = name ?? t`Goal`;
  const percent =
    reach?.percent === null || reach?.percent === undefined
      ? null
      : formatNumber(reach.percent, locale, { style: "percent" });
  return (
    <>
      {reach === null ? null : (
        // Said in words under it, but where both are percentages, which are
        // read side by side.
        <div
          aria-hidden
          className="mt-1 h-1.5 w-full max-w-40 contrast-edge overflow-hidden rounded bg-muted"
        >
          <div
            className="h-full bg-primary"
            style={{ width: `${String(reach.part * 100)}%` }}
          />
        </div>
      )}
      <p className="text-xs text-muted-foreground tabular-nums">
        {percent === null
          ? t`${called}: ${figure}`
          : t`${called}: ${percent} of ${figure}`}
      </p>
    </>
  );
}
