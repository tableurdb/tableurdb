import {
  type ChartPeriod,
  type DashboardChoice,
  type DashboardChoices,
  type DashboardFilter,
  dashboardFilterOn,
  figureDatedBy,
  followsDates,
  filteredField,
  NAME_CHARS,
  widgetSize,
  firstFreeSpot,
  isLocale,
  LINK_PERMISSIONS,
  madeNames,
  sameDocument,
  widgetByDates,
} from "@tableurdb/core";
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DragHandle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Loading,
  Skeleton,
} from "@tableurdb/ui";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronsDownUp,
  ChevronsLeftRight,
  ChevronsRightLeft,
  ChevronsUpDown,
  Copy,
  History,
  LayoutDashboard,
  ListFilter,
  MoreHorizontal,
  Pencil,
  Plus,
  Share2,
  Trash2,
} from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useCatalog } from "../../lib/session";
import { LoadFailed } from "../shell/load-failed";
import { BlockedSourcesBanner } from "../table/source-reach";
import { saveQueue } from "../table/view-patch";
import { trpc, useTRPC, WHILE_SHOWN } from "../../lib/trpc";
import { useWeekStart } from "../../lib/week";
import { grants } from "../../lib/types";
import { PromptDialog, Refused } from "../shell/dialogs";
import { Earlier } from "../history/earlier";
import {
  canResize,
  moveWidget,
  placeWidget,
  readingOrder,
  resizeWidget,
  textRows,
  WIDGET_GRID,
  WIDGET_PLACE,
  type WidgetStep,
  widgetCell,
} from "./widget-layout";
import { DashboardFilterBar } from "./dashboard-filter-bar";
import {
  type DashboardSearch,
  detailOffered,
  widgetColumns,
  withChoice,
} from "./dashboard-filter-model";
import { DashboardFiltersForm } from "./dashboard-filters-form";
import { figureOpens } from "./figure-opens";
import { figurePicks } from "./figure-picks";
import {
  CopyFollowed,
  FiguresButtons,
  FiguresReadAt,
  NotReadSince,
} from "./figures-read";
import { READ_AGAIN, READ_FIGURE } from "./read-again";
import { ShareDashboard } from "./share-dashboard";
import { TextBody, TextWidget } from "./text-widget";
import { ExtensionWidget } from "./extension-widget";
import { ViewWidget } from "./view-widget";
import { useToday } from "../views/use-clock";
import { READER_DAY } from "../views/view-days";
import { WidgetFaultNote } from "./widget-fault-note";
import { WidgetForm } from "./widget-form";
import {
  configString,
  isWidgetKind,
  type WidgetDraft,
} from "./widget-form-model";
import { widgetFault } from "./widget-view";
import {
  FigureAwaited,
  FigureUnread,
  NotFilteredBy,
  WidgetFigure,
  WidgetKindIcon,
} from "./widget-figure";
import { DashboardHistory, type WidgetBody } from "./dashboard-history";
import { useWidgetDrag, useWidgetDrop } from "./widget-drag";
import { useUndo } from "../grid/use-undo";
import { tableTakesUndo, undoShortcut } from "../../lib/keyboard-undo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  reasonOf,
  refusedAs,
  useErrorText,
  worthAsking,
} from "../../lib/errors";
import { answersLater, unreadable } from "../../lib/failed-reads";
import { useFullScreen } from "../../lib/full-screen";
import { useBegunForm } from "../../lib/kept-form";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useCatalogChanges, useTableChanges } from "../../lib/realtime";
import { usePageTab } from "../../lib/page-tab";
import { sayAndReport } from "../../lib/act";
import { copyName } from "../../lib/copy-name";

type WidgetModel = {
  id: string;
  kind: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  config: Record<string, unknown>;
};

/** A new one is named as its form opens: saved again, it is the same one. */
type OpenForm =
  { mode: "add"; id: string } | { mode: "edit"; widget: WidgetModel };

const newWidget = (): OpenForm => ({ mode: "add", id: crypto.randomUUID() });

