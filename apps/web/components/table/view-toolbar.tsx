import {
  canGroupBy,
  canSortBy,
  MAX_VIEW_GROUPS,
  MAX_VIEW_SORTS,
  isListType,
  type ViewExport,
} from "@tableurdb/core";
import { cn, Input, Tooltip } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  ArrowDownUp,
  ChevronDown,
  Download,
  EyeOff,
  FileArchive,
  Filter,
  GitPullRequestArrow,
  LayoutDashboard,
  Group,
  LayoutTemplate,
  MonitorSmartphone,
  Palette,
  Plus,
  Printer,
  Redo2,
  Rows3,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Undo2,
  Upload,
  Webhook,
  Workflow,
  Zap,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useFoldedTools } from "../../lib/narrow-screen";
import type { CatalogColumn, ViewConfig } from "../../lib/types";
import { ColorRulesEditor } from "./color-rules-editor";
import { FormatRulesEditor } from "./format-rules-editor";
import { SaveState } from "../shell/save-state";
import { useScreenActions, type ScreenAction } from "../shell/screen-actions";
import { type OfferedTemplates, RowTemplateMenu } from "./row-template-menu";
import {
  DataMenu,
  LocalSettings,
  type LocalSettingsProps,
  RulesMenu,
} from "./view-actions";
import {
  ActiveFilters,
  ColorControl,
  FieldsControl,
  FilterControl,
  HeightControl,
  LevelsControl,
  type Opened,
  ToolButton,
  useFilterDraft,
} from "./view-tools";
import type { People } from "../../lib/people";
import type { ViewTrial } from "./use-view-settings";
import { ViewAudience } from "./view-audience";
import { RowsFound, type RowsWithin } from "./rows-found";

/** The bar's tools that open a menu or a popover of their own. */
type Tool = "fields" | "sort" | "group" | "height" | "colour";

export type ViewPatch = Partial<{
  [K in keyof ViewConfig]: ViewConfig[K] | null;
}>;

