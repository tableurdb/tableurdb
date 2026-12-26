import { NAME_CHARS } from "@tableurdb/core";
import { Button, listHeading } from "@tableurdb/ui";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { refusedAs } from "../../lib/errors";
import { useCatalog, useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { BaseLine } from "./base-line";
import { ConfirmDialog, PromptDialog } from "./dialogs";
import { useScreenActions } from "./screen-actions";
import { LoadFailed } from "./load-failed";
import { NotebookPage, NotebookWait, RuledSection } from "./notebook-page";
import { NotShared } from "./not-shared";
import { useInvalidateCatalog } from "./sidebar";
import { WorkspaceMembers } from "./workspace-members";
import { WorkspaceTeams } from "./workspace-teams";

/**
 * One workspace: the bases its reader opens, and its teams. An owner sees
 * who is in it, names it, keeps its teams, and deletes it once it holds no
 * base; a member sees the teams they are in.
 */
export function WorkspacePage({ workspaceId }: { workspaceId: string }) {
  const { t } = useLingui();
  const api = useTRPC();
  const query = useQuery(api.catalog.workspace.queryOptions({ workspaceId }));
  const invalidateCatalog = useInvalidateCatalog();
  const navigate = useNavigate();
  const session = useSession();
  const catalog = useCatalog();
  const mayCreate = session.data?.canCreateBases === true;
  const [dialog, setDialog] = useState<"rename" | "describe" | "delete" | null>(
    null,
  );
  const workspace = query.data;
  const owner = workspace?.role === "owner";
  const newBase = () =>
    void navigate({ to: "/bases/new", search: { workspace: workspaceId } });

  // The navigation and the home group bases by workspace and show its
  // name: a change here is read there too.
  const change = async (action: () => Promise<unknown>) => {
    await action();
    await invalidateCatalog();
  };

  useScreenActions(
    owner
      ? [
          ...(mayCreate
            ? [
                {
                  id: "workspace.base",
                  label: t`New base in this workspace`,
                  icon: Plus,
                  run: newBase,
                },
              ]
            : []),
          {
            id: "workspace.rename",
            label: t`Rename the workspace`,
            icon: Pencil,
            run: () => setDialog("rename"),
          },
        ]
      : [],
  );

  if (!workspace) {
    if (!query.isError) return <NotebookWait />;
    return refusedAs(query.error, "unknown_workspace") ? (
      <NotShared workspace />
    ) : (
      <LoadFailed error={query.error} />
    );
  }

  const close = (open: boolean) => {
    if (!open) setDialog(null);
  };
  const holds = workspace.bases.length + workspace.otherBases > 0;
  const name = workspace.name ?? t`Workspace`;

  return (
    <div className="flex-1 overflow-y-auto">
      <NotebookPage
        title={name}
        description={
          workspace.description ??
          t`Bases live here. A role on a base is what lets someone open it.`
        }
        action={
          owner ? (
            <div className="flex flex-wrap gap-2">
              {mayCreate ? (
                <Button onClick={newBase}>
                  <Plus className="h-4 w-4" aria-hidden />
                  {t`New base`}
                </Button>
              ) : null}
              <Button variant="outline" onClick={() => setDialog("rename")}>
                {t`Rename`}
              </Button>
              <Button variant="outline" onClick={() => setDialog("describe")}>
                {t`Describe`}
              </Button>
            </div>
          ) : null
        }
      >
        <section aria-label={t`Bases`} className="mt-8">
          <h2 className={listHeading()}>{t`Bases`}</h2>
          {workspace.bases.length > 0 ? (
            <ul>
              {workspace.bases.map((held) => {
                const base = catalog.data?.find((item) => item.id === held.id);
                return base ? (
                  <BaseLine key={held.id} base={base} />
                ) : (
                  <li key={held.id} className="border-b border-rule">
                    <Link
                      to="/b/$baseId"
                      params={{ baseId: held.id }}
                      className="flex min-h-10 items-center text-sm hover:bg-muted"
                    >
                      {held.name}
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {holds ? null : (
            <p className="border-b border-rule py-3 text-sm text-muted-foreground">
              {t`No bases yet.`}
            </p>
          )}
          {workspace.otherBases > 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">
              {plural(workspace.otherBases, {
                one: "# other base here is not open to you.",
                other: "# other bases here are not open to you.",
              })}
            </p>
          ) : null}
          {owner ? (
            <p className="mt-3 text-xs text-muted-foreground">
              {t`To bring a base you own here, open its settings and choose this workspace.`}
            </p>
          ) : null}
        </section>
        {owner ? (
          <WorkspaceMembers workspace={workspace} change={change} />
        ) : null}
        <WorkspaceTeams workspace={workspace} change={change} />
        {owner ? (
          <RuledSection
            title={t`Delete the workspace`}
            description={t`Once it holds no base. A base in the trash still counts until it is deleted permanently.`}
          >
            <div>
              <Button
                variant="outline"
                size="sm"
                disabled={holds}
                onClick={() => setDialog("delete")}
              >
                {t`Delete the workspace`}
              </Button>
            </div>
          </RuledSection>
        ) : null}
      </NotebookPage>
      {dialog === "rename" ? (
        <PromptDialog
          open
          onOpenChange={close}
          title={t`Rename the workspace`}
          label={t`Name of the workspace`}
          maxLength={NAME_CHARS}
          initial={workspace.name ?? ""}
          onSubmit={(next) =>
            change(() =>
              trpc.catalog.updateWorkspace.mutate({ workspaceId, name: next }),
            )
          }
        />
      ) : null}
      {dialog === "describe" ? (
        <PromptDialog
          open
          optional
          multiline
          onOpenChange={close}
          title={t`Describe the workspace`}
          label={t`Description`}
          initial={workspace.description ?? ""}
          onSubmit={(next) =>
            change(() =>
              trpc.catalog.updateWorkspace.mutate({
                workspaceId,
                description: next || null,
              }),
            )
          }
        />
      ) : null}
      {dialog === "delete" ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={close}
          title={t`Delete ${{ name }}?`}
          description={t`It goes for good, with its teams. Nobody loses a base: it holds none.`}
          confirmLabel={t`Delete the workspace`}
          onConfirm={async () => {
            await trpc.catalog.deleteWorkspace.mutate({ workspaceId });
            // Left first: its page would ask for what is gone.
            await navigate({ to: "/" });
            await invalidateCatalog();
          }}
        />
      ) : null}
    </div>
  );
}
