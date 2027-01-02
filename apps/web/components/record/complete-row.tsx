import {
  Dialog,
  DialogContent,
  Label,
  Loading,
  notice,
  Select,
  SkeletonRows,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useWhen } from "../../lib/i18n";
import { trpc, useTRPC } from "../../lib/trpc";
import { LoadFailed } from "../shell/load-failed";
import { FieldsWaiting } from "../table/fields-waiting";
import { LinkList } from "../table/link-list";
import { NewLinkForm } from "../table/new-link";

/**
 * The links by which someone completes a row, through a form of its table
 * filled in with what it holds (ADR 0266): they need no account, and see
 * nothing else of the table.
 */
export function CompleteRowDialog({
  tableId,
  rowId,
  onClose,
}: {
  tableId: string;
  rowId: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const when = useWhen();
  const queryClient = useQueryClient();
  const asked = { tableId, rowId };
  const shares = useQuery(api.catalog.rowShares.queryOptions(asked));
  const views = useQuery(api.catalog.views.queryOptions({ tableId }));
  const [chosen, setChosen] = useState<string>();
  // A form of one's own is nobody else's to open.
  const forms = (views.data?.views ?? []).filter(
    (view) => view.viewType === "form" && !view.personal,
  );
  const form = forms.find((view) => view.id === chosen) ?? forms[0];
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.rowShares.queryKey(asked),
    });
  const failed = shares.error ?? views.error;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t`Have this row completed`}
        description={t`Anyone with the link opens a form filled in with what this row holds, and their answer changes the row, under your name. They see nothing else of the table.`}
      >
        {failed ? <LoadFailed error={failed} part /> : null}
        {shares.isLoading || views.isLoading ? (
          <Loading>
            <SkeletonRows rows={2} />
          </Loading>
        ) : null}
        {views.data && !form ? (
          <p role="status" className={notice()}>
            {t`This table has no form yet. Add a form view with the fields to have filled in, then come back here.`}
          </p>
        ) : null}
        {form ? (
          <>
            <div className="mb-2 flex flex-col gap-1">
              <Label htmlFor="complete-row-form">{t`Form`}</Label>
              <Select
                id="complete-row-form"
                value={form.id}
                aria-describedby="complete-row-form-hint"
                onChange={(event) => setChosen(event.target.value)}
              >
                {forms.map((view) => (
                  <option key={view.id} value={view.id}>
                    {view.name}
                  </option>
                ))}
              </Select>
              <p
                id="complete-row-form-hint"
                className="text-xs text-muted-foreground"
              >
                {t`The fields it asks are those shown and changed, less those that hold people.`}
              </p>
            </div>
            <NewLinkForm
              opens="row"
              title={form.name}
              make={async ({ password, expiresInDays, signedInOnly }) => {
                const { token } = await trpc.catalog.createRowShare.mutate({
                  viewId: form.id,
                  rowId,
                  password,
                  expiresInDays,
                  signedInOnly,
                });
                await refresh();
                return `/s/${token}`;
              }}
            />
          </>
        ) : null}
        {shares.data && (form || shares.data.shares.length > 0) ? (
          <>
            <p className="mt-4 text-xs text-muted-foreground">
              {t`The link is shown only once. Existing links:`}
            </p>
            <LinkList links={shares.data.shares} form onChanged={refresh}>
              {(link, say) => (
                <>
                  <span className="block break-words text-xs text-muted-foreground">
                    {link.answeredAt === null
                      ? t`${{ form: link.form }}: no answer yet`
                      : t`${{ form: link.form }}: answered on ${{ date: when.instant(link.answeredAt) }}`}
                  </span>
                  <FieldsWaiting
                    link={link}
                    mayShow={shares.data.mayShowFields}
                    say={say}
                    onShown={refresh}
                  />
                </>
              )}
            </LinkList>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
