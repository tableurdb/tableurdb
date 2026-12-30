import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@tableurdb/ui";
import type { ViewExport } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import {
  ChevronDown,
  Database,
  Download,
  FileArchive,
  GitPullRequestArrow,
  LayoutDashboard,
  MonitorSmartphone,
  Printer,
  Trash2,
  Upload,
  Webhook,
  Workflow,
  Zap,
} from "lucide-react";
import { ToolButton } from "./view-tools";

export type LocalSettingsProps = {
  /**
   * Why they are theirs alone: the view is locked, is not theirs to change,
   * or they chose to set it for themselves first.
   */
  why: "locked" | "not-theirs" | "chosen";
  /** Keeps what they changed in a copy of the view; unset with nothing to. */
  onKeep: (() => void) | undefined;
  /** Saves it for everyone; set on a view they may change, once changed. */
  onSave?: (() => void) | undefined;
  /** Goes back to the view as stored; set where they chose. */
  onGiveUp?: (() => void) | undefined;
};

/**
 * That what the reader sets on this view is theirs alone and does not last:
 * a mark of the bar, its reason and what can be done of it a click away,
 * rather than a band over the rows.
 */
export function LocalSettings(props: LocalSettingsProps) {
  const { t } = useLingui();
  const chosen = props.why === "chosen";
  const name = chosen ? t`For you alone` : t`Local settings`;
  const reason = {
    locked: t`This view is locked: the sort, the filters and the fields you choose here are shown to you alone, until you leave the table.`,
    "not-theirs": t`This view is not yours to change: the sort, the filters and the fields you choose here are shown to you alone, until you leave the table.`,
    chosen: t`The sort, the filters and the fields you choose here are shown to you alone, until you save them for everyone or leave the table.`,
  }[props.why];
  return (
    <Popover>
      <PopoverTrigger>
        <button
          type="button"
          className={cn(
            "mr-1 inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
            chosen
              ? "bg-accent text-accent-foreground"
              : "text-muted-foreground",
          )}
        >
          <MonitorSmartphone className="h-3.5 w-3.5" aria-hidden />
          <span className="max-md:sr-only">{name}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={name} className="max-w-xs text-sm">
        <div className="flex flex-col items-start gap-3">
          <p>{reason}</p>
          {props.onSave ? (
            <Button size="sm" onClick={props.onSave}>
              {t`Save for everyone`}
            </Button>
          ) : null}
          {props.onGiveUp ? (
            <Button size="sm" variant="outline" onClick={props.onGiveUp}>
              {t`Go back to the saved view`}
            </Button>
          ) : null}
          {props.onKeep ? (
            <Button size="sm" variant="outline" onClick={props.onKeep}>
              {t`Keep them in a copy of the view`}
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The table's data: export or print the view's rows, import a file, put its
 * figures on a dashboard, and the rows deleted. Each is offered only to
 * whoever may; with none, there is no menu.
 */
export function DataMenu(props: {
  onExport?: ((format: ViewExport) => void) | undefined;
  /** Whether the view shows a field of files: they are taken out too. */
  holdsFiles?: boolean;
  onPrint?: (() => void) | undefined;
  onImport?: (() => void) | undefined;
  onTrash?: (() => void) | undefined;
  /** Begins a dashboard from the table (ADR 0306). */
  onDashboard?: (() => void) | undefined;
  /** The changes proposed to the table's rows that wait (ADR 0237). */
  onProposals?: (() => void) | undefined;
}) {
  const { t } = useLingui();
  const { onExport: exportTo, onImport: importFile, onTrash } = props;
  const { onDashboard, onProposals } = props;
  if (!exportTo && !importFile && !onDashboard && !onTrash && !onProposals)
    return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ToolButton aria-label={t`Data`}>
          <Database className="h-3.5 w-3.5" aria-hidden />
          <span className="max-md:hidden">{t`Data`}</span>
          <ChevronDown
            className="h-3.5 w-3.5 opacity-60 max-md:hidden"
            aria-hidden
          />
        </ToolButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {exportTo ? (
          <>
            <DropdownMenuItem onSelect={() => exportTo("csv")}>
              <Download className="h-4 w-4" aria-hidden />
              {t`Export view as CSV`}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => exportTo("xlsx")}>
              <Download className="h-4 w-4" aria-hidden />
              {t`Export view to Excel`}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => exportTo("json")}>
              <Download className="h-4 w-4" aria-hidden />
              {t`Export view to JSON`}
            </DropdownMenuItem>
            {props.holdsFiles ? (
              <DropdownMenuItem onSelect={() => exportTo("zip")}>
                <FileArchive className="h-4 w-4" aria-hidden />
                {t`Download the view's files`}
              </DropdownMenuItem>
            ) : null}
            {props.onPrint ? (
              <DropdownMenuItem onSelect={props.onPrint}>
                <Printer className="h-4 w-4" aria-hidden />
                {t`Print the view`}
              </DropdownMenuItem>
            ) : null}
          </>
        ) : null}
        {importFile ? (
          <>
            {exportTo ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem onSelect={importFile}>
              <Upload className="h-4 w-4" aria-hidden />
              {t`Import a file`}
            </DropdownMenuItem>
          </>
        ) : null}
        {onDashboard ? (
          <>
            {exportTo || importFile ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem onSelect={onDashboard}>
              <LayoutDashboard className="h-4 w-4" aria-hidden />
              {t`Make a dashboard`}
            </DropdownMenuItem>
          </>
        ) : null}
        {onProposals || onTrash ? (
          <>
            {exportTo || importFile || onDashboard ? (
              <DropdownMenuSeparator />
            ) : null}
            {onProposals ? (
              <DropdownMenuItem onSelect={onProposals}>
                <GitPullRequestArrow className="h-4 w-4" aria-hidden />
                {t`Proposed changes`}
              </DropdownMenuItem>
            ) : null}
            {onTrash ? (
              <DropdownMenuItem onSelect={onTrash}>
                <Trash2 className="h-4 w-4" aria-hidden />
                {t`Row trash`}
              </DropdownMenuItem>
            ) : null}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The table's rules: its automations and its status circuit, each a page
 * of its own, offered only to whoever may change them.
 */
export function RulesMenu(props: {
  onAutomations?: (() => void) | undefined;
  onCircuit?: (() => void) | undefined;
  onWebhooks?: (() => void) | undefined;
}) {
  const { t } = useLingui();
  if (!props.onAutomations && !props.onCircuit && !props.onWebhooks)
    return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ToolButton aria-label={t`Rules`}>
          <Workflow className="h-3.5 w-3.5" aria-hidden />
          <span className="max-md:hidden">{t`Rules`}</span>
          <ChevronDown
            className="h-3.5 w-3.5 opacity-60 max-md:hidden"
            aria-hidden
          />
        </ToolButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {props.onAutomations ? (
          <DropdownMenuItem onSelect={props.onAutomations}>
            <Zap className="h-4 w-4" aria-hidden />
            {t`Automations`}
          </DropdownMenuItem>
        ) : null}
        {props.onCircuit ? (
          <DropdownMenuItem onSelect={props.onCircuit}>
            <Workflow className="h-4 w-4" aria-hidden />
            {t`Status circuit`}
          </DropdownMenuItem>
        ) : null}
        {props.onWebhooks ? (
          <DropdownMenuItem onSelect={props.onWebhooks}>
            <Webhook className="h-4 w-4" aria-hidden />
            {t`Webhooks`}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
