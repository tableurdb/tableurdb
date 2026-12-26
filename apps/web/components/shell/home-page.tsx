import { Button, listHeading, notice, textLink } from "@tableurdb/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Plus, ShieldAlert, Table2 } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode } from "react";
import { formatAgo, formatDate } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useDrawnTogether } from "../../lib/drawn-together";
import { factorBeforeBases, useCatalog, useSession } from "../../lib/session";
import { workspaceGroups } from "../../lib/workspace-groups";
import { useWorkspaces } from "../../lib/workspaces";
import { resolveShortcuts } from "../../lib/shortcut-list";
import { useShortcuts } from "../../lib/shortcuts";
import { useTRPC, type RouterOutputs } from "../../lib/trpc";
import { useRoleLabel } from "../settings/role-label";
import { BaseLine } from "./base-line";
import { LoadFailed } from "./load-failed";
import { openNotifications } from "./notification-bell";
import { EmptyState, NotebookPage, NotebookWait } from "./notebook-page";
import {
  NOTIFICATION_ICONS,
  noticeAbout,
  useDescribeNotification,
  useOpenNotification,
} from "./notification-items";
import { PendingInvitations } from "./pending-invitations";
import { ReviewsToAnswer } from "./reviews-to-answer";
import { TrashedBases } from "./trashed-bases";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

/** How many tables "Pick up where you left off" lists. */
const RECENT_SHOWN = 6;
/** How many unread notifications "For you" lists. */
const WAITING_SHOWN = 5;

/** What is waiting for the person, as "For you" lists it. */
function waitingQuery(api: ReturnType<typeof useTRPC>) {
  return api.notifications.list.queryOptions({
    limit: WAITING_SHOWN,
    unreadOnly: true,
  });
}

type Recent = ReturnType<typeof resolveShortcuts>["recent"][number];
type Activity = RouterOutputs["catalog"]["activity"][number];

/** A section of the page, under its ruled heading. */
function Section({
  title,
  name,
  children,
}: {
  title: ReactNode;
  /** The section's name, when the heading is not plain text. */
  name?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={name ?? (typeof title === "string" ? title : undefined)}
      className="mt-10"
    >
      <h2 className={listHeading()}>{title}</h2>
      {children}
    </section>
  );
}

/**
 * What is waiting for the person: their unread notifications, the newest
 * first, each opening the row or page it is about.
 */
