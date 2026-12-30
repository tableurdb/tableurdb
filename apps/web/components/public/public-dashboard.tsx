/**
 * A dashboard shown by a public link (ADR 0265): its figures, its charts and
 * its pivot tables, as its maker reads them, and the filters it is given. A
 * screen on a wall keeps up by itself, with nobody signed in.
 */
import {
  type DashboardChoice,
  type DashboardChoices,
  type DashboardFilter,
  dashboardFilterOn,
  figureDatedBy,
  filteredField,
  ownValue,
} from "@tableurdb/core";
import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { reasonOf } from "../../lib/errors";
import { answersLater, unreadable } from "../../lib/failed-reads";
import { useFramedPage } from "../../lib/framed-page";
import { usePageTab } from "../../lib/page-tab";
import { type RouterOutputs, trpc, useTRPC, WHILE_SHOWN } from "../../lib/trpc";
import { useWeekStart } from "../../lib/week";
import type { CatalogColumn } from "../../lib/types";
import { InstanceMark } from "../brand/instance-mark";
import { DashboardFilterBar } from "../dashboards/dashboard-filter-bar";
import {
  type ReadTable,
  withChoice,
} from "../dashboards/dashboard-filter-model";
import {
  FigureAwaited,
  FigureUnread,
  NotFilteredBy,
  WidgetFigure,
  WidgetKindIcon,
} from "../dashboards/widget-figure";
import {
  packWidgets,
  readingOrder,
  WIDGET_GRID,
  WIDGET_PLACE,
  widgetCell,
} from "../dashboards/widget-layout";
import { figurePicks } from "../dashboards/figure-picks";
import { TextWidget } from "../dashboards/text-widget";
import {
  CopyFollowed,
  FiguresButtons,
  FiguresReadAt,
  NotReadSince,
} from "../dashboards/figures-read";
import { READ_AGAIN, READ_FIGURE } from "../dashboards/read-again";
import { configString } from "../dashboards/widget-form-model";
import { widgetFault } from "../dashboards/widget-view";
import { AboutButton } from "../shell/about-dialog";
import { useToday } from "../views/use-clock";
import { READER_DAY } from "../views/view-days";
import { TIME_ZONE } from "./link-rows";
import { ASK_LINK, ShareOpened, useShareAccess } from "./share-access";

const NO_CHOICES: DashboardChoices = {};

type OpenedDashboard = Extract<
  RouterOutputs["share"]["openDashboard"],
  { locked: false }
>;
type LinkWidget = OpenedDashboard["widgets"][number];

export function PublicDashboard({
  token,
  choices: chosen,
}: {
  token: string;
  /** What its visitor chose in its filters, as the address keeps it. */
  choices: DashboardChoices | undefined;
}) {
  const choices = chosen ?? NO_CHOICES;
  const api = useTRPC();
  const share = useShareAccess(token);
  const navigate = useNavigate();
  const opened = useQuery({
    ...api.share.openDashboard.queryOptions({ token, access: share.granted }),
    ...ASK_LINK,
    // Nothing is written on it, as on a form's: a screen left on it follows
    // what its dashboard becomes, the texts it holds included.
    refetchInterval: READ_AGAIN.refetchInterval,
  });
  usePageTab(
    opened.data?.locked === false ? opened.data.dashboard.name : undefined,
  );
  /** In the address, in place of what it held: going back leaves the page. */
  const choose = (filters: DashboardChoices | undefined) =>
    void navigate({
      to: "/s/d/$token",
      params: { token },
      search: { filters },
      replace: true,
    });
  return (
    <ShareOpened
      opened={opened}
      share={share}
      unlock={() =>
        share.unlock((password) =>
          trpc.share.unlockDashboard.mutate({ token, password }),
        )
      }
    >
      {(data, access) => (
        <LinkedDashboard
          token={token}
          access={access}
          data={data}
          choices={choices}
          onChoose={choose}
          onRead={() => void opened.refetch()}
        />
      )}
    </ShareOpened>
  );
}

