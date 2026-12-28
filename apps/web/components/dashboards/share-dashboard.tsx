import {
  Dialog,
  DialogContent,
  Loading,
  notice,
  SkeletonRows,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { trpc, useTRPC } from "../../lib/trpc";
import { LoadFailed } from "../shell/load-failed";
import { LinkList } from "../table/link-list";
import { NewLinkForm } from "../table/new-link";

/**
 * A dashboard's public links (ADR 0265). What they leave out is said before
 * one is made: a figure missing from the page is looked for by whoever was
 * sent it.
 */
export function ShareDashboard({
  dashboard,
  onClose,
}: {
  dashboard: { id: string; name: string };
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const asked = { dashboardId: dashboard.id };
  const shares = useQuery(api.catalog.dashboardShares.queryOptions(asked));
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.dashboardShares.queryKey(asked),
    });
  const leftOut = shares.data?.leftOut ?? [];
  const why = {
    rows: t`it lists rows`,
    extension: t`an extension draws it`,
    field: t`it reads people, or a field you do not see or that is gone`,
    file: t`it shows files, which no link gives`,
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t`Share “${{ name: dashboard.name }}”`}
        description={t`Anyone with the link reads this dashboard's figures, charts and pivot tables, as you read them, and chooses in its filters. No list of rows is shown, and nobody is named.`}
      >
        {leftOut.length > 0 ? (
          <div role="note" className={notice("mb-3")}>
            <p>{t`Left out of the link:`}</p>
            <ul className="list-disc pl-5">
              {leftOut.map((widget, index) => (
                // Two widgets may have one title.
                <li key={index} className="break-words">
                  {t`“${{ title: widget.title }}”: ${{ why: why[widget.why] }}`}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <NewLinkForm
          opens="figures"
          title={dashboard.name}
          make={async ({ allowCopy: _, ...link }) => {
            const created = await trpc.catalog.createDashboardShare.mutate({
              ...asked,
              ...link,
            });
            await refresh();
            return `/s/d/${created.token}`;
          }}
        />
        <p className="mt-4 text-xs text-muted-foreground">
          {t`The link is shown only once. Existing links:`}
        </p>
        {shares.isError && !shares.data ? (
          <LoadFailed error={shares.error} part />
        ) : null}
        {shares.isLoading ? (
          <Loading>
            <SkeletonRows rows={2} />
          </Loading>
        ) : null}
        {shares.data ? (
          <LinkList links={shares.data.shares} onChanged={refresh} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