function ForYou() {
  const { t } = useLingui();
  const { locale } = useLocale();
  const api = useTRPC();
  const session = useSession();
  const describe = useDescribeNotification();
  const openNotification = useOpenNotification();
  const list = useQuery({
    ...waitingQuery(api),
    enabled: Boolean(session.data),
    placeholderData: keepPreviousData,
  });
  if (list.isError && !list.data) {
    return (
      <Section title={t`For you`}>
        <div className="py-3">
          <LoadFailed error={list.error} part />
        </div>
      </Section>
    );
  }
  if (!list.data) return null;
  const items = list.data.notifications;
  const more = list.data.unread - items.length;
  // Nothing waiting is not a section: the bases are what the page is for.
  if (items.length === 0) return null;
  return (
    <Section title={t`For you`}>
      <ul>
        {items.map((item) => {
          const Icon = NOTIFICATION_ICONS[item.kind];
          const about = noticeAbout(item);
          return (
            <li key={item.id} className="border-b border-rule">
              <button
                type="button"
                onClick={() => openNotification(item)}
                className="flex min-h-10 w-full items-center gap-3 py-2 text-left text-sm hover:bg-muted"
              >
                <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block">{describe(item)}</span>
                  {about ? (
                    <span className="block truncate font-medium">{about}</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatAgo(item.createdAt, locale)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {more > 0 ? (
        <button
          type="button"
          className={textLink("mt-2 text-xs")}
          onClick={() => openNotifications()}
        >
          {plural(more, {
            one: `# more in your notifications`,
            other: `# more in your notifications`,
          })}
        </button>
      ) : null}
    </Section>
  );
}

/**
 * The tables the person opened last, each with what it holds and its last
 * change: how many rows they see, when, and by whom. A client's table says
 * where its rows live instead.
 */
function PickUp({ recent }: { recent: readonly Recent[] }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const api = useTRPC();
  const session = useSession();
  const shown = recent.slice(0, RECENT_SHOWN);
  const tableIds = shown.map(({ table }) => table.id);
  const activity = useQuery({
    ...api.catalog.activity.queryOptions({ tableIds }),
    enabled: tableIds.length > 0,
    placeholderData: keepPreviousData,
  });
  const byTable = new Map<string, Activity>(
    (activity.data ?? []).map((entry) => [entry.tableId, entry]),
  );
  const rowsText = (entry: Activity | undefined) => {
    if (!entry?.rows) return "";
    const { total, estimated } = entry.rows;
    return estimated
      ? plural(total, { one: `about # row`, other: `about # rows` })
      : plural(total, { one: `# row`, other: `# rows` });
  };
  const changeText = ({ table }: Recent, entry: Activity | undefined) => {
    if (table.external) {
      return table.external.synced?.at
        ? t`Copied on ${{ date: formatDate(table.external.synced.at, locale, undefined, true) }}`
        : t`Live in ${{ source: table.external.source?.name ?? "—" }}`;
    }
    if (!entry?.changed) return "";
    const when = formatAgo(entry.changed.at, locale);
    return entry.changed.by.id === session.data?.id
      ? t`Changed ${when} by you`
      : t`Changed ${when} by ${{ name: entry.changed.by.name }}`;
  };
  return (
    <Section title={t`Pick up where you left off`}>
      {activity.isError && !activity.data ? (
        <div className="py-3">
          <LoadFailed error={activity.error} part />
        </div>
      ) : null}
      <ul className="@container">
        {shown.map((item) => {
          const entry = byTable.get(item.table.id);
          const change = changeText(item, entry);
          return (
            <li key={item.table.id} className="border-b border-rule">
              <Link
                to="/b/$baseId/t/$tableId/{-$viewId}"
                params={{ baseId: item.base.id, tableId: item.table.id }}
                className="grid min-h-10 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-2 text-sm hover:bg-muted @4xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.8fr)_8rem_minmax(0,1.5fr)]"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Table2
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <span className="truncate font-medium">
                    {item.table.name}
                  </span>
                </span>
                <span className="hidden truncate text-muted-foreground @4xl:block">
                  {item.base.name}
                </span>
                <span className="text-right text-xs text-muted-foreground">
                  {rowsText(entry)}
                </span>
                <span className="col-span-2 truncate pl-6 text-xs text-muted-foreground @4xl:col-span-1 @4xl:pl-0">
                  {/* Without a column of its own, the base is named here. */}
                  <span className="@4xl:hidden">
                    {item.base.name}
                    {change ? " · " : null}
                  </span>
                  {change}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/**
 * What the person finds on signing in: their bases, each with the tables
 * it holds, then the tables to pick up, then what is waiting. The rules
 * are the structure, not a decoration.
 */
export function HomePage() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const session = useSession();
  const catalog = useCatalog();
  const roleLabel = useRoleLabel();
  const bases = catalog.data ?? [];
  const workspaceList = useWorkspaces();
  const workspaces = workspaceList.data ?? [];
  const shortcuts = useShortcuts();
  const { recent } = resolveShortcuts(bases, shortcuts.data);
  // Each part of the page reads on its own; the page draws them together,
  // so that none comes in above the others and pushes them down.
  const api = useTRPC();
  const invitations = useQuery(api.auth.pendingInvitations.queryOptions());
  const reviews = useQuery(api.reviews.mine.queryOptions());
  const waiting = useQuery({
    ...waitingQuery(api),
    enabled: Boolean(session.data) && bases.length > 0,
  });
  const drawn = useDrawnTogether(
    [catalog, shortcuts, workspaceList, invitations, reviews, waiting].some(
      (read) => read.isLoading,
    ),
  );
  const needsMfaForBases =
    session.data?.canCreateBases === true && factorBeforeBases(session.data);
  if (!catalog.data || !drawn) {
    if (catalog.isError) {
      return <LoadFailed error={catalog.error} />;
    }
    return <NotebookWait />;
  }
  return (
    <div className="flex-1 overflow-y-auto">
      <NotebookPage
        title={t`Hello ${{ name: session.data?.displayName ?? "" }}`}
        // The home is the instance's own page, as the navigation's link to
        // it: its tab carries the instance's name alone, not the greeting.
        tab={[]}
        description={
          bases.length > 0
            ? t`Your bases, and the tables they hold.`
            : t`A base holds tables on a ruled sheet: start with one, or wait for an invitation.`
        }
        action={
          // An empty desk has its own invitation below: one button, not two.
          session.data?.canCreateBases === false ||
          bases.length === 0 ||
          needsMfaForBases ? null : (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void navigate({ to: "/bases/new" })}>
                <Plus className="h-4 w-4" aria-hidden />
                {t`New base`}
              </Button>
              <Button
                variant="outline"
                onClick={() => void navigate({ to: "/workspaces/new" })}
              >
                {t`New workspace`}
              </Button>
            </div>
          )
        }
      >
        <PendingInvitations />
        <ReviewsToAnswer />
        {bases.length > 0 && needsMfaForBases ? (
          <Link
            to="/settings"
            className={notice("mt-4 flex items-center gap-3 p-4")}
          >
            <ShieldAlert className="h-4 w-4 text-warning" aria-hidden />
            {t`Enable a second factor to create and manage bases.`}
          </Link>
        ) : null}
        {bases.length === 0 ? (
          // One empty invitation: MFA first when required, else create,
          // else ask an administrator. Never stack a banner above this.
          <EmptyState
            className="mt-10 border-t border-strong-border border-b-0"
            title={t`Nothing here yet.`}
            description={
              session.data?.canCreateBases === false
                ? t`On this instance, administrators create the bases: ask one for a base, or to be invited to one.`
                : needsMfaForBases
                  ? t`Enable a second factor, then create a base. A base holds tables: one TableurDB keeps in PostgreSQL, or one of a database an administrator connected.`
                  : t`A base holds tables. A table is a real SQL table: one TableurDB keeps in PostgreSQL, or one of a database an administrator connected.`
            }
            action={
              session.data?.canCreateBases ===
              false ? undefined : needsMfaForBases ? (
                <Button asChild>
                  <Link to="/settings">
                    <ShieldAlert className="h-4 w-4" aria-hidden />
                    {t`Enable a second factor`}
                  </Link>
                </Button>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => void navigate({ to: "/bases/new" })}>
                    <Plus className="h-4 w-4" aria-hidden />
                    {t`New base`}
                  </Button>
                  {session.data?.isAdmin ||
                  session.data?.instanceRoles.includes("source_manager") ? (
                    <Button variant="outline" asChild>
                      <Link to="/admin/sources">{t`Connect a database`}</Link>
                    </Button>
                  ) : null}
                </div>
              )
            }
          />
        ) : null}
        {workspaceList.isError && !workspaceList.data ? (
          <LoadFailed error={workspaceList.error} part />
        ) : null}
        {workspaceGroups(bases, workspaces).map((group) => {
          const workspace = group.name ?? t`Workspace`;
          return (
            <Section
              key={group.id}
              name={workspace}
              title={
                group.role ? (
                  <Link
                    to="/w/$workspaceId"
                    params={{ workspaceId: group.id }}
                    className="hover:underline"
                  >
                    {workspace}
                  </Link>
                ) : (
                  workspace
                )
              }
            >
              {group.bases.length === 0 ? (
                <p className="border-b border-rule py-3 text-sm text-muted-foreground">
                  {t`No bases yet.`}
                </p>
              ) : null}
              <ul>
                {group.bases.map((base) => (
                  <BaseLine
                    key={base.id}
                    base={base}
                    role={roleLabel(base.role)}
                  />
                ))}
              </ul>
            </Section>
          );
        })}
        {shortcuts.error && !shortcuts.data && bases.length > 0 ? (
          <Section title={t`Pick up where you left off`}>
            <div className="py-3">
              <LoadFailed error={shortcuts.error} part />
            </div>
          </Section>
        ) : recent.length > 0 ? (
          <PickUp recent={recent} />
        ) : null}
        {bases.length > 0 ? <ForYou /> : null}
        <TrashedBases />
      </NotebookPage>
    </div>
  );
}
