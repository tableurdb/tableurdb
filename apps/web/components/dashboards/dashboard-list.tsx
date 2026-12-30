import {
  Button,
  Input,
  Label,
  Loading,
  Select,
  SkeletonRows,
  Spinner,
  Tooltip,
} from "@tableurdb/ui";
import { NAME_CHARS } from "@tableurdb/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useCatalog } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { grants } from "../../lib/types";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../../lib/errors";
import { useNeeds } from "../../lib/form-needs";
import { ConfirmDialog, Refusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { EmptyState, NotebookPage } from "../shell/notebook-page";
import { useLocale, useWhen } from "../../lib/i18n";
import { AGGREGATE_LABELS } from "../../lib/aggregate-labels";
import { raw } from "../../lib/known-text";
import { sayAndReport } from "../../lib/act";
import { useTrashActions, useTrashDays } from "../../lib/trash";
import { readyName, readyWidgets } from "./ready-widgets";

export function DashboardList({
  baseId,
  from,
}: {
  baseId: string;
  /** The table a new one begins from, when its page asked for it. */
  from: string | undefined;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const when = useWhen();
  const errorText = useErrorText();
  const api = useTRPC();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const catalog = useCatalog();
  const base = catalog.data?.find((item) => item.id === baseId);
  const manage = grants(base?.role, "dashboards.manage");
  const list = useQuery(api.dashboards.list.queryOptions({ baseId }));
  // The table a new one starts from, none for an empty page, and the name
  // typed: until there is one, it takes that table's.
  const [start, setStart] = useState(from ?? "");
  const [typed, setTyped] = useState<string>();
  const [busy, setBusy] = useState(false);
  const needs = useNeeds();
  const days = useTrashDays();
  const { trashed } = useTrashActions();
  // The dashboard about to be deleted, once that is confirmed.
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(
    null,
  );

  if (!base) return null;
  const source = base.tables.find((item) => item.id === start);
  const name =
    typed ??
    (source ? readyName(source.name, list.data?.dashboards ?? []) : "");

  /** The list read again, then the dashboard just made shown. */
  async function show(dashboardId: string) {
    await queryClient.invalidateQueries({
      queryKey: api.dashboards.list.queryKey({ baseId }),
    });
    void navigate({
      to: "/b/$baseId/dashboards/$dashboardId",
      params: { baseId, dashboardId },
    });
  }

  async function duplicate(dashboardId: string) {
    setBusy(true);
    try {
      const copy = await trpc.dashboards.duplicate.mutate({ dashboardId });
      await show(copy.id);
    } catch (cause) {
      sayAndReport(cause, errorText);
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    const named = needs.met([
      {
        missing: !name.trim(),
        say: t`Give the dashboard a name.`,
        field: "dashboard-name",
      },
    ]);
    if (!named) return;
    setBusy(true);
    try {
      const created = await trpc.dashboards.create.mutate({
        baseId,
        name: name.trim(),
        ...(source
          ? {
              widgets: readyWidgets(
                source,
                {
                  measure: (fn) => t(AGGREGATE_LABELS[fn] ?? raw(fn)),
                  by: (table, field) => t`${table} by ${field}`,
                },
                locale,
              ),
            }
          : {}),
      });
      await show(created.id);
    } catch (cause) {
      sayAndReport(cause, errorText);
    } finally {
      setBusy(false);
    }
  }

  const dashboards = list.data?.dashboards ?? [];

  async function move(id: string, delta: -1 | 1) {
    const at = dashboards.findIndex((dashboard) => dashboard.id === id);
    const swap = at + delta;
    if (at < 0 || swap < 0 || swap >= dashboards.length) return;
    const order = dashboards.map((dashboard) => dashboard.id);
    const held = order[at];
    const other = order[swap];
    if (held === undefined || other === undefined) return;
    order[at] = other;
    order[swap] = held;
    setBusy(true);
    try {
      await trpc.dashboards.reorder.mutate({ baseId, order });
      await queryClient.invalidateQueries({
        queryKey: api.dashboards.list.queryKey({ baseId }),
      });
    } catch (cause) {
      sayAndReport(cause, errorText);
    } finally {
      setBusy(false);
    }
  }

  return (
    <NotebookPage
      title={t`Dashboards of ${{ name: base.name }}`}
      description={t`Metrics, charts, and embedded views over this base’s tables.`}
    >
      {manage ? (
        <form
          className="mt-4 flex flex-wrap items-end gap-2 border-b border-rule pb-7"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <div className="flex min-w-60 flex-1 flex-col gap-1">
            <Label htmlFor="dashboard-name">{t`New dashboard`}</Label>
            <Input
              id="dashboard-name"
              aria-invalid={needs.invalid("dashboard-name")}
              value={name}
              maxLength={NAME_CHARS}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
          {base.tables.length > 0 ? (
            <div className="flex min-w-60 flex-1 flex-col gap-1">
              <Label htmlFor="dashboard-start">{t`Starting point`}</Label>
              <Select
                id="dashboard-start"
                value={source?.id ?? ""}
                aria-describedby="dashboard-start-said"
                onChange={(event) => {
                  setStart(event.target.value);
                  // Nothing typed: the name is the table's again.
                  if (typed?.trim() === "") setTyped(undefined);
                  needs.clear();
                }}
              >
                <option value="">{t`An empty page`}</option>
                {base.tables.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <Button type="submit" disabled={busy}>
            {busy ? <Spinner /> : <Plus className="h-4 w-4" aria-hidden />}
            {t`Create`}
          </Button>
          {base.tables.length > 0 ? (
            <p
              id="dashboard-start-said"
              className="basis-full text-xs text-muted-foreground"
            >
              {t`From a table, it starts with the figures its fields give: how many rows, its sums, its rows by month and by each list. Each can then be changed or removed.`}
            </p>
          ) : null}
          <Refusal text={needs.said} className="mt-0 basis-full" />
        </form>
      ) : null}
      {list.isLoading ? (
        <Loading className="mt-6">
          <SkeletonRows rows={3} columns={2} />
        </Loading>
      ) : null}
      {list.isError ? <LoadFailed error={list.error} /> : null}
      {!list.isLoading && !list.isError && dashboards.length === 0 ? (
        <EmptyState
          title={t`No dashboards yet.`}
          description={
            manage
              ? t`Create one to put metrics and charts on this base.`
              : undefined
          }
        />
      ) : null}
      {dashboards.length > 0 ? (
        <ul>
          {dashboards.map((dashboard, index) => (
            <li key={dashboard.id} className="border-b border-rule">
              <div className="flex min-h-12 flex-wrap items-center gap-x-3 text-sm max-md:py-1">
                <Link
                  to="/b/$baseId/dashboards/$dashboardId"
                  params={{ baseId: baseId, dashboardId: dashboard.id }}
                  className="min-w-0 flex-1 font-medium break-words hover:underline max-md:basis-full max-md:pt-1"
                >
                  {dashboard.name}
                </Link>
                <span className="text-xs text-muted-foreground max-md:mr-auto">
                  {when.instant(dashboard.updatedAt)}
                </span>
                {manage ? (
                  // Four that stay side by side, on a phone too.
                  <div className="flex items-center md:gap-3">
                    <Tooltip content={t`Move up`}>
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={busy || index === 0}
                        aria-label={t`Move ${{ name: dashboard.name }} up`}
                        onClick={() => void move(dashboard.id, -1)}
                      >
                        <ArrowUp className="h-4 w-4" aria-hidden />
                      </Button>
                    </Tooltip>
                    <Tooltip content={t`Move down`}>
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={busy || index === dashboards.length - 1}
                        aria-label={t`Move ${{ name: dashboard.name }} down`}
                        onClick={() => void move(dashboard.id, 1)}
                      >
                        <ArrowDown className="h-4 w-4" aria-hidden />
                      </Button>
                    </Tooltip>
                    <Tooltip content={t`Duplicate`}>
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={busy}
                        aria-label={t`Duplicate the dashboard ${{ name: dashboard.name }}`}
                        onClick={() => void duplicate(dashboard.id)}
                      >
                        <Copy className="h-4 w-4" aria-hidden />
                      </Button>
                    </Tooltip>
                    <Tooltip
                      content={t`Delete the dashboard ${{ name: dashboard.name }}`}
                    >
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={busy}
                        aria-label={t`Delete the dashboard ${{ name: dashboard.name }}`}
                        onClick={() =>
                          setRemoving({
                            id: dashboard.id,
                            name: dashboard.name,
                          })
                        }
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    </Tooltip>
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {removing ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Delete the dashboard “${{ name: removing.name }}”?`}
          description={t`It goes to the base’s trash for ${{ days }} days with its widgets, and its public links answer no more. The tables it reads keep their rows.`}
          confirmLabel={t`Delete`}
          onConfirm={async () => {
            await trpc.dashboards.delete.mutate({
              dashboardId: removing.id,
            });
            trashed(t`Dashboard moved to the trash`, "dashboard", removing.id);
          }}
        />
      ) : null}
    </NotebookPage>
  );
}
