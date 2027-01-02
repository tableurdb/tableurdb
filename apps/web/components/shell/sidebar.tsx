import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Kbd,
  Loading,
  SkeletonText,
  textLink,
} from "@tableurdb/ui";
import { NAME_CHARS } from "@tableurdb/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Earlier } from "../history/earlier";
import {
  ArrowDown,
  ArrowUp,
  BookCopy,
  ChevronsDownUp,
  ChevronsUpDown,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  CopyPlus,
  FileUp,
  Database,
  Folder,
  Link2,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Table2,
  Trash,
  Trash2,
  Workflow,
} from "lucide-react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { workspaceGroups } from "../../lib/workspace-groups";
import { useWorkspaces } from "../../lib/workspaces";
import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { useTrackJob } from "../../lib/jobs";
import type { NavigationMode } from "../../lib/narrow-screen";
import { useTrashActions, useTrashDays } from "../../lib/trash";
import { useCatalogChanges } from "../../lib/realtime";
import { useCopy } from "../../lib/clipboard";
import { useDrawnTogether } from "../../lib/drawn-together";
import { useCatalog, useMayRead } from "../../lib/session";
import {
  readSidebarCollapsed,
  toggleSidebarFold,
  writeSidebarCollapsed,
} from "../../lib/sidebar-collapsed";
import { resolveShortcuts } from "../../lib/shortcut-list";
import { useShortcuts } from "../../lib/shortcuts";
import {
  readSidebarWidth,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  writeSidebarWidth,
} from "../../lib/sidebar-width";
import { trpc, useTRPC } from "../../lib/trpc";
import type { CatalogBase, CatalogTable } from "../../lib/types";
import { grants, type Permission } from "../../lib/types";
import { InstanceMark, InstanceName } from "../brand/instance-mark";
import { CopyTableDialog } from "./copy-table-dialog";
import { copyTargets } from "./copy-table-model";
import { ConfirmDialog, PromptDialog } from "./dialogs";
import { LoadFailed } from "./load-failed";
import { NewTableDialog } from "./new-table-dialog";
import { SidebarDashboards } from "./sidebar-dashboards";
import { treeWaits } from "./sidebar-dashboards-model";
import { SidebarSources } from "./sidebar-sources";
import { ResizeHandle } from "./resize-handle";
import { openCommandPalette } from "./command-palette";
import { JobsMenu } from "./jobs-menu";
import { NotificationBell } from "./notification-bell";
import { TrashDialog } from "./trash-dialog";
import { UserMenu } from "./user-menu";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../../lib/errors";
import { useKeyNames } from "../../lib/key-names";
import { useSnapshotGaps } from "../../lib/snapshot-report";
import { tableAddress } from "../../lib/table-address";
import { sayAndReport } from "../../lib/act";

type CatalogFolder = CatalogBase["folders"][number];

type Dialog =
  | { kind: "rename-base"; base: CatalogBase }
  | { kind: "delete-base"; base: CatalogBase }
  | { kind: "create-table"; base: CatalogBase }
  | { kind: "create-folder"; base: CatalogBase }
  | { kind: "rename-folder"; base: CatalogBase; folder: CatalogFolder }
  | { kind: "delete-folder"; base: CatalogBase; folder: CatalogFolder }
  | { kind: "rename-table"; table: CatalogTable }
  | { kind: "copy-table"; table: CatalogTable; base: CatalogBase }
  | { kind: "delete-table"; table: CatalogTable; base: CatalogBase }
  | { kind: "trash"; base: CatalogBase }
  | null;