/** What a widget's form opens on, and what is saved whole from it. */
function draftOf(widget: Pick<WidgetModel, "title" | "kind" | "config">) {
  const { title, kind, config } = widget;
  if (!isWidgetKind(kind)) throw new Error("Internal error");
  return { title, kind, config };
}

function bodyOf(widget: WidgetModel): WidgetBody {
  const { x, y, w, h } = widget;
  return { ...draftOf(widget), x, y, w, h };
}

function placeOf(widget: WidgetModel) {
  return {
    id: widget.id,
    x: widget.x,
    y: widget.y,
    w: widget.w,
    h: widget.h,
  };
}

const NO_CHOICES: DashboardChoices = {};

type BoardProps = {
  baseId: string;
  dashboardId: string;
  /** What its reader chose in its filters, as the address keeps it. */
  choices: DashboardChoices | undefined;
  /** What they ask its dates to be grouped by, the same way (ADR 0300). */
  dates: ChartPeriod | undefined;
};

export function DashboardBoard(props: BoardProps) {
  return <DashboardEditor key={props.dashboardId} {...props} />;
}

function DashboardEditor(props: BoardProps) {
  const { t, i18n } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const catalog = useCatalog();
  const base = catalog.data?.find((item) => item.id === props.baseId);
  const manage = grants(base?.role, "dashboards.manage");
  // Read again with its figures: a page left open would ask for those of the
  // widgets it knew, one of which a colleague may have changed.
  const board = useQuery({
    ...api.dashboards.get.queryOptions({ dashboardId: props.dashboardId }),
    ...READ_AGAIN,
  });
  const errorText = useErrorText();
  const [editing, setEditing] = useState(false);
  // The form the session ended under is open again, on what it held.
  const widgetForm = `widget:${props.dashboardId}`;
  const begun = useBegunForm(widgetForm) as { of: OpenForm } | undefined;
  const [form, setForm] = useState<OpenForm | null>(begun?.of ?? null);
  const [filtering, setFiltering] = useState(false);
  const navigate = useNavigate();
  const choices = props.choices ?? NO_CHOICES;
  /** In the address, in place of what it held: going back leaves the page. */
  const choose = (next: DashboardSearch) =>
    void navigate({
      to: "/b/$baseId/dashboards/$dashboardId",
      params: { baseId: props.baseId, dashboardId: props.dashboardId },
      search: { filters: props.choices, dates: props.dates, ...next },
      replace: true,
    });
  const pick = (id: string, choice: DashboardChoice | undefined) =>
    choose({ filters: withChoice(choices, id, choice) });
  // After a version was put back from the trail: the dashboard, the list
  // of dashboards (its name), and the widget's own figures.
  async function reread(widgetId?: string) {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: api.dashboards.get.queryKey({
          dashboardId: props.dashboardId,
        }),
      }),
      queryClient.invalidateQueries({
        queryKey: api.dashboards.list.queryKey({ baseId: props.baseId }),
      }),
      ...(widgetId
        ? [
            queryClient.invalidateQueries({
              queryKey: api.dashboards.widgetData.queryKey({
                dashboardId: props.dashboardId,
                widgetId,
              }),
            }),
          ]
        : []),
    ]);
  }
  const [renaming, setRenaming] = useState(false);
  const [sharing, setSharing] = useState(false);
  const alone = useFullScreen();
  /** The last size given to a widget, for a screen reader. */
  const [resized, setResized] = useState("");
  /** The widget just made from another, which takes the keyboard. */
  const [copied, setCopied] = useState("");
  const undo = useUndo({ keepFailed: worthAsking });
  const [history] = useState(() => new DashboardHistory(undo));
  const [arranging] = useState(() => saveQueue());
  const undoLast = undo.undo;
  const redoLast = undo.redo;

  useEffect(() => {
    const refresh = async () => {
      await queryClient.invalidateQueries({
        queryKey: api.dashboards.get.queryKey({
          dashboardId: props.dashboardId,
        }),
      });
    };
    const read = () =>
      queryClient.query({
        ...api.dashboards.get.queryOptions({ dashboardId: props.dashboardId }),
        staleTime: 0,
      });
    history.setWrites({
      widget: async (id) => {
        const { widgets: now } = await read();
        const found = now.find((widget) => widget.id === id);
        if (!found) throw new Refused(t`Widget not found`);
        return draftOf(found);
      },
      storedFilters: async () => (await read()).dashboard.filters,
      create: async (id, body) => {
        await trpc.dashboards.upsertWidget
          .mutate({ dashboardId: props.dashboardId, id, ...body })
          .finally(refresh);
      },
      update: async (id, body, opened) => {
        const saved = await trpc.dashboards.upsertWidget
          .mutate({
            dashboardId: props.dashboardId,
            widgetId: id,
            ...body,
            opened,
          })
          .finally(() =>
            Promise.all([
              refresh(),
              queryClient.invalidateQueries({
                queryKey: api.dashboards.widgetData.queryKey({
                  dashboardId: props.dashboardId,
                  widgetId: id,
                }),
              }),
            ]),
          );
        return draftOf(saved);
      },
      remove: async (id) => {
        await trpc.dashboards.deleteWidget
          .mutate({ dashboardId: props.dashboardId, widgetId: id })
          .catch((cause: unknown) => {
            // A colleague has just deleted it: it is done.
            if (!refusedAs(cause, "unknown_widget")) throw cause;
          })
          .finally(refresh);
      },
      layout: async (widgets) => {
        // Read again, refused too: a colleague's widget may be there by now.
        await trpc.dashboards.layout
          .mutate({ dashboardId: props.dashboardId, widgets: [...widgets] })
          .finally(refresh);
      },
      rename: async (name) => {
        await trpc.dashboards.update.mutate({
          dashboardId: props.dashboardId,
          name,
        });
        await Promise.all([
          refresh(),
          queryClient.invalidateQueries({
            queryKey: api.dashboards.list.queryKey({ baseId: props.baseId }),
          }),
        ]);
      },
      filters: async (filters, opened) => {
        await trpc.dashboards.update
          .mutate({
            dashboardId: props.dashboardId,
            filters: [...filters],
            opened: [...opened],
          })
          .finally(refresh);
      },
    });
  }, [api, history, props.baseId, props.dashboardId, queryClient, t]);

  // Ctrl Z and Ctrl Y (or Ctrl Shift Z) undo this dashboard's changes,
  // as the Undo button beside Edit does once editing is done. Text being
  // typed, and a dialog, keep their own.
  useEffect(() => {
    if (!manage) return;
    const onKey = (event: KeyboardEvent) => {
      const action = undoShortcut(event);
      if (!action || !event.isTrusted || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!tableTakesUndo(target)) return;
      event.preventDefault();
      const run = action === "undo" ? undoLast : redoLast;
      void run().catch((cause: unknown) => {
        sayAndReport(cause, errorText);
      });
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [manage, undoLast, redoLast, errorText]);

  usePageTab(board.data?.dashboard.name, base?.name);
  if (!base) return null;
  if (board.isLoading) {
    return (
      <Loading className="grid gap-3 p-3 md:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((widget) => (
          <Skeleton key={widget} className="h-64 rounded-md" />
        ))}
      </Loading>
    );
  }
  // A dashboard that is not there, or no longer: said so, where trying
  // again could only be refused again.
  if (
    !board.data &&
    (!board.isError || reasonOf(board.error).code === "unknown_dashboard")
  ) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        {t`This dashboard does not exist.`}
      </p>
    );
  }
  // A database that went away for a minute leaves a screen what it showed.
  if (unreadable(board, answersLater)) {
    return <LoadFailed error={board.error} />;
  }

  const { dashboard, widgets } = board.data;
  const widgetTables = widgets.flatMap((widget) => {
    const tableId = configString(widget.config, "tableId");
    const table = base.tables.find((item) => item.id === tableId);
    return table ? [table] : [];
  });
  let oldestCopy: number | null = null;
  for (const table of widgetTables) {
    const at = table.external?.synced?.at;
    if (!at) continue;
    const time = new Date(at).getTime();
    if (oldestCopy === null || time < oldestCopy) oldestCopy = time;
  }
  const ordered = readingOrder(widgets);
  const modifying = manage && editing;
  // Alone on the screen, it is there to be read.
  const arranges = !modifying && !alone;
  const boardLocale = isLocale(i18n.locale) ? i18n.locale : "en";

  function fail(cause: unknown) {
    sayAndReport(cause, errorText);
  }

  async function run(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (cause) {
      fail(cause);
    }
  }

  /**
   * Lays the widgets out, one change after another: each from the places the
   * one before it left. Only those that changed are saved, since the others
   * may have elsewhere. Gives back the new layout, or null for none.
   */
  function arrange(
    by: (now: readonly WidgetModel[]) => WidgetModel[] | null,
    label: string,
  ): Promise<WidgetModel[] | null> {
    return arranging(async () => {
      // Read again by the one before it, or here when that could not be.
      const { widgets: now } = await queryClient.query({
        ...api.dashboards.get.queryOptions({ dashboardId: props.dashboardId }),
        staleTime: Infinity,
      });
      const layout = by(now);
      if (!layout) return null;
      const before = now.map(placeOf);
      const after = layout
        .map(placeOf)
        .filter((place) => !before.some((other) => sameDocument(place, other)));
      const moved = new Set(after.map(({ id }) => id));
      await history.move(
        before.filter(({ id }) => moved.has(id)),
        after,
        label,
      );
      return layout;
    });
  }

  /** One step of a widget's size, said once it is kept: nothing else says it. */
  async function resize(widget: WidgetModel, step: WidgetStep) {
    const layout = await arrange(
      (now) => resizeWidget(now, widget.id, step),
      t`Resize`,
    );
    const sized = layout?.find((item) => item.id === widget.id);
    if (!sized) return;
    const name = widget.title;
    const columns = String(sized.w);
    const rows = sized.h;
    setResized(
      t`${name}: ${columns} columns of 12 wide, ${plural(rows, { one: "# row", other: "# rows" })} tall`,
    );
  }

  async function saveWidget(draft: WidgetDraft, opened: WidgetDraft | null) {
    const title = draft.title.trim();
    if (!form) return;
    if (form.mode === "edit") {
      const { id } = form.widget;
      if (opened) await history.edit(id, opened, { ...draft, title }, t`Edit`);
      return;
    }
    const size =
      draft.kind === "text"
        ? {
            ...widgetSize(draft),
            h: textRows(configString(draft.config, "text")),
          }
        : widgetSize(draft);
    const spot = firstFreeSpot(widgets, size);
    await history.add(
      form.id,
      {
        title,
        kind: draft.kind,
        ...size,
        ...spot,
        config: draft.config,
      },
      t`Add`,
    );
  }

  /** The same widget under another name, at the first place that holds it. */
  async function copyWidget(widget: WidgetModel) {
    const body = bodyOf(widget);
    const title = copyName(
      body.title,
      widgets.map((other) => other.title),
      madeNames(boardLocale),
      NAME_CHARS,
    );
    const spot = firstFreeSpot(widgets, body);
    const id = crypto.randomUUID();
    await history.add(id, { ...body, ...spot, title }, t`Duplicate`);
    setCopied(id);
  }

  async function removeWidget(widget: WidgetModel) {
    await history.remove(widget.id, bodyOf(widget), t`Delete`);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
      <BlockedSourcesBanner
        tables={widgetTables}
        locale={boardLocale}
        surface="dashboard"
      />
      <div className="flex flex-wrap items-center gap-3">
        {alone ? null : (
          <Button asChild size="icon" variant="ghost">
            <Link
              to="/b/$baseId/dashboards"
              params={{ baseId: props.baseId }}
              aria-label={t`Back`}
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
          </Button>
        )}
        <LayoutDashboard className="h-4 w-4 text-primary" aria-hidden />
        {/* Wide enough to be read: on a narrow screen what follows goes
            to the next line, where the name was cut to two letters. */}
        <div className="min-w-40 flex-1">
          <h1 className="truncate text-title font-semibold">
            {dashboard.name}
          </h1>
          <FiguresReadAt />
          <CopyFollowed at={oldestCopy} />
        </div>
        <FiguresButtons
          onRead={() => void board.refetch()}
          arranging={modifying}
        />
        {LINK_PERMISSIONS.dashboard.every((asked) =>
          grants(base.role, asked),
        ) && arranges ? (
          <Button size="sm" variant="outline" onClick={() => setSharing(true)}>
            <Share2 className="h-4 w-4" aria-hidden />
            {t`Share`}
          </Button>
        ) : null}
        {manage && arranges ? (
          <>
            {undo.canUndo || undo.canRedo ? (
              <UndoRedo
                canUndo={undo.canUndo}
                canRedo={undo.canRedo}
                onUndo={() => void undoLast().catch(fail)}
                onRedo={() => void redoLast().catch(fail)}
              />
            ) : null}
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditing(true)}
            >
              <Pencil className="h-4 w-4" aria-hidden />
              {t`Edit`}
            </Button>
          </>
        ) : null}
      </div>
      {modifying ? (
        <div className="flex flex-wrap items-center gap-2 rounded-sm bg-muted px-3 py-2">
          <p className="text-sm font-medium" role="status">
            {t`Editing`}
          </p>
          <p className="sr-only" role="status">
            {resized}
          </p>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <UndoRedo
              canUndo={undo.canUndo}
              canRedo={undo.canRedo}
              onUndo={() => void undoLast().catch(fail)}
              onRedo={() => void redoLast().catch(fail)}
            />
            <Button size="sm" variant="ghost" onClick={() => setRenaming(true)}>
              {t`Rename the dashboard`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setFiltering(true)}
            >
              <ListFilter className="h-4 w-4" aria-hidden />
              {t`Filters`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setForm(newWidget())}
            >
              <Plus className="h-4 w-4" aria-hidden />
              {t`Add a widget`}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setEditing(false);
                setForm(null);
              }}
            >
              {t`Done editing`}
            </Button>
          </div>
        </div>
      ) : null}
      <DashboardFilterBar
        baseId={props.baseId}
        filters={dashboard.filters}
        choices={choices}
        tables={base.tables}
        dates={
          detailOffered(widgets, base.tables)
            ? { value: props.dates, onChange: (dates) => choose({ dates }) }
            : undefined
        }
        onChoose={pick}
        onClear={() => choose({ filters: undefined })}
      />
      <div className="@container">
        <div className={WIDGET_GRID}>
          {ordered.map((widget, index) => (
            <WidgetCard
              key={widget.id}
              baseId={props.baseId}
              dashboardId={props.dashboardId}
              widget={widget}
              filters={dashboard.filters}
              choices={choices}
              onChoose={pick}
              dates={props.dates}
              editing={modifying}
              first={index === 0}
              last={index === ordered.length - 1}
              onMove={(by) =>
                void run(() =>
                  arrange((now) => moveWidget(now, widget.id, by), t`Move`),
                )
              }
              onResize={(step) => void run(() => resize(widget, step))}
              onEdit={() => setForm({ mode: "edit", widget })}
              onCopy={() => void run(() => copyWidget(widget))}
              copied={widget.id === copied}
              onReverted={() => void reread(widget.id)}
              onOutdated={() => void reread()}
              onDelete={() => void run(() => removeWidget(widget))}
              onDropWidget={(draggedId) =>
                void run(() =>
                  arrange(
                    (now) => {
                      const order = readingOrder(now).map(({ id }) => id);
                      return placeWidget(
                        now,
                        draggedId,
                        order.indexOf(widget.id),
                      );
                    },
                    t`Move`,
                  ),
                )
              }
            />
          ))}
        </div>
      </div>
      {widgets.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-sm border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          <p>
            {manage
              ? t`Add a metric, a chart, a view or a text.`
              : t`This dashboard has no widgets.`}
          </p>
          {manage && !modifying ? (
            <Button
              size="sm"
              onClick={() => {
                setEditing(true);
                setForm(newWidget());
              }}
            >
              <Plus className="h-4 w-4" aria-hidden />
              {t`Add a widget`}
            </Button>
          ) : null}
        </div>
      ) : null}
      <Dialog
        open={form !== null}
        onOpenChange={(open) => {
          if (!open) setForm(null);
        }}
      >
        <DialogContent
          title={form?.mode === "edit" ? t`Edit the widget` : t`Add a widget`}
          wide
          fullOnPhone
        >
          {form ? (
            <WidgetForm
              key={form.mode === "edit" ? form.widget.id : "add"}
              baseId={props.baseId}
              mode={form.mode}
              form={widgetForm}
              of={form}
              initial={form.mode === "edit" ? draftOf(form.widget) : null}
              onSubmit={async (draft, opened) => {
                await saveWidget(draft, opened);
                setForm(null);
              }}
              onRead={async () =>
                form.mode === "edit" ? history.widget(form.widget.id) : null
              }
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={filtering} onOpenChange={setFiltering}>
        <DialogContent title={t`Filters of the dashboard`} wide fullOnPhone>
          <DashboardFiltersForm
            filters={dashboard.filters}
            tables={base.tables}
            read={widgetTables.map((table) => table.id)}
            onSubmit={async (filters, opened) => {
              await history.filters(opened, filters, t`Filters`);
              setFiltering(false);
            }}
            onRead={() => history.storedFilters()}
            onCancel={() => setFiltering(false)}
          />
        </DialogContent>
      </Dialog>
      {sharing ? (
        <ShareDashboard
          dashboard={dashboard}
          onClose={() => setSharing(false)}
        />
      ) : null}
      <PromptDialog
        open={renaming}
        onOpenChange={setRenaming}
        title={t`Rename the dashboard`}
        label={t`Name`}
        maxLength={NAME_CHARS}
        initial={dashboard.name}
        submitLabel={t`Rename`}
        // A refusal is the dialog's to say, which stays open on the name.
        onSubmit={(name) =>
          history.rename(dashboard.name, name.trim(), t`Rename`)
        }
        under={
          <Earlier
            kind="dashboard"
            id={props.dashboardId}
            seen={() => ({
              name: dashboard.name,
              description: dashboard.description,
              filters: dashboard.filters,
            })}
            baseId={props.baseId}
            onReverted={() => void reread()}
          />
        }
      />
    </div>
  );
}

