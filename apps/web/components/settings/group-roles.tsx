import { Button, Label, Loading, Select, SkeletonRows } from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2, UsersRound } from "lucide-react";
import { useState } from "react";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../../lib/errors";
import { trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { HolderRow } from "./holder-row";
import { givenValue } from "./role-label";
import { RoleSelect } from "./role-options";
import { endWhereGiven, RoleEnd } from "./role-end";
import { sayAndReport } from "../../lib/act";

/**
 * The roles a base gives to groups (local or from an identity provider):
 * each member gets the group's role, and loses it on leaving the group.
 */
export function GroupRoles(props: { baseId: string }) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const data = useQuery(
    api.catalog.groupRoles.queryOptions({ baseId: props.baseId }),
  );
  const [groupId, setGroupId] = useState("");
  /** One of the four by its key, or a made role by its id. */
  const [role, setRole] = useState<string>("viewer");
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(
    null,
  );

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: api.catalog.groupRoles.queryKey({ baseId: props.baseId }),
      }),
      queryClient.invalidateQueries({
        queryKey: api.catalog.members.queryKey({ baseId: props.baseId }),
      }),
    ]);

  async function change(target: string, next: string | null) {
    await trpc.catalog.setGroupRole.mutate({
      baseId: props.baseId,
      groupId: target,
      role: next,
    });
    await refresh();
  }
  async function set(target: string, next: string) {
    try {
      await change(target, next);
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }

  if (data.isError && !data.data) {
    return <LoadFailed error={data.error} part />;
  }
  if (!data.data) {
    return (
      <Loading>
        <SkeletonRows rows={2} />
      </Loading>
    );
  }
  const given = new Set(data.data.roles.map((item) => item.groupId));
  const available = data.data.groups.filter((group) => !given.has(group.id));
  if (data.data.groups.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {t`No group on this instance. An administrator can make one in Administration, or receive them from your identity provider (SCIM).`}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <ul className="divide-y divide-border">
        {data.data.roles.map((item) => (
          <HolderRow
            key={item.groupId}
            mark={
              <UsersRound
                className="h-4 w-4 text-muted-foreground"
                aria-hidden
              />
            }
            name={item.displayName}
            detail={plural(item.members, {
              one: `# member`,
              other: `# members`,
            })}
          >
            <RoleSelect
              aria-label={t`Role of the group ${{ name: item.displayName }}`}
              className="w-40"
              value={givenValue(item.role)}
              onChange={(event) => void set(item.groupId, event.target.value)}
            />
            {givenValue(item.role) !== "owner" ? (
              <RoleEnd
                save={endWhereGiven({
                  scope: "base",
                  scopeId: props.baseId,
                  groupId: item.groupId,
                })}
                endsAt={item.endsAt}
                of={{ holder: item.displayName }}
                onChanged={refresh}
              />
            ) : (
              <span className="w-32" aria-hidden />
            )}
            <Button
              size="icon"
              variant="ghost"
              aria-label={t`Remove the group ${{ name: item.displayName }}`}
              onClick={() =>
                setRemoving({ id: item.groupId, name: item.displayName })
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
            if (target) void set(target, role).then(() => setGroupId(""));
          }}
        >
          {/* Room for a long name, its role beside it or under it. */}
          <div className="flex min-w-[min(100%,24rem)] flex-1 flex-col gap-1">
            <Label htmlFor="group-role-group">{t`Give a group a role`}</Label>
            <Select
              id="group-role-group"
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
          <RoleSelect
            aria-label={t`Role`}
            className="w-40"
            value={role}
            onChange={(event) => setRole(event.target.value)}
          />
          <Button type="submit">{t`Add the group`}</Button>
        </form>
      ) : null}
      {removing ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Remove the group ${{ name: removing.name }}?`}
          description={t`Its members lose at once the role it gives them there. Their other roles stay.`}
          confirmLabel={t`Remove`}
          onConfirm={() => change(removing.id, null)}
        />
      ) : null}
    </div>
  );
}
