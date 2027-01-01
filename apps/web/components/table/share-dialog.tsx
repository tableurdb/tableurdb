import { Dialog, DialogContent, Loading, SkeletonRows } from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { trpc, useTRPC } from "../../lib/trpc";
import type { ViewItem } from "../../lib/types";
import { LoadFailed } from "../shell/load-failed";
import { FieldsWaiting } from "./fields-waiting";
import { LinkList } from "./link-list";
import { NewLinkForm } from "./new-link";

export function ShareDialog({
  view,
  onClose,
}: {
  view: ViewItem;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const shares = useQuery(api.catalog.shares.queryOptions({ viewId: view.id }));
  const form = view.viewType === "form";
  const oncePerPerson = form && view.config.form?.oncePerPerson === true;
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.shares.queryKey({ viewId: view.id }),
    });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t`Share “${{ name: view.name }}”`}
        description={
          form
            ? oncePerPerson
              ? t`Anyone with the link and an account can submit one response, recorded under their name.`
              : t`Anyone with the link can submit a response, recorded under your name.`
            : view.viewType === "grid"
              ? t`Anyone with the link reads this view's rows, with your rights, and changes nothing. Files stay out.`
              : view.viewType === "calendar"
                ? t`Anyone with the link reads this view's rows on its calendar, or as cards if the view hides their date, with your rights, and changes nothing. Files stay out.`
                : view.viewType === "timeline"
                  ? t`Anyone with the link reads this view's rows on its timeline, or as cards if the view hides their date, with your rights, and changes nothing. Files stay out.`
                  : view.viewType === "kanban"
                    ? t`Anyone with the link reads this view's rows in its columns, with your rights, and changes nothing. Columns by person, by state, or by a field the view hides are given as cards. Files stay out.`
                    : t`Anyone with the link reads this view's rows as cards, with your rights, and changes nothing. Files stay out.`
        }
      >
        <NewLinkForm
          opens={form ? "form" : "rows"}
          oncePerPerson={oncePerPerson}
          // What a site shows is named as its visitors read it.
          title={(form && view.config.form?.title) || view.name}
          make={async (asked) => {
            const created = await trpc.catalog.createShare.mutate({
              viewId: view.id,
              ...asked,
            });
            await refresh();
            return `/s/${created.token}`;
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
          <LinkList
            // Nothing is copied from a form's link.
            links={shares.data.shares.map(({ allowCopy, ...link }) =>
              form ? link : { ...link, allowCopy },
            )}
            form={form}
            oncePerPerson={oncePerPerson}
            onChanged={refresh}
          >
            {(link, say) => (
              <FieldsWaiting
                link={link}
                mayShow={shares.data.mayShowFields}
                say={say}
                onShown={refresh}
              />
            )}
          </LinkList>
        ) : null}
        {shares.data && shares.data.rowLinks > 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {plural(shares.data.rowLinks, {
              one: "# more link has a row completed by this form: it is listed on that row.",
              other:
                "# more links each have a row completed by this form: they are listed on those rows.",
            })}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
