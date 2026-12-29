import type { AdminListSort } from "@tableurdb/core";
import { Button, Loading, sectionHeading, SkeletonRows } from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { useWhen } from "../../lib/i18n";
import { useColumnSort } from "../sort-header";
import { ConfirmDialog } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import {
  ActionsCell,
  ActionsHead,
  adminCell,
  AdminPager,
  AdminTable,
  AdminTableHead,
} from "./admin-list";
import { useAdminPage, useAdminPageSize } from "./admin-page-size";

type Hook = RouterOutputs["admin"]["access"]["hooks"]["webhooks"][number];

/** What a list calls one: a webhook with no name of its own, by its host. */
function named(hook: Hook): string {
  return hook.name || hook.host || "—";
}

/**
 * The outgoing webhooks and automations of the whole instance (ROADMAP
 * #23), which act as their authors: who owns each, whether it is on, how
 * it was last used, and a way to stop it without being in its base.
 */
export function WebhooksTab() {
  const { t } = useLingui();
  const date = useWhen().instant;
  const api = useTRPC();
  const queryClient = useQueryClient();
  const webhookSort = useColumnSort<AdminListSort<"hooks">["key"]>();
  const automationSort = useColumnSort<AdminListSort<"hooks">["key"]>();
  const [pageSize, setPageSize] = useAdminPageSize();
  const webhooksPage = useAdminPage(pageSize, webhookSort.key);
  const automationsPage = useAdminPage(pageSize, automationSort.key);
  const access = useQuery({
    ...api.admin.access.hooks.queryOptions({
      limit: pageSize,
      webhooksOffset: webhooksPage.offset,
      automationsOffset: automationsPage.offset,
      webhooksSort: webhookSort.asked,
      automationsSort: automationSort.asked,
    }),
    placeholderData: (previous) => previous,
  });
  const [stopping, setStopping] = useState<Hook | null>(null);
  const webhooks = access.data?.webhooks ?? [];
  const automations = access.data?.automations ?? [];
  const head = adminCell();
  const cell = adminCell("text-xs");
  return (
    <div className="flex flex-col gap-6">
      {access.isLoading ? (
        <Loading>
          <SkeletonRows />
        </Loading>
      ) : null}
      {access.error ? <LoadFailed error={access.error} part /> : null}
      {/* The two lists come in the place of their wait. */}
      {!access.isLoading &&
        (
          [
            [
              "webhook",
              t`Webhooks`,
              webhooks,
              access.data?.webhooksTotal ?? 0,
              webhooksPage,
              t`No webhook yet. A base's owner adds one in the base's settings, under Webhooks.`,
              webhookSort,
            ],
            [
              "automation",
              t`Automations`,
              automations,
              access.data?.automationsTotal ?? 0,
              automationsPage,
              t`No automation yet. One is made on a table, from its bar: Rules, then Automations.`,
              automationSort,
            ],
          ] as const
        ).map(([kind, title, list, total, pager, empty, columns]) => (
          <section
            key={kind}
            className="flex flex-col gap-2"
            aria-labelledby={`access-${kind}`}
          >
            <h2 id={`access-${kind}`} className={sectionHeading()}>
              {title}
            </h2>
            {access.data && list.length === 0 ? (
              <p className="text-sm text-muted-foreground">{empty}</p>
            ) : null}
            {list.length > 0 ? (
              <>
                <AdminTable label={title}>
                  <AdminTableHead>
                    <tr>
                      {columns.header("name", t`Name`, head)}
                      {columns.header("table", t`Table`, head)}
                      {columns.header("owner", t`Owner`, head)}
                      {columns.header("state", t`State`, head)}
                      {columns.header(
                        "where",
                        kind === "webhook" ? t`Sends to` : t`Last run`,
                        head,
                      )}
                      <ActionsHead />
                    </tr>
                  </AdminTableHead>
                  <tbody>
                    {list.map((hook) => (
                      <tr key={hook.id} className="border-t border-border">
                        <td className={adminCell("font-medium")}>
                          {named(hook)}
                        </td>
                        <td className={cell}>
                          {hook.table}
                          <span className="block text-muted-foreground">
                            {hook.base}
                          </span>
                        </td>
                        <td className={cell}>{hook.owner ?? "—"}</td>
                        <td className={cell}>
                          {hook.on ? t`Switched on` : t`Switched off`}
                          {hook.failures > 0 ? (
                            <span className="block text-warning">
                              {plural(hook.failures, {
                                one: "# failed run in 24 hours",
                                other: "# failed runs in 24 hours",
                              })}
                            </span>
                          ) : null}
                          {hook.failingSince ? (
                            <span className="block text-warning">
                              {t`Nothing has got through since ${{ date: date(hook.failingSince) }}`}
                            </span>
                          ) : null}
                        </td>
                        <td className={cell}>
                          {kind === "webhook"
                            ? (hook.host ?? "—")
                            : hook.lastRunAt
                              ? date(hook.lastRunAt)
                              : t`Never`}
                        </td>
                        <ActionsCell>
                          {hook.on ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setStopping(hook)}
                            >
                              {t`Switch off`}
                            </Button>
                          ) : null}
                        </ActionsCell>
                      </tr>
                    ))}
                  </tbody>
                </AdminTable>
                <AdminPager
                  total={total}
                  offset={pager.offset}
                  pageSize={pageSize}
                  onPageSize={setPageSize}
                  onPrev={() => pager.setPage(pager.page - 1)}
                  onNext={() => pager.setPage(pager.page + 1)}
                />
              </>
            ) : null}
          </section>
        ))}
      {stopping ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setStopping(null)}
          title={t`Switch off ${{ name: named(stopping) }}?`}
          description={t`It stops running now and keeps its settings: someone who manages its base can switch it on again.`}
          confirmLabel={t`Switch off`}
          onConfirm={async () => {
            await trpc.admin.access.switchOff.mutate({
              kind: stopping.kind,
              id: stopping.id,
            });
            await queryClient.invalidateQueries({
              queryKey: api.admin.access.hooks.queryKey(),
            });
          }}
        />
      ) : null}
    </div>
  );
}
