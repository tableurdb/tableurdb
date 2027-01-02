/**
 * The form that adds a widget to a dashboard, or changes one: its title,
 * its kind, the table and view it reads, and what it measures and how
 * it groups. What each list shows, and what is saved, is the model's
 * (`widget-form-model.ts`).
 */
import {
  EXTENSION_OPTION_CHARS,
  MAX_CHART_CATEGORIES,
  MAX_HISTOGRAM_BINS,
  ownValue,
  sameDocument,
  NAME_CHARS,
  type InstalledExtension,
  WIDGET_TEXT_CHARS,
} from "@tableurdb/core";
import {
  Button,
  cn,
  DialogDraft,
  Input,
  Label,
  Select,
  Spinner,
  Textarea,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AGGREGATE_LABELS } from "../../lib/aggregate-labels";
import type { CatalogColumn } from "../../lib/types";
import { raw } from "../../lib/known-text";
import { useRefusedText } from "../../lib/cell-reading";
import { useLocale } from "../../lib/i18n";
import { useBegunForm, useKeptForm } from "../../lib/kept-form";
import { useCatalog } from "../../lib/session";
import { useTRPC } from "../../lib/trpc";
import { SavedMeanwhile, useAsking } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import {
  choiceOf,
  configString,
  isChartStyle,
  isWidgetKind,
  shownChoices,
  suggestedTitle,
  widgetConfig,
  widgetSavable,
  type WidgetChoice,
  type WidgetDraft,
  type WidgetShown,
} from "./widget-form-model";
import { goalWritten, measuresDuration } from "@tableurdb/core";
import { goalRefusal, goalText } from "./figure-goal";
import { PeriodOptions } from "./period-options";
import { measuredColumn, widgetViews } from "./widget-view";

/** The measures the form offers; another, set elsewhere, is listed too. */
const OFFERED_MEASURES = new Set([
  "count_all",
  "count_filled",
  "sum",
  "avg",
  "min",
  "max",
  "last",
]);

type Choose = (change: Partial<WidgetChoice>) => void;

/** What a widget's form held when the session ended under it. */
type BegunWidget = {
  opened: { widget: WidgetDraft | null; choice: WidgetChoice };
  choice: WidgetChoice;
};