export function useInvalidateCatalog() {
  const queryClient = useQueryClient();
  const api = useTRPC();
  return async () => {
    // A workspace's page and the navigation list the same bases under it. An
    // open row, a board's cards and a circuit's page read a table's circuit.
    await Promise.all(
      [
        api.catalog.list.queryKey(),
        api.catalog.workspaces.queryKey(),
        api.catalog.workspace.pathKey(),
        api.catalog.getCircuit.pathKey(),
        api.catalog.circuitCounts.pathKey(),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
  };
}

/** A workspace's name over its bases, a link for whoever is in it. */
function WorkspaceHeading(props: {
  id: string;
  name: string | null;
  inIt: boolean;
}) {
  const { t } = useLingui();
  const line =
    "mt-2 flex min-h-6 items-center px-1 text-xs font-medium text-muted-foreground";
  const name = <span className="truncate">{props.name ?? t`Workspace`}</span>;
  if (!props.inIt) return <p className={line}>{name}</p>;
  return (
    <Link
      to="/w/$workspaceId"
      params={{ workspaceId: props.id }}
      aria-label={
        props.name ? t`Workspace ${{ name: props.name }}` : t`Workspace`
      }
      className={cn(line, "hover:underline")}
    >
      {name}
    </Link>
  );
}

/** One table line in the sidebar, at the root or inside a folder. */
function SidebarTableRow(props: {
  base: CatalogBase;
  table: CatalogTable;
  index: number;
  siblings: readonly CatalogTable[];
  manage: boolean;
  active: boolean;
  pinned: boolean;
  onPin: () => void;
  onRename: () => void;
  onMove: (delta: number) => void;
  onDuplicate: (withData: boolean) => void;
  /** Absent where no other base may take a copy. */
  onCopyElsewhere: (() => void) | undefined;
  onDelete: () => void;
  onMoveToFolder: (folderId: string | null) => void;
}) {
  const { t } = useLingui();
  const {
    base,
    table,
    index,
    siblings,
    manage,
    active,
    pinned,
    onPin,
    onRename,
    onMove,
    onDuplicate,
    onCopyElsewhere,
    onDelete,
    onMoveToFolder,
  } = props;
  return (
    <li>
      <div
        className={cn(
          "group flex items-center gap-1.5 rounded-md px-1.5 py-1 text-sm hover:bg-muted",
          active && "bg-accent text-accent-foreground",
        )}
      >
        <Table2 className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden />
        <Link
          to="/b/$baseId/t/$tableId/{-$viewId}"
          params={tableAddress(base.id, table.id)}
          className="min-w-0 flex-1 truncate"
        >
          {table.name}
        </Link>
        <PinButton pinned={pinned} name={table.name} onToggle={onPin} />
        {manage ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              className="-my-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100"
              aria-label={t`Actions for ${{ name: table.name }}`}
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={onRename}>
                <Pencil className="h-4 w-4" aria-hidden />
                {t`Rename`}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={index === 0}
                onSelect={() => onMove(-1)}
              >
                <ArrowUp className="h-4 w-4" aria-hidden />
                {t`Move up`}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={index === siblings.length - 1}
                onSelect={() => onMove(1)}
              >
                <ArrowDown className="h-4 w-4" aria-hidden />
                {t`Move down`}
              </DropdownMenuItem>
              {base.folders.length > 0 || table.folderId ? (
                <>
                  <DropdownMenuSeparator />
                  {table.folderId ? (
                    <DropdownMenuItem onSelect={() => onMoveToFolder(null)}>
                      <Folder className="h-4 w-4" aria-hidden />
                      {t`Move out of folder`}
                    </DropdownMenuItem>
                  ) : null}
                  {base.folders
                    .filter((folder) => folder.id !== table.folderId)
                    .map((folder) => (
                      <DropdownMenuItem
                        key={folder.id}
                        onSelect={() => onMoveToFolder(folder.id)}
                      >
                        <Folder className="h-4 w-4" aria-hidden />
                        {t`Move to ${{ name: folder.name }}`}
                      </DropdownMenuItem>
                    ))}
                </>
              ) : null}
              {/* A table that lives in a source is not copied from here. */}
              {table.external ? null : (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => onDuplicate(false)}>
                    <Copy className="h-4 w-4" aria-hidden />
                    {t`Duplicate structure`}
                  </DropdownMenuItem>
                  {grants(table.role, "data.export") ? (
                    <DropdownMenuItem onSelect={() => onDuplicate(true)}>
                      <CopyPlus className="h-4 w-4" aria-hidden />
                      {t`Duplicate with rows`}
                    </DropdownMenuItem>
                  ) : null}
                  {onCopyElsewhere ? (
                    <DropdownMenuItem onSelect={onCopyElsewhere}>
                      <BookCopy className="h-4 w-4" aria-hidden />
                      {t`Copy to another base…`}
                    </DropdownMenuItem>
                  ) : null}
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onSelect={onDelete}>
                <Trash2 className="h-4 w-4" aria-hidden />
                {t`Delete table`}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </li>
  );
}

/** Pins or unpins a base or a table for its reader, from the sidebar. */
function PinButton(props: {
  pinned: boolean;
  name: string;
  onToggle: () => void;
}) {
  const { t } = useLingui();
  return (
    <button
      type="button"
      className={cn(
        "-my-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:opacity-100",
        props.pinned
          ? "opacity-60"
          : "opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100",
      )}
      aria-label={
        props.pinned
          ? t`Unpin ${{ name: props.name }}`
          : t`Pin ${{ name: props.name }}`
      }
      aria-pressed={props.pinned}
      onClick={props.onToggle}
    >
      {props.pinned ? (
        <PinOff className="h-3.5 w-3.5" aria-hidden />
      ) : (
        <Pin className="h-3.5 w-3.5" aria-hidden />
      )}
    </button>
  );
}

/** Scrolls a list to the line of the page shown, if the list hides it. */
function showCurrentLine(list: HTMLElement | null): void {
  if (!list) return;
  // The base is current too, and comes before its table.
  const lines = [
    ...list.querySelectorAll<HTMLAnchorElement>('a[aria-current="page"]'),
  ];
  const current = lines.at(-1);
  if (!current) return;
  const { top, bottom } = list.getBoundingClientRect();
  // A pinned table has two lines: one in view is enough.
  const seen = lines.some((line) => {
    const box = line.getBoundingClientRect();
    return (
      line.href === current.href &&
      box.height > 0 &&
      box.top >= top &&
      box.bottom <= bottom
    );
  });
  if (!seen) current.scrollIntoView({ block: "center" });
}

/**
 * What the keyboard stands on in a list, brought back into view: a table
 * added from the list's own button pushes that button down, and a dialog
 * that closes gives the keyboard back without scrolling to it.
 */
function showKeyboard(list: HTMLElement | null): void {
  const on = document.activeElement;
  if (list?.contains(on) && on?.matches(":focus-visible"))
    on.scrollIntoView({ block: "nearest" });
}

export function Sidebar({
  user,
  mode,
  onClose,
}: {
  /** Beside the page, or on a narrow screen folded away or open over it. */
  mode: NavigationMode;
  onClose: () => void;
  user: {
    displayName: string;
    email: string;
    mfaEnrolled: boolean;
    /** Whether the policy asks for a factor before creating a base. */
    mfaForBases?: boolean;
    /** Whether the policy lets this account create bases (ADR 0044). */
    canCreateBases?: boolean;
    isAdmin?: boolean;
    isSupport?: boolean;
    isAuditor?: boolean;
    /** Parts of Administration given apart (ADR 0126). */
    instanceRoles?: readonly string[];
  };
}) {
  const { t } = useLingui();
  const keys = useKeyNames();
  const days = useTrashDays();
  const errorText = useErrorText();
  const navigate = useNavigate();
  // The base and table of the page shown, whichever page it is.
  const params = useParams({ strict: false });
  const api = useTRPC();
  const catalog = useCatalog();
  // Until the second factor the policy asks for is set up, the server
  // answers about the account alone (ADR 0043): the navigation then
  // holds the account's menu and nothing it would be refused.
  const reads = useMayRead();
  const invalidate = useInvalidateCatalog();
  const trackJob = useTrackJob();
  const snapshotGaps = useSnapshotGaps();
  const { trashed } = useTrashActions();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(readSidebarCollapsed);
  // What is folded is kept in this browser, as the sidebar's width is.
  useEffect(() => {
    writeSidebarCollapsed(collapsed);
  }, [collapsed]);
  const [width, setWidth] = useState(readSidebarWidth);
  const aside = useRef<HTMLElement>(null);
  useEffect(() => {
    // Opened over the page: focus moves into it, as into a dialog.
    if (mode === "open") aside.current?.querySelector("a")?.focus();
  }, [mode]);
  // A page opened by its address, a link or the palette: its line is
  // brought into view when the list hides it, and left alone otherwise.
  const list = useRef<HTMLElement>(null);
  const known = catalog.data !== undefined;
  useEffect(() => {
    if (known) showCurrentLine(list.current);
  }, [known, params.baseId, params.tableId]);
  useEffect(() => {
    if (catalog.data) showKeyboard(list.current);
  }, [catalog.data]);
  useCatalogChanges(params.baseId, invalidate);
  const bases = catalog.data ?? [];
  // The page's base names its dashboards in the tree, read once the
  // catalog says the base is there: the tree waits for them on its first
  // drawing (a second at most), where their names pushed its tables down.
  const shownBase = bases.some((base) => base.id === params.baseId)
    ? params.baseId
    : undefined;
  const dashboardNames = useQuery({
    ...api.dashboards.list.queryOptions({ baseId: shownBase ?? "" }),
    enabled: shownBase !== undefined,
  });
  const treeDrawn = useDrawnTogether(
    treeWaits({
      catalog: !catalog.isPending,
      baseShown: shownBase !== undefined,
      names: !dashboardNames.isLoading,
    }),
  );
  const workspaceList = useWorkspaces();
  const workspaces = workspaceList.data ?? [];
  const shortcuts = useShortcuts();
  const { pinned } = resolveShortcuts(bases, shortcuts.data);

  /**
   * Does something to the catalog from a menu or a move and reads it again.
   * A refusal is said here, in a toast, and the answer is whether it was
   * done: nothing is thrown for a menu to drop.
   */
  async function act(action: () => Promise<unknown>): Promise<boolean> {
    try {
      await action();
      await invalidate();
      return true;
    } catch (cause) {
      sayAndReport(cause, errorText);
      return false;
    }
  }

  /**
   * Does something to the catalog from one of the dialogs below, then reads
   * it again. A refusal is thrown to the dialog, which says it beside what
   * was typed and stays open (`useAction`), as a view's dialogs do.
   */
  async function change(action: () => Promise<unknown>): Promise<void> {
    await action();
    await invalidate();
  }

  async function duplicateBase(base: CatalogBase) {
    let jobId: string;
    try {
      ({ jobId } = await trpc.catalog.duplicateBase.mutate({
        baseId: base.id,
      }));
    } catch (cause) {
      sayAndReport(cause, errorText);
      return;
    }
    await trackJob(jobId, {
      label: t`Duplicating ${{ name: base.name }}…`,
      onDone: (job) => {
        void invalidate();
        const copy = job.result?.baseId;
        // A copy carries what a snapshot does; what it left out is said.
        const gaps = snapshotGaps(job.result);
        if (gaps.length > 0) toast.warning(gaps.join(" · "));
        return {
          message: t`Base copied`,
          action:
            typeof copy === "string"
              ? {
                  label: t`Open`,
                  onClick: () =>
                    void navigate({
                      to: "/b/$baseId",
                      params: { baseId: copy },
                    }),
                }
              : undefined,
        };
      },
    });
  }

  /** Copies a table into a base, its own or another; a refusal is thrown. */
  async function copyTable(
    base: CatalogBase,
    table: CatalogTable,
    withData: boolean,
  ) {
    const own = base.tables.some((item) => item.id === table.id);
    const { jobId } = await trpc.catalog.duplicateTable.mutate({
      tableId: table.id,
      withData,
      ...(own ? {} : { baseId: base.id }),
    });
    void trackJob(jobId, {
      label: own
        ? t`Duplicating ${{ name: table.name }}…`
        : t`Copying ${{ name: table.name }}…`,
      onDone: (job) => {
        void invalidate();
        const copy = job.result?.tableId;
        const gaps = snapshotGaps(job.result);
        if (gaps.length > 0) toast.warning(gaps.join(" · "));
        return {
          message: own
            ? t`Table duplicated`
            : t`Table copied to ${{ base: base.name }}`,
          action:
            typeof copy === "string"
              ? {
                  label: t`Open`,
                  onClick: () =>
                    void navigate({
                      to: "/b/$baseId/t/$tableId/{-$viewId}",
                      params: tableAddress(base.id, copy),
                    }),
                }
              : undefined,
        };
      },
    });
  }

  async function duplicate(
    base: CatalogBase,
    table: CatalogTable,
    withData: boolean,
  ) {
    try {
      await copyTable(base, table, withData);
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }

  async function moveTable(
    base: CatalogBase,
    table: CatalogTable,
    siblings: readonly CatalogTable[],
    delta: number,
  ) {
    const order = siblings.map((item) => item.id);
    const index = order.indexOf(table.id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= order.length) return;
    const [moved] = order.splice(index, 1);
    if (moved) order.splice(target, 0, moved);
    await act(() =>
      table.folderId
        ? trpc.catalog.reorderFolderTables.mutate({
            folderId: table.folderId,
            order,
          })
        : trpc.catalog.reorderTables.mutate({ baseId: base.id, order }),
    );
  }

  async function moveFolder(
    base: CatalogBase,
    folder: CatalogFolder,
    delta: number,
  ) {
    const order = base.folders.map((item) => item.id);
    const index = order.indexOf(folder.id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= order.length) return;
    const [moved] = order.splice(index, 1);
    if (moved) order.splice(target, 0, moved);
    await act(() =>
      trpc.catalog.reorderFolders.mutate({ baseId: base.id, order }),
    );
  }

  return (
    <aside
      ref={aside}
      inert={mode === "closed"}
      className={cn(
        "relative flex shrink-0 flex-col border-r border-border bg-background",
        mode !== "docked" &&
          "fixed inset-y-0 left-0 z-dialog max-w-[85vw] transition-transform duration-panel",
        // Folded away, it casts nothing on the page's edge.
        mode === "open" && "shadow-lg",
        mode === "closed" && "-translate-x-full",
      )}
      style={{ width }}
      onKeyDown={(event) => {
        if (mode === "open" && event.key === "Escape") onClose();
      }}
    >
      <div className="flex h-11 shrink-0 items-center px-2">
        <Link
          to="/"
          className="flex min-w-0 items-center gap-2 rounded-md py-1 pr-2 pl-1.5 hover:bg-muted"
        >
          <InstanceMark className="h-5 w-5" />
          <span className="truncate text-sm font-semibold">
            <InstanceName />
          </span>
        </Link>
      </div>
      {reads ? (
        <button
          type="button"
          onClick={openCommandPalette}
          data-tour-anchor="command"
          className="mx-2 flex h-7 items-center gap-2 rounded-md border border-border bg-card px-2 text-sm text-muted-foreground hover:bg-muted"
        >
          <Search className="h-4 w-4" aria-hidden />
          <span className="flex-1 text-left">{t`Search`}</span>
          <Kbd>{`${keys.mod} K`}</Kbd>
        </button>
      ) : null}
      <nav
        ref={list}
        className="flex-1 overflow-y-auto px-2 py-3"
        aria-label={t`Bases`}
        data-tour-anchor="sidebar"
        hidden={!reads}
        onFocus={() => showKeyboard(list.current)}
      >
        {pinned.length > 0 ? (
          <section aria-label={t`Pinned`} className="mb-3">
            <span className="mb-1 block px-1 text-xs font-medium text-muted-foreground">
              {t`Pinned`}
            </span>
            <ul className="flex flex-col gap-0.5">
              {pinned.map((item) => (
                <li
                  key={item.kind === "base" ? item.base.id : item.table.id}
                  className="group flex items-center gap-1.5 rounded-md px-1.5 py-1 text-sm hover:bg-muted"
                >
                  {item.kind === "base" ? (
                    <>
                      <Database
                        className="h-3.5 w-3.5 shrink-0 text-primary"
                        aria-hidden
                      />
                      <Link
                        to="/b/$baseId"
                        params={{ baseId: item.base.id }}
                        className="min-w-0 flex-1 truncate"
                      >
                        {item.base.name}
                      </Link>
                    </>
                  ) : (
                    <>
                      <Table2
                        className="h-3.5 w-3.5 shrink-0 opacity-70"
                        aria-hidden
                      />
                      <Link
                        to="/b/$baseId/t/$tableId/{-$viewId}"
                        params={tableAddress(item.base.id, item.table.id)}
                        className="min-w-0 flex-1 truncate"
                      >
                        {item.table.name}
                        <span className="ml-1 text-xs text-muted-foreground">
                          {item.base.name}
                        </span>
                      </Link>
                    </>
                  )}
                  <PinButton
                    pinned
                    name={
                      item.kind === "base" ? item.base.name : item.table.name
                    }
                    onToggle={() =>
                      void shortcuts.setPinned(
                        item.kind === "base"
                          ? { baseId: item.base.id }
                          : { tableId: item.table.id },
                        false,
                      )
                    }
                  />
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <div className="mb-1 flex items-center justify-between gap-1 px-1">
          <span className="text-xs font-medium text-muted-foreground">
            {t`Bases`}
          </span>
          <div className="flex items-center">
            {bases.length > 0 ? (
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6"
                aria-label={
                  bases.every((base) => collapsed.has(base.id))
                    ? t`Expand all bases`
                    : t`Collapse all bases`
                }
                onClick={() => {
                  setCollapsed((current) => toggleSidebarFold(current, bases));
                }}
              >
                {bases.every((base) => collapsed.has(base.id)) ? (
                  <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden />
                ) : (
                  <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden />
                )}
              </Button>
            ) : null}
            {user.canCreateBases === false ? null : (
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6"
                aria-label={t`New base`}
                onClick={() => void navigate({ to: "/bases/new" })}
              >
                <Plus className="h-4 w-4" aria-hidden />
              </Button>
            )}
          </div>
        </div>
        {!treeDrawn ? (
          <Loading className="px-1 py-2">
            <SkeletonText lines={4} />
          </Loading>
        ) : null}
        {catalog.isError && !catalog.data ? (
          <div className="px-1 py-2">
            <LoadFailed error={catalog.error} part />
          </div>
        ) : null}
        {workspaceList.isError && !workspaceList.data ? (
          <div className="px-1 py-2">
            <LoadFailed error={workspaceList.error} part />
          </div>
        ) : null}
        {bases.length === 0 && catalog.isSuccess ? (
          <div className="px-1 py-2 text-sm">
            <p className="text-muted-foreground">{t`No bases yet.`}</p>
            {user.canCreateBases === false ? null : (
              <button
                type="button"
                className={textLink("mt-1")}
                onClick={() => void navigate({ to: "/bases/new" })}
              >
                {t`New base`}
              </button>
            )}
          </div>
        ) : null}
        {/* The tree comes in the wait's place: drawn beneath it, the
            workspaces' headings were pushed down by it, then up. */}
        {treeDrawn ? (
          <ul className="flex flex-col gap-0.5">
            {workspaceGroups(bases, workspaces).map((group) => (
              <li key={group.id}>
                <WorkspaceHeading
                  id={group.id}
                  name={group.name}
                  // Someone whom a group or a table brings to a base is not
                  // in its workspace: its page would answer them nothing.
                  inIt={group.role !== null}
                />
                <ul className="flex flex-col gap-0.5">
                  {group.bases.map((base) => (
                    <SidebarBase
                      key={base.id}
                      base={base}
                      collapsed={collapsed}
                      setCollapsed={setCollapsed}
                      shortcuts={shortcuts}
                      setDialog={setDialog}
                      duplicateBase={duplicateBase}
                      duplicate={duplicate}
                      mayCopyElsewhere={copyTargets(bases, base.id).length > 0}
                      moveTable={moveTable}
                      moveFolder={moveFolder}
                      act={act}
                    />
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ) : null}
        <SidebarSources bases={bases} />
      </nav>
      <div className="mt-auto flex items-center gap-1 border-t border-border px-2 py-1.5">
        <UserMenu user={user} />
        {reads ? <JobsMenu /> : null}
        {reads ? <NotificationBell /> : null}
      </div>
      {mode === "docked" ? (
        <ResizeHandle
          width={width}
          keyboard
          label={t`Resize the sidebar`}
          bounds={{
            min: SIDEBAR_WIDTH_MIN,
            max: SIDEBAR_WIDTH_MAX,
            reset: SIDEBAR_WIDTH_DEFAULT,
          }}
          onResize={(next, phase) => {
            // While dragging, the panel alone changes width: the tree of
            // bases is drawn again once, when the drag ends.
            if (aside.current) aside.current.style.width = `${String(next)}px`;
            if (phase === "end") {
              setWidth(next);
              writeSidebarWidth(next);
            }
          }}
        />
      ) : null}

      {dialog?.kind === "trash" ? (
        <TrashDialog
          baseId={dialog.base.id}
          baseName={dialog.base.name}
          onOpenChange={(open) => !open && setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "rename-base" ? (
        <PromptDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={t`Rename base`}
          label={t`Base name`}
          maxLength={NAME_CHARS}
          initial={dialog.base.name}
          onSubmit={(name) =>
            change(() =>
              trpc.catalog.updateBase.mutate({ baseId: dialog.base.id, name }),
            )
          }
          under={
            <Earlier
              kind="base"
              id={dialog.base.id}
              seen={() => ({
                name: dialog.base.name,
                description: dialog.base.description,
              })}
              onReverted={() => invalidate()}
            />
          }
        />
      ) : null}
      {dialog?.kind === "delete-base" ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setDialog(null)}
          title={t`Delete the base “${{ name: dialog.base.name }}”?`}
          description={
            dialog.base.homeSchema
              ? t`The base and its tables go to the trash: you can restore it from the home page for ${{ days }} days. The schema ${{ schema: dialog.base.homeSchema }} stays in the external source.`
              : t`The base and its tables go to the trash: you can restore it from the home page for ${{ days }} days.`
          }
          confirmLabel={t`Delete`}
          onConfirm={async () => {
            const base = dialog.base;
            await change(() =>
              trpc.catalog.deleteBase.mutate({ baseId: base.id }),
            );
            trashed(t`Base moved to the trash`, "base", base.id);
            if (params.baseId === base.id) void navigate({ to: "/" });
          }}
        />
      ) : null}
      {dialog?.kind === "create-folder" ? (
        <PromptDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={t`New folder in ${{ name: dialog.base.name }}`}
          label={t`Folder name`}
          maxLength={NAME_CHARS}
          initial=""
          onSubmit={(name) =>
            change(() =>
              trpc.catalog.createFolder.mutate({
                baseId: dialog.base.id,
                name,
              }),
            )
          }
        />
      ) : null}
      {dialog?.kind === "rename-folder" ? (
        <PromptDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={t`Rename folder`}
          label={t`Folder name`}
          maxLength={NAME_CHARS}
          initial={dialog.folder.name}
          onSubmit={(name) =>
            change(() =>
              trpc.catalog.updateFolder.mutate({
                folderId: dialog.folder.id,
                name,
              }),
            )
          }
          under={
            <Earlier
              kind="folder"
              id={dialog.folder.id}
              seen={() => ({ name: dialog.folder.name })}
              onReverted={() => invalidate()}
            />
          }
        />
      ) : null}
      {dialog?.kind === "delete-folder" ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setDialog(null)}
          title={t`Delete the folder “${{ name: dialog.folder.name }}”?`}
          description={t`Its tables stay in the base, back at the root. The folder itself is removed.`}
          confirmLabel={t`Delete`}
          onConfirm={() =>
            change(() =>
              trpc.catalog.deleteFolder.mutate({
                folderId: dialog.folder.id,
              }),
            )
          }
        />
      ) : null}
      {dialog?.kind === "create-table" ? (
        <NewTableDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          onImport={
            grants(dialog.base.role, "data.import")
              ? () => {
                  setDialog(null);
                  void navigate({
                    to: "/b/$baseId/import",
                    params: { baseId: dialog.base.id },
                  });
                }
              : undefined
          }
          title={t`New table in ${{ name: dialog.base.name }}`}
          onCreate={async ({ name, columns }) => {
            const created = await trpc.catalog.createTable.mutate({
              baseId: dialog.base.id,
              name,
              columns,
            });
            await invalidate();
            void navigate({
              to: "/b/$baseId/t/$tableId/{-$viewId}",
              params: tableAddress(dialog.base.id, created.id),
            });
          }}
        />
      ) : null}
      {dialog?.kind === "rename-table" ? (
        <PromptDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={t`Rename table`}
          label={t`Table name`}
          maxLength={NAME_CHARS}
          initial={dialog.table.name}
          onSubmit={(name) =>
            change(() =>
              trpc.catalog.updateTable.mutate({
                tableId: dialog.table.id,
                name,
              }),
            )
          }
          under={
            <Earlier
              kind="table"
              id={dialog.table.id}
              seen={() => ({
                name: dialog.table.name,
                description: dialog.table.description,
              })}
              onReverted={() => invalidate()}
            />
          }
        >
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={dialog.table.trailReads}
              onChange={(event) => {
                const trailReads = event.target.checked;
                const previous = dialog.table.trailReads;
                setDialog({
                  kind: "rename-table",
                  table: { ...dialog.table, trailReads },
                });
                void act(() =>
                  trpc.catalog.updateTable.mutate({
                    tableId: dialog.table.id,
                    trailReads,
                  }),
                ).then((done) => {
                  if (done) return;
                  setDialog((current) =>
                    current?.kind === "rename-table"
                      ? {
                          kind: "rename-table",
                          table: {
                            ...current.table,
                            trailReads: previous,
                          },
                        }
                      : current,
                  );
                });
              }}
            />
            <span>{t`Record who opens this table on the change trail`}</span>
          </label>
        </PromptDialog>
      ) : null}
      {dialog?.kind === "copy-table" ? (
        <CopyTableDialog
          table={dialog.table}
          siblings={dialog.base.tables}
          targets={copyTargets(bases, dialog.base.id)}
          onCopy={(target, withData) =>
            copyTable(target, dialog.table, withData)
          }
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "delete-table" ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setDialog(null)}
          title={t`Delete the table “${{ name: dialog.table.name }}”?`}
          description={t`The table, its views, and the links to it go to the base's trash for ${{ days }} days.`}
          confirmLabel={t`Delete`}
          onConfirm={async () => {
            const table = dialog.table;
            await change(() =>
              trpc.catalog.deleteTable.mutate({ tableId: table.id }),
            );
            trashed(t`Table moved to the trash`, "table", table.id);
            if (params.tableId === table.id)
              void navigate({
                to: "/b/$baseId",
                params: { baseId: dialog.base.id },
              });
          }}
        />
      ) : null}
    </aside>
  );
}

/**
 * One base of the sidebar: its line and its menu, and under it its folders
 * and its tables. What changes the catalog goes through the sidebar, which
 * holds the dialogs and reads the catalog again.
 */
function SidebarBase({
  base,
  collapsed,
  setCollapsed,
  shortcuts,
  setDialog,
  duplicateBase,
  duplicate,
  mayCopyElsewhere,
  moveTable,
  moveFolder,
  act,
}: {
  base: CatalogBase;
  /** The bases and folders folded shut, by id. */
  collapsed: ReadonlySet<string>;
  setCollapsed: Dispatch<SetStateAction<Set<string>>>;
  shortcuts: ReturnType<typeof useShortcuts>;
  setDialog: (dialog: Dialog) => void;
  duplicateBase: (base: CatalogBase) => Promise<unknown>;
  duplicate: (
    base: CatalogBase,
    table: CatalogTable,
    withData: boolean,
  ) => Promise<unknown>;
  /** Whether another base may take a copy of its tables. */
  mayCopyElsewhere: boolean;
  moveTable: (
    base: CatalogBase,
    table: CatalogTable,
    siblings: readonly CatalogTable[],
    delta: number,
  ) => Promise<unknown>;
  moveFolder: (
    base: CatalogBase,
    folder: CatalogFolder,
    delta: number,
  ) => Promise<unknown>;
  act: (action: () => Promise<unknown>, success?: string) => Promise<unknown>;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const copy = useCopy();
  // The base and table of the page shown, whichever page it is.
  const params = useParams({ strict: false });
  const open = !collapsed.has(base.id);
  const may = (permission: Permission) => grants(base.role, permission);
  const shape = may("schema.manage");
  const manage = may("base.manage");
  return (
    <li>
      <div
        className={cn(
          "group flex items-center gap-1 rounded-md px-1 py-1 text-sm hover:bg-muted",
          params.baseId === base.id && "font-medium",
        )}
      >
        <button
          type="button"
          aria-label={
            open
              ? t`Collapse ${{ name: base.name }}`
              : t`Expand ${{ name: base.name }}`
          }
          className="-my-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground"
          onClick={() =>
            setCollapsed((current) => {
              const next = new Set(current);
              if (next.has(base.id)) next.delete(base.id);
              else next.add(base.id);
              return next;
            })
          }
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
        </button>
        <Database className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <Link
          to="/b/$baseId"
          params={{ baseId: base.id }}
          className="flex min-h-6 min-w-0 flex-1 items-center"
        >
          <span className="truncate">{base.name}</span>
        </Link>
        <PinButton
          pinned={shortcuts.pinnedBases.has(base.id)}
          name={base.name}
          onToggle={() =>
            void shortcuts.setPinned(
              { baseId: base.id },
              !shortcuts.pinnedBases.has(base.id),
            )
          }
        />
        <DropdownMenu>
          <DropdownMenuTrigger
            className="-my-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100"
            aria-label={t`Actions for ${{ name: base.name }}`}
          >
            <MoreHorizontal className="h-4 w-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {shape ? (
              <DropdownMenuItem
                onSelect={() => setDialog({ kind: "create-table", base })}
              >
                <Plus className="h-4 w-4" aria-hidden />
                {t`Add a table`}
              </DropdownMenuItem>
            ) : null}
            {shape && may("data.import") ? (
              <DropdownMenuItem
                onSelect={() =>
                  void navigate({
                    to: "/b/$baseId/import",
                    params: { baseId: base.id },
                  })
                }
              >
                <FileUp className="h-4 w-4" aria-hidden />
                {t`Import a file`}
              </DropdownMenuItem>
            ) : null}
            {manage ? (
              <DropdownMenuItem
                onSelect={() => setDialog({ kind: "rename-base", base })}
              >
                <Pencil className="h-4 w-4" aria-hidden />
                {t`Rename`}
              </DropdownMenuItem>
            ) : null}
            {manage && may("data.export") ? (
              <DropdownMenuItem onSelect={() => void duplicateBase(base)}>
                <CopyPlus className="h-4 w-4" aria-hidden />
                {t`Duplicate base`}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onSelect={() =>
                copy(`${window.location.origin}/b/${base.id}`, t`Link copied`)
              }
            >
              <Link2 className="h-4 w-4" aria-hidden />
              {t`Copy link`}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                void navigate({
                  to: "/b/$baseId/diagram",
                  params: { baseId: base.id },
                })
              }
            >
              <Workflow className="h-4 w-4" aria-hidden />
              {t`Tables and links`}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                void navigate({
                  to: "/b/$baseId/api",
                  params: { baseId: base.id },
                })
              }
            >
              <Code2 className="h-4 w-4" aria-hidden />
              {t`API and documentation`}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                void navigate({
                  to: "/b/$baseId/settings",
                  params: { baseId: base.id },
                })
              }
            >
              <Settings className="h-4 w-4" aria-hidden />
              {t`Settings and sharing`}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => setDialog({ kind: "trash", base })}
            >
              <Trash className="h-4 w-4" aria-hidden />
              {t`Trash`}
            </DropdownMenuItem>
            {manage ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  danger
                  onSelect={() => setDialog({ kind: "delete-base", base })}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                  {t`Delete base`}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open ? (
        <ul className="ml-5 flex flex-col gap-0.5 border-l border-border pl-2">
          <SidebarDashboards
            baseId={base.id}
            current={params.baseId === base.id}
            manage={grants(base.role, "dashboards.manage")}
          />
          {base.folders.map((folder, folderIndex) => {
            const inFolder = base.tables.filter(
              (table) => table.folderId === folder.id,
            );
            const folderOpen = !collapsed.has(folder.id);
            return (
              <li key={folder.id}>
                <div className="group flex items-center gap-1.5 rounded-md px-1.5 py-1 text-sm hover:bg-muted">
                  <button
                    type="button"
                    className="-my-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                    aria-expanded={folderOpen}
                    aria-label={
                      folderOpen
                        ? t`Collapse ${{ name: folder.name }}`
                        : t`Expand ${{ name: folder.name }}`
                    }
                    onClick={() =>
                      setCollapsed((current) => {
                        const next = new Set(current);
                        if (next.has(folder.id)) next.delete(folder.id);
                        else next.add(folder.id);
                        return next;
                      })
                    }
                  >
                    {folderOpen ? (
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                    )}
                  </button>
                  <Folder
                    className="h-3.5 w-3.5 shrink-0 opacity-70"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {folder.name}
                  </span>
                  {shape ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        className="-my-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100"
                        aria-label={t`Actions for ${{ name: folder.name }}`}
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent>
                        <DropdownMenuItem
                          onSelect={() =>
                            setDialog({
                              kind: "rename-folder",
                              base,
                              folder,
                            })
                          }
                        >
                          <Pencil className="h-4 w-4" aria-hidden />
                          {t`Rename`}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={folderIndex === 0}
                          onSelect={() => void moveFolder(base, folder, -1)}
                        >
                          <ArrowUp className="h-4 w-4" aria-hidden />
                          {t`Move up`}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={folderIndex === base.folders.length - 1}
                          onSelect={() => void moveFolder(base, folder, 1)}
                        >
                          <ArrowDown className="h-4 w-4" aria-hidden />
                          {t`Move down`}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          danger
                          onSelect={() =>
                            setDialog({
                              kind: "delete-folder",
                              base,
                              folder,
                            })
                          }
                        >
                          <Trash2 className="h-4 w-4" aria-hidden />
                          {t`Delete folder`}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
                {folderOpen ? (
                  <ul className="ml-4 flex flex-col gap-0.5 border-l border-border pl-2">
                    {inFolder.map((table, index) => (
                      <SidebarTableRow
                        key={table.id}
                        base={base}
                        table={table}
                        index={index}
                        siblings={inFolder}
                        manage={shape}
                        active={params.tableId === table.id}
                        pinned={shortcuts.pinnedTables.has(table.id)}
                        onPin={() =>
                          void shortcuts.setPinned(
                            { tableId: table.id },
                            !shortcuts.pinnedTables.has(table.id),
                          )
                        }
                        onRename={() =>
                          setDialog({ kind: "rename-table", table })
                        }
                        onMove={(delta) =>
                          void moveTable(base, table, inFolder, delta)
                        }
                        onDuplicate={(withData) =>
                          void duplicate(base, table, withData)
                        }
                        onCopyElsewhere={
                          mayCopyElsewhere
                            ? () =>
                                setDialog({ kind: "copy-table", table, base })
                            : undefined
                        }
                        onDelete={() =>
                          setDialog({
                            kind: "delete-table",
                            table,
                            base,
                          })
                        }
                        onMoveToFolder={(folderId) =>
                          void act(() =>
                            trpc.catalog.moveTableToFolder.mutate({
                              tableId: table.id,
                              folderId,
                            }),
                          )
                        }
                      />
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
          {base.tables
            .filter((table) => table.folderId === null)
            .map((table, index, root) => (
              <SidebarTableRow
                key={table.id}
                base={base}
                table={table}
                index={index}
                siblings={root}
                manage={shape}
                active={params.tableId === table.id}
                pinned={shortcuts.pinnedTables.has(table.id)}
                onPin={() =>
                  void shortcuts.setPinned(
                    { tableId: table.id },
                    !shortcuts.pinnedTables.has(table.id),
                  )
                }
                onRename={() => setDialog({ kind: "rename-table", table })}
                onMove={(delta) => void moveTable(base, table, root, delta)}
                onDuplicate={(withData) =>
                  void duplicate(base, table, withData)
                }
                onCopyElsewhere={
                  mayCopyElsewhere
                    ? () => setDialog({ kind: "copy-table", table, base })
                    : undefined
                }
                onDelete={() =>
                  setDialog({
                    kind: "delete-table",
                    table,
                    base,
                  })
                }
                onMoveToFolder={(folderId) =>
                  void act(() =>
                    trpc.catalog.moveTableToFolder.mutate({
                      tableId: table.id,
                      folderId,
                    }),
                  )
                }
              />
            ))}
          {/* Under the base the page is in only: repeated under every open
              base, they outnumbered its tables. The others offer a new
              table from their menu. */}
          {shape && params.baseId === base.id ? (
            <>
              <li>
                <button
                  type="button"
                  className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-sm text-muted-foreground hover:bg-muted"
                  onClick={() => setDialog({ kind: "create-folder", base })}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                  {t`Add a folder`}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-sm text-muted-foreground hover:bg-muted"
                  onClick={() => setDialog({ kind: "create-table", base })}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                  {t`Add a table`}
                </button>
              </li>
            </>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}
