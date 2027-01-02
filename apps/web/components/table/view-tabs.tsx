import {
  Checkbox,
  cn,
  Dialog,
  DialogContent,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@tableurdb/ui";
import {
  AlignLeft,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Copy,
  History,
  Info,
  Lock,
  LockOpen,
  Pencil,
  Share2,
  SlidersHorizontal,
  Plus,
  Trash2,
  User,
} from "lucide-react";
import {
  LINK_PERMISSIONS,
  NAME_CHARS,
  VIEW_TYPES,
  type ViewType,
} from "@tableurdb/core";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Earlier } from "../history/earlier";
import { Additions } from "../../lib/additions";
import { trpc } from "../../lib/trpc";
import { grants, type Grant, type ViewItem } from "../../lib/types";
import { ConfirmDialog, PromptDialog } from "../shell/dialogs";
import type { LinkedAddress } from "./linked-scope";
import { ShareDialog } from "./share-dialog";
import { VIEW_ICONS, VIEW_LABELS, viewKind } from "./view-kinds";
import { useScreenActions, type ScreenAction } from "../shell/screen-actions";
import { useTrashActions, useTrashDays } from "../../lib/trash";
import { useLingui } from "@lingui/react/macro";
import { useAct } from "../../lib/act";

export function ViewTabs(props: {
  baseId: string;
  tableId: string;
  views: readonly ViewItem[];
  /** An earlier version says what it did of every field. */
  seesEveryField: boolean;
  /** They are kept to some of the table's views, and change none of them. */
  bound: boolean;
  activeId: string | undefined;
  /** The row open beside the view: it stays open beside another. */
  rowId: string | undefined;
  /** The linked rows the page is kept to: its other views are too. */
  linked: LinkedAddress;
  role: Grant | null;
  userCanEditView: (view: ViewItem) => boolean;
  onChanged: () => Promise<unknown>;
  onCreated: (view: ViewItem) => void;
  /** Copies a view as the page shows it, and opens the copy. */
  onDuplicate: (viewId: string) => void;
  /** Gives the open view another's settings; set where there is one. */
  onTakeSettings: (() => void) | undefined;
  className?: string;
}) {
  const { t } = useLingui();
  const days = useTrashDays();
  const { trashed } = useTrashActions();
  const [renaming, setRenaming] = useState<ViewItem | null>(null);
  const [earlier, setEarlier] = useState<ViewItem | null>(null);
  const [describing, setDescribing] = useState<ViewItem | null>(null);
  const [deleting, setDeleting] = useState<ViewItem | null>(null);
  const [sharing, setSharing] = useState<ViewItem | null>(null);
  const [creating, setCreating] = useState<{
    type: ViewType;
    personal: boolean;
    additions: Additions;
  } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  // The open view's tab comes into the bar, which scrolls: a view opened by
  // a link, or one past the bar's end, left the bar with none marked.
  const openTab = useRef<HTMLDivElement>(null);
  useEffect(() => {
    openTab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.activeId]);
  const collaborative = grants(props.role, "views.manage");
  // Making a view for everyone and putting the tabs in order.
  const arranges = collaborative && !props.bound;
  // A link is offered to whom the server lets make it: a view's shows its
  // rows, an export; a form's takes answers in.
  const mayLink = (view: ViewItem) =>
    LINK_PERMISSIONS[view.viewType === "form" ? "form" : "view"].every(
      (permission) => grants(props.role, permission),
    );

  const { run } = useAct(() => props.onChanged());

  /** In a dialog, which says a refusal itself: the views read again after. */
  async function inDialog(action: () => Promise<unknown>) {
    await action();
    await props.onChanged();
  }

  /** A view a place left or right among the tabs the person sees. */
  function move(view: ViewItem, by: -1 | 1) {
    const order = props.views.map((item) => item.id);
    const at = order.indexOf(view.id);
    const other = order[at + by];
    if (at < 0 || other === undefined) return;
    order[at + by] = view.id;
    order[at] = other;
    void run(() =>
      trpc.catalog.reorderViews.mutate({ tableId: props.tableId, order }),
    );
  }

  // A new view and the open one's link, offered by the command palette
  // too, to whom the tabs offer them.
  const shown = props.views.find((view) => view.id === props.activeId);
  const actions: ScreenAction[] = [
    {
      id: "view.new",
      label: t`New view`,
      icon: Plus,
      run: () => setNewOpen(true),
    },
  ];
  if (props.onTakeSettings) {
    actions.push({
      id: "view.take-settings",
      label: t`Take another view's settings`,
      icon: SlidersHorizontal,
      run: props.onTakeSettings,
    });
  }
  if (shown && collaborative && !shown.personal && mayLink(shown)) {
    actions.push({
      id: "view.share",
      label: t`Share view`,
      icon: Share2,
      run: () => setSharing(shown),
    });
  }
  useScreenActions(actions);

  return (
    // Each view is a page of its own: links, the open one marked current.
    <nav
      className={cn(
        "flex min-w-0 items-stretch gap-3 overflow-x-auto px-1",
        props.className,
      )}
      aria-label={t`Views`}
      data-tour-anchor="views"
    >
      {props.views.map((view, index) => {
        const Icon = VIEW_ICONS[viewKind(view.viewType)];
        const active = view.id === props.activeId;
        const editable = props.userCanEditView(view);
        return (
          <div
            key={view.id}
            ref={active ? openTab : undefined}
            className={cn(
              "group flex shrink-0 items-center gap-1 border-b-2 px-0.5 text-sm",
              active
                ? "border-primary font-medium text-foreground"
                : "border-unseen text-muted-foreground hover:text-foreground",
            )}
          >
            <Link
              aria-current={active ? "page" : undefined}
              to="/b/$baseId/t/$tableId/{-$viewId}"
              params={{
                baseId: props.baseId,
                tableId: props.tableId,
                viewId: view.id,
              }}
              search={{
                ...(props.rowId === undefined ? {} : { row: props.rowId }),
                ...props.linked,
              }}
              className="flex items-center gap-1.5 py-2"
            >
              <Icon className="h-3.5 w-3.5" aria-hidden />
              <span className="max-w-40 truncate">{view.name}</span>
              {view.personal ? (
                <User
                  className="h-3 w-3 opacity-60"
                  aria-label={t`Personal view`}
                />
              ) : null}
              {view.locked ? (
                <Lock
                  className="h-3 w-3 opacity-60"
                  aria-label={t`Locked view`}
                />
              ) : null}
            </Link>
            {active &&
            typeof view.config.description === "string" &&
            view.config.description ? (
              // What the view is for, on its name rather than in a band
              // over its rows.
              <Popover>
                <PopoverTrigger>
                  <button
                    type="button"
                    aria-label={t`What this view is for`}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <Info className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  aria-label={t`What this view is for`}
                  className="max-w-sm text-sm whitespace-pre-line"
                >
                  {view.config.description}
                </PopoverContent>
              </Popover>
            ) : null}
            {active ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted"
                  aria-label={t`View actions`}
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem
                    disabled={!editable}
                    onSelect={() => setRenaming(view)}
                  >
                    <Pencil className="h-4 w-4" aria-hidden />
                    {t`Rename`}
                  </DropdownMenuItem>
                  {view.personal || !props.seesEveryField ? null : (
                    <DropdownMenuItem
                      disabled={!editable}
                      onSelect={() => setEarlier(view)}
                    >
                      <History className="h-4 w-4" aria-hidden />
                      {t`Earlier versions`}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    disabled={!editable}
                    onSelect={() => setDescribing(view)}
                  >
                    <AlignLeft className="h-4 w-4" aria-hidden />
                    {t`Describe the view`}
                  </DropdownMenuItem>
                  {arranges ? (
                    <>
                      <DropdownMenuItem
                        disabled={index === 0}
                        onSelect={() => move(view, -1)}
                      >
                        <ArrowLeft className="h-4 w-4" aria-hidden />
                        {t`Move left`}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={index === props.views.length - 1}
                        onSelect={() => move(view, 1)}
                      >
                        <ArrowRight className="h-4 w-4" aria-hidden />
                        {t`Move right`}
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  <DropdownMenuItem onSelect={() => props.onDuplicate(view.id)}>
                    <Copy className="h-4 w-4" aria-hidden />
                    {t`Duplicate`}
                  </DropdownMenuItem>
                  {props.onTakeSettings ? (
                    <DropdownMenuItem onSelect={props.onTakeSettings}>
                      <SlidersHorizontal className="h-4 w-4" aria-hidden />
                      {t`Take another view's settings`}
                    </DropdownMenuItem>
                  ) : null}
                  {grants(props.role, "schema.manage") &&
                  !props.bound &&
                  !view.personal ? (
                    <DropdownMenuItem
                      onSelect={() =>
                        void run(() =>
                          trpc.catalog.updateView.mutate({
                            viewId: view.id,
                            locked: !view.locked,
                          }),
                        )
                      }
                    >
                      {view.locked ? (
                        <LockOpen className="h-4 w-4" aria-hidden />
                      ) : (
                        <Lock className="h-4 w-4" aria-hidden />
                      )}
                      {view.locked ? t`Unlock view` : t`Lock view`}
                    </DropdownMenuItem>
                  ) : null}
                  {collaborative && !view.personal && mayLink(view) ? (
                    <DropdownMenuItem onSelect={() => setSharing(view)}>
                      <Share2 className="h-4 w-4" aria-hidden />
                      {t`Share view`}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    danger
                    disabled={!editable}
                    onSelect={() => setDeleting(view)}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                    {t`Delete view`}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        );
      })}
      <DropdownMenu open={newOpen} onOpenChange={setNewOpen}>
        <DropdownMenuTrigger
          aria-label={t`New view`}
          className="flex h-7 w-7 shrink-0 items-center justify-center self-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Plus className="h-4 w-4" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {/* A view is shared unless its author keeps it: asked when it
              is named, not by listing every type twice. */}
          {VIEW_TYPES.map((type) => {
            const Icon = VIEW_ICONS[type];
            return (
              <DropdownMenuItem
                key={type}
                onSelect={() =>
                  setCreating({
                    type,
                    personal: !arranges,
                    additions: new Additions(),
                  })
                }
              >
                <Icon className="h-4 w-4" aria-hidden />
                {t(VIEW_LABELS[type])}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      {creating ? (
        <PromptDialog
          open
          onOpenChange={(open) => !open && setCreating(null)}
          title={creating.personal ? t`New personal view` : t`New view`}
          label={t`View name`}
          maxLength={NAME_CHARS}
          initial={t(VIEW_LABELS[creating.type])}
          submitLabel={t`Create`}
          onSubmit={(name) =>
            inDialog(async () => {
              const asked = {
                tableId: props.tableId,
                name,
                viewType: creating.type,
                personal: creating.personal,
              };
              const view = await creating.additions.add(asked, (id) =>
                trpc.catalog.createView.mutate({ id, ...asked }),
              );
              props.onCreated(view);
            })
          }
        >
          {arranges ? (
            <label className="mt-1 flex items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={creating.personal}
                onChange={(event) =>
                  setCreating({ ...creating, personal: event.target.checked })
                }
              />
              <span className="flex flex-col">
                {t`Personal view`}
                <span className="text-xs text-muted-foreground">
                  {t`Only you see it. Others keep the shared views.`}
                </span>
              </span>
            </label>
          ) : null}
        </PromptDialog>
      ) : null}
      {renaming ? (
        <PromptDialog
          open
          onOpenChange={(open) => !open && setRenaming(null)}
          title={t`Rename view`}
          label={t`View name`}
          maxLength={NAME_CHARS}
          initial={renaming.name}
          onSubmit={(name) =>
            inDialog(() =>
              trpc.catalog.updateView.mutate({ viewId: renaming.id, name }),
            )
          }
          under={
            renaming.personal || !props.seesEveryField ? null : (
              <Earlier
                kind="view"
                id={renaming.id}
                tableId={props.tableId}
                seen={() => ({ name: renaming.name, config: renaming.config })}
              />
            )
          }
        />
      ) : null}
      {earlier ? (
        <Dialog open onOpenChange={(open) => !open && setEarlier(null)}>
          <DialogContent title={t`Earlier versions`}>
            <Earlier
              kind="view"
              id={earlier.id}
              tableId={props.tableId}
              seen={() => ({ name: earlier.name, config: earlier.config })}
            />
          </DialogContent>
        </Dialog>
      ) : null}
      {describing ? (
        <PromptDialog
          open
          optional
          multiline
          onOpenChange={(open) => !open && setDescribing(null)}
          title={t`Describe the view`}
          label={t`What this view is for (empty: no description)`}
          initial={
            typeof describing.config.description === "string"
              ? describing.config.description
              : ""
          }
          onSubmit={(text) =>
            inDialog(() =>
              trpc.catalog.updateView.mutate({
                viewId: describing.id,
                patch: { description: text || null },
              }),
            )
          }
        />
      ) : null}
      {sharing ? (
        <ShareDialog
          // As it now is: its form may still be being saved as this opens.
          view={props.views.find(({ id }) => id === sharing.id) ?? sharing}
          onClose={() => setSharing(null)}
        />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setDeleting(null)}
          title={t`Delete the view “${{ name: deleting.name }}”?`}
          description={t`The view goes to the base's trash for ${{ days }} days. The data is not touched.`}
          confirmLabel={t`Delete`}
          onConfirm={async () => {
            const view = deleting;
            await inDialog(() =>
              trpc.catalog.deleteView.mutate({ viewId: view.id }),
            );
            trashed(t`View moved to the trash`, "view", view.id);
          }}
        />
      ) : null}
    </nav>
  );
}
