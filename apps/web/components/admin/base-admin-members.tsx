import { Button, partHeading, Select, TableScroll } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import type { Grant } from "../../lib/types";
import { useRoleLabel } from "../settings/role-label";
import { RoleEnd, RoleEndText } from "../settings/role-end";
import { RoleOptions } from "../settings/role-options";
import { ProgramMark } from "./program-mark";
import { ConfirmDialog } from "../shell/dialogs";
import { adminCell, AdminTableHead } from "./admin-list";
import { useGiveBaseRole } from "./give-base-role";
import { GiveRoleToAccount } from "./give-role";
import { sortRows } from "../../lib/sort-rows";
import { useColumnSort } from "../sort-header";
import { sayAndReport } from "../../lib/act";

type Member = {
  userId: string;
  displayName: string;
  email: string;
  /** An account a program acts as (ADR 0269). */
  program: boolean;
  /** None for someone who holds roles on some of its tables only. */
  role: Grant | null;
  /** Their own role, which the list changes: a key or a made role's id. */
  given: string | null;
  direct: boolean;
  /** Roles on some of its tables, none on the base (ADR 0131). */
  tablesOnly: boolean;
  /** When their own role on the base ends (ADR 0146), or null. */
  endsAt: string | null;
  groups: string[];
};

/**
 * The members of one base in Administration (ROADMAP #69): a person's own
 * role given, changed, or taken away without being a member of the base.
 * A role a group gives is shown, and changes with the group.
 */
export function BaseAdminMembers({
  baseId,
  baseName,
  members,
}: {
  baseId: string;
  baseName: string;
  members: readonly Member[];
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const session = useSession();
  const roleLabel = useRoleLabel();
  const canChange = session.data?.isAdmin === true;
  const [removing, setRemoving] = useState<Member | null>(null);
  const [busy, setBusy] = useState(false);
  const giving = useGiveBaseRole();
  const columns = useColumnSort<"account" | "role">();
  const ordered = sortRows(
    members,
    columns.sort,
    (member, key) =>
      key === "account"
        ? member.displayName
        : member.tablesOnly
          ? t`Some tables only`
          : roleLabel(member.role),
    (member) => member.userId,
  );
  const already = new Set(
    members.filter((member) => member.direct).map((member) => member.userId),
  );

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.admin.baseOverview.get.queryKey({ baseId }),
    });

  async function setOn(userId: string, next: string): Promise<boolean> {
    setBusy(true);
    try {
      if (!(await giving.give({ userId, baseId, role: next }))) return false;
      await refresh();
      return true;
    } catch (cause) {
      sayAndReport(cause, errorText);
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-2" aria-labelledby="base-members">
      <h3 id="base-members" className={partHeading()}>
        {t`Members`}
      </h3>
      <TableScroll
        label={t`Members`}
        className="rounded-sm border border-border"
      >
        <table className="w-full text-sm">
          <AdminTableHead>
            <tr>
              {columns.header("account", t`Account`, adminCell())}
              {columns.header("role", t`Role`, adminCell())}
              {canChange ? <th className={adminCell("w-10")} /> : null}
            </tr>
          </AdminTableHead>
          <tbody>
            {ordered.map((member) => (
              <tr key={member.userId} className="border-t border-border">
                <td className={adminCell()}>
                  <Link
                    to="/admin/people/accounts/$userId"
                    params={{ userId: member.userId }}
                    className="font-medium hover:underline"
                  >
                    {member.displayName}
                  </Link>
                  {member.program ? <ProgramMark /> : null}
                  <span className="block text-xs text-muted-foreground">
                    {member.email}
                  </span>
                </td>
                <td className={adminCell("text-xs")}>
                  {member.direct && canChange ? (
                    <Select
                      aria-label={t`Role for ${{ name: member.displayName }}`}
                      className="w-36"
                      value={member.given ?? ""}
                      disabled={busy}
                      onChange={(event) => {
                        const next = event.target.value;
                        void setOn(member.userId, next);
                      }}
                    >
                      {member.tablesOnly ? (
                        <option value="" disabled>
                          {t`Some tables only`}
                        </option>
                      ) : null}
                      <RoleOptions program={member.program} />
                    </Select>
                  ) : (
                    roleLabel(member.role)
                  )}
                  {member.direct &&
                  canChange &&
                  member.given !== null &&
                  member.given !== "owner" ? (
                    <RoleEnd
                      save={(endsAt) =>
                        trpc.admin.setBaseRoleEnd.mutate({
                          baseId,
                          userId: member.userId,
                          endsAt,
                        })
                      }
                      endsAt={member.endsAt}
                      of={{ holder: member.displayName }}
                      onChanged={refresh}
                    />
                  ) : member.direct ? (
                    <span className="block">
                      <RoleEndText endsAt={member.endsAt} />
                    </span>
                  ) : null}
                  {member.groups.length > 0 ? (
                    <span className="block text-muted-foreground">
                      {t`Through ${{ groups: member.groups.join(", ") }}`}
                    </span>
                  ) : null}
                </td>
                {canChange ? (
                  <td className={adminCell()}>
                    {member.direct ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t`Remove ${{ name: member.displayName }}`}
                        onClick={() => setRemoving(member)}
                      >
                        <X className="h-4 w-4" aria-hidden />
                      </Button>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>

      {canChange ? <GiveRoleToAccount held={already} give={setOn} /> : null}

      {removing ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Remove ${{ name: removing.displayName }} from ${{ base: baseName }}?`}
          description={t`They lose their own role on the base and its tables at once, and their open pages reload. A role a group gives them stays.`}
          confirmLabel={t`Remove`}
          onConfirm={async () => {
            await trpc.admin.removeBaseRole.mutate({
              userId: removing.userId,
              baseId,
            });
            await refresh();
          }}
        />
      ) : null}
      {giving.dialogs}
    </section>
  );
}