export function ViewToolbar(props: {
  config: ViewConfig;
  /** Every field of the table in the view's order, hidden ones included. */
  columns: readonly CatalogColumn[];
  people: People;
  search: string;
  onSearch: (value: string) => void;
  /** How many rows what is searched leaves, once they are read. */
  found: { total: number; estimated: boolean; within: RowsWithin } | undefined;
  onPatch: (patch: ViewPatch) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Each set only for those who may: export, import, the row trash. */
  onExport?: ((format: ViewExport) => void) | undefined;
  /** Prints the view whole; set with the export, which it is (ADR 0153). */
  onPrint?: (() => void) | undefined;
  onImport?: (() => void) | undefined;
  onTrash?: (() => void) | undefined;
  /** Shown to those who make the dashboards of the base. */
  onDashboard?: (() => void) | undefined;
  /** Shown to whoever may propose a change to a row, or answer one. */
  onProposals?: (() => void) | undefined;
  /** Shown to those who manage the table's automations. */
  onAutomations?: (() => void) | undefined;
  /** Opens the table's status circuit, for whoever manages its structure. */
  onCircuit?: (() => void) | undefined;
  onWebhooks?: (() => void) | undefined;
  /** Opens the dialog that adds a field; unset when the person may not. */
  onAddField?: (() => void) | undefined;
  /** Opens a field's settings; given when the reader may change them. */
  onEditField?: ((column: CatalogColumn) => void) | undefined;
  /** Shown to those who may add rows. */
  onNewRow?: () => void;
  /** What a new row may start from; set with `onNewRow`. */
  templates?: OfferedTemplates | undefined;
  /**
   * What the view draws, which says the tools it takes: a grid, all of
   * them; another view of rows, all but groups and the rows' height; a
   * form, which draws no row, none of those that choose or arrange rows.
   */
  shape: "grid" | "rows" | "form";
  /** Whether the view draws its rows group by group. */
  groups: boolean;
  filterOpen: boolean;
  onFilterOpen: (open: boolean) => void;
  /** Whether the settings folded behind their button are shown. */
  settingsOpen: boolean;
  onSettingsOpen: (open: boolean) => void;
  /**
   * Set when the reader's settings are theirs alone: they may not change
   * the view, which may be locked, or chose to set it for themselves first.
   */
  localSettings?: LocalSettingsProps | undefined;
  /** Set when they may choose so. */
  trial?: ViewTrial | undefined;
  /** When the last change reached the database: the bar says so. */
  savedAt?: Date | null;
  saveStatus?: "idle" | "saving" | "saved" | "error";
}) {
  const { t } = useLingui();
  const { config, columns, onPatch, settingsOpen } = props;
  const [draft, setDraft] = useFilterDraft(config.filter);
  const [searchText, setSearchText] = useState(props.search);
  // Clear search, on an empty view, empties the query the page holds: the
  // box follows it, or it would still show the words that found nothing.
  const [seenSearch, setSeenSearch] = useState(props.search);
  if (props.search !== seenSearch) {
    setSeenSearch(props.search);
    if (props.search === "") setSearchText("");
  }
  // Saved for everyone or given up, what was theirs alone takes its mark off
  // the bar, and the keyboard with it: the filter's button has it then.
  const alone = props.localSettings?.why === "chosen";
  const filterTool = useRef<HTMLSpanElement>(null);
  const ending = useRef(false);
  useEffect(() => {
    if (alone || !ending.current) return;
    ending.current = false;
    filterTool.current?.querySelector("button")?.focus();
  }, [alone]);
  const ends = (act: (() => void) | undefined) =>
    act &&
    (() => {
      ending.current = true;
      act();
    });
  const [rulesOpen, setRulesOpen] = useState(false);
  const [formatOpen, setFormatOpen] = useState(false);
  const formatOn = (config.format?.length ?? 0) > 0;
  const folded = useFoldedTools();
  const settingsId = useId();
  // The tool open, when the command palette opened it; otherwise each
  // opens from its own button.
  const [tool, setTool] = useState<Tool | null>(null);
  // Folding or unfolding the bar takes the open tool's button away: the
  // tool closes with it, or it would open by itself once drawn again.
  const [drawnFolded, setDrawnFolded] = useState(folded);
  if (folded !== drawnFolded) {
    setDrawnFolded(folded);
    setTool(null);
  }
  const opened = (which: Tool): Opened => ({
    open: tool === which,
    onOpenChange: (open) => setTool(open ? which : null),
  });
  const openTool = (which: Tool) => {
    // Under a wide screen the tools fold behind one button: unfold them
    // first.
    if (folded) props.onSettingsOpen(true);
    setTool(which);
  };
  const searchId = useId();
  const search = useEffectEvent((text: string) => props.onSearch(text));
  useEffect(() => {
    const timer = setTimeout(() => search(searchText.trim()), 250);
    return () => clearTimeout(timer);
  }, [searchText]);

  const isGrid = props.shape === "grid";
  const drawsRows = props.shape !== "form";
  const hidden = new Set(config.hiddenFields ?? []);
  const holdsFiles = columns.some(
    (column) => column.fieldType === "attachment" && !hidden.has(column.name),
  );
  const sorts = config.sort ?? [];
  const groups = config.groupBy ?? [];

  // The controls of the view, laid out in one line on a wide screen;
  // under it (`useFoldedTools`), the filter stays in the line and the
  // others fold behind one button, which unfolds them in a second band.
  const audience = <ViewAudience trial={props.trial} />;
  const fieldsControl = (
    <FieldsControl
      audience={audience}
      opened={opened("fields")}
      columns={columns}
      hidden={hidden}
      onHidden={(names) => onPatch({ hiddenFields: names })}
      onAddField={props.onAddField}
      onEditField={props.onEditField}
    />
  );
  const filterControl = (
    <FilterControl
      audience={audience}
      filter={config.filter}
      disabled={config.filtersDisabled === true}
      columns={columns}
      people={props.people}
      open={props.filterOpen}
      onOpenChange={props.onFilterOpen}
      draft={draft}
      onDraft={setDraft}
      onFilter={(filter) => onPatch({ filter })}
      onDisabled={(filtersDisabled) => onPatch({ filtersDisabled })}
    />
  );
  const sortControl = (
    <LevelsControl
      audience={audience}
      opened={opened("sort")}
      icon={<ArrowDownUp className="h-3.5 w-3.5" aria-hidden />}
      label={
        sorts.length > 0
          ? t`Sorted by ${plural(sorts.length, { one: "# field", other: "# fields" })}`
          : t`Sort`
      }
      levels={sorts}
      fields={columns.filter(canSortBy)}
      max={MAX_VIEW_SORTS}
      addLabel={t`Add a sort`}
      onLevels={(sort) => onPatch({ sort })}
    />
  );
  const groupControl = props.groups ? (
    <LevelsControl
      audience={audience}
      opened={opened("group")}
      icon={<Group className="h-3.5 w-3.5" aria-hidden />}
      label={
        groups.length > 0
          ? t`Grouped by ${plural(groups.length, { one: "# field", other: "# fields" })}`
          : t`Group`
      }
      levels={groups}
      fields={columns.filter(canGroupBy)}
      max={MAX_VIEW_GROUPS}
      addLabel={t`Add a level`}
      onLevels={(groupBy) => onPatch({ groupBy })}
    />
  ) : null;
  const heightControl = isGrid ? (
    <HeightControl
      opened={opened("height")}
      height={config.rowHeight}
      onHeight={(rowHeight) => onPatch({ rowHeight })}
    />
  ) : null;
  const colorControl = (
    <ColorControl
      opened={opened("colour")}
      color={config.color}
      selectable={columns.filter((column) => isListType(column.fieldType))}
      onColor={(color) => onPatch({ color })}
      onEditRules={() => setRulesOpen(true)}
      formatOn={formatOn}
      onEditFormat={() => setFormatOpen(true)}
    />
  );
  // Every tool of the bar, offered by the command palette as well: what
  // the bar does not draw for this reader, the palette does not offer.
  const actions: ScreenAction[] = [];
  const offer = (action: ScreenAction | false | undefined) => {
    if (action) actions.push(action);
  };
  const { onNewRow, onExport, onPrint, onImport, onTrash } = props;
  const { onAutomations, onCircuit, onProposals, onWebhooks } = props;
  const { onDashboard } = props;
  offer(
    onNewRow && {
      id: "table.add-row",
      label: t`Add a row`,
      icon: Plus,
      run: onNewRow,
    },
  );
  const manageTemplates = onNewRow && props.templates?.onManage;
  offer(
    manageTemplates && {
      id: "table.row-templates",
      label: t`Row templates`,
      icon: LayoutTemplate,
      run: manageTemplates,
    },
  );
  if (drawsRows) {
    offer({
      id: "table.fields",
      label: t`Show or hide fields`,
      icon: EyeOff,
      run: () => openTool("fields"),
    });
    offer({
      id: "table.filter",
      label: t`Filter the rows`,
      icon: Filter,
      run: () => props.onFilterOpen(true),
    });
    offer({
      id: "table.sort",
      label: t`Sort the rows`,
      icon: ArrowDownUp,
      run: () => openTool("sort"),
    });
    offer(
      props.groups && {
        id: "table.group",
        label: t`Group the rows`,
        icon: Group,
        run: () => openTool("group"),
      },
    );
    offer(
      isGrid && {
        id: "table.height",
        label: t`Row height`,
        icon: Rows3,
        run: () => openTool("height"),
      },
    );
    offer({
      id: "table.colour",
      label: t`Colour the rows`,
      icon: Palette,
      run: () => openTool("colour"),
    });
    offer(
      props.trial &&
        !props.trial.alone && {
          id: "table.view-alone",
          label: t`Set this view for me alone`,
          icon: MonitorSmartphone,
          run: props.trial.start,
        },
    );
    offer(
      props.localSettings?.onSave && {
        id: "table.view-save",
        label: t`Save this view for everyone`,
        icon: Save,
        run: props.localSettings.onSave,
      },
    );
    offer(
      props.localSettings?.onGiveUp && {
        id: "table.view-give-up",
        label: t`Go back to the saved view`,
        icon: Undo2,
        run: props.localSettings.onGiveUp,
      },
    );
    offer({
      id: "table.search",
      label: t`Search this view`,
      icon: Search,
      run: () => document.getElementById(searchId)?.focus(),
    });
  }
  offer(
    props.canUndo && {
      id: "table.undo",
      label: t`Undo`,
      icon: Undo2,
      shortcut: "undo",
      run: props.onUndo,
    },
  );
  offer(
    props.canRedo && {
      id: "table.redo",
      label: t`Redo`,
      icon: Redo2,
      shortcut: "redo",
      run: props.onRedo,
    },
  );
  if (onExport) {
    offer({
      id: "table.export-csv",
      label: t`Export view as CSV`,
      icon: Download,
      run: () => onExport("csv"),
    });
    offer({
      id: "table.export-xlsx",
      label: t`Export view to Excel`,
      icon: Download,
      run: () => onExport("xlsx"),
    });
    offer({
      id: "table.export-json",
      label: t`Export view to JSON`,
      icon: Download,
      run: () => onExport("json"),
    });
    offer(
      holdsFiles && {
        id: "table.export-files",
        label: t`Download the view's files`,
        icon: FileArchive,
        run: () => onExport("zip"),
      },
    );
    offer(
      onPrint && {
        id: "table.print",
        label: t`Print the view`,
        icon: Printer,
        run: onPrint,
      },
    );
  }
  offer(
    onImport && {
      id: "table.import",
      label: t`Import a file`,
      icon: Upload,
      run: onImport,
    },
  );
  offer(
    onDashboard && {
      id: "table.dashboard",
      label: t`Make a dashboard`,
      icon: LayoutDashboard,
      run: onDashboard,
    },
  );
  offer(
    onProposals && {
      id: "table.proposals",
      label: t`Proposed changes`,
      icon: GitPullRequestArrow,
      run: onProposals,
    },
  );
  offer(
    onTrash && {
      id: "table.trash",
      label: t`Row trash`,
      icon: Trash2,
      run: onTrash,
    },
  );
  offer(
    onAutomations && {
      id: "table.automations",
      label: t`Automations`,
      icon: Zap,
      run: onAutomations,
    },
  );
  offer(
    onCircuit && {
      id: "table.circuit",
      label: t`Status circuit`,
      icon: Workflow,
      run: onCircuit,
    },
  );
  offer(
    onWebhooks && {
      id: "table.webhooks",
      label: t`Webhooks`,
      icon: Webhook,
      run: onWebhooks,
    },
  );
  useScreenActions(actions);

  const settingsActive =
    hidden.size > 0 ||
    sorts.length > 0 ||
    groups.length > 0 ||
    config.color?.mode === "select" ||
    config.color?.mode === "rules" ||
    formatOn;

  return (
    <div className="border-b border-border bg-card">
      {/* The tools on the right take what the line has left, and a line of
          their own only where they no longer fit in it: none lies outside. */}
      <div className="relative flex min-h-9 flex-wrap items-center gap-0.5 px-2 py-0.5">
        {props.onNewRow ? (
          <>
            {/* Same verb as the grid's last row; this one opens the new row. */}
            <Tooltip content={t`Add a row and open it`}>
              <ToolButton
                onClick={(event) => {
                  // The second press of a double click adds no second row.
                  if (event.detail < 2) props.onNewRow?.();
                }}
                className="text-primary"
                aria-label={t`Add a row and open it`}
              >
                <Plus className="h-4 w-4" aria-hidden />
                <span className="max-md:hidden">{t`Add a row`}</span>
              </ToolButton>
            </Tooltip>
            {props.templates ? <RowTemplateMenu {...props.templates} /> : null}
            <span
              aria-hidden
              className="mx-1 h-4 w-px shrink-0 bg-border max-md:mx-0"
            />
          </>
        ) : null}
        {!drawsRows ? null : folded ? (
          <>
            <span
              ref={filterTool}
              data-tour-anchor="filter"
              className="inline-flex"
            >
              {filterControl}
            </span>
            <Tooltip content={t`View settings`}>
              <ToolButton
                active={settingsActive}
                aria-label={t`View settings`}
                aria-expanded={settingsOpen}
                aria-controls={settingsId}
                onClick={() => props.onSettingsOpen(!settingsOpen)}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
                <ChevronDown
                  className={cn("h-3.5 w-3.5", settingsOpen && "rotate-180")}
                  aria-hidden
                />
              </ToolButton>
            </Tooltip>
          </>
        ) : (
          <>
            {fieldsControl}
            <span
              ref={filterTool}
              data-tour-anchor="filter"
              className="inline-flex"
            >
              {filterControl}
            </span>
            {sortControl}
            {groupControl}
            {heightControl}
            {colorControl}
          </>
        )}
        <ColorRulesEditor
          open={drawsRows && rulesOpen}
          onOpenChange={setRulesOpen}
          columns={columns}
          people={props.people}
          rules={
            config.color?.mode === "rules" ? (config.color.rules ?? []) : []
          }
          onSave={(rules) =>
            onPatch({
              color: rules.length > 0 ? { mode: "rules", rules } : null,
            })
          }
        />
        <FormatRulesEditor
          open={drawsRows && formatOpen}
          onOpenChange={setFormatOpen}
          columns={columns}
          people={props.people}
          rules={config.format ?? []}
          onSave={(rules) =>
            onPatch({ format: rules.length > 0 ? rules : null })
          }
        />

        <div className="flex min-w-min flex-1 basis-0 items-center justify-end gap-1">
          <SaveState
            status={props.saveStatus}
            savedAt={props.savedAt}
            compact
          />
          {props.localSettings ? (
            <LocalSettings
              {...props.localSettings}
              onSave={ends(props.localSettings.onSave)}
              onGiveUp={ends(props.localSettings.onGiveUp)}
            />
          ) : null}
          <ToolButton
            aria-label={t`Undo`}
            disabled={!props.canUndo}
            onClick={props.onUndo}
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden />
          </ToolButton>
          <ToolButton
            aria-label={t`Redo`}
            disabled={!props.canRedo}
            onClick={props.onRedo}
          >
            <Redo2 className="h-3.5 w-3.5" aria-hidden />
          </ToolButton>
          {drawsRows ? (
            // On a phone the box holds three letters between the buttons:
            // it takes their line while someone types in it.
            <div className="relative min-w-16 flex-1 max-md:focus-within:absolute max-md:focus-within:inset-x-2 max-md:focus-within:z-lifted md:max-w-44 md:min-w-32">
              <Search
                className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 opacity-50"
                aria-hidden
              />
              <Input
                id={searchId}
                aria-label={t`Search this view`}
                placeholder={t`Search`}
                className="h-7 w-full pl-7 text-xs"
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
              />
              {/* Seen under the rows, or in their place. */}
              <RowsFound
                total={props.found?.total}
                estimated={props.found?.estimated}
                within={props.found?.within ?? "all"}
                searched
                className="sr-only"
              />
            </div>
          ) : null}
          <DataMenu
            onExport={onExport}
            holdsFiles={holdsFiles}
            onPrint={onPrint}
            onImport={onImport}
            onDashboard={onDashboard}
            onTrash={onTrash}
            onProposals={onProposals}
          />
          <RulesMenu
            onAutomations={onAutomations}
            onCircuit={onCircuit}
            onWebhooks={onWebhooks}
          />
        </div>
      </div>
      {drawsRows && folded && settingsOpen ? (
        <div
          id={settingsId}
          className="flex flex-wrap items-center gap-0.5 border-t border-border px-2 py-0.5"
        >
          {fieldsControl}
          {sortControl}
          {groupControl}
          {heightControl}
          {colorControl}
        </div>
      ) : null}
      {drawsRows && !config.filtersDisabled ? (
        <ActiveFilters
          filter={config.filter}
          columns={columns}
          people={props.people}
          onOpen={() => props.onFilterOpen(true)}
          onFilter={(filter) => onPatch({ filter })}
        />
      ) : null}
    </div>
  );
}
