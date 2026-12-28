import {
  type DashboardChoices,
  type DashboardFilter,
  dashboardFilterOn,
  NAME_CHARS,
  WIDGET_SIZES,
  firstFreeSpot,
  isLocale,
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
  BarChart3,
  Blocks,
  ChevronsDownUp,
  ChevronsLeftRight,
  ChevronsRightLeft,
  ChevronsUpDown,
  FilterX,
  Grid3x3,
  Hash,
  History,
  LayoutDashboard,
  ListFilter,
  MoreHorizontal,
  Pencil,
  Plus,
  Table2,
  Trash2,
} from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useCatalog } from "../../lib/session";
import { LoadFailed } from "../shell/load-failed";
import { BlockedSourcesBanner } from "../table/source-reach";
import { trpc, useTRPC, WHILE_SHOWN } from "../../lib/trpc";
import { grants } from "../../lib/types";
import { PromptDialog } from "../shell/dialogs";
import { Earlier } from "../history/earlier";
import {
  canResize,
  moveWidget,
  placeWidget,
  readingOrder,
  resizeWidget,
  WIDGET_PLACE,
  type WidgetStep,
  widgetCell,
} from "./widget-layout";
import { DashboardFilterBar } from "./dashboard-filter-bar";
import { filteredField, withChoice } from "./dashboard-filter-model";
import { DashboardFiltersForm } from "./dashboard-filters-form";
import { ExtensionWidget } from "./extension-widget";
import { ViewWidget } from "./view-widget";
import { WidgetFaultNote } from "./widget-fault-note";
import { WidgetForm } from "./widget-form";
import {
  configString,
  isWidgetKind,
  type WidgetDraft,
} from "./widget-form-model";
import {
  lastValueText,
  measuredColumn,
  settingLabel,
  widgetFault,
} from "./widget-view";
import { groupsPeople } from "./key-label";
import { PivotView } from "./pivot-view";
import { DashboardHistory, type WidgetBody } from "./dashboard-history";
import { useWidgetDrag, useWidgetDrop } from "./widget-drag";
import { useUndo } from "../grid/use-undo";
import { tableTakesUndo, undoShortcut } from "../../lib/keyboard-undo";
import { useLingui } from "@lingui/react/macro";
import { reasonOf, useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { formatAggregate, formatInstant } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useCatalogChanges, useTableChanges } from "../../lib/realtime";
import { usePageTab } from "../../lib/page-tab";
import { sayAndReport } from "../../lib/act";
// ECharts loads with the dashboards only (ADR 0035).
const ChartView = lazy(() =>
  import("./chart-view").then((module) => ({ default: module.ChartView })),
);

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

type OpenForm = { mode: "add" } | { mode: "edit"; widget: WidgetModel };

/** Icon that matches the widget's kind: a figure, a chart, a pivot, a view. */
function WidgetKindIcon({ kind }: { kind: string }) {
  const className = "h-3.5 w-3.5 shrink-0 text-muted-foreground";
  if (kind === "metric") return <Hash className={className} aria-hidden />;
  if (kind === "pivot") return <Grid3x3 className={className} aria-hidden />;
  if (kind === "view_embed")
    return <Table2 className={className} aria-hidden />;
  if (kind === "extension") return <Blocks className={className} aria-hidden />;
  return <BarChart3 className={className} aria-hidden />;
}