function UndoRedo(props: {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}) {
  const { t } = useLingui();
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={!props.canUndo}
        onClick={props.onUndo}
      >
        {t`Undo`}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={!props.canRedo}
        onClick={props.onRedo}
      >
        {t`Redo`}
      </Button>
    </>
  );
}

/** A widget's size, a step at a time, within what a widget may be. */
function WidgetSizes({
  widget,
  onResize,
}: {
  widget: WidgetModel;
  onResize: (step: WidgetStep) => void;
}) {
  const { t } = useLingui();
  const steps = [
    { side: "w", by: 1, label: t`Wider`, Icon: ChevronsLeftRight },
    { side: "w", by: -1, label: t`Narrower`, Icon: ChevronsRightLeft },
    { side: "h", by: 1, label: t`Taller`, Icon: ChevronsUpDown },
    { side: "h", by: -1, label: t`Shorter`, Icon: ChevronsDownUp },
  ] as const;
  return (
    <>
      <DropdownMenuSeparator />
      {steps.map(({ side, by, label, Icon }) => (
        <DropdownMenuItem
          key={label}
          disabled={!canResize(widget, { side, by })}
          onSelect={() => onResize({ side, by })}
        >
          <Icon className="h-4 w-4" aria-hidden />
          {label}
        </DropdownMenuItem>
      ))}
    </>
  );
}

