import { textLink, Tooltip } from "@tableurdb/ui";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { ChartColumn, X } from "lucide-react";
import { formatDays } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import type { People } from "../../lib/people";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import { binLabels } from "../dashboards/histogram-bins";
import { type RowStateName, useKeyLabel } from "../dashboards/key-label";
import type { DateSpan } from "../dashboards/span-label";
import { configString } from "../dashboards/widget-form-model";
import type { FigureScope } from "./figure-scope";

/** A field as its groups' keys are read: by what it holds, whatever gives it. */
function keyType(column: CatalogColumn | undefined): string | null {
  if (!column) return null;
  switch (column.kind) {
    case "user":
    case "users":
      return "user";
    case "date":
    case "datetime":
      return column.kind;
    default:
      return column.fieldType;
  }
}

/**
 * Says that the table shows the rows behind a dashboard's figure alone, which
 * its title opens again, and gives the view back as it is.
 */
export function FigureBar(props: {
  baseId: string;
  table: CatalogTable;
  viewId: string | undefined;
  scope: Exclude<FigureScope, { state: "none" }>;
  people: People;
  states: readonly RowStateName[];
}) {
  const { t } = useLingui();
  const { baseId, table, viewId, scope } = props;
  return (
    <div
      role="group"
      aria-label={t`Rows of a figure`}
      className="flex min-w-0 items-center gap-1.5 border-b border-border bg-marked px-3 py-1 text-xs"
    >
      <ChartColumn className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {scope.state === "found" ? (
        <FoundFigure {...props} scope={scope} />
      ) : scope.state === "gone" ? (
        <span role="status" className="min-w-0">
          {t`The figure this address names cannot be found: these are the rows of the view.`}
        </span>
      ) : (
        <span className="min-w-0">…</span>
      )}
      <Tooltip content={t`Show all the rows of the view`}>
        <Link
          to="/b/$baseId/t/$tableId/{-$viewId}"
          params={{ baseId, tableId: table.id, viewId }}
          search={{}}
          aria-label={t`Show all the rows of the view`}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </Link>
      </Tooltip>
    </div>
  );
}

function FoundFigure(props: {
  baseId: string;
  table: CatalogTable;
  scope: Extract<FigureScope, { state: "found" }>;
  people: People;
  states: readonly RowStateName[];
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const { baseId, table, scope } = props;
  const { address, widget } = scope;
  const { config } = widget;
  const keyLabel = useKeyLabel(props.people, props.states);
  const named = (
    key: string | null | undefined,
    fieldKey: string,
    period: string,
  ) => {
    if (key === undefined) return [];
    const name = configString(config, fieldKey);
    const column = table.columns.find((item) => item.name === name);
    const span = configString(config, period);
    return [
      keyLabel(
        key,
        keyType(column),
        span === "" || span === "day" ? null : (span as DateSpan),
        column,
      ),
    ];
  };
  const { bin } = address;
  const measured = table.columns.find(
    (item) => item.name === configString(config, "column"),
  );
  const pivot = widget.kind === "pivot";
  const step = named(address.key, "groupBy", "period")[0] ?? "";
  const parts = [
    ...(pivot
      ? [
          ...named(address.key, "rowsBy", "rowsPeriod"),
          ...named(address.series, "columnsBy", "columnsPeriod"),
        ]
      : config.chartType === "funnel"
        ? [t`from the step ${step} on`]
        : [
            ...named(address.key, "groupBy", "period"),
            ...named(address.series, "seriesBy", ""),
          ]),
    ...(scope.days ? [formatDays(scope.days, locale)] : []),
    ...(bin ? [binLabels(bin, bin.of, measured, locale)[bin.at] ?? ""] : []),
    ...(address.filters ? [t`with the filters of the dashboard`] : []),
  ];
  const which = parts.filter((part) => part !== "").join(" · ");
  const title = (
    <Link
      to="/b/$baseId/dashboards/$dashboardId"
      params={{ baseId, dashboardId: address.dashboard }}
      search={{ filters: address.filters, dates: address.dates }}
      className={textLink()}
    >
      {widget.title}
    </Link>
  );
  return (
    <span className="min-w-0 truncate">
      {which ? (
        <Trans>
          Only the rows behind {title} ({which})
        </Trans>
      ) : (
        <Trans>Only the rows behind {title}</Trans>
      )}
    </span>
  );
}