function LinkedDashboard({
  token,
  access,
  data,
  choices,
  onChoose,
  onRead,
}: {
  token: string;
  access: string | undefined;
  data: OpenedDashboard;
  choices: DashboardChoices;
  onChoose: (choices: DashboardChoices | undefined) => void;
  /** Its figures are read again: so is what holds them. */
  onRead: () => void;
}) {
  const { t } = useLingui();
  const { framed, page } = useFramedPage();
  const { dashboard, partial } = data;
  // A link's fields say how a value is written, and nothing they are of.
  const tables = data.tables as unknown as readonly ReadTable[];
  // Where some are left out, the others close the gap.
  const widgets = useMemo(() => {
    const read = readingOrder(data.widgets);
    return partial ? packWidgets(read) : read;
  }, [data.widgets, partial]);
  const pick = (id: string, choice: DashboardChoice | undefined) =>
    onChoose(withChoice(choices, id, choice));
  return (
    <main ref={page} className={cn("flex flex-col", !framed && "h-screen")}>
      <header className="flex items-center gap-2 border-b border-border bg-card px-4 py-3">
        <InstanceMark className="h-6 w-6" named />
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-semibold">{dashboard.name}</h1>
          <FiguresReadAt />
          <CopyFollowed at={data.copiedAt} />
        </div>
        <FiguresButtons onRead={onRead} />
        <AboutButton />
      </header>
      {/* The figures scroll in a region of their own, which takes the
          keyboard: most hold nothing to focus. In a site's frame, that
          site's page scrolls them. */}
      <div
        role="region"
        aria-label={t`Figures`}
        tabIndex={framed ? undefined : 0} // NOSONAR: scrollable region takes the keyboard (a figure holds nothing to focus)
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:p-6"
      >
        <DashboardFilterBar
          baseId={null}
          filters={dashboard.filters}
          choices={choices}
          tables={tables}
          onChoose={pick}
          onClear={() => onChoose(undefined)}
        />
        <div className="@container">
          <div className={WIDGET_GRID}>
            {widgets.map((widget) =>
              widget.kind === "text" ? (
                <TextWidget key={widget.id} widget={widget} />
              ) : (
                <LinkedWidget
                  key={widget.id}
                  token={token}
                  access={access}
                  widget={widget}
                  tables={tables}
                  filters={dashboard.filters}
                  choices={choices}
                  onChoose={pick}
                />
              ),
            )}
          </div>
        </div>
        {widgets.length === 0 ? (
          <p className="p-10 text-center text-muted-foreground">
            {t`This dashboard has nothing to show here.`}
          </p>
        ) : null}
      </div>
    </main>
  );
}

function LinkedWidget({
  token,
  access,
  widget,
  tables,
  filters,
  choices,
  onChoose,
}: {
  token: string;
  access: string | undefined;
  widget: LinkWidget;
  tables: readonly ReadTable[];
  filters: readonly DashboardFilter[];
  choices: DashboardChoices;
  /** A group of one of its figures is chosen in a filter. */
  onChoose: (id: string, choice: DashboardChoice | undefined) => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const readId = configString(widget.config, "tableId");
  const columns: readonly CatalogColumn[] =
    tables.find((table) => table.id === readId)?.columns ?? [];
  const { apart } = dashboardFilterOn(filters, choices, {
    id: readId,
    fields: columns.map((column) => filteredField(column)),
    datedBy: figureDatedBy(widget),
  });
  // Only what says something of its rows: another filter chosen reads
  // nothing again.
  const heard = Object.fromEntries(
    filters.flatMap((filter) => {
      const choice = ownValue(choices, filter.id);
      return choice && !apart.includes(filter) ? [[filter.id, choice]] : [];
    }),
  );
  const data = useQuery({
    ...api.share.dashboardWidget.queryOptions(
      {
        token,
        access,
        widgetId: widget.id,
        choices: heard,
        timeZone: TIME_ZONE,
      },
      WHILE_SHOWN,
    ),
    ...READ_FIGURE,
    // Another choice: what was drawn stays, faded, until the new is there.
    placeholderData: keepPreviousData,
  });
  const picks = figurePicks({
    widget,
    tables,
    filters,
    choices,
    today: useToday(READER_DAY),
    weekStart: useWeekStart(),
    onChoose,
  });
  const shown = unreadable(data, answersLater) ? undefined : data.data;
  const gone = data.error
    ? widgetFault(reasonOf(data.error).code) !== null
    : false;
  return (
    <article
      className={cn(
        WIDGET_PLACE,
        "flex min-h-0 flex-col overflow-hidden rounded-sm border border-border bg-card",
      )}
      style={widgetCell(widget)}
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <WidgetKindIcon kind={widget.kind} />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
          {widget.title}
        </h2>
      </header>
      <div
        className={cn(
          "min-h-0 flex-1 p-3",
          data.isPlaceholderData && "opacity-60",
        )}
        aria-busy={data.isPlaceholderData || undefined}
      >
        {data.isLoading ? (
          <FigureAwaited />
        ) : shown ? (
          <WidgetFigure
            data={shown}
            title={widget.title}
            config={widget.config}
            tables={tables}
            picks={picks}
            awaited={data.isPlaceholderData}
          />
        ) : gone ? (
          // Its visitor restores nothing: they are not told what to.
          <p role="status" className="text-sm text-muted-foreground">
            {t`This figure can no longer be shown.`}
          </p>
        ) : (
          <FigureUnread
            error={data.error}
            trying={data.isFetching}
            onRetry={() => void data.refetch()}
          />
        )}
      </div>
      <NotReadSince read={data} />
      <NotFilteredBy filters={apart} />
    </article>
  );
}
