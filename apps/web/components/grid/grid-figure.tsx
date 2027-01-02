import type { AggregateFn } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { formatAggregate } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import type { CatalogColumn } from "../../lib/types";

/** A figure under a field, of every row or of a group; a mark when unread. */
export function GridFigure(props: {
  column: CatalogColumn;
  fn: AggregateFn;
  value: unknown;
  failed: boolean | undefined;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  if (props.failed) {
    return (
      <span
        className="font-medium text-danger"
        title={t`The summary could not be read.`}
      >
        <span aria-hidden>!</span>
        <span className="sr-only">{t`The summary could not be read.`}</span>
      </span>
    );
  }
  const figure = formatAggregate(props.value, props.fn, props.column, locale);
  return (
    <span
      title={figure}
      className="truncate font-medium text-foreground tabular-nums"
    >
      {figure}
    </span>
  );
}