function WidgetCard(props: {
  baseId: string;
  dashboardId: string;
  editing: boolean;
  /** The first or last in reading order: it moves no further that way. */
  first: boolean;
  last: boolean;
  onMove: (by: -1 | 1) => void;
  onResize: (step: WidgetStep) => void;
  onEdit: () => void;
  onCopy: () => void;
  /** Just made from another: it is shown, and takes the keyboard. */
  copied: boolean;
  /** An earlier version was put back from the trail (ADR 0089). */
  onReverted: () => void;
  /** It is no longer as this page asked for it: it is read again. */
  onOutdated: () => void;
  onDelete: () => void;
  onDropWidget: (draggedId: string) => void;
  widget: WidgetModel;
  filters: readonly DashboardFilter[];
  choices: DashboardChoices;
  /** A group of one of its figures is chosen in a filter. */
  onChoose: (id: string, choice: DashboardChoice | undefined) => void;
  dates: ChartPeriod | undefined;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const [earlier, setEarlier] = useState(false);
  // On a phone widgets go one under another, across the whole page: a
  // size chosen there would be one nobody sees.
  const phone = useNarrowScreen();
  const catalog = useCatalog();
  const tables = catalog.data?.find((item) => item.id === props.baseId)?.tables;
  const readId = configString(props.widget.config, "tableId");
  const columns = widgetColumns(props.widget, tables);
  // Its dates by what its reader asks (ADR 0300), where it groups some.
  const drawn = widgetByDates(props.widget, props.dates, columns);
  // What the dashboard's filters keep of its table's rows (ADR 0253), and
  // those that say nothing of them.
  const { filter, apart, chosen } = dashboardFilterOn(
    props.filters,
    props.choices,
    {
      id: readId,
      fields: columns.map((column) => filteredField(column)),
      datedBy: figureDatedBy(props.widget),
    },
  );
  // A text is in the widget's own settings, and reads nothing.
  const isText = props.widget.kind === "text";
  // A view's rows and an extension's are read by what draws them.
  const readsItself =
    props.widget.kind === "view_embed" || props.widget.kind === "extension";
  const data = useQuery({
    ...api.dashboards.widgetData.queryOptions(
      {
        dashboardId: props.dashboardId,
        widgetId: props.widget.id,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(filter && !readsItself ? { filter } : {}),
        ...(chosen ? { chosen } : {}),
        // Even as this page knows it to be set: it may just have been changed.
        ...(props.dates && followsDates(props.widget, columns)
          ? { dates: props.dates }
          : {}),
      },
      WHILE_SHOWN,
    ),
    // Of those that read rows themselves, this says which they are, no more.
    ...(readsItself ? READ_AGAIN : READ_FIGURE),
    enabled: !isText,
    // Another choice: what was drawn stays, faded, until the new is there.
    placeholderData: keepPreviousData,
  });
  const code = data.error ? reasonOf(data.error).code : undefined;
  const fault = widgetFault(code);
  const outdated = useEffectEvent(props.onOutdated);
  useEffect(() => {
    if (code === "invalid_arguments") outdated();
  }, [code]);
  // A figure and a chart follow their table: once its rows change, they
  // are read again. A view's widget reads its own rows, and follows them.
  useTableChanges(
    readsItself ? undefined : readId || undefined,
    () => void data.refetch(),
  );
  // And the fields of its base: a figure of a field that was removed is
  // no figure any more, and must not stay on the screen as one.
  useCatalogChanges(props.baseId, () => data.refetch());
  // What a read that failed had read before is no longer what the widget
  // holds: the figure of a field since removed must not stay as one. One
  // the server was not there to answer says nothing of it.
  const shown = unreadable(data, answersLater) ? undefined : data.data;
  const name = props.widget.title;
  const opens = figureOpens({
    baseId: props.baseId,
    dashboardId: props.dashboardId,
    widget: props.widget,
    table: tables?.find((table) => table.id === readId),
    choices: props.choices,
    dates: props.dates,
  });
  const picks = figurePicks({
    widget: props.widget,
    tables,
    filters: props.filters,
    choices: props.choices,
    today: useToday(READER_DAY),
    weekStart: useWeekStart(),
    onChoose: props.onChoose,
  });
  const { dragProps, dragButtonProps, isDragging } = useWidgetDrag(
    props.widget.id,
    name,
    props.editing,
  );
  const ref = useRef<HTMLElement>(null);
  // It may stand under all the others, out of the page.
  const { copied } = props;
  useEffect(() => {
    if (copied) ref.current?.focus();
  }, [copied]);
  const { dropProps, isDropTarget } = useWidgetDrop(
    ref,
    props.widget.id,
    props.onDropWidget,
    props.editing,
  );

  if (isText && !props.editing) return <TextWidget widget={props.widget} />;
  return (
    <>
      <article
        ref={ref}
        {...dropProps}
        // While widgets are arranged, each is a place to drop another,
        // reached with Tab: it takes the keyboard and says its name.
        {...(props.editing ? { "aria-label": name, tabIndex: -1 } : {})}
        className={cn(
          WIDGET_PLACE,
          "flex min-h-0 flex-col overflow-hidden rounded-sm border bg-card focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
          props.editing
            ? "border-dashed border-strong-border"
            : "border-border",
          isDropTarget && "outline-2 outline-primary",
          isDragging && "opacity-50",
        )}
        style={widgetCell(props.widget)}
      >
        <header
          className="flex items-center gap-2 border-b border-border px-3 py-2"
          {...(props.editing ? dragProps : {})}
        >
          {props.editing ? (
            <DragHandle {...dragButtonProps} label={t`Move ${name}`} />
          ) : null}
          <WidgetKindIcon kind={props.widget.kind} />
          <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
            {name}
          </h2>
          {props.editing ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7"
                  aria-label={t`Actions for ${{ widget: name }}`}
                >
                  <MoreHorizontal className="h-3.5 w-3.5" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={props.onEdit}>
                  <Pencil className="h-4 w-4" aria-hidden />
                  {t`Edit`}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={props.onCopy}>
                  <Copy className="h-4 w-4" aria-hidden />
                  {t`Duplicate`}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setEarlier(true)}>
                  <History className="h-4 w-4" aria-hidden />
                  {t`Earlier versions`}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={props.first}
                  onSelect={() => props.onMove(-1)}
                >
                  <ArrowUp className="h-4 w-4" aria-hidden />
                  {t`Move earlier`}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={props.last}
                  onSelect={() => props.onMove(1)}
                >
                  <ArrowDown className="h-4 w-4" aria-hidden />
                  {t`Move later`}
                </DropdownMenuItem>
                {phone ? null : (
                  <WidgetSizes
                    widget={props.widget}
                    onResize={props.onResize}
                  />
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem danger onSelect={props.onDelete}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                  {t`Delete`}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </header>
        {isText ? (
          <TextBody widget={props.widget} />
        ) : (
          <div
            className={cn(
              "min-h-0 flex-1 p-3",
              data.isPlaceholderData && "opacity-60",
            )}
            aria-busy={data.isPlaceholderData || undefined}
          >
            {data.isLoading ? (
              <FigureAwaited />
            ) : shown?.kind === "view_embed" ? (
              <ViewWidget
                baseId={props.baseId}
                tableId={shown.tableId}
                viewId={shown.viewId}
                title={name}
                filter={filter}
              />
            ) : shown?.kind === "extension" ? (
              <ExtensionWidget
                baseId={props.baseId}
                tableId={shown.tableId}
                viewId={shown.viewId}
                title={name}
                extension={shown.extension}
                extensionId={shown.extensionId}
                filter={filter}
                options={shown.options}
                arranging={props.editing}
              />
            ) : shown ? (
              <WidgetFigure
                data={shown}
                title={name}
                config={drawn.config}
                tables={tables}
                // While widgets are arranged, a press moves them; and what
                // is still drawn after another choice has other rows.
                opens={
                  props.editing || data.isPlaceholderData ? undefined : opens
                }
                picks={props.editing ? undefined : picks}
                awaited={data.isPlaceholderData}
              />
            ) : fault ? (
              // What it reads is gone: trying again would answer the same.
              <WidgetFaultNote fault={fault} />
            ) : (
              <FigureUnread
                error={data.error}
                trying={data.isFetching}
                onRetry={() => void data.refetch()}
              />
            )}
          </div>
        )}
        {readsItself ? null : <NotReadSince read={data} />}
        <NotFilteredBy filters={isText ? [] : apart} />
      </article>
      {earlier ? (
        <Dialog open onOpenChange={setEarlier}>
          <DialogContent title={t`Earlier versions`}>
            <Earlier
              kind="widget"
              id={props.widget.id}
              tableId={readId}
              seen={() => ({
                title: props.widget.title,
                kind: props.widget.kind,
                config: props.widget.config,
              })}
              onReverted={props.onReverted}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