function bodyOf(widget: WidgetModel): WidgetBody {
  if (!isWidgetKind(widget.kind)) throw new Error("Internal error");
  return {
    title: widget.title,
    kind: widget.kind,
    x: widget.x,
    y: widget.y,
    w: widget.w,
    h: widget.h,
    config: widget.config,
  };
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
  const board = useQuery(
    api.dashboards.get.queryOptions({ dashboardId: props.dashboardId }),
  );
  const errorText = useErrorText();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<OpenForm | null>(null);
  const [filtering, setFiltering] = useState(false);
  const navigate = useNavigate();
  const choices = props.choices ?? NO_CHOICES;
  /** In the address, in place of what it held: going back leaves the page. */
  const choose = (filters: DashboardChoices | undefined) =>
    void navigate({
      to: "/b/$baseId/dashboards/$dashboardId",
      params: { baseId: props.baseId, dashboardId: props.dashboardId },
      search: { filters },
      replace: true,
    });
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
  /** The last size given to a widget, for a screen reader. */
  const [resized, setResized] = useState("");
  const undo = useUndo({ keepFailed: true });
  const [history] = useState(() => new DashboardHistory(undo));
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
    history.setWrites({
      create: async (body) => {
        const created = await trpc.dashboards.upsertWidget.mutate({
          dashboardId: props.dashboardId,
          title: body.title,
          kind: body.kind,
          x: body.x,
          y: body.y,
          w: body.w,
          h: body.h,
          config: body.config,
        });
        await refresh();
        return { id: created.id };
      },
      update: async (id, body) => {
        await trpc.dashboards.upsertWidget.mutate({
          dashboardId: props.dashboardId,
          widgetId: id,
          title: body.title,
          kind: body.kind,
          x: body.x,
          y: body.y,
          w: body.w,
          h: body.h,
          config: body.config,
        });
        await Promise.all([
          refresh(),
          queryClient.invalidateQueries({
            queryKey: api.dashboards.widgetData.queryKey({
              dashboardId: props.dashboardId,
              widgetId: id,
            }),
          }),
        ]);
      },
      remove: async (id) => {
        await trpc.dashboards.deleteWidget.mutate({
          dashboardId: props.dashboardId,
          widgetId: id,
        });
        await refresh();
      },
      layout: async (widgets) => {
        await trpc.dashboards.layout.mutate({
          dashboardId: props.dashboardId,
          widgets: widgets.map((widget) => ({
            id: widget.id,
            x: widget.x,
            y: widget.y,
            w: widget.w,
            h: widget.h,
          })),
        });
        await refresh();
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
      filters: async (filters) => {
        await trpc.dashboards.update.mutate({
          dashboardId: props.dashboardId,
          filters: [...filters],
        });
        await refresh();
      },
    });
  }, [api, history, props.baseId, props.dashboardId, queryClient]);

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
  if (unreadable(board)) {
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
  const boardLocale = isLocale(i18n.locale) ? i18n.locale : "en";

  function fail(cause: unknown) {
    sayAndReport(cause, errorText);
  }

  async function run(action: () => Promise<void>) {
    try {
      await action();
    } catch (cause) {
      fail(cause);
    }
  }

  async function commitLayout(layout: readonly WidgetModel[], label: string) {
    await history.move(widgets.map(placeOf), layout.map(placeOf), label);
  }

  /** One step of a widget's size, said once it is kept: nothing else says it. */
  async function resize(widget: WidgetModel, step: WidgetStep) {
    const layout = resizeWidget(widgets, widget.id, step);
    const sized = layout?.find((item) => item.id === widget.id);
    if (!layout || !sized) return;
    await commitLayout(layout, t`Resize`);
    const name = widget.title;
    const columns = String(sized.w);
    const rows = String(sized.h);
    setResized(t`${name}: ${columns} columns of 12 wide, ${rows} rows tall`);
  }

  async function saveWidget(draft: WidgetDraft) {
    const title = draft.title.trim();
    if (form?.mode === "edit") {
      const before = bodyOf(form.widget);
      const after: WidgetBody = {
        ...before,
        title,
        kind: draft.kind,
        config: draft.config,
      };
      await history.edit(form.widget.id, before, after, t`Edit`);
      return;
    }
    const size = WIDGET_SIZES[draft.kind];
    const spot = firstFreeSpot(widgets, size);
    await history.add(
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
        <Button asChild size="icon" variant="ghost">
          <Link
            to="/b/$baseId/dashboards"
            params={{ baseId: props.baseId }}
            aria-label={t`Back`}
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <LayoutDashboard className="h-4 w-4 text-primary" aria-hidden />
        {/* Wide enough to be read: on a narrow screen what follows goes
            to the next line, where the name was cut to two letters. */}
        <div className="min-w-40 flex-1">
          <h1 className="truncate text-title font-semibold">
            {dashboard.name}
          </h1>
          {oldestCopy !== null ? (
            <p role="note" className="text-xs text-muted-foreground">
              {t`Figures follow the copy of ${{
                date: formatInstant(oldestCopy, i18n.locale),
              }}`}
            </p>
          ) : null}
        </div>
        {manage && !modifying ? (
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
              onClick={() => setForm({ mode: "add" })}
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
        onChoose={(id, choice) => choose(withChoice(choices, id, choice))}
        onClear={() => choose(undefined)}
      />
      <div className="@container">
        <div
          className="grid gap-3"
          style={{
            gridTemplateColumns: "repeat(12, minmax(0, 1fr))",
            gridAutoRows: "4.5rem",
          }}
        >
          {ordered.map((widget, index) => (
            <WidgetCard
              key={widget.id}
              baseId={props.baseId}
              dashboardId={props.dashboardId}
              widget={widget}
              filters={dashboard.filters}
              choices={choices}
              editing={modifying}
              first={index === 0}
              last={index === ordered.length - 1}
              onMove={(by) => {
                const layout = moveWidget(widgets, widget.id, by);
                if (!layout) return;
                void run(() => commitLayout(layout, t`Move`));
              }}
              onResize={(step) => void run(() => resize(widget, step))}
              onEdit={() => setForm({ mode: "edit", widget })}
              onReverted={() => void reread(widget.id)}
              onDelete={() => void run(() => removeWidget(widget))}
              onDropWidget={(draggedId) => {
                const layout = placeWidget(widgets, draggedId, index);
                if (!layout) return;
                void run(() => commitLayout(layout, t`Move`));
              }}
            />
          ))}
        </div>
      </div>
      {widgets.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-sm border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          <p>
            {manage
              ? t`Add a metric, a chart, or a view.`
              : t`This dashboard has no widgets.`}
          </p>
          {manage && !modifying ? (
            <Button
              size="sm"
              onClick={() => {
                setEditing(true);
                setForm({ mode: "add" });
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
              initial={
                form.mode === "edit"
                  ? {
                      title: form.widget.title,
                      kind: isWidgetKind(form.widget.kind)
                        ? form.widget.kind
                        : "metric",
                      config: form.widget.config,
                    }
                  : null
              }
              onSubmit={async (draft) => {
                await saveWidget(draft);
                setForm(null);
              }}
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
            onSubmit={async (filters) => {
              await history.filters(dashboard.filters, filters, t`Filters`);
              setFiltering(false);
            }}
            onCancel={() => setFiltering(false)}
          />
        </DialogContent>
      </Dialog>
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
      >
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
      </PromptDialog>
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
  /** An earlier version was put back from the trail (ADR 0089). */
  onReverted: () => void;
  onDelete: () => void;
  onDropWidget: (draggedId: string) => void;
  widget: WidgetModel;
  filters: readonly DashboardFilter[];
  choices: DashboardChoices;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const [earlier, setEarlier] = useState(false);
  // On a phone widgets go one under another, across the whole page: a
  // size chosen there would be one nobody sees.
  const phone = useNarrowScreen();
  const { locale } = useLocale();
  const catalog = useCatalog();
  // A sum or a mean is written as its field is: euros stay euros.
  const tables = catalog.data?.find((item) => item.id === props.baseId)?.tables;
  const measured = measuredColumn(tables, props.widget.config);
  const readId = configString(props.widget.config, "tableId");
  // What the dashboard's filters keep of its table's rows (ADR 0253), and
  // those that say nothing of them.
  const { filter, apart } = dashboardFilterOn(props.filters, props.choices, {
    id: readId,
    fields: (tables?.find((table) => table.id === readId)?.columns ?? []).map(
      filteredField,
    ),
  });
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
      },
      WHILE_SHOWN,
    ),
    // Another choice: what was drawn stays, faded, until the new is there.
    placeholderData: keepPreviousData,
  });
  const fault = data.error ? widgetFault(reasonOf(data.error).code) : null;
  // Groups of people come as their accounts: the base's people name them.
  const named = groupsPeople(data.data);
  const collaborators = useQuery({
    ...api.catalog.collaborators.queryOptions({ baseId: props.baseId }),
    enabled: named,
  });
  const people = useMemo(
    () =>
      new Map(
        (collaborators.data?.users ?? []).map((person) => [person.id, person]),
      ),
    [collaborators.data],
  );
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
  const shown = unreadable(data) ? undefined : data.data;
  const name = props.widget.title;
  const { dragProps, dragButtonProps, isDragging } = useWidgetDrag(
    props.widget.id,
    name,
    props.editing,
  );
  const ref = useRef<HTMLElement>(null);
  const { dropProps, isDropTarget } = useWidgetDrop(
    ref,
    props.widget.id,
    props.onDropWidget,
    props.editing,
  );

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
        <div
          className={cn(
            "min-h-0 flex-1 p-3",
            data.isPlaceholderData && "opacity-60",
          )}
          aria-busy={data.isPlaceholderData || undefined}
        >
          {data.isLoading || (named && collaborators.isLoading) ? (
            <Loading className="h-full">
              <Skeleton className="h-full" />
            </Loading>
          ) : named && collaborators.isError && !collaborators.data ? (
            <LoadFailed error={collaborators.error} part />
          ) : shown?.kind === "metric" ? (
            <p className="flex h-full items-center justify-center text-display font-semibold tabular-nums">
              {shown.fn === "last"
                ? lastValueText(shown.value, measured, locale)
                : formatAggregate(shown.value, shown.fn, measured, locale, 2)}
            </p>
          ) : shown?.kind === "chart" ? (
            <Suspense
              fallback={
                <Loading className="h-full">
                  <Skeleton className="h-full" />
                </Loading>
              }
            >
              <ChartView
                data={shown}
                title={name}
                measured={measured}
                second={measuredColumn(
                  tables,
                  props.widget.config,
                  "secondColumn",
                )}
                people={people}
              />
            </Suspense>
          ) : shown?.kind === "pivot" ? (
            <PivotView
              data={shown}
              title={name}
              measured={measured}
              rowsLabel={
                settingLabel(tables, props.widget.config, "rowsBy") ?? "—"
              }
              columnsLabel={
                settingLabel(tables, props.widget.config, "columnsBy") ?? "—"
              }
              people={people}
            />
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
          ) : fault ? (
            // What it reads is gone: trying again would answer the same.
            <WidgetFaultNote fault={fault} />
          ) : (
            <div className="flex h-full flex-col items-start justify-center gap-2">
              <p className="text-sm text-danger">{errorText(data.error)}</p>
              <Button
                size="xs"
                variant="outline"
                disabled={data.isFetching}
                onClick={() => void data.refetch()}
              >
                {t`Try again`}
              </Button>
            </div>
          )}
        </div>
        {apart.length > 0 ? (
          <p className="flex items-center gap-1.5 border-t border-border px-3 py-1 text-xs text-muted-foreground">
            <FilterX className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">
              {t`Not filtered by: ${{
                filters: apart.map(({ label }) => label).join(", "),
              }}`}
            </span>
          </p>
        ) : null}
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
