import { Avatar, Button, Select, Tooltip } from "@tableurdb/ui";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../../lib/errors";
import { useSession } from "../../lib/session";
import { trpc, type RouterOutputs } from "../../lib/trpc";
import { HolderRow } from "../settings/holder-row";
import { ConfirmDialog } from "./dialogs";
import { RuledSection } from "./notebook-page";
import { sayAndReport } from "../../lib/act";

export type WorkspaceRead = RouterOutputs["catalog"]["workspace"];
/** Does something to the workspace, then reads it and the catalog again. */
export type ChangeWorkspace = (action: () => Promise<unknown>) => Promise<void>;

/** Who is in a workspace, as its owners see and change it. */
export function WorkspaceMembers(props: {
  workspace: WorkspaceRead;
  change: ChangeWorkspace;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const me = useSession().data?.id;
  const { workspace, change } = props;
  const workspaceId = workspace.id;
  /** Someone about to leave, or the reader about to stop being an owner. */
  const [asked, setAsked] = useState<{
    kind: "remove" | "lower";
    id: string;
    name: string;
  } | null>(null);

  const setRole = (userId: string, role: "owner" | "member") =>
    change(() =>
      trpc.catalog.setWorkspaceMember.mutate({ workspaceId, userId, role }),
    );

  return (
    <RuledSection
      title={t`Members`}
      description={t`Invite someone to a base to add them here. An owner of the workspace manages its members and its teams, and opens no base by that alone.`}
    >
      <ul className="divide-y divide-border">
        {workspace.members.map((member) => (
          <HolderRow
            key={member.id}
            mark={<Avatar name={member.displayName} />}
            name={member.displayName}
          >
            <Select
              aria-label={t`Role of ${{ name: member.displayName }}`}
              className="w-40"
              value={member.role}
              onChange={(event) => {
                const role =
                  event.target.value === "owner" ? "owner" : "member";
                if (member.id === me && role === "member") {
                  setAsked({
                    kind: "lower",
                    id: member.id,
                    name: member.displayName,
                  });
                  return;
                }
                void setRole(member.id, role).catch((cause: unknown) =>
                  sayAndReport(cause, errorText),
                );
              }}
            >
              {member.program ? null : (
                <option value="owner">{t`Owner`}</option>
              )}
              <option value="member">{t`Member`}</option>
            </Select>
            <Tooltip content={t`Remove ${{ name: member.displayName }}`}>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t`Remove ${{ name: member.displayName }}`}
                onClick={() =>
                  setAsked({
                    kind: "remove",
                    id: member.id,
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
      {asked?.kind === "lower" ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setAsked(null)}
          title={t`Stop being an owner of this workspace?`}
          description={t`You no longer manage its members and its teams. Only another owner can make you an owner again.`}
          confirmLabel={t`Lower my role`}
          onConfirm={() => setRole(asked.id, "member")}
        />
      ) : null}
      {asked?.kind === "remove" ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setAsked(null)}
          title={t`Remove ${{ name: asked.name }} from this workspace?`}
          description={t`They leave its teams, and lose at once what a team gave them. The roles of their own on its bases stay.`}
          confirmLabel={t`Remove`}
          onConfirm={() =>
            change(() =>
              trpc.catalog.removeWorkspaceMember.mutate({
                workspaceId,
                userId: asked.id,
              }),
            )
          }
        />
      ) : null}
    </RuledSection>
  );
}