export function WidgetForm(props: {
  baseId: string;
  mode: "add" | "edit";
  initial: WidgetDraft | null;
  /** Saves it in place of what the form was opened on. */
  onSubmit: (draft: WidgetDraft, opened: WidgetDraft | null) => Promise<void>;
  /** The widget as it is now, whoever saved it. */
  onRead: () => Promise<WidgetDraft | null>;
  /** Which form it is, for what the session ends under (`useKeptForm`). */
  form: string;
  /** The widget it is open on, which that keeps with it. */
  of: unknown;
}) {
  const { t } = useLingui();
  const { refusal, busy, ask } = useAsking();
  const catalog = useCatalog();
  const api = useTRPC();
  const tables =
    catalog.data?.find((item) => item.id === props.baseId)?.tables ?? [];
  const { locale } = useLocale();
  const startOn = (widget: WidgetDraft | null) => ({
    widget,
    choice: choiceOf(widget, tables[0]?.id ?? "", (goal) => {
      const config = widget?.config ?? {};
      return goalText(
        goal,
        measuresDuration(
          configString(config, "fn"),
          measuredColumn(tables, config),
        ),
        locale,
      );
    }),
  });
  const begun = useBegunForm(props.form) as BegunWidget | undefined;
  const [opened, setOpened] = useState(
    () => begun?.opened ?? startOn(props.initial),
  );
  const [choice, setChoice] = useState(begun?.choice ?? opened.choice);
  const changed = !sameDocument(choice, opened.choice);
  useKeptForm(
    props.form,
    changed ? { of: props.of, opened, choice } : undefined,
  );
  const choose: Choose = (change) =>
    setChoice((current) => ({ ...current, ...change }));
  const { kind, tableId } = choice;
  const isText = kind === "text";
  // What is made as a text stays one: nothing chosen for it serves another.
  const staysText = props.initial?.kind === "text";
  const columns = tables.find((item) => item.id === tableId)?.columns ?? [];
  const viewsQuery = useQuery({
    ...api.catalog.views.queryOptions({ tableId }),
    enabled: Boolean(tableId),
  });
  // Those every reader of the dashboard is given, that draw rows.
  const read = viewsQuery.data ? widgetViews(viewsQuery.data.views) : null;
  const views = read ?? [];
  // What the operator installed (ADR 0240): the kind is offered when
  // there is one, or on a widget that already draws one.
  const extensionsQuery = useQuery(
    api.dashboards.extensions.queryOptions({ baseId: props.baseId }),
  );
  const extensions = extensionsQuery.data?.extensions ?? [];
  const shown = shownChoices(choice, columns, read, extensions, locale);
  const suggested = suggestedTitle(choice, shown, {
    table: tables.find((item) => item.id === tableId)?.name ?? "",
    columns,
    views,
    measure: t(AGGREGATE_LABELS[shown.measure] ?? raw(shown.measure)),
    by: (table, field) => t`${table} by ${field}`,
  });

  /** Once someone else saved it, over theirs when `over` says so. */
  function submit(over = false) {
    if (!tableId && !isText) return;
    refusal.clear();
    if ((kind === "view_embed" || kind === "extension") && !shown.embedded) {
      refusal.show(t`Invalid view`);
      return;
    }
    const written = { kind, config: widgetConfig(choice, shown, columns) };
    // What the form reads the same is left as it was written: a period left
    // out is a day. Renamed alone, a widget is then no one's to refuse.
    const reads = (widget: WidgetDraft) =>
      startOn({ ...widget, title: "" }).choice;
    const was = opened.widget;
    const draft = {
      title: choice.title.trim() || suggested,
      ...(was && sameDocument(reads({ ...was, ...written }), reads(was))
        ? { kind: was.kind, config: was.config }
        : written),
    };
    void ask(async () =>
      props.onSubmit(draft, over ? await props.onRead() : opened.widget),
    );
  }

  const readTheirs = () =>
    void ask(async () => {
      const theirs = startOn(await props.onRead());
      refusal.clear();
      setOpened(theirs);
      setChoice(theirs.choice);
    });

  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogDraft changed={changed} />
      <div className="flex flex-col gap-1 sm:col-span-2">
        <Label htmlFor="widget-title">{t`Title`}</Label>
        <Input
          id="widget-title"
          value={choice.title}
          // Left blank, the title is the one shown here; a text says its own.
          placeholder={suggested}
          required={isText}
          maxLength={NAME_CHARS}
          onChange={(event) => choose({ title: event.target.value })}
        />
      </div>
      {staysText ? null : (
        <div className="flex flex-col gap-1">
          <Label htmlFor="widget-kind">{t`Type`}</Label>
          <Select
            id="widget-kind"
            value={kind}
            onChange={(event) => {
              const value = event.target.value;
              if (isWidgetKind(value)) choose({ kind: value });
            }}
          >
            <option value="metric">{t`Metric`}</option>
            <option value="chart">{t`Chart`}</option>
            <option value="pivot">{t`Pivot table`}</option>
            <option value="view_embed">{t`Embedded view`}</option>
            {extensions.length > 0 || opened.choice.kind === "extension" ? (
              <option value="extension">{t`Extension`}</option>
            ) : null}
            {props.initial === null ? (
              <option value="text">{t`Text`}</option>
            ) : null}
          </Select>
        </div>
      )}
      {isText ? (
        <TextFields text={choice.text} choose={choose} />
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <Label htmlFor="widget-table">{t`Table`}</Label>
            <Select
              id="widget-table"
              value={tableId}
              onChange={(event) =>
                choose({ tableId: event.target.value, viewId: "" })
              }
            >
              {tables.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          </div>
          {tables.length === 0 ? (
            <p className="text-sm text-muted-foreground sm:col-span-2">
              {t`This base has no table: a widget reads one.`}
            </p>
          ) : null}
          {viewsQuery.isError && !viewsQuery.data ? (
            <div className="sm:col-span-2">
              <LoadFailed error={viewsQuery.error} part />
            </div>
          ) : viewsQuery.isLoading ? (
            <p className="text-sm text-muted-foreground sm:col-span-2">
              {t`Loading`}
            </p>
          ) : null}
          {kind !== "view_embed" && kind !== "extension" ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="widget-view">{t`View (optional filter)`}</Label>
              <Select
                id="widget-view"
                value={shown.filterView}
                aria-describedby={
                  shown.viewGone ? "widget-view-gone" : undefined
                }
                onChange={(event) => choose({ viewId: event.target.value })}
              >
                <option value="">{t`Whole table`}</option>
                {views.map((view) => (
                  <option key={view.id} value={view.id}>
                    {view.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <Label htmlFor="widget-view">{t`View`}</Label>
              <Select
                id="widget-view"
                value={shown.embedded}
                aria-describedby={
                  shown.viewGone ? "widget-view-gone" : undefined
                }
                onChange={(event) => choose({ viewId: event.target.value })}
              >
                {views.map((view) => (
                  <option key={view.id} value={view.id}>
                    {view.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {shown.viewGone ? (
            <p
              id="widget-view-gone"
              role="status"
              className="text-xs text-warning sm:col-span-2"
            >
              {t`The view this widget read is no longer one a widget can read: it was deleted, or is someone's own. Saved, the widget reads what is chosen here.`}
            </p>
          ) : null}
          {kind === "metric" ? (
            <>
              <MeasureFields kind={kind} shown={shown} choose={choose} />
              <ComparedFields choice={choice} shown={shown} choose={choose} />
            </>
          ) : null}
          {kind === "chart" ? (
            <ChartFields choice={choice} shown={shown} choose={choose} />
          ) : null}
          {shown.takesGoal ? (
            <GoalFields
              choice={choice}
              shown={shown}
              column={columns.find(({ name }) => name === shown.measured)}
              choose={choose}
            />
          ) : null}
          {kind === "pivot" ? (
            <PivotFields choice={choice} shown={shown} choose={choose} />
          ) : null}
          {kind === "extension" ? (
            <ExtensionFields
              choice={choice}
              shown={shown}
              extensions={extensions}
              choose={choose}
            />
          ) : null}
        </>
      )}
      <SavedMeanwhile
        refusal={refusal}
        busy={busy}
        onMine={() => submit(true)}
        onTheirs={readTheirs}
        className="sm:col-span-2"
      />
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button
          type="submit"
          disabled={
            busy ||
            (!isText && !viewsQuery.data) ||
            !widgetSavable(choice, shown)
          }
        >
          {busy ? <Spinner /> : null}
          {props.mode === "add" ? t`Add` : t`Save`}
        </Button>
      </div>
    </form>
  );
}

/** What a text says under its title; the title alone, when it is left empty. */
function TextFields(props: { text: string; choose: Choose }) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-1 sm:col-span-2">
      <Label htmlFor="widget-text">{t`Text (optional)`}</Label>
      <Textarea
        id="widget-text"
        className="field-sizing-content max-h-80 min-h-28"
        maxLength={WIDGET_TEXT_CHARS}
        aria-describedby="widget-text-hint"
        value={props.text}
        onChange={(event) => props.choose({ text: event.target.value })}
      />
      <p id="widget-text-hint" className="text-xs text-muted-foreground">
        {t`Markdown is drawn: **bold**, a list with -, a link. Without a text, the title stands alone over the widgets under it.`}
      </p>
    </div>
  );
}

/**
 * Which extension a widget draws, the texts it asks for, and what it will
 * be given: said before the widget is saved.
 */
function ExtensionFields(props: {
  choice: WidgetChoice;
  shown: WidgetShown;
  extensions: readonly InstalledExtension[];
  choose: Choose;
}) {
  const { t } = useLingui();
  const { extension, extensionGone } = props.shown;
  if (!extension && extensionGone === null) {
    return (
      <p className="text-sm text-muted-foreground sm:col-span-2">
        {t`No extension is installed on this instance.`}
      </p>
    );
  }
  return (
    <>
      <div className="flex flex-col gap-1 sm:col-span-2">
        <Label htmlFor="widget-extension">{t`Extension`}</Label>
        <Select
          id="widget-extension"
          value={extension?.id ?? extensionGone ?? ""}
          aria-describedby="widget-extension-given"
          onChange={(event) =>
            props.choose({ extensionId: event.target.value })
          }
        >
          {extensionGone !== null ? (
            <option value={extensionGone}>
              {t`${extensionGone} (not installed)`}
            </option>
          ) : null}
          {props.extensions.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </Select>
        {extension?.description ? (
          <p className="text-sm text-muted-foreground">
            {extension.description}
          </p>
        ) : null}
        <p
          id="widget-extension-given"
          className="text-sm text-muted-foreground"
        >
          {!extension
            ? t`This extension is not installed on this instance. The widget keeps its settings, and draws it again once it is installed.`
            : extension.reads === "rows"
              ? t`It is given the rows of this view, with the fields the view shows, as each person looking at the dashboard may read them.`
              : t`It is given none of the base's rows.`}
        </p>
      </div>
      {(extension?.options ?? []).map((option) => (
        <div key={option.key} className="flex flex-col gap-1">
          <Label htmlFor={`widget-option-${option.key}`}>{option.label}</Label>
          <Input
            id={`widget-option-${option.key}`}
            value={ownValue(props.choice.options, option.key) ?? ""}
            maxLength={EXTENSION_OPTION_CHARS}
            aria-describedby={
              option.hint ? `widget-option-${option.key}-hint` : undefined
            }
            onChange={(event) =>
              props.choose({
                options: {
                  ...props.choice.options,
                  [option.key]: event.target.value,
                },
              })
            }
          />
          {option.hint ? (
            <p
              id={`widget-option-${option.key}-hint`}
              className="text-sm text-muted-foreground"
            >
              {option.hint}
            </p>
          ) : null}
        </div>
      ))}
    </>
  );
}

/** The measures a list offers, and the one chosen when it is another. */
function MeasureOptions(props: { chosen: string; addsUp?: boolean }) {
  const { t } = useLingui();
  const { chosen } = props;
  return (
    <>
      <option value="count_all">{t`Row count`}</option>
      <option value="count_filled">{t`Filled`}</option>
      <option value="sum">{t`Sum`}</option>
      {/* None of a step and those past it, nor of parts of one whole. */}
      {props.addsUp ? null : (
        <>
          <option value="avg">{t`Average`}</option>
          <option value="min">{t`Min`}</option>
          <option value="max">{t`Max`}</option>
        </>
      )}
      {/* A measure set outside this form is kept, by its name. */}
      {chosen === "" || OFFERED_MEASURES.has(chosen) ? null : (
        <option value={chosen}>
          {t(AGGREGATE_LABELS[chosen] ?? raw(chosen))}
        </option>
      )}
    </>
  );
}

/** A chart's second measure, and the field it reads. */
function SecondMeasureFields(props: { shown: WidgetShown; choose: Choose }) {
  const { t } = useLingui();
  const { shown, choose } = props;
  return (
    <>
      <div className="flex flex-col gap-1">
        <Label htmlFor="chart-second">{t`Second measure (optional)`}</Label>
        <Select
          id="chart-second"
          value={shown.second}
          aria-describedby="chart-second-hint"
          onChange={(event) => choose({ secondFn: event.target.value })}
        >
          <option value="">{t({ message: "None", context: "measure" })}</option>
          <MeasureOptions chosen={shown.second} />
        </Select>
        <p id="chart-second-hint" className="text-xs text-muted-foreground">
          {t`Both share a scale when they are in one unit, such as euros. Otherwise each has its own, one above the other.`}
        </p>
      </div>
      {shown.second !== "" && shown.second !== "count_all" ? (
        <FieldSelect
          id="chart-second-field"
          label={t`Second measured field`}
          value={shown.secondMeasured}
          fields={shown.secondFields}
          onChange={(secondColumn) => choose({ secondColumn })}
          hint={
            shown.noSecondToMeasure
              ? t`This table has no field this measure can read.`
              : undefined
          }
        />
      ) : null}
    </>
  );
}

/** What a figure, a chart and a pivot table measure: asked the same way of each. */
function MeasureFields(props: {
  kind: WidgetChoice["kind"];
  shown: WidgetShown;
  choose: Choose;
}) {
  const { t } = useLingui();
  const { shown, choose } = props;
  const { measure } = shown;
  return (
    <>
      <div className="flex flex-col gap-1">
        <Label htmlFor="widget-measure">{t`Measure`}</Label>
        <Select
          id="widget-measure"
          value={measure}
          onChange={(event) => choose({ fn: event.target.value })}
        >
          <MeasureOptions chosen={measure} addsUp={shown.addsUp} />
          {/* A figure's alone: a chart has no last value. */}
          {props.kind === "metric" ? (
            <option value="last">{t`Last value`}</option>
          ) : null}
        </Select>
      </div>
      {measure !== "count_all" ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor="widget-measured">{t`Measured field`}</Label>
          <Select
            id="widget-measured"
            value={shown.measured}
            aria-describedby={
              shown.nothingToMeasure ? "widget-measured-hint" : undefined
            }
            onChange={(event) => choose({ column: event.target.value })}
          >
            {shown.measurable.map((item) => (
              <option key={item.name} value={item.name}>
                {item.label}
              </option>
            ))}
          </Select>
          {shown.nothingToMeasure ? (
            <p
              id="widget-measured-hint"
              className="text-xs text-muted-foreground"
            >
              {t`This table has no field this measure can read.`}
            </p>
          ) : null}
        </div>
      ) : null}
      {shown.byLast ? (
        <div className="flex flex-col gap-1 sm:col-span-2">
          <Label htmlFor="widget-order">{t`Rows ordered by`}</Label>
          <Select
            id="widget-order"
            value={shown.orderedBy}
            aria-describedby="widget-order-hint"
            onChange={(event) => choose({ orderBy: event.target.value })}
          >
            {shown.ordering.map((item) => (
              <option key={item.name} value={item.name}>
                {item.label}
              </option>
            ))}
          </Select>
          <p id="widget-order-hint" className="text-xs text-muted-foreground">
            {shown.ordering.length === 0
              ? t`This table has no date or number field to put its rows in order.`
              : t`The last row is the one where this field is greatest and, of several, the one added last. A row where either field is empty is passed over.`}
          </p>
        </div>
      ) : null}
    </>
  );
}

/** The period a figure is of, and what it is compared with (ADR 0296). */
function ComparedFields(props: {
  choice: WidgetChoice;
  shown: WidgetShown;
  choose: Choose;
}) {
  const { t } = useLingui();
  const { choice, shown, choose } = props;
  const { figurePeriod } = shown;
  if (shown.dating.length === 0) return null;
  return (
    <>
      <div className="flex flex-col gap-1">
        <Label htmlFor="figure-period">{t`Period`}</Label>
        <Select
          id="figure-period"
          value={figurePeriod}
          aria-describedby="figure-period-hint"
          onChange={(event) => choose({ figurePeriod: event.target.value })}
        >
          <option value="">{t`Every date`}</option>
          <option value="day">{t`Today`}</option>
          <option value="week">{t`This week`}</option>
          <option value="month">{t`This month`}</option>
          <option value="quarter">{t`This quarter`}</option>
          <option value="year">{t`This year`}</option>
        </Select>
        <p id="figure-period-hint" className="text-xs text-muted-foreground">
          {figurePeriod === ""
            ? t`A figure of a period is compared with the one before.`
            : t`As far as today, beside the one before as far as the same day. What is chosen of this date in the dashboard's filters takes its place.`}
        </p>
      </div>
      {figurePeriod === "" ? null : (
        <>
          <FieldSelect
            id="figure-dated"
            label={t`Dated by`}
            value={shown.datedBy}
            fields={shown.dating}
            onChange={(datedBy) => choose({ datedBy })}
          />
          {figurePeriod === "year" ? null : (
            <div className="flex flex-col gap-1">
              <Label htmlFor="figure-against">{t`Compared with`}</Label>
              <Select
                id="figure-against"
                value={shown.against}
                onChange={(event) => choose({ against: event.target.value })}
              >
                <option value="">{t`The one before`}</option>
                <option value="year_before">{t`The same one a year before`}</option>
              </Select>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <Label htmlFor="figure-rise">{t`Going up is`}</Label>
            <Select
              id="figure-rise"
              value={choice.rise}
              onChange={(event) => choose({ rise: event.target.value })}
            >
              <option value="">{t`Neither good nor bad news`}</option>
              <option value="better">{t`Good news`}</option>
              <option value="worse">{t`Bad news`}</option>
            </Select>
          </div>
        </>
      )}
    </>
  );
}

/** What the figures are to reach, and what that is called (ADR 0299). */
function GoalFields(props: {
  choice: WidgetChoice;
  shown: WidgetShown;
  /** The field measured, which says how a goal is written. */
  column: CatalogColumn | undefined;
  choose: Choose;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const { choice, shown, column, choose } = props;
  const { goal, measure } = shown;
  const refusedText = useRefusedText();
  const refused =
    goal === undefined
      ? goalRefusal(choice.goal, shown.inDurations, locale)
      : undefined;
  const read =
    typeof goal === "string"
      ? goalWritten(goal, measure, column, locale)
      : null;
  return (
    <>
      <div className="flex flex-col gap-1">
        <Label htmlFor="widget-goal">{t`Goal (optional)`}</Label>
        <Input
          id="widget-goal"
          inputMode={shown.inDurations ? "text" : "decimal"}
          value={choice.goal}
          aria-invalid={goal === undefined}
          aria-describedby="widget-goal-hint"
          onChange={(event) => choose({ goal: event.target.value })}
        />
        <p
          id="widget-goal-hint"
          className={cn(
            "text-xs",
            goal === undefined ? "text-danger" : "text-muted-foreground",
          )}
        >
          {goal === undefined
            ? refused?.code === "ambiguous_point" ||
              refused?.code === "ambiguous_number"
              ? refusedText(t`Goal`, refused)
              : shown.inDurations
                ? t`Write a duration, such as 7:30, or leave it empty.`
                : t`Write a number, or leave it empty.`
            : read !== null
              ? t`Read as ${read}.`
              : choice.kind === "chart"
                ? t`A line across the chart, for each of its marks.`
                : shown.figurePeriod === ""
                  ? t`The figure says how much of it is reached.`
                  : t`To reach by the end of the period. The figure says how much of it is reached.`}
        </p>
      </div>
      {typeof goal === "string" ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor="widget-goal-name">{t`Name of the goal`}</Label>
          <Input
            id="widget-goal-name"
            value={choice.goalName}
            placeholder={t`Goal`}
            maxLength={NAME_CHARS}
            onChange={(event) => choose({ goalName: event.target.value })}
          />
        </div>
      ) : null}
    </>
  );
}

/** A chart's style, and what it counts in bins or groups and measures. */
function ChartFields(props: {
  choice: WidgetChoice;
  shown: WidgetShown;
  choose: Choose;
}) {
  const { t } = useLingui();
  const { choice, shown, choose } = props;
  const most = String(MAX_CHART_CATEGORIES);
  return (
    <>
      <div className="flex flex-col gap-1">
        <Label htmlFor="chart-style">{t`Style`}</Label>
        <Select
          id="chart-style"
          value={choice.chartType}
          onChange={(event) => {
            const value = event.target.value;
            if (isChartStyle(value)) choose({ chartType: value });
          }}
        >
          <option value="bar">{t`Columns`}</option>
          <option value="bar_horizontal">{t`Horizontal bars`}</option>
          <option value="line">{t`Line`}</option>
          <option value="area">{t`Area`}</option>
          <option value="pie">{t`Shares of the total`}</option>
          <option value="histogram">{t`Histogram`}</option>
          <option value="funnel">{t`Funnel`}</option>
        </Select>
      </div>
      {choice.chartType === "histogram" ? (
        <>
          <div className="flex flex-col gap-1">
            <Label htmlFor="chart-binned">{t`Number field`}</Label>
            <Select
              id="chart-binned"
              value={shown.binField}
              aria-describedby="chart-binned-hint"
              onChange={(event) => choose({ binned: event.target.value })}
            >
              {shown.binnable.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.label}
                </option>
              ))}
            </Select>
            <p id="chart-binned-hint" className="text-xs text-muted-foreground">
              {shown.binnable.length === 0
                ? t`This table has no number field to count in bins.`
                : t`Its rows are counted in equal bins, from the least value to the greatest.`}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="chart-bins">{t`Bins`}</Label>
            <Input
              id="chart-bins"
              type="number"
              inputMode="numeric"
              min={2}
              max={MAX_HISTOGRAM_BINS}
              step={1}
              required
              value={choice.bins}
              onChange={(event) => choose({ bins: event.target.value })}
            />
          </div>
        </>
      ) : (
        <>
          <MeasureFields kind={choice.kind} shown={shown} choose={choose} />
          {shown.takesSecond ? (
            <SecondMeasureFields shown={shown} choose={choose} />
          ) : null}
          <FieldSelect
            id="chart-group"
            label={shown.funnel ? t`Steps` : t`Group by`}
            value={shown.grouped}
            fields={shown.groupFields}
            onChange={(groupBy) => choose({ groupBy })}
            hint={
              !shown.funnel
                ? undefined
                : shown.groupFields.length === 0
                  ? t`This table has no single select, nor a row state, to take steps from.`
                  : t`Each step counts the rows at it or past it, in the order of the list. Leave out, with a view's filter, those that left the path, such as lost deals.`
            }
          />
          {shown.dated ? (
            <PeriodSelect
              id="chart-period"
              label={t`Dates grouped by`}
              value={choice.period}
              onChange={(period) => choose({ period })}
            />
          ) : null}
          {shown.funnel ? null : (
            <FieldSelect
              id="chart-series"
              label={t`Series (optional)`}
              value={shown.series}
              fields={shown.seriesFields}
              onChange={(seriesBy) => choose({ seriesBy })}
              none
            />
          )}
          {shown.stackable ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="chart-stack">{t`Series are drawn`}</Label>
              <Select
                id="chart-stack"
                value={choice.sideBySide ? "beside" : "stacked"}
                onChange={(event) =>
                  choose({ sideBySide: event.target.value === "beside" })
                }
              >
                <option value="stacked">{t`One on another`}</option>
                <option value="beside">{t`Side by side`}</option>
              </Select>
            </div>
          ) : null}
          {shown.ordered ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="chart-order">{t`Order`}</Label>
              <Select
                id="chart-order"
                value={choice.byValue ? "value" : "field"}
                onChange={(event) =>
                  choose({ byValue: event.target.value === "value" })
                }
              >
                <option value="field">{t`As the field orders them`}</option>
                <option value="value">{t`Largest value first`}</option>
              </Select>
            </div>
          ) : null}
          {shown.counted ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="chart-shown">{t`Categories shown`}</Label>
              <Input
                id="chart-shown"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_CHART_CATEGORIES}
                step={1}
                placeholder={most}
                aria-describedby="chart-shown-hint"
                value={choice.shown}
                onChange={(event) => choose({ shown: event.target.value })}
              />
              <p
                id="chart-shown-hint"
                className="text-xs text-muted-foreground"
              >
                {!shown.ordered
                  ? t`The largest, and the others as one share. Empty: up to ${most}.`
                  : shown.dated && !choice.byValue
                    ? t`The latest dates. Empty: up to ${most}.`
                    : t`The first of that order. Empty: up to ${most}.`}
              </p>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}

/** A pivot table's measure, its lines, and its columns. */
function PivotFields(props: {
  choice: WidgetChoice;
  shown: WidgetShown;
  choose: Choose;
}) {
  const { t } = useLingui();
  const { choice, shown, choose } = props;
  return (
    <>
      <MeasureFields kind={choice.kind} shown={shown} choose={choose} />
      <FieldSelect
        id="pivot-rows"
        label={t`Lines by`}
        value={shown.grouped}
        fields={shown.groupFields}
        onChange={(groupBy) => choose({ groupBy })}
      />
      {shown.dated ? (
        <PeriodSelect
          id="pivot-rows-period"
          label={t`Dates of the lines grouped by`}
          value={choice.period}
          onChange={(period) => choose({ period })}
        />
      ) : null}
      <FieldSelect
        id="pivot-columns"
        label={t`Columns by (optional)`}
        value={shown.series}
        fields={shown.seriesFields}
        onChange={(seriesBy) => choose({ seriesBy })}
        none
        hint={t`Each total is computed over its rows, not added up from the cells.`}
      />
      {shown.series && shown.seriesDated ? (
        <PeriodSelect
          id="pivot-columns-period"
          label={t`Dates of the columns grouped by`}
          value={choice.columnsPeriod}
          onChange={(columnsPeriod) => choose({ columnsPeriod })}
        />
      ) : null}
    </>
  );
}

/** A list of the table's fields; with `none`, it may be left empty. */
function FieldSelect(props: {
  id: string;
  label: string;
  value: string;
  fields: ReadonlyArray<{ name: string; label: string }>;
  onChange: (name: string) => void;
  none?: boolean;
  hint?: string | undefined;
}) {
  const { t } = useLingui();
  const hintId = `${props.id}-hint`;
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Select
        id={props.id}
        value={props.value}
        aria-describedby={props.hint ? hintId : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      >
        {props.none ? (
          <option value="">{t({ message: "None", context: "field" })}</option>
        ) : null}
        {props.fields.map((item) => (
          <option key={item.name} value={item.name}>
            {item.label}
          </option>
        ))}
      </Select>
      {props.hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {props.hint}
        </p>
      ) : null}
    </div>
  );
}

/** What a group of dates covers: a day, a week, a month, a quarter, a year. */
function PeriodSelect(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Select
        id={props.id}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      >
        <PeriodOptions />
      </Select>
    </div>
  );
}
