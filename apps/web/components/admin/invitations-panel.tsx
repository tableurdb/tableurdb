import { Button, Loading, SkeletonRows } from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { toast } from "sonner";
import { useCopy } from "../../lib/clipboard";
import { useAct } from "../../lib/act";
import { useErrorText } from "../../lib/errors";
import { trpc, useTRPC } from "../../lib/trpc";
import { sortRows } from "../../lib/sort-rows";
import { useWhen } from "../../lib/i18n";
import { useRoleLabel } from "../settings/role-label";
import { useColumnSort } from "../sort-header";
import { ConfirmDialog } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import {
  ActionsCell,
  ActionsHead,
  adminCell,
  AdminPager,
  AdminTable,
  AdminTableHead,
} from "./admin-list";
import { useAdminPage, useAdminPageSize } from "./admin-page-size";

/**
 * Pending base invitations, next to Accounts (ROADMAP #20). An
 * administrator may withdraw or resend; inviting into a base stays with
 * its owners.
 */
export function InvitationsPanel() {
  const { t } = useLingui();
  const date = useWhen().instant;
  const errorText = useErrorText();
  const copy = useCopy();
  const roleLabel = useRoleLabel();
  // A role made here by the name it was given, the others in words.
  const roleOf = (invitation: {
    role: string | null;
    madeName: string | null;
  }) => invitation.madeName ?? roleLabel(invitation.role);
  const api = useTRPC();
  const queryClient = useQueryClient();
  const [withdraw, setWithdraw] = useState<{
    id: string;
    email: string;
  } | null>(null);
  const invitations = useQuery(api.admin.invitations.queryOptions());
  const columns = useColumnSort<"email" | "base" | "role" | "by" | "expires">();
  const [pageSize, setPageSize] = useAdminPageSize();
  const { page, setPage, offset, limit } = useAdminPage(pageSize, columns.key);
  const all = invitations.data?.invitations ?? [];
  const pageItems = sortRows(
    all,
    columns.sort,
    (invitation, key) => {
      if (key === "email") return invitation.email;
      if (key === "base") return invitation.baseName;
      if (key === "role") return roleOf(invitation);
      if (key === "by") return invitation.invitedByName;
      return invitation.expiresAt;
    },
    (invitation) => invitation.id,
  ).slice(offset, offset + limit);
  const rereadInvitations = () =>
    queryClient.invalidateQueries({
      queryKey: api.admin.invitations.queryKey(),
    });
  async function change(action: () => Promise<unknown>) {
    await action();
    await rereadInvitations();
  }
  // Sending again renews the link: a second click would mail twice, the
  // first mail's link dead.
  const { run } = useAct(rereadInvitations);
  return (
    <>
      <RuledSection
        title={t`Pending invitations`}
        description={t`A base's owners invite people. You can withdraw an invitation sent by mistake, or send the link again.`}
      >
        {invitations.isLoading ? (
          <Loading>
            <SkeletonRows />
          </Loading>
        ) : null}
        {invitations.isError && !invitations.data ? (
          <LoadFailed error={invitations.error} part />
        ) : null}
        {invitations.data?.invitations.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t`No invitation is waiting. One shows here from the moment someone is invited to a base until they answer it or it expires.`}
          </p>
        ) : invitations.data ? (
          <>
            <AdminTable label={t`Pending invitations`} tableClassName="text-xs">
              <AdminTableHead>
                <tr>
                  {columns.header("email", t`Email`, adminCell())}
                  {columns.header("base", t`Base`, adminCell())}
                  {columns.header("role", t`Role`, adminCell())}
                  {columns.header("by", t`Invited by`, adminCell())}
                  {columns.header("expires", t`Expires`, adminCell())}
                  <ActionsHead />
                </tr>
              </AdminTableHead>
              <tbody>
                {pageItems.map((invitation) => (
                  <tr key={invitation.id} className="border-t border-border">
                    <td className={adminCell()}>{invitation.email}</td>
                    <td className={adminCell()}>{invitation.baseName}</td>
                    <td className={adminCell()}>{roleOf(invitation)}</td>
                    <td className={adminCell()}>
                      {invitation.invitedByName ?? "—"}
                    </td>
                    <td className={adminCell("whitespace-nowrap")}>
                      {date(invitation.expiresAt)}
                    </td>
                    <ActionsCell>
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void run(async () => {
                              const result =
                                await trpc.admin.resendInvitation.mutate({
                                  invitationId: invitation.id,
                                });
                              if (result.mailed) {
                                toast.success(
                                  t`Invitation sent again to ${{ email: invitation.email }}`,
                                );
                              } else if (result.reason) {
                                copy(
                                  result.link,
                                  t`Link copied: the mail did not go. ${errorText({ code: result.reason })}`,
                                  "warning",
                                );
                              } else {
                                copy(
                                  result.link,
                                  t`Link copied — email is not set up`,
                                );
                              }
                            })
                          }
                        >
                          {t`Resend`}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setWithdraw({
                              id: invitation.id,
                              email: invitation.email,
                            })
                          }
                        >
                          {t`Withdraw`}
                        </Button>
                      </div>
                    </ActionsCell>
                  </tr>
                ))}
              </tbody>
            </AdminTable>
            <AdminPager
              total={all.length}
              offset={offset}
              pageSize={pageSize}
              onPageSize={setPageSize}
              onPrev={() => setPage(page - 1)}
              onNext={() => setPage(page + 1)}
            />
          </>
        ) : null}
      </RuledSection>
      {withdraw ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setWithdraw(null)}
          title={t`Withdraw the invitation to ${{ email: withdraw.email }}?`}
          description={t`The link stops working. The base's owners can invite this person again.`}
          confirmLabel={t`Withdraw`}
          onConfirm={() =>
            change(() =>
              trpc.admin.withdrawInvitation.mutate({
                invitationId: withdraw.id,
              }),
            )
          }
        />
      ) : null}
    </>
  );
}
