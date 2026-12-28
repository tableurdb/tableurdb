import {
  formWindowNeverOpens,
  rowError,
  rowFormat,
  rowHidden,
  visibleFormFields,
  ownValue,
} from "@tableurdb/core";
import {
  Button,
  cn,
  entityHeading,
  Loading,
  Select,
  SkeletonRows,
} from "@tableurdb/ui";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState, type SubmitEvent } from "react";
import { trpc, useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { CellValueView } from "../fields/cell-value";
import { formatClass } from "../table/cell-format";
import { calendarScale } from "../views/calendar-period";
import { formPrefill } from "../views/form-prefill";
import { formRedirectAfterSubmit } from "../views/form-redirect";
import { formFileUrl, sendFile } from "../../lib/send-file";
import type { FormConfig } from "../views/form-view";
import { editingOf } from "../fields/field-editing";
import { plural } from "@lingui/core/macro";
import { useSearch } from "../../lib/use-search";
import { useLingui } from "@lingui/react/macro";
import { reasonOf, refusedAs, useErrorText } from "../../lib/errors";
import { InstanceMark } from "../brand/instance-mark";
import { AboutButton } from "../shell/about-dialog";
import { SortHeader } from "../sort-header";
import { LoadFailed } from "../shell/load-failed";
import {
  copyGuard,
  type LinkRow,
  namedFields,
  RowFields,
  SearchField,
  TIME_ZONE,
  titleFieldOf,
} from "./link-rows";
import {
  GroupHeader,
  GroupLimit,
  useGroupedItems,
} from "../views/grouped-items";
import { useGroupWordsOf } from "../grid/group-words";
import { type GridItem, itemsRead } from "../grid/group-layout";
import { PublicCalendar } from "./public-calendar";
import { PublicKanban } from "./public-kanban";
import { ASK_LINK, ShareOpened, useShareAccess } from "./share-access";
import { useLocale } from "../../lib/i18n";
import { intlLocale } from "../../lib/format";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { usePageTab } from "../../lib/page-tab";
import { AnswerFields, AnswerSaved } from "../views/answer-fields";
import { answerLeftOut, FORM_TIME_ZONE } from "../views/form-answers";
import { focusFormField } from "../views/form-field";
import { fieldsRead } from "../table/filter-values";
import { useAnswers } from "../views/use-answers";
import { DraftNote } from "./draft-note";
import {
  draftStore,
  dropOldDrafts,
  forgetDraft,
  keepDraft,
  openDraft,
} from "./form-draft";
import { NO_PEOPLE } from "../../lib/people";

/**
 * What a form says in place of its fields outside the time it takes
 * answers: when it opens, or that it has closed, in the reader's own
 * words for a date. One that has closed takes no answer begun either.
 */
function FormClosed({
  token,
  window,
  form,
}: {
  token: string;
  window: "not_yet" | "ended";
  form: FormConfig;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  useEffect(() => {
    dropOldDrafts();
    if (window === "ended") forgetDraft(token);
  }, [token, window]);
  const said = (instant: string | undefined) =>
    instant === undefined
      ? undefined
      : new Date(instant).toLocaleString(intlLocale(locale), {
          dateStyle: "long",
          timeStyle: "short",
        });
  const opens = said(form.openFrom);
  // A window that never opens has no day it closed on.
  const closed = formWindowNeverOpens(form) ? undefined : said(form.openUntil);
  return (
    <p
      role="status"
      className="mt-6 rounded-sm border border-border bg-muted/40 p-4 text-sm"
    >
      {window === "not_yet"
        ? opens
          ? t`This form takes answers from ${{ when: opens }}.`
          : t`This form does not take answers yet.`
        : closed
          ? t`This form took answers until ${{ when: closed }}. It is closed.`
          : t`This form is closed.`}
    </p>
  );
}

function PublicForm({
  token,
  access,
  columns,
  form,
  visitor,
}: {
  token: string;
  access: string | undefined;
  columns: CatalogColumn[];
  form: FormConfig;
  /** Who is signed in, for a link kept to those who are. */
  visitor: string | null;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const client = useQueryClient();
  const { locale } = useLocale();
  const errorText = useErrorText();
  // A link may fill fields of the form, and hide the ones it fills; the
  // server checks the answer as if it had been typed.
  const [prefill] = useState(() =>
    formPrefill(
      window.location.search,
      columns.filter(
        (column) =>
          !form.fields?.length ||
          form.fields.some((field) => field.column === column.name),
      ),
    ),
  );
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // When the conditions are read, as one may count minutes from now, and the
  // fields the server hides by its own clock: both until the next answer.
  const [now, setNow] = useState(() => new Date());
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const fieldOf = (name: string) =>
    form.fields?.find((field) => field.column === name);
  const onDevice = form.keepOnDevice === true;
  const [draft, setDraft] = useState(() =>
    openDraft({ token, locale, given: prefill.values, columns }, onDevice),
  );
  const answers = useAnswers({
    given: prefill.values,
    begun: draft?.answers,
    hidden: prefill.hidden,
    locale,
    // What the last try said is old.
    onAnswer: () => {
      setError("");
      setNow(new Date());
      setHidden([]);
    },
  });
  const { values } = answers;
  useEffect(() => {
    keepDraft(
      draftStore(onDevice),
      { token, locale, given: prefill.values, columns },
      values,
    );
  }, [values, onDevice, token, locale, prefill.values, columns]);
  const forget = () => {
    forgetDraft(token);
    setDraft(undefined);
  };
  // Fields hidden by their condition are not shown, required, or sent;
  // the server decides the same way.
  const usableAt = (moment: Date) => {
    const visible = new Set(
      visibleFormFields(
        form.fields?.length
          ? form.fields.map((field) =>
              hidden.includes(field.column)
                ? { ...field, hidden: true }
                : field,
            )
          : columns.map((column) => ({ column: column.name })),
        answers.values,
        { ...fieldsRead(columns), timeZone: FORM_TIME_ZONE, now: moment },
      ),
    );
    // Nobody's people are shown to a stranger: a link asks for none.
    return columns
      .filter(
        (column) =>
          editingOf(column.fieldType).by !== "people" &&
          visible.has(column.name),
      )
      .map((column) => {
        const field = fieldOf(column.name);
        return {
          column,
          label: field?.label || column.label,
          description: field?.description || column.description,
          required: field?.required === true,
        };
      });
  };
  const usable = usableAt(now);
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    setError("");
    const sentAt = new Date();
    setNow(sentAt);
    const asked = usableAt(sentAt);
    const left = answerLeftOut(usable, asked, answers.values);
    if (left) {
      setError(errorText({ code: "form_field_hidden", detail: left.label }));
      return;
    }
    // A field the link fills and hides is not drawn: it is said at the foot.
    const out = answers.read(asked, setError);
    if (!out) return;
    setBusy(true);
    try {
      await trpc.share.submit.mutate({
        token,
        access,
        values: out as never,
        timeZone: FORM_TIME_ZONE,
      });
      forget();
      if (formRedirectAfterSubmit(form.redirectUrl)) return;
      setDone(true);
      setHidden([]);
      answers.clear();
    } catch (cause) {
      // Signed out meanwhile: the page asks them to sign in, and what they
      // answered waits for them as any answer begun does.
      if (refusedAs(cause, "share_signed_out")) {
        void client.invalidateQueries(api.share.open.queryFilter({ token }));
      }
      const { code, field } = reasonOf(cause);
      if (code === "form_field_hidden" && field) {
        setNow(new Date());
        setHidden((current) => [...current, field]);
      }
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const drawn = usable.filter(({ column }) => !prefill.hidden.has(column.name));
  if (done) {
    return (
      <AnswerSaved
        form={form}
        className="py-10"
        onAnother={() => setDone(false)}
      />
    );
  }
  if (drawn.length === 0 && prefill.hidden.size === 0) {
    return (
      <p role="status" className="mt-6 text-sm text-muted-foreground">
        {t`This form asks nothing of a visitor.`}
      </p>
    );
  }
  const note = (
    <DraftNote
      draft={draft}
      onDevice={onDevice}
      answered={answers.changed}
      onStartOver={() => {
        forget();
        answers.clear();
        setError("");
        const first = drawn[0]?.column.name;
        // Once the dialog has given the keyboard back.
        if (first) setTimeout(() => focusFormField(first), 50);
      }}
    />
  );
  // One that comes with the first answer goes under the fields: above, it
  // would push them away from whoever is filling them.
  const noteFirst = draft !== undefined || onDevice;
  return (
    <form className="mt-6 flex flex-col gap-4" noValidate onSubmit={submit}>
      {visitor === null ? null : (
        <p className="text-sm text-muted-foreground">
          {t`You answer as ${{ name: visitor }}: your answer is recorded under this name.`}
        </p>
      )}
      {noteFirst ? note : null}
      <AnswerFields
        asked={drawn}
        answers={answers}
        people={NO_PEOPLE}
        labelClassName="text-sm text-foreground"
        links={{
          key: ["form-links", token],
          read: async (column, asked) => {
            const { rows } = await trpc.share.linkRows.query({
              token,
              access,
              column: column.name,
              ...asked,
            });
            return rows;
          },
        }}
        send={(column, file) =>
          sendFile(
            formFileUrl(token, column.name),
            file,
            access ? { "x-share-access": access } : undefined,
          )
        }
      />
      {noteFirst ? null : note}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button
        type="submit"
        disabled={busy || answers.sending}
        className="self-start"
      >
        {form.submitLabel || t`Submit`}
      </Button>
    </form>
  );
}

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
  const titleField = titleFieldOf(columns, titleColumn);
  const detailColumns = cardFields?.length
    ? namedFields(columns, cardFields).filter((column) => column !== titleField)
    : columns
        .filter((column) => column !== titleField)
        .slice(0, allFields ? undefined : CARD_FIELDS);
  // What a card leaves out, the visitor can ask for: nothing opens a row.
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
  );
  const drawn = itemsRead(items, list.length);
  const words = useGroupWordsOf(columns, {
    locale,
    people: NO_PEOPLE,
    states: [],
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
        className="rounded-sm border border-border bg-card p-3"
      >
        {titleField ? (
          // On a phone a card's name goes on to a second line
          // before it is cut.
          <p
            className={cn(
              "font-medium",
              narrow ? "line-clamp-2 break-words" : "truncate",
              formatClass(rowFormat(row, titleField.name)),
            )}
          >
            <CellValueView
              value={ownValue(row, titleField.name)}
              error={rowError(row, titleField.name)}
              column={titleField}
              locale={locale}
              people={NO_PEOPLE}
              wrap={narrow}
            />
          </p>
        ) : null}
        <RowFields row={row} columns={detailColumns} />
      </li>
    ) : null;
  const rowLine = (row: LinkRow | undefined) =>
    row ? (
      <tr key={String(row.id)} className="hover:bg-muted/50">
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
          keyboard: cards hold nothing to focus, and scrolled only under
          a pointer. */}
      <div
        role="region"
        aria-label={t`Rows`}
        tabIndex={0} // NOSONAR: scrollable region takes the keyboard (cards hold nothing to focus)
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
                      colSpan={columns.length}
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
    </div>
  );
}

export function PublicView({ token }: { token: string }) {
  const api = useTRPC();
  const share = useShareAccess(token);
  const opened = useQuery({
    ...api.share.open.queryOptions({ token, access: share.granted }),
    ...ASK_LINK,
  });
  // A visitor's tab says which link it holds, as a signed-in page's does.
  const held = opened.data?.locked === false ? opened.data : undefined;
  usePageTab(
    held?.view.config.form?.title || held?.view.name,
    held?.table.name,
  );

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
        return (
          <main className="flex h-screen flex-col">
            <header className="flex items-center gap-2 border-b border-border bg-card px-4 py-3">
              <InstanceMark className="h-6 w-6" named />
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">
                  {data.table.name}
                </p>
                <h1 className="truncate font-semibold">{data.view.name}</h1>
              </div>
              <AboutButton />
            </header>
            {viewType === "form" ? (
              <div className="flex-1 overflow-y-auto bg-muted/40 p-3 sm:p-6">
                <div className="mx-auto max-w-xl rounded-sm border border-border bg-card p-4 sm:p-6">
                  <h2 className={entityHeading()}>
                    {config.form?.title || data.view.name}
                  </h2>
                  {config.form?.description ? (
                    <p className="mt-2 text-sm text-muted-foreground">
                      {config.form.description}
                    </p>
                  ) : null}
                  {data.view.window === "open" ? (
                    <PublicForm
                      token={token}
                      access={access}
                      columns={columns}
                      form={config.form ?? {}}
                      visitor={data.visitor}
                    />
                  ) : (
                    <FormClosed
                      token={token}
                      window={data.view.window}
                      form={config.form ?? {}}
                    />
                  )}
                </div>
              </div>
            ) : data.view.calendar ? (
              // A calendar whose link shows its dates is drawn as one.
              <PublicCalendar
                token={token}
                access={access}
                columns={columns}
                calendar={data.view.calendar}
                opensAt={calendarScale(config.calendarScale)}
                allowCopy={data.allowCopy}
                titleColumn={config.titleColumn}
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
