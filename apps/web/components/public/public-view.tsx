import { rowError, rowFormat, rowHidden, ownValue } from "@tableurdb/core";
import {
  Button,
  cn,
  entityHeading,
  Loading,
  Select,
  SkeletonRows,
  textLink,
  Tooltip,
} from "@tableurdb/ui";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Maximize2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { trpc, useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { CellValueView } from "../fields/cell-value";
import { formatClass } from "../table/cell-format";
import { calendarScale } from "../views/calendar-period";
import { CardOpener } from "../views/card-opener";
import { timelineScale } from "../views/timeline-period";
import { plural } from "@lingui/core/macro";
import { useSearch } from "../../lib/use-search";
import { useLingui } from "@lingui/react/macro";
import { InstanceMark, useInstanceIdentity } from "../brand/instance-mark";
import { AboutButton } from "../shell/about-dialog";
import { SortHeader } from "../sort-header";
import { LoadFailed } from "../shell/load-failed";
import {
  copyGuard,
  type LinkRow,
  namedFields,
  OpenedRow,
  RowFields,
  SearchField,
  TIME_ZONE,
  useRowNames,
} from "./link-rows";
import {
  GroupHeader,
  GroupLimit,
  useGroupedItems,
} from "../views/grouped-items";
import { useGroupWordsOf } from "../grid/group-words";
import { type GridItem, itemsRead } from "../grid/group-layout";
import { PublicCalendar } from "./public-calendar";
import { FormClosed, PublicForm } from "./public-form";
import { PublicKanban } from "./public-kanban";
import { PublicTimeline } from "./public-timeline";
import { ASK_LINK, ShareOpened, useShareAccess } from "./share-access";
import { refusedAs, useErrorText } from "../../lib/errors";
import { useLocale } from "../../lib/i18n";
import { LargestFile } from "../../lib/largest-file";
import { useFramedPage } from "../../lib/framed-page";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { usePageTab } from "../../lib/page-tab";
import { NO_PEOPLE } from "../../lib/people";

/** The order a visitor chose for a link's rows, if any. */
type RowsOrder = { column: string; direction: "asc" | "desc" } | null;

/**
 * The order of a link's cards, which have no heading to sort by: a
 * field, then its direction, or the view's own order.
 */
function CardsOrder(props: {
  columns: readonly CatalogColumn[];
  order: RowsOrder;
  onOrder: (order: RowsOrder) => void;
}) {
  const { t } = useLingui();
  const { order, onOrder } = props;
  return (
    <div className="flex min-w-0 items-center gap-1.5 max-md:basis-full">
      <Select
        aria-label={t`Sort`}
        className="h-8 min-w-0 max-md:flex-1"
        value={order?.column ?? ""}
        onChange={(event) => {
          const column = event.target.value;
          onOrder(
            column ? { column, direction: order?.direction ?? "asc" } : null,
          );
        }}
      >
        <option value="">{t`The view's order`}</option>
        {props.columns.map((column) => (
          <option key={column.name} value={column.name}>
            {column.label}
          </option>
        ))}
      </Select>
      {order ? (
        <Select
          aria-label={t`Order`}
          className="h-8 w-28 shrink-0"
          value={order.direction}
          onChange={(event) =>
            onOrder({
              column: order.column,
              direction: event.target.value === "desc" ? "desc" : "asc",
            })
          }
        >
          <option value="asc">{t`A → Z`}</option>
          <option value="desc">{t`Z → A`}</option>
        </Select>
      ) : null}
    </div>
  );
}

/** A header's place among the lines drawn; a row is named by its id. */
function itemKey(item: GridItem): string {
  return item.type === "group" ? `group-${item.key}` : item.type;
}

/** No table: the disabled query of a view's link names none. */
const NO_TABLE = "00000000-0000-0000-0000-000000000000";

/** How many fields a card shows beside its title, until more are asked for. */
const CARD_FIELDS = 5;

/**
 * A link's rows, read-only: a view's, or, with `tableId`, one table of a
 * base's link (ROADMAP row 93).
 */
export function PublicRows({
  token,
  access,
  tableId,
  columns,
  allowCopy,
  cards,
  titleColumn,
  cardFields,
}: {
  token: string;
  access: string | undefined;
  tableId?: string;
  columns: CatalogColumn[];
  allowCopy: boolean;
  cards: boolean;
  titleColumn?: string;
  cardFields?: string[];
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const api = useTRPC();
  const [limit, setLimit] = useState(100);
  const [order, setOrder] = useState<RowsOrder>(null);
  // A phone has no room for a grid's columns: its rows are cards, as in
  // the app.
  const narrow = useNarrowScreen();
  const asCards = cards || narrow;
  const [allFields, setAllFields] = useState(false);
  const { typed: search, setTyped: setSearch, asked: debounced } = useSearch();
  const page = {
    token,
    access,
    limit,
    offset: 0,
    search: debounced || undefined,
    timeZone: TIME_ZONE,
    sort: order ? [order] : undefined,
  };
  // The rows shown stay while others are read: the next hundred, another
  // order, what a search finds. The list went back to its top otherwise.
  const viewRows = useQuery({
    ...api.share.rows.queryOptions(page),
    enabled: !tableId,
    placeholderData: keepPreviousData,
  });
  const baseRows = useQuery({
    ...api.share.baseRows.queryOptions({
      ...page,
      tableId: tableId ?? NO_TABLE,
    }),
    enabled: Boolean(tableId),
    placeholderData: keepPreviousData,
  });
  const rows = tableId ? baseRows : viewRows;
  const { titleField, title, titleFormat } = useRowNames(columns, titleColumn);
  const [opened, setOpened] = useState<LinkRow | null>(null);
  const detailColumns = cardFields?.length
    ? namedFields(columns, cardFields).filter((column) => column !== titleField)
    : columns
        .filter((column) => column !== titleField)
        .slice(0, allFields ? undefined : CARD_FIELDS);
  // What a card leaves out, the visitor can ask for on all of them at once.
  const more = cardFields?.length
    ? 0
    : columns.length - (titleField ? 1 : 0) - CARD_FIELDS;
  const list = rows.data?.rows ?? [];
  // A grid's or a gallery's rows are told group by group, as the view's
  // maker sees them.
  const { items, collapsed, toggle } = useGroupedItems(
    {
      rows: list,
      rowAt: (index) => list[index],
      total: list.length,
      groups: viewRows.data?.groups ?? [],
      allColumns: columns,
      canAdd: false,
    },
    (viewRows.data?.groupBy ?? []).map((column) => ({ column })),
    undefined,
  );
  const drawn = itemsRead(items, list.length);
  const words = useGroupWordsOf(columns, {
    locale,
    people: NO_PEOPLE,
  });
  const header = (item: GridItem) =>
    item.type === "group" ? (
      <GroupHeader
        group={item}
        title={words.title(item)}
        collapsed={collapsed.has(item.key)}
        onToggle={() => toggle(item.key)}
      />
    ) : (
      <GroupLimit searched />
    );
  const rowCard = (row: LinkRow | undefined) =>
    row ? (
      <li
        key={String(row.id)}
        className="relative rounded-sm border border-border bg-card p-3 hover:border-strong-border"
      >
        <CardOpener
          name={title(row)}
          onOpen={() => setOpened(row)}
          className={titleFormat(row)}
          twoLines={narrow}
        />
        {/* A link among the fields stands above the button that covers the
            card, tall enough to be pointed at. */}
        <div className="[&_a]:relative [&_a]:py-1">
          <RowFields row={row} columns={detailColumns} />
        </div>
      </li>
    ) : null;
  const rowLine = (row: LinkRow | undefined) =>
    row ? (
      <tr key={String(row.id)} className="hover:bg-muted/50">
        <td className="border-r border-b border-border px-1">
          <Tooltip content={t`Open the row`}>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              aria-label={t`Open the row`}
              onClick={() => setOpened(row)}
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </Tooltip>
        </td>
        {columns.map((column) => (
          <td
            key={column.name}
            data-column={column.name}
            className={cn(
              "max-w-80 border-r border-b border-border px-3 py-1.5",
              formatClass(rowFormat(row, column.name)),
            )}
          >
            <div
              className={cn(
                "flex min-w-0",
                column.kind === "number" && "justify-end",
              )}
            >
              {rowHidden(row, column.name) ? (
                <span className="text-xs text-muted-foreground">
                  {t`Hidden`}
                </span>
              ) : (
                <CellValueView
                  value={ownValue(row, column.name)}
                  error={rowError(row, column.name)}
                  column={column}
                  locale={locale}
                  people={NO_PEOPLE}
                  search={debounced}
                />
              )}
            </div>
          </td>
        ))}
      </tr>
    ) : null;
  const guard = copyGuard(allowCopy);
  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col", guard.className)}
      onCopy={guard.onCopy}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2">
        <SearchField value={search} onChange={setSearch} />
        {rows.data ? (
          <span className="text-xs text-muted-foreground">
            {plural(rows.data.total, { one: "# row", other: "# rows" })}
          </span>
        ) : null}
        {asCards ? (
          <CardsOrder columns={columns} order={order} onOrder={setOrder} />
        ) : null}
        {asCards && more > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={allFields}
            onClick={() => setAllFields((all) => !all)}
          >
            {t`Every field`}
          </Button>
        ) : null}
      </div>
      {/* The rows scroll in a region of their own, which takes the
          keyboard: from card to card, it goes one at a time. */}
      <div
        role="region"
        aria-label={t`Rows`}
        tabIndex={0} // NOSONAR: scrollable region takes the keyboard
        className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {asCards ? (
          <ul
            className={cn(
              "grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-4",
              list.length > 0 && "p-4",
            )}
          >
            {drawn.map((item) =>
              item.type === "row" ? (
                rowCard(list[item.index])
              ) : (
                <li key={itemKey(item)} className="col-span-full">
                  {header(item)}
                </li>
              ),
            )}
          </ul>
        ) : (
          <table className="w-max min-w-full border-collapse text-sm">
            <thead className="sticky top-0 z-header bg-muted">
              <tr>
                <th scope="col" className="w-9 border-r border-b border-border">
                  <span className="sr-only">{t`Open the row`}</span>
                </th>
                {columns.map((column) => (
                  <SortHeader
                    key={column.name}
                    label={column.label}
                    active={order?.column === column.name}
                    descending={
                      order?.column === column.name &&
                      order.direction === "desc"
                    }
                    align={column.kind === "number" ? "right" : "left"}
                    className="border-r border-b border-border px-3 py-2 text-left text-xs font-medium whitespace-nowrap"
                    onSort={() =>
                      setOrder((current) =>
                        current?.column === column.name
                          ? {
                              column: column.name,
                              direction:
                                current.direction === "asc" ? "desc" : "asc",
                            }
                          : { column: column.name, direction: "asc" },
                      )
                    }
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {drawn.map((item) =>
                item.type === "row" ? (
                  rowLine(list[item.index])
                ) : (
                  <tr key={itemKey(item)}>
                    <td
                      colSpan={columns.length + 1}
                      className="border-b border-border bg-muted/40 px-3"
                    >
                      {/* Kept in sight when the fields scroll sideways. */}
                      <div className="sticky left-3 w-fit max-w-[calc(100vw-1.5rem)]">
                        {header(item)}
                      </div>
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        )}
        {rows.isLoading ? (
          <Loading className="p-3">
            <SkeletonRows rows={8} columns={5} />
          </Loading>
        ) : null}
        {rows.isError && !rows.data ? (
          <LoadFailed error={rows.error} part />
        ) : null}
        {!rows.isLoading && !rows.isError && rows.data && list.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            {debounced
              ? t`No row matches this search.`
              : t`No rows in this view.`}
          </p>
        ) : null}
        {rows.data && list.length < rows.data.total ? (
          <div className="flex justify-center p-4">
            {limit >= 1000 ? (
              <p className="text-sm text-muted-foreground">
                {t`Only the first 1,000 rows are shown.`}
              </p>
            ) : (
              <Button
                variant="outline"
                aria-busy={rows.isPlaceholderData}
                onClick={() =>
                  setLimit((current) => Math.min(1000, current + 100))
                }
              >
                {t`Show more`}
              </Button>
            )}
          </div>
        ) : null}
      </div>
      {opened ? (
        <OpenedRow
          row={opened}
          title={title(opened)}
          titleField={titleField}
          columns={columns}
          allowCopy={allowCopy}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </div>
  );
}

/** The sheet a form is drawn on. */
const SHEET =
  "mx-auto max-w-xl rounded-sm border border-border bg-card p-4 sm:p-6";

/**
 * A form as its visitors read it: its title, and nothing of the names its
 * table and its view have for who works in them. In a site's frame it is a
 * part of that site's page, and says under it whose form it is.
 */
function FormPage({
  title,
  description,
  children,
}: {
  title: string;
  description: string | undefined;
  children: ReactNode;
}) {
  const { framed, page } = useFramedPage("clear");
  const { name } = useInstanceIdentity();
  const said = (
    <>
      <h1 className={entityHeading()}>{title}</h1>
      {description ? (
        <p className="mt-2 text-sm whitespace-pre-line text-muted-foreground">
          {description}
        </p>
      ) : null}
      {children}
    </>
  );
  if (framed) {
    return (
      <main ref={page} className={SHEET}>
        {said}
        <footer className="mt-6 flex items-center gap-2 border-t border-border pt-2">
          <InstanceMark className="h-4 w-4" />
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {name}
          </span>
          <AboutButton />
        </footer>
      </main>
    );
  }
  return (
    <main className="flex h-screen flex-col">
      <header className="flex items-center gap-2 border-b border-border bg-card px-4 py-3">
        <InstanceMark className="h-6 w-6" />
        <span className="min-w-0 truncate font-semibold">{name}</span>
        <AboutButton />
      </header>
      <div className="flex-1 overflow-y-auto bg-muted/40 p-3 sm:p-6">
        <div className={SHEET}>{said}</div>
      </div>
    </main>
  );
}

/** Said to whoever comes back to correct an answer that no longer may be. */
function AnswerSettled({ token, error }: { token: string; error: unknown }) {
  const { t } = useLingui();
  const errorText = useErrorText();
  return (
    <main className="flex h-screen flex-col items-center justify-center gap-3 p-10 text-center">
      <p role="status" className="text-muted-foreground">
        {errorText(error)}
      </p>
      <Link
        className={textLink("text-sm")}
        to="/s/$token"
        params={{ token }}
        // With what the link fills in and hides.
        search={(asked) => ({ ...asked, correct: undefined })}
      >
        {t`Open the form`}
      </Link>
    </main>
  );
}

export function PublicView({
  token,
  answer,
}: {
  token: string;
  /** The answer to a form being corrected, by its key (ADR 0308). */
  answer: string | undefined;
}) {
  const api = useTRPC();
  const share = useShareAccess(token);
  const opened = useQuery({
    ...api.share.open.queryOptions({ token, access: share.granted, answer }),
    ...ASK_LINK,
  });
  // The answer it corrects changes as it is sent: whoever leaves its page and
  // comes back there reads it anew.
  const client = useQueryClient();
  useEffect(() => {
    if (answer === undefined) return;
    return () =>
      client.removeQueries(api.share.open.queryFilter({ token, answer }));
  }, [api, client, token, answer]);
  // A visitor's tab says which link it holds, as a signed-in page's does.
  const held = opened.data?.locked === false ? opened.data : undefined;
  usePageTab(held?.view.name, held?.table?.name);
  // Read again under an answer being corrected, it leaves the page as it is.
  if (!opened.data && refusedAs(opened.error, "answer_settled")) {
    return <AnswerSettled token={token} error={opened.error} />;
  }

  return (
    <ShareOpened
      opened={opened}
      share={share}
      unlock={() =>
        share.unlock((password) =>
          trpc.share.unlock.mutate({ token, password }),
        )
      }
    >
      {(data, access) => {
        const columns = data.columns as unknown as CatalogColumn[];
        const viewType = data.view.viewType;
        const { config } = data.view;
        if (viewType === "form") {
          const form = config.form ?? {};
          return (
            <FormPage title={data.view.name} description={form.description}>
              {data.view.window === "open" ? (
                <LargestFile value={data.largestFile ?? undefined}>
                  <PublicForm
                    token={token}
                    access={access}
                    answer={answer}
                    columns={columns}
                    form={form}
                    visitor={data.visitor}
                    row={data.row}
                  />
                </LargestFile>
              ) : (
                <FormClosed
                  token={answer ?? token}
                  window={data.view.window}
                  form={form}
                />
              )}
            </FormPage>
          );
        }
        return (
          <main className="flex h-screen flex-col">
            <header className="flex items-center gap-2 border-b border-border bg-card px-4 py-3">
              <InstanceMark className="h-6 w-6" named />
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">
                  {data.table?.name}
                </p>
                <h1 className="truncate font-semibold">{data.view.name}</h1>
              </div>
              <AboutButton />
            </header>
            {data.view.calendar ? (
              // A calendar whose link shows its dates is drawn as one.
              <PublicCalendar
                token={token}
                access={access}
                columns={columns}
                calendar={data.view.calendar}
                opensAt={calendarScale(config.calendarScale)}
                hidesWeekends={config.hideWeekends === true}
                allowCopy={data.allowCopy}
                titleColumn={config.titleColumn}
                cardFields={config.cardFields}
              />
            ) : data.view.timeline ? (
              // So is a timeline, on its axis.
              <PublicTimeline
                token={token}
                access={access}
                columns={columns}
                timeline={data.view.timeline}
                opensAt={timelineScale(config.timelineScale)}
                allowCopy={data.allowCopy}
                titleColumn={config.titleColumn}
                cardFields={config.cardFields}
                dependency={config.dependencyColumn}
              />
            ) : data.view.kanban ? (
              // A kanban whose link shows the field it stacks by is
              // drawn as its board.
              <PublicKanban
                token={token}
                access={access}
                columns={columns}
                kanban={data.view.kanban}
                allowCopy={data.allowCopy}
                titleColumn={config.titleColumn}
                cardFields={config.cardFields}
              />
            ) : (
              <PublicRows
                token={token}
                access={access}
                columns={columns}
                allowCopy={data.allowCopy}
                cards={viewType !== "grid"}
                titleColumn={config.titleColumn}
                cardFields={config.cardFields}
              />
            )}
          </main>
        );
      }}
    </ShareOpened>
  );
}
