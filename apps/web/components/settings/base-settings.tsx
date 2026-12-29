import { LINK_PERMISSIONS } from "@tableurdb/core";
import {
  Avatar,
  Button,
  Input,
  Label,
  Loading,
  notice,
  partHeading,
  Select,
  SkeletonRows,
  Textarea,
  Tooltip,
} from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Trash2, UsersRound } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useCopy } from "../../lib/clipboard";
import { downloadJobFile, useTrackJob } from "../../lib/jobs";
import { useCatalog, useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { type CatalogBase, grants, type Permission } from "../../lib/types";
import { ConfirmDialog } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { LoadFailed } from "../shell/load-failed";
import { SavedHere, useSaving } from "../shell/save-state";
import { NotebookPage, RuledSection } from "../shell/notebook-page";
import { useInvalidateCatalog } from "../shell/sidebar";
import { GroupRoles } from "./group-roles";
import { HolderRow } from "./holder-row";
import { BaseLinks } from "./base-links";
import { BaseWorkspace } from "./base-workspace";
import { RoleOptions, useRoleChoiceLabel } from "./role-options";
import { RestorePoints } from "./restore-points";
import { endWhereGiven, RoleEnd } from "./role-end";
import { useRoleLabel } from "./role-label";
import { TableRulesPanel } from "./table-rules-panel";
import { WebhooksPanel } from "./webhooks-panel";
import { managesWebhooks } from "../table/table-rights";
import { Arrival } from "../shell/arrival";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { sayAndReport, useAct } from "../../lib/act";
import { useErrorText } from "../../lib/errors";
import { Earlier } from "../history/earlier";
import { useWhen } from "../../lib/i18n";
import type { People } from "../../lib/people";
import { usePeople } from "../../lib/use-people";

export function BaseSettings({ baseId }: { baseId: string }) {
  const { t } = useLingui();
  const when = useWhen();
  const copy = useCopy();
  const errorText = useErrorText();
  const saving = useSaving();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const catalog = useCatalog();
  const session = useSession();
  const invalidate = useInvalidateCatalog();
  const roleLabel = useRoleLabel();
  const choiceLabel = useRoleChoiceLabel();
  const base = catalog.data?.find((item) => item.id === baseId);
  const may = (permission: Permission) => grants(base?.role, permission);
  const manageMembers = may("members.manage");
  const manage = may("base.manage");
  const members = useQuery({
    ...api.catalog.members.queryOptions({ baseId }),
    enabled: manageMembers,
  });
  const { people, failed: peopleFault } = usePeople(baseId, manageMembers);
  const openAccess = useQuery({
    ...api.catalog.openAccess.queryOptions({ baseId }),
    enabled: manageMembers,
  });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<string>("editor");
  const [description, setDescription] = useState<string | null>(null);
  const leave = useLeaveGuard(
    description !== null && description !== (base?.description ?? ""),
  );
  const [inviteLink, setInviteLink] = useState("");
  const [exporting, setExporting] = useState(false);
  // The member about to be taken out of the base, once that is confirmed.
  const [removing, setRemoving] = useState<{
    userId: string;
    name: string;
  } | null>(null);
  // The role an owner is about to take in place of their own, once that
  // is confirmed: nobody gives it back to themselves.
  const [lowering, setLowering] = useState<{
    email: string;
    /** One of the four by its key, or a made role by its id. */
    role: string;
  } | null>(null);
  const track = useTrackJob();

  async function exportSnapshot(withData: boolean) {
    setExporting(true);
    try {
      const { jobId } = await trpc.catalog.exportSnapshot.mutate({
        baseId,
        withData,
      });
      const job = await track(jobId, {
        label: t`Base export`,
        onDone: () => ({ message: t`Export ready` }),
      });
      if (job?.status === "done" && job.download) downloadJobFile(job.id);
    } catch (cause) {
      sayAndReport(cause, errorText);
    } finally {
      setExporting(false);
    }
  }

  const rereadMembers = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.members.queryKey({ baseId }),
    });
  async function change(action: () => Promise<unknown>) {
    await action();
    await rereadMembers();
  }
  const { run } = useAct(rereadMembers);

  if (!base) return null;
  return (
    <NotebookPage title={t`${{ name: base.name }} settings`} together>
      {leave.guard}
      <RuledSection title={t`Description`}>
        <Textarea
          aria-label={t`Description`}
          disabled={!manage}
          value={description ?? base.description ?? ""}
          onChange={(event) => setDescription(event.target.value)}
        />
        {manage ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              disabled={description === null}
              onClick={() =>
                void saving.save("description", async () => {
                  await trpc.catalog.updateBase.mutate({
                    baseId,
                    description: description || null,
                  });
                  setDescription(null);
                  await invalidate();
                })
              }
            >
              {t`Save`}
            </Button>
            <SavedHere saving={saving} at="description" />
          </div>
        ) : null}
        {manage ? (
          <Earlier
            kind="base"
            id={baseId}
            seen={() => ({
              name: base.name,
              description: base.description,
            })}
            onReverted={() => invalidate()}
          />
        ) : null}
      </RuledSection>
      <RuledSection
        title={t`Members`}
        description={t`The base role applies to all of its tables.`}
      >
        {manageMembers ? (
          <>
            {(openAccess.data ?? []).map((open) => (
              <p key={open.userId} role="status" className={notice("mb-2")}>
                {t`${{ name: open.displayName }}, an administrator, is not a member and can read this base until ${{ until: when.clock(open.expiresAt) }}, without changing anything. Their reason: ${{ reason: open.reason }}`}
              </p>
            ))}
            {[members, openAccess].some(
              (read) => read.isError && !read.data,
            ) ? (
              <LoadFailed error={members.error ?? openAccess.error} part />
            ) : null}
            {members.isLoading ? (
              <Loading>
                <SkeletonRows rows={3} />
              </Loading>
            ) : null}
            <ul className="divide-y divide-border">
              {(members.data ?? []).map((member) => (
                <HolderRow
                  key={member.userId}
                  mark={<Avatar name={member.displayName} />}
                  name={member.displayName}
                  detail={
                    <>
                      {member.program ? t`Program` : member.email}
                      {member.groups.length > 0
                        ? ` · ${t`through the group ${{ groups: member.groups.join(", ") }}`}`
                        : null}
                    </>
                  }
                >
                  {member.direct ? null : (
                    <span className="w-40 text-sm text-muted-foreground">
                      {roleLabel(member.role)}
                    </span>
                  )}
                  <Select
                    aria-label={t`Role for ${{ name: member.displayName }}`}
                    className={member.direct ? "w-40" : "hidden"}
                    value={member.given ?? ""}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (
                        member.userId === session.data?.id &&
                        member.role === "owner" &&
                        next !== "owner"
                      ) {
                        setLowering({ email: member.email, role: next });
                        return;
                      }
                      void run(() =>
                        trpc.catalog.grant.mutate({
                          baseId,
                          email: member.email,
                          role: next,
                        }),
                      );
                    }}
                  >
                    {member.tablesOnly ? (
                      <option value="" disabled>
                        {t`Some tables only`}
                      </option>
                    ) : null}
                    <RoleOptions program={member.program} />
                  </Select>
                  {member.direct &&
                  member.given !== null &&
                  member.given !== "owner" ? (
                    <RoleEnd
                      save={endWhereGiven({
                        scope: "base",
                        scopeId: baseId,
                        userId: member.userId,
                      })}
                      endsAt={member.endsAt}
                      of={{ holder: member.displayName }}
                      onChanged={() =>
                        queryClient.invalidateQueries({
                          queryKey: api.catalog.members.queryKey({ baseId }),
                        })
                      }
                    />
                  ) : (
                    <span className="w-32" aria-hidden />
                  )}
                  <Tooltip content={t`Remove ${{ name: member.displayName }}`}>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t`Remove ${{ name: member.displayName }}`}
                      className={member.direct ? undefined : "invisible"}
                      onClick={() =>
                        setRemoving({
                          userId: member.userId,
                          name: member.displayName,
                        })
                      }
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  </Tooltip>
                </HolderRow>
              ))}
            </ul>
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  const result = await trpc.catalog.invite.mutate({
                    baseId,
                    email,
                    role,
                  });
                  setEmail("");
                  // Granted or invited, the list below says so; only a
                  // mail, which leaves the page, is told here.
                  if (result.status !== "granted") {
                    setInviteLink(
                      result.token
                        ? `${window.location.origin}/invite/${result.token}`
                        : "",
                    );
                    if (result.mailed) toast.success(t`Invitation emailed`);
                  }
                  await queryClient.invalidateQueries({
                    queryKey: api.catalog.invitations.queryKey({ baseId }),
                  });
                });
              }}
            >
              <div className="flex min-w-60 flex-1 flex-col gap-1">
                <Label htmlFor="invite-email">{t`Invite by email`}</Label>
                <Input
                  id="invite-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
              <Select
                aria-label={t`Role`}
                className="w-40"
                value={role}
                onChange={(event) => setRole(event.target.value)}
              >
                <RoleOptions />
              </Select>
              <Button type="submit" disabled={!email}>
                {t`Invite`}
              </Button>
            </form>
            {inviteLink ? (
              <div className="flex items-center gap-2 rounded-md border border-primary/40 bg-accent/40 p-2">
                <code className="min-w-0 flex-1 truncate text-xs">
                  {inviteLink}
                </code>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => copy(inviteLink, t`Link copied`)}
                >
                  {t`Copy`}
                </Button>
              </div>
            ) : null}
            <PendingInvitations baseId={baseId} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t`Your role: ${{ role: roleLabel(base.role) }}`}
          </p>
        )}
      </RuledSection>
      {LINK_PERMISSIONS.base.every(may) ? <BaseLinks baseId={baseId} /> : null}
      {manageMembers ? (
        <RuledSection
          title={t`Groups`}
          description={t`Groups come from Administration, your identity provider, or the teams of this base’s workspace. Each member gets the group's role, and loses it on leaving the group.`}
        >
          <GroupRoles baseId={baseId} />
        </RuledSection>
      ) : null}
      {base.role === "owner" ? <BaseWorkspace base={base} /> : null}
      {manage && may("data.export") ? (
        <RuledSection
          title={t`Backup`}
          description={t`A file to keep elsewhere: schema, views, dashboards, rows, members, and attachments, in a .zip archive. Import it again from “New base”: its rows come back as drafts, dated from the import. Comments, the history of changes, automations, webhooks, and public links stay with this base.`}
        >
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={exporting || base.tables.length === 0}
              onClick={() => void exportSnapshot(true)}
            >
              <Download className="h-4 w-4" aria-hidden />
              {t`Export with data`}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={exporting || base.tables.length === 0}
              onClick={() => void exportSnapshot(false)}
            >
              {t`Export schema only`}
            </Button>
          </div>
          {base.tables.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t`Add at least one table before exporting.`}
            </p>
          ) : null}
        </RuledSection>
      ) : null}
      {manage ? (
        <RestorePoints
          baseId={baseId}
          hasTables={base.tables.length > 0}
          restores={may("data.export")}
        />
      ) : null}
      {manageMembers ? (
        <RuledSection
          title={t`Per-table access`}
          description={t`A role given on a table, to someone or to a group, adds to what the base gives, and never takes from it. Whoever holds a role on a table and none on the base may then be narrowed there: to some rows, and field by field.`}
        >
          {base.tables.map((table) => (
            <TableAccess
              key={table.id}
              baseId={baseId}
              tableId={table.id}
              name={table.name}
              columns={table.columns}
              people={people}
            />
          ))}
        </RuledSection>
      ) : null}
      {managesWebhooks(base.role) ? (
        <RuledSection
          title={t`Webhooks`}
          description={t`A signed HTTPS call (Standard Webhooks) or an email, on every write.`}
        >
          {peopleFault ? <LoadFailed error={peopleFault} part /> : null}
          {base.tables.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t`Add a table before adding a webhook.`}
            </p>
          ) : (
            base.tables.map((table) => (
              <Arrival key={table.id} id={`webhooks-${table.id}`}>
                <div className="flex flex-col gap-2">
                  <h3 className={partHeading()}>{table.name}</h3>
                  <WebhooksPanel
                    baseId={baseId}
                    tableId={table.id}
                    columns={table.columns}
                    people={people}
                  />
                </div>
              </Arrival>
            ))
          )}
        </RuledSection>
      ) : null}
      <BaseMutes baseId={baseId} tables={base.tables} />
      {lowering ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setLowering(null)}
          title={t`Stop being an owner of ${{ base: base.name }}?`}
          description={t`You become its ${{ role: choiceLabel(lowering.role) }} at once, and no longer manage it: its members, its settings, its tables and their fields. Only another owner can make you an owner again.`}
          confirmLabel={t`Lower my role`}
          onConfirm={async () => {
            await trpc.catalog.grant.mutate({
              baseId,
              email: lowering.email,
              role: lowering.role,
            });
            // The list of bases first: it says the role, and with it
            // what this page may still ask.
            await invalidate();
          }}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Remove ${{ name: removing.name }} from ${{ base: base.name }}?`}
          description={t`They lose their own role on the base and its tables at once, with the permissions set for them on each table, and their open pages reload. A role a group gives them stays.`}
          confirmLabel={t`Remove`}
          onConfirm={() =>
            change(() =>
              trpc.catalog.revoke.mutate({ baseId, userId: removing.userId }),
            )
          }
        />
      ) : null}
    </NotebookPage>
  );
}

/**
 * The signed-in person's mutes on this base and its tables: each button
 * says what it does now, and does the other once pressed.
 */
function BaseMutes({
  baseId,
  tables,
}: {
  baseId: string;
  tables: ReadonlyArray<{ id: string; name: string }>;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const preferences = useQuery(api.notifications.preferences.queryOptions());
  const mutes = preferences.data?.mutes ?? [];
  const muteOf = (tableId: string | null) =>
    mutes.find((mute) => mute.baseId === baseId && mute.tableId === tableId);

  async function toggle(tableId: string | null) {
    const muted = muteOf(tableId);
    const change = muted
      ? () => trpc.notifications.removeMute.mutate({ id: muted.id })
      : () =>
          trpc.notifications.addMute.mutate(
            tableId ? { baseId, tableId } : { baseId },
          );
    try {
      await change();
      await queryClient.invalidateQueries({
        queryKey: api.notifications.preferences.queryKey(),
      });
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }

  return (
    <RuledSection
      title={t`Your notifications`}
      description={t`Mute this base, or one of its tables, so mentions, replies and assignments from there stay quiet. Change channels on your account page.`}
    >
      {preferences.isError && !preferences.data ? (
        <LoadFailed error={preferences.error} part />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!preferences.data}
          onClick={() => void toggle(null)}
        >
          {muteOf(null) ? t`Unmute this base` : t`Mute this base`}
        </Button>
        {tables.map((table) => (
          <Button
            key={table.id}
            size="sm"
            variant="outline"
            disabled={!preferences.data}
            onClick={() => void toggle(table.id)}
          >
            {muteOf(table.id)
              ? t`Unmute ${{ name: table.name }}`
              : t`Mute ${{ name: table.name }}`}
          </Button>
        ))}
      </div>
    </RuledSection>
  );
}

function PendingInvitations({ baseId }: { baseId: string }) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const roleLabel = useRoleLabel();
  const [revoking, setRevoking] = useState<{
    id: string;
    email: string;
  } | null>(null);
  const pending = useQuery(api.catalog.invitations.queryOptions({ baseId }));
  const list = pending.data?.invitations ?? [];
  if (pending.isError && !pending.data) {
    return <LoadFailed error={pending.error} part />;
  }
  if (list.length === 0) return null;
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">
        {t`Pending invitations`}
      </p>
      <ul className="divide-y divide-border text-sm">
        {list.map((invitation) => (
          <li key={invitation.id} className="flex items-center gap-2 py-1.5">
            <span className="min-w-0 flex-1 truncate">{invitation.email}</span>
            <span className="text-xs text-muted-foreground">
              {roleLabel(invitation.role)}
            </span>
            <Button
              size="xs"
              variant="ghost"
              aria-label={t`Revoke the invitation to ${{ email: invitation.email }}`}
              onClick={() =>
                setRevoking({ id: invitation.id, email: invitation.email })
              }
            >
              {t`Revoke`}
            </Button>
          </li>
        ))}
      </ul>
      {revoking ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRevoking(null)}
          title={t`Revoke the invitation to ${{ email: revoking.email }}?`}
          description={t`Its link stops working at once. You can invite them again.`}
          confirmLabel={t`Revoke`}
          onConfirm={async () => {
            await trpc.catalog.revokeInvitation.mutate({
              baseId,
              invitationId: revoking.id,
            });
            await queryClient.invalidateQueries({
              queryKey: api.catalog.invitations.queryKey({ baseId }),
            });
          }}
        />
      ) : null}
    </div>
  );
}

function TableAccess({
  baseId,
  tableId,
  name,
  columns,
  people,
}: {
  baseId: string;
  tableId: string;
  name: string;
  columns: CatalogBase["tables"][number]["columns"];
  /** The base's people by id, to name those a cell or a condition holds. */
  people: People;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const roleLabel = useRoleLabel();
  const access = useQuery(api.catalog.tableAccess.queryOptions({ tableId }));
  // The instance's groups, which a table may give a role to.
  const groupRoles = useQuery(api.catalog.groupRoles.queryOptions({ baseId }));
  const [groupId, setGroupId] = useState("");
  const [groupRole, setGroupRole] = useState<string>("viewer");
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(
    null,
  );
  const reach = access.data ?? { people: [], groups: [] };
  const given = new Set(reach.groups.map((group) => group.groupId));
  const available = (groupRoles.data?.groups ?? []).filter(
    (group) => !given.has(group.id),
  );

  const refreshAccess = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: api.catalog.tableAccess.queryKey({ tableId }),
      }),
      queryClient.invalidateQueries({
        queryKey: api.catalog.tableAcl.queryKey({ tableId }),
      }),
    ]);

  type Subject = { userId: string } | { groupId: string };
  async function changeRole(subject: Subject, role: string | null) {
    await trpc.catalog.setTableRole.mutate({ tableId, ...subject, role });
    await refreshAccess();
  }
  async function setRole(
    subject: Subject,
    role: string | null,
  ): Promise<boolean> {
    try {
      await changeRole(subject, role);
      return true;
    } catch (cause) {
      sayAndReport(cause, errorText);
      return false;
    }
  }

  const unread = [access, groupRoles].find(
    (read) => read.isError && !read.data,
  );
  if (unread) return <LoadFailed error={unread.error} part />;
  if (!access.data) {
    return (
      <Loading>
        <SkeletonRows rows={2} />
      </Loading>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <h3 className={partHeading()}>{name}</h3>
      <ul className="divide-y divide-border text-sm">
        {reach.people.map((person) => (
          <HolderRow
            key={person.userId}
            mark={<Avatar name={person.displayName} />}
            name={person.displayName}
          >
            <Select
              aria-label={t`Role on ${{ table: name }}`}
              className="h-8 w-auto min-w-48"
              value={person.tableGiven ?? ""}
              onChange={(event) =>
                void setRole(
                  { userId: person.userId },
                  event.target.value || null,
                )
              }
            >
              <option value="">
                {person.baseRole === null && person.tableGiven === null
                  ? t`A group's alone (${{ role: roleLabel(person.tableRole) }})`
                  : t`The base's alone (${{ role: roleLabel(person.baseRole) }})`}
              </option>
              <RoleOptions />
            </Select>
            {person.tableGiven !== null && person.tableGiven !== "owner" ? (
              <RoleEnd
                save={endWhereGiven({
                  scope: "table",
                  scopeId: tableId,
                  userId: person.userId,
                })}
                endsAt={person.tableEndsAt}
                of={{ holder: person.displayName }}
                onChanged={refreshAccess}
              />
            ) : (
              <span className="w-32" aria-hidden />
            )}
          </HolderRow>
        ))}
        {reach.groups.map((group) => (
          <HolderRow
            key={group.groupId}
            mark={
              <UsersRound
                className="h-4 w-4 text-muted-foreground"
                aria-hidden
              />
            }
            name={group.displayName}
            detail={plural(group.members, {
              one: `# member`,
              other: `# members`,
            })}
          >
            <Select
              aria-label={t`Role of the group ${{ group: group.displayName }} on ${{ table: name }}`}
              className="h-8 w-48"
              value={group.tableGiven}
              onChange={(event) =>
                void setRole({ groupId: group.groupId }, event.target.value)
              }
            >
              <RoleOptions />
            </Select>
            {group.tableGiven !== "owner" ? (
              <RoleEnd
                save={endWhereGiven({
                  scope: "table",
                  scopeId: tableId,
                  groupId: group.groupId,
                })}
                endsAt={group.tableEndsAt}
                of={{ holder: group.displayName }}
                onChanged={refreshAccess}
              />
            ) : (
              <span className="w-32" aria-hidden />
            )}
            <Button
              size="icon"
              variant="ghost"
              aria-label={t`Remove the group ${{ group: group.displayName }} from ${{ table: name }}`}
              onClick={() =>
                setRemoving({ id: group.groupId, name: group.displayName })
              }
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </Button>
          </HolderRow>
        ))}
      </ul>
      {available.length > 0 ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const target = groupId || available[0]?.id;
            if (!target) return;
            void setRole({ groupId: target }, groupRole).then((done) => {
              if (done) setGroupId("");
            });
          }}
        >
          <div className="flex min-w-[min(100%,24rem)] flex-1 flex-col gap-1">
            <Label htmlFor={`table-group-${tableId}`}>
              {t`Give a group a role on ${{ table: name }}`}
            </Label>
            <Select
              id={`table-group-${tableId}`}
              value={groupId || available[0]?.id}
              onChange={(event) => setGroupId(event.target.value)}
            >
              {available.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.displayName} ({group.members})
                </option>
              ))}
            </Select>
          </div>
          <Select
            aria-label={t`Role of the group on ${{ table: name }}`}
            className="w-40"
            value={groupRole}
            onChange={(event) => setGroupRole(event.target.value)}
          >
            <RoleOptions />
          </Select>
          <Button type="submit" variant="outline">
            {t`Add the group`}
          </Button>
        </form>
      ) : null}
      {removing ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Remove the group ${{ group: removing.name }} from ${{ table: name }}?`}
          description={t`Its members lose at once the role it gives them there. Their other roles stay.`}
          confirmLabel={t`Remove`}
          onConfirm={() => changeRole({ groupId: removing.id }, null)}
        />
      ) : null}
      <TableRulesPanel
        baseId={baseId}
        tableId={tableId}
        tableName={name}
        columns={columns}
        reach={reach}
        people={people}
      />
    </div>
  );
}
