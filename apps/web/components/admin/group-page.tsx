import {
  Button,
  entityHeading,
  Input,
  Label,
  ListPicker,
  Loading,
  partHeading,
  ReadOnly,
  SkeletonSections,
  SkeletonText,
  Textarea,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { useAct } from "../../lib/act";
import { unreadable } from "../../lib/failed-reads";
import { useNeeds } from "../../lib/form-needs";
import { useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";

import { givenValue, useRoleLabel } from "../settings/role-label";
import { RoleEnd, RoleEndText } from "../settings/role-end";
import { RoleSelect } from "../settings/role-options";
import { ConfirmDialog, Refusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { useEntityTab } from "./entity-tab";
import { AccountName, useAccountChoices } from "./account-choices";
import { GiveRoleOnBase } from "./give-role";
import { BackLink } from "../shell/back-link";

/**
 * One group's page in Administration (ROADMAP #27): members, bases where
 * it holds a role, the tables where it holds one, and for a local group
 * the ways to change them.
 */
export function GroupAdminPage({ groupId }: { groupId: string }) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const isAdmin = useSession().data?.isAdmin === true;
  const roleLabel = useRoleLabel();
  const detail = useQuery(api.admin.groups.get.queryOptions({ groupId }));
  useEntityTab(detail.data?.displayName);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  // The group as it was when its form opened.
  const [opened, setOpened] = useState<{
    displayName: string;
    description: string | null;
  }>({ displayName: "", description: null });
  const [deleting, setDeleting] = useState(false);
  /** A member, or a base, about to be taken from the group. */
  const [removing, setRemoving] = useState<
    | { kind: "member"; id: string; name: string }
    | { kind: "base"; id: string; name: string }
    | null
  >(null);
  const [pickingMember, setPickingMember] = useState(false);
  const [memberTyped, setMemberTyped] = useState("");
  const needs = useNeeds();
  const members = useAccountChoices(memberTyped, pickingMember);

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: api.admin.groups.get.queryKey({ groupId }),
      }),
      queryClient.invalidateQueries({
        queryKey: api.admin.groups.list.queryKey(),
      }),
    ]);

  const { busy, run } = useAct(refresh);

  const back = <BackLink to="/admin/people/groups">{t`Groups`}</BackLink>;

  if (unreadable(detail)) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <LoadFailed error={detail.error} />
      </div>
    );
  }
  if (!detail.data)
    return (
      <Loading>
        <SkeletonSections />
      </Loading>
    );

  const group = detail.data;
  const local = group.provider === null;
  const memberIds = new Set(group.members.map((row) => row.userId));
  const roleBaseIds = new Set(group.roles.map((row) => row.baseId));
  // Every base the group reaches, by a role on it or on some of its tables.
  const reachedBases = [
    ...new Map(
      [...group.roles, ...group.tables].map((row) => [
        row.baseId,
        row.baseName,
      ]),
    ).values(),
  ];
  const memberOptions = members.options.filter(
    (option) => !memberIds.has(option.id),
  );

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      {back}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className={entityHeading()}>{group.displayName}</h2>
          <p className="text-sm text-muted-foreground">
            {local ? t`Local group` : t`Managed by your identity provider`}
            {group.description ? ` · ${group.description}` : null}
          </p>
        </div>
        {local ? (
          <div className="flex flex-wrap gap-1">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setName(group.displayName);
                setDescription(group.description ?? "");
                setOpened(group);
                setEditing(true);
              }}
            >
              {t`Edit`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="text-danger"
              disabled={busy}
              onClick={() => setDeleting(true)}
            >
              {t`Delete…`}
            </Button>
          </div>
        ) : null}
      </header>

      {editing ? (
        <form
          className="flex flex-col gap-3 rounded-sm border border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            const named = needs.met([
              {
                missing: !name.trim(),
                say: t`Give the group a name.`,
                field: "edit-group-name",
              },
            ]);
            if (!named) return;
            const displayName = name.trim();
            const said = description.trim();
            void run(() =>
              trpc.admin.groups.update.mutate({
                groupId,
                // What was not typed is not sent: someone else may have set it.
                ...(displayName === opened.displayName ? {} : { displayName }),
                ...(said === (opened.description ?? "")
                  ? {}
                  : { description: said || null }),
              }),
            ).then((ok) => {
              if (ok) setEditing(false);
            });
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="edit-group-name">{t`Name`}</Label>
            <Input
              id="edit-group-name"
              aria-invalid={needs.invalid("edit-group-name")}
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="edit-group-description">{t`Description`}</Label>
            <Textarea
              id="edit-group-description"
              value={description}
              maxLength={500}
              rows={2}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <Refusal text={needs.said} className="mt-0" />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              {t`Save`}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => setEditing(false)}
            >
              {t`Cancel`}
            </Button>
          </div>
        </form>
      ) : null}

      <section className="flex flex-col gap-2" aria-labelledby="group-members">
        <h3 id="group-members" className={partHeading()}>
          {t`Members`}
        </h3>
        {group.members.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {local
              ? t`No member yet. Add one below.`
              : t`No member in this group.`}
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-sm border border-border">
            {group.members.map((member) => (
              <li
                key={member.userId}
                className="flex items-center justify-between gap-2 px-3 py-2"
              >
                <Link
                  to="/admin/people/accounts/$userId"
                  params={{ userId: member.userId }}
                  className="min-w-0 hover:underline"
                >
                  <AccountName name={member.displayName} email={member.email} />
                </Link>
                {local ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t`Remove ${{ name: member.displayName }}`}
                    disabled={busy}
                    onClick={() =>
                      setRemoving({
                        kind: "member",
                        id: member.userId,
                        name: member.displayName,
                      })
                    }
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {local && !pickingMember ? (
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            onClick={() => setPickingMember(true)}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            {t`Add a member`}
          </Button>
        ) : null}
        {local && pickingMember ? (
          <div className="flex flex-col gap-2 rounded-sm border border-border p-2">
            <ListPicker
              label={t`Find an account`}
              listLabel={t`Accounts`}
              inputValue={memberTyped}
              onInputChange={setMemberTyped}
              options={memberOptions}
              selectionMode="single"
              selected={[]}
              onToggle={(id) => {
                void run(() =>
                  trpc.admin.groups.addMember.mutate({ groupId, userId: id }),
                ).then((ok) => {
                  if (!ok) return;
                  setPickingMember(false);
                  setMemberTyped("");
                });
              }}
              className="max-h-48"
              empty={
                members.loading ? (
                  <Loading>
                    <SkeletonText lines={2} />
                  </Loading>
                ) : (
                  members.empty
                )
              }
            />
            <Button
              size="sm"
              variant="ghost"
              className="self-end"
              onClick={() => {
                setPickingMember(false);
                setMemberTyped("");
              }}
            >
              {t`Cancel`}
            </Button>
          </div>
        ) : null}
      </section>

      {/* The role a group holds on a base is an administrator's to give,
          never an account manager's (ADR 0126). */}
      <ReadOnly when={!isAdmin}>
        <section className="flex flex-col gap-2" aria-labelledby="group-bases">
          <h3 id="group-bases" className={partHeading()}>
            {t`Roles on bases`}
          </h3>
          {group.roles.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t`No base gives this group a role yet.`}
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-sm border border-border">
              {group.roles.map((row) => (
                <li
                  key={row.baseId}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  <Link
                    to="/admin/bases/$baseId"
                    params={{ baseId: row.baseId }}
                    className="min-w-32 flex-1 break-words hover:underline max-md:basis-full"
                  >
                    {row.baseName}
                  </Link>
                  <span className="flex flex-wrap items-center gap-1">
                    <RoleSelect
                      aria-label={t`Role on ${{ base: row.baseName }}`}
                      className="w-36"
                      value={givenValue(row.role)}
                      disabled={busy}
                      onChange={(event) => {
                        const next = event.target.value;
                        void run(() =>
                          trpc.admin.groups.setBaseRole.mutate({
                            groupId,
                            baseId: row.baseId,
                            role: next,
                          }),
                        );
                      }}
                    />
                    {givenValue(row.role) !== "owner" ? (
                      <RoleEnd
                        save={(endsAt) =>
                          trpc.admin.setBaseRoleEnd.mutate({
                            baseId: row.baseId,
                            groupId,
                            endsAt,
                          })
                        }
                        endsAt={row.endsAt}
                        of={{ base: row.baseName }}
                        onChanged={refresh}
                      />
                    ) : (
                      <span className="w-32 max-md:hidden" aria-hidden />
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t`Remove from ${{ base: row.baseName }}`}
                      disabled={busy}
                      onClick={() =>
                        setRemoving({
                          kind: "base",
                          id: row.baseId,
                          name: row.baseName,
                        })
                      }
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {isAdmin ? (
            <GiveRoleOnBase
              held={roleBaseIds}
              give={(baseId, role) =>
                run(() =>
                  trpc.admin.groups.setBaseRole.mutate({
                    groupId,
                    baseId,
                    role,
                  }),
                )
              }
            />
          ) : null}
        </section>
      </ReadOnly>

      {group.tables.length > 0 ? (
        <section className="flex flex-col gap-2" aria-labelledby="group-tables">
          <h3 id="group-tables" className={partHeading()}>
            {t`Roles on tables`}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t`Given in each base's settings, by whoever manages its members, and changed there.`}
          </p>
          <ul className="divide-y divide-border rounded-sm border border-border">
            {group.tables.map((row) => (
              <li
                key={row.tableId}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
              >
                <Link
                  to="/admin/bases/$baseId"
                  params={{ baseId: row.baseId }}
                  className="min-w-0 flex-1 break-words hover:underline max-md:basis-full"
                >
                  {row.baseName} › {row.tableName}
                </Link>
                <span className="flex flex-col items-end text-muted-foreground max-md:items-start">
                  {row.ruled
                    ? t`${{ role: roleLabel(row.role) }}, narrowed by its rules`
                    : roleLabel(row.role)}
                  <RoleEndText endsAt={row.endsAt} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {removing?.kind === "member" ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Remove ${{ name: removing.name }} from ${{ base: group.displayName }}?`}
          description={t`They lose at once the roles it gives them on bases and tables. Their other roles stay.`}
          confirmLabel={t`Remove`}
          onConfirm={async () => {
            await trpc.admin.groups.removeMember.mutate({
              groupId,
              userId: removing.id,
            });
            await refresh();
          }}
        />
      ) : null}
      {removing?.kind === "base" ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Remove ${{ name: group.displayName }} from ${{ base: removing.name }}?`}
          description={t`Its members lose at once the role it gives them there. Their other roles stay.`}
          confirmLabel={t`Remove`}
          onConfirm={async () => {
            await trpc.admin.groups.setBaseRole.mutate({
              groupId,
              baseId: removing.id,
              role: null,
            });
            await refresh();
          }}
        />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setDeleting(false)}
          title={t`Delete ${{ name: group.displayName }}?`}
          description={
            reachedBases.length === 0
              ? t`The group and its membership are removed. This cannot be undone.`
              : t`The group leaves these bases, and its members lose the roles it gave them: ${{
                  bases: reachedBases.join(", "),
                }}. This cannot be undone.`
          }
          confirmLabel={t`Delete`}
          onConfirm={async () => {
            await trpc.admin.groups.delete.mutate({ groupId });
            await queryClient.invalidateQueries({
              queryKey: api.admin.groups.list.queryKey(),
            });
            void navigate({ to: "/admin/people/groups" });
          }}
        />
      ) : null}

      <p className="text-xs text-muted-foreground">
        {plural(group.members.length, {
          one: `# member`,
          other: `# members`,
        })}
        {" · "}
        {plural(reachedBases.length, {
          one: `# base`,
          other: `# bases`,
        })}
      </p>
    </div>
  );
}
