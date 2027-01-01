import { namesChanged, type Permission } from "@tableurdb/core";
import {
  Button,
  Checkbox,
  Input,
  Label,
  Loading,
  SkeletonRows,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { useNeeds } from "../../lib/form-needs";
import { trpc, useTRPC } from "../../lib/trpc";
import { useRoleLabel } from "../settings/role-label";
import { ConfirmDialog, Refusal } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { usePermissionFamilies } from "./permission-labels";
import { type RoleDraft, roleTyped } from "./role-draft";
import { sayAndReport } from "../../lib/act";

/**
 * The roles a base gives (ROADMAP #111, ADR 0128): the four as the packs
 * they are, and those an administrator makes of the same permissions.
 * Changing a made role changes the access of everyone who holds it, at
 * once; one somebody holds cannot be deleted.
 */
/** Makes a role, or sends what was changed of one since it was `opened`. */
async function sendRole(opened: RoleDraft | null, draft: RoleDraft) {
  const { id, permissions } = draft;
  const name = draft.name.trim();
  if (!id || !opened) {
    await trpc.admin.roles.create.mutate({ name, permissions });
    return;
  }
  // What was not touched is not sent: someone else may have set it since.
  await trpc.admin.roles.update.mutate({
    id,
    ...(name === opened.name ? {} : { name }),
    permissions: namesChanged(opened.permissions, permissions),
  });
}

export function RolesTab() {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const roleLabel = useRoleLabel();
  const families = usePermissionFamilies();
  const roles = useQuery(api.admin.roles.list.queryOptions());
  const [draft, setDraft] = useState<RoleDraft | null>(null);
  const [opened, setOpened] = useState<RoleDraft | null>(null);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const needs = useNeeds();
  const leave = useLeaveGuard(
    draft !== null && opened !== null && roleTyped(opened, draft),
  );
  const open = (role: RoleDraft) => {
    setOpened(role);
    setDraft(role);
  };

  if (unreadable(roles)) {
    return <LoadFailed error={roles.error} />;
  }
  if (!roles.data)
    return (
      <Loading>
        <SkeletonRows />
      </Loading>
    );

  const label = new Map(
    families.flatMap((family) =>
      family.permissions.map((item) => [item.permission, item.label] as const),
    ),
  );
  const listOf = (permissions: readonly Permission[]) =>
    permissions.map((permission) => label.get(permission) ?? permission);
  /**
   * A new role of the same permissions (ADR 0131): a shipped role is never
   * changed, so one made from it is changed instead.
   */
  const duplicate = (name: string, permissions: readonly Permission[]) =>
    open({
      id: null,
      name: t`${{ name }} (copy)`,
      permissions: [...permissions],
    });

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: api.admin.roles.list.queryKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: api.catalog.madeRoles.queryKey(),
      }),
    ]);
  }

  async function save(current: RoleDraft) {
    setBusy(true);
    try {
      await sendRole(opened, current);
      setDraft(null);
      setBusy(false);
      await refresh();
    } catch (cause) {
      setBusy(false);
      sayAndReport(cause, errorText);
    }
  }

  return (
    <div className="flex max-w-3xl flex-col gap-4 text-sm">
      {leave.guard}
      <RuledSection
        title={t`Roles`}
        description={t`What a role gives someone on a base or a table. The roles below come with every instance and never change. Make others from the same permissions, or duplicate one, then give them as these are, from a base's settings or from here.`}
      >
        <ul className="divide-y divide-border rounded-sm border border-border">
          {roles.data.shipped.map((role) => (
            <li key={role.role} className="flex items-center gap-3 px-3 py-2">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="font-medium">{roleLabel(role.role)}</p>
                <p className="text-xs text-muted-foreground">
                  {listOf(role.permissions).join(" · ")}
                </p>
              </div>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t`Duplicate the role ${{ name: roleLabel(role.role) }}`}
                disabled={busy || draft !== null}
                onClick={() =>
                  duplicate(roleLabel(role.role), role.permissions)
                }
              >
                <Copy className="h-4 w-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      </RuledSection>
      <RuledSection
        title={t`Roles made here`}
        description={t`Everyone who holds a role gets what it gives now: a change takes effect at once. A role somebody holds, or that an invitation waits with, cannot be deleted.`}
      >
        <div className="mb-3 flex justify-end">
          {draft ? null : (
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                open({ id: null, name: "", permissions: ["rows.read"] })
              }
            >
              <Plus className="h-4 w-4" aria-hidden />
              {t`New role`}
            </Button>
          )}
        </div>
        {draft ? (
          <form
            className="mb-4 flex flex-col gap-3 rounded-sm border border-border p-3"
            onSubmit={(event) => {
              event.preventDefault();
              const named = needs.met([
                {
                  missing: !draft.name.trim(),
                  say: t`Give the role a name.`,
                  field: "role-name",
                },
              ]);
              if (named) void save(draft);
            }}
          >
            <div className="flex flex-col gap-1">
              <Label htmlFor="role-name">{t`Name`}</Label>
              <Input
                id="role-name"
                aria-invalid={needs.invalid("role-name")}
                value={draft.name}
                maxLength={60}
                autoFocus
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
              />
            </div>
            {families.map((family) => (
              <fieldset key={family.label} className="flex flex-col gap-1.5">
                <legend className="mb-1 text-xs font-medium text-muted-foreground">
                  {family.label}
                </legend>
                {family.permissions.map((item) => {
                  const id = `permission-${item.permission}`;
                  const always = item.permission === "rows.read";
                  return (
                    <div key={item.permission} className="flex gap-2">
                      <Checkbox
                        id={id}
                        aria-describedby={`${id}-hint`}
                        checked={draft.permissions.includes(item.permission)}
                        disabled={always}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            permissions: event.target.checked
                              ? [...draft.permissions, item.permission]
                              : draft.permissions.filter(
                                  (permission) =>
                                    permission !== item.permission,
                                ),
                          })
                        }
                      />
                      <div className="flex flex-col">
                        <Label htmlFor={id}>{item.label}</Label>
                        <span
                          id={`${id}-hint`}
                          className="text-xs text-muted-foreground"
                        >
                          {item.hint}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </fieldset>
            ))}
            <Refusal text={needs.said} className="mt-0" />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy}>
                {draft.id ? t`Save` : t`Create`}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setDraft(null)}
              >
                {t`Cancel`}
              </Button>
            </div>
          </form>
        ) : null}
        {roles.data.made.length === 0 ? (
          <p className="text-muted-foreground">{t`No role made here yet.`}</p>
        ) : (
          <ul className="divide-y divide-border rounded-sm border border-border">
            {roles.data.made.map((role) => (
              <li
                key={role.id}
                className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 px-3 py-2"
              >
                <div className="min-w-[min(100%,14rem)] flex-1">
                  <p className="font-medium wrap-anywhere">{role.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {listOf(role.permissions).join(" · ")}
                  </p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {plural(role.holders, {
                    one: `# holder`,
                    other: `# holders`,
                  })}
                </span>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Duplicate the role ${{ name: role.name }}`}
                  disabled={busy || draft !== null}
                  onClick={() => duplicate(role.name, role.permissions)}
                >
                  <Copy className="h-4 w-4" aria-hidden />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Change the role ${{ name: role.name }}`}
                  disabled={busy || draft !== null}
                  onClick={() =>
                    open({
                      id: role.id,
                      name: role.name,
                      permissions: role.permissions,
                    })
                  }
                >
                  <Pencil className="h-4 w-4" aria-hidden />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Delete the role ${{ name: role.name }}`}
                  disabled={busy || role.holders > 0}
                  onClick={() => setRemoving({ id: role.id, name: role.name })}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </RuledSection>
      {removing ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Delete the role ${{ name: removing.name }}?`}
          description={t`Nobody holds it. Invitations already answered or expired that named it go with it.`}
          confirmLabel={t`Delete`}
          onConfirm={async () => {
            await trpc.admin.roles.delete.mutate({ id: removing.id });
            setRemoving(null);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}
