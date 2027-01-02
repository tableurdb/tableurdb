import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  Loading,
  SkeletonRows,
  Spinner,
} from "@tableurdb/ui";
import { useQuery } from "@tanstack/react-query";
import { LayoutDashboard, RotateCcw, Table2, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTrackJob } from "../../lib/jobs";
import { useTrashActions, useTrashDays } from "../../lib/trash";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { FieldIcon } from "../fields/field-meta";
import { VIEW_ICONS, viewKind } from "../table/view-kinds";
import { ConfirmDialog } from "./dialogs";
import { useLingui } from "@lingui/react/macro";
import { useWhen } from "../../lib/i18n";
import { LoadFailed } from "./load-failed";

type Entry = RouterOutputs["catalog"]["trash"]["items"][number];

function EntryIcon({ entry }: { entry: Entry }) {
  if (entry.kind === "table") {
    return <Table2 className="h-4 w-4 shrink-0 opacity-70" aria-hidden />;
  }
  if (entry.kind === "dashboard") {
    return (
      <LayoutDashboard className="h-4 w-4 shrink-0 opacity-70" aria-hidden />
    );
  }
  if (entry.kind === "column") {
    return (
      <FieldIcon
        fieldType={entry.type ?? "text"}
        className="h-4 w-4 shrink-0 opacity-70"
      />
    );
  }
  const Icon = VIEW_ICONS[viewKind(entry.type)];
  return <Icon className="h-4 w-4 shrink-0 opacity-70" aria-hidden />;
}

/**
 * A base's trash: deleted tables, fields, views, and dashboards, each
 * restorable for days the instance keeps them, and purged for good by an
 * owner.
 */
export function TrashDialog(props: {
  baseId: string;
  baseName: string;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const when = useWhen();
  const days = useTrashDays();
  const api = useTRPC();
  const { restore, refresh } = useTrashActions();
  const trackJob = useTrackJob();
  // Deletes happen elsewhere, by anyone: read afresh each time it opens. A list
  // kept from before would move under the pointer once the new one came.
  const list = useQuery({
    ...api.catalog.trash.queryOptions({ baseId: props.baseId }),
    gcTime: 0,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [purging, setPurging] = useState<Entry | "all" | null>(null);
  const items = list.data?.items ?? [];

  function kindLabel(entry: Entry): string {
    switch (entry.kind) {
      case "table":
        return t`Table`;
      case "column":
        return t`Field of ${{ table: entry.tableName ?? "—" }}`;
      case "view":
        return t`View of ${{ table: entry.tableName ?? "—" }}`;
      case "dashboard":
        return t`Dashboard`;
      case "base":
        return "";
    }
  }

  /** Asked inside the confirmation, which says a refusal; followed after. */
  async function purge(target: Entry | "all") {
    const { jobId } = await trpc.catalog.purgeTrash.mutate({
      baseId: props.baseId,
      items:
        target === "all" ? undefined : [{ kind: target.kind, id: target.id }],
    });
    if (jobId) void follow(jobId);
  }

  async function follow(jobId: string) {
    await trackJob(jobId, {
      label: t`Deleting permanently…`,
      onDone: () => ({ message: t`Deleted permanently` }),
    });
    await refresh();
  }

  return (
    <Dialog open onOpenChange={props.onOpenChange}>
      <DialogContent
        wide
        title={t`Trash of ${{ name: props.baseName }}`}
        description={t`Deleted items stay here for ${{ days }} days with their data, then are deleted permanently.`}
      >
        {list.isLoading ? (
          <Loading>
            <SkeletonRows />
          </Loading>
        ) : null}
        {list.isError && !list.data ? (
          <LoadFailed error={list.error} part />
        ) : null}
        {list.isSuccess && items.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {t`The trash is empty.`}
          </p>
        ) : null}
        {items.length > 0 ? (
          <ul className="max-h-[55vh] divide-y divide-border overflow-y-auto rounded-md border border-border">
            {items.map((entry) => (
              <li
                key={`${entry.kind}:${entry.id}`}
                className="flex items-center gap-3 px-3 py-2 text-sm"
              >
                <EntryIcon entry={entry} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{entry.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {kindLabel(entry)} ·{" "}
                    {t`deleted on ${{ date: when.day(entry.deletedAt) }} by ${{ name: entry.deletedBy ?? t`a deleted account` }}`}{" "}
                    · {t`purged on ${{ date: when.day(entry.purgeAt) }}`}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy(entry.id);
                    await restore(entry.kind, entry.id);
                    setBusy(null);
                  }}
                >
                  {busy === entry.id ? (
                    <Spinner />
                  ) : (
                    <RotateCcw className="h-4 w-4" aria-hidden />
                  )}
                  {t`Restore`}
                </Button>
                {list.data?.canPurge ? (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t`Delete ${{ name: entry.name }} permanently`}
                    onClick={() => setPurging(entry)}
                  >
                    <Trash2 className="h-4 w-4 text-danger" aria-hidden />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        <DialogFooter>
          {list.data?.canPurge && items.length > 0 ? (
            <Button variant="danger" onClick={() => setPurging("all")}>
              {t`Empty the trash`}
            </Button>
          ) : null}
          <Button onClick={() => props.onOpenChange(false)}>{t`Close`}</Button>
        </DialogFooter>
        {purging ? (
          <ConfirmDialog
            open
            danger
            onOpenChange={(open) => !open && setPurging(null)}
            title={
              purging === "all"
                ? t`Empty the trash?`
                : t`Delete “${{ name: purging.name }}” permanently?`
            }
            description={
              // What it draws is its tables', which stay.
              purging !== "all" && purging.kind === "dashboard"
                ? t`Its widgets and its public links go with it. The rows they read stay in their tables, and the audit history is kept.`
                : t`The data and attached files will be erased. The audit history is kept.`
            }
            confirmLabel={t`Delete permanently`}
            onConfirm={() => purge(purging)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
