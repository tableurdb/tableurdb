import { Button, listHeading } from "@tableurdb/ui";
import {
  Code2,
  FileUp,
  Folder,
  History,
  LayoutDashboard,
  Plus,
  Settings,
  Table2,
  Workflow,
} from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { groupedTables } from "../../lib/base-tables";
import { useLocale } from "../../lib/i18n";
import { useCatalog, useSession } from "../../lib/session";
import { tableAddress } from "../../lib/table-address";
import { trpc, useTRPC } from "../../lib/trpc";
import { grants } from "../../lib/types";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { BlockedSourcesBanner } from "../table/source-reach";
import { LoadFailed } from "./load-failed";
import { NewTableDialog } from "./new-table-dialog";
import { EmptyState, NotebookPage } from "./notebook-page";
import { useInvalidateCatalog } from "./sidebar";

const DESTINATIONS = [
  {
    to: "/b/$baseId/dashboards" as const,
    icon: LayoutDashboard,
    label: "dashboards" as const,
  },
  {
    to: "/b/$baseId/activity" as const,
    icon: History,
    label: "activity" as const,
  },
  {
    to: "/b/$baseId/diagram" as const,
    icon: Workflow,
    label: "diagram" as const,
  },
  { to: "/b/$baseId/api" as const, icon: Code2, label: "api" as const },
  {
    to: "/b/$baseId/settings" as const,
    icon: Settings,
    label: "settings" as const,
  },
];

/**
 * Hub for one base: its tables, in the folders they sit in, the dashboards
 * it holds, and the destinations that used to live only in the sidebar.
 * What was opened last is on the home, not repeated here.
 */
export function BaseHome({ baseId }: { baseId: string }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const session = useSession();
  const api = useTRPC();
  const invalidate = useInvalidateCatalog();
  const { locale } = useLocale();
  const [creating, setCreating] = useState(false);
  const base = catalog.data?.find((item) => item.id === baseId);
  const manage = grants(base?.role, "schema.manage");
  const mayImport = manage && grants(base?.role, "data.import");
  const importFile = () =>
    void navigate({ to: "/b/$baseId/import", params: { baseId } });
  const boards = useQuery(api.dashboards.list.queryOptions({ baseId }));

  // Drawn inside `InBase`: the catalog is read, and holds the base.
  if (!base) return null;

  const destination = {
    dashboards: t`Dashboards`,
    activity: t`Activity`,
    diagram: t`Tables and links`,
    api: t`API and documentation`,
    settings: t`Settings and sharing`,
  };
  const groups = groupedTables(base.folders, base.tables);
  const dashboards = boards.data?.dashboards ?? [];

  return (
    <NotebookPage
      title={base.name}
      // The dashboards come after the catalog: drawn apart, they pushed
      // the tables down when they came.
      together
      description={
        base.description ||
        plural(base.tables.length, {
          one: `# table`,
          other: `# tables`,
        })
      }
      action={
        manage ? (
          <Button onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden />
            {t`Add a table`}
          </Button>
        ) : undefined
      }
    >
      <BlockedSourcesBanner
        tables={base.tables}
        locale={locale}
        surface="base"
      />
      <nav
        aria-label={t`Base`}
        className="mt-4 flex flex-wrap gap-x-5 gap-y-2 border-b border-strong-border pb-4"
      >
        {DESTINATIONS.map(({ to, icon: Icon, label }) => (
          <Link
            key={to}
            to={to}
            params={{ baseId }}
            className="inline-flex min-h-8 items-center gap-2 text-sm font-medium text-foreground hover:underline"
          >
            <Icon className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
            {destination[label]}
          </Link>
        ))}
      </nav>

      {boards.isError && !boards.data ? (
        <section aria-label={t`Dashboards`} className="mt-8">
          <h2 className={listHeading()}>{t`Dashboards`}</h2>
          <div className="py-3">
            <LoadFailed error={boards.error} part />
          </div>
        </section>
      ) : dashboards.length > 0 ? (
        <section aria-label={t`Dashboards`} className="mt-8">
          <h2 className={listHeading()}>{t`Dashboards`}</h2>
          <ul>
            {dashboards.map((dashboard) => (
              <li key={dashboard.id} className="border-b border-rule">
                <Link
                  to="/b/$baseId/dashboards/$dashboardId"
                  params={{ baseId, dashboardId: dashboard.id }}
                  className="flex min-h-12 items-center gap-4 text-sm hover:bg-muted"
                >
                  <LayoutDashboard
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {dashboard.name}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label={t`Tables`} className="mt-8">
        <h2 className={listHeading()}>{t`Tables`}</h2>
        {base.tables.length === 0 ? (
          <EmptyState
            title={t`This base is empty.`}
            description={
              mayImport
                ? t`Add a table to start keeping rows, or make one from a CSV, Excel, or JSON file.`
                : manage
                  ? t`Add a table to start keeping rows.`
                  : t`This base has no tables yet.`
            }
            action={
              manage ? (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => setCreating(true)}>
                    <Plus className="h-4 w-4" aria-hidden />
                    {t`Add a table`}
                  </Button>
                  {mayImport ? (
                    <Button variant="outline" onClick={importFile}>
                      <FileUp className="h-4 w-4" aria-hidden />
                      {t`Import a file`}
                    </Button>
                  ) : null}
                  {session.data?.isAdmin ||
                  session.data?.instanceRoles.includes("source_manager") ? (
                    <Button asChild variant="outline">
                      <Link to="/admin/sources">{t`Connect a database`}</Link>
                    </Button>
                  ) : null}
                </div>
              ) : undefined
            }
          />
        ) : (
          groups.map((group) => (
            <div key={group.folder?.id ?? "loose"} className="mt-4">
              {group.folder ? (
                <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
                  <Folder
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  {group.folder.name}
                </h3>
              ) : null}
              <ul className={group.folder ? "pl-5" : undefined}>
                {group.tables.map((table) => (
                  <li key={table.id} className="border-b border-rule">
                    <Link
                      to="/b/$baseId/t/$tableId/{-$viewId}"
                      params={tableAddress(baseId, table.id)}
                      className="flex min-h-12 items-center gap-4 text-sm hover:bg-muted"
                    >
                      <Table2
                        className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {table.name}
                      </span>
                      {table.external ? (
                        <span className="hidden shrink-0 font-mono text-xs text-muted-foreground sm:block">
                          {table.external.schema}.{table.external.name}
                        </span>
                      ) : null}
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {plural(table.columns.length, {
                          one: `# field`,
                          other: `# fields`,
                        })}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </section>

      <NewTableDialog
        open={creating}
        onOpenChange={setCreating}
        onImport={mayImport ? importFile : undefined}
        title={t`New table in ${{ name: base.name }}`}
        onCreate={async ({ name, columns }) => {
          const created = await trpc.catalog.createTable.mutate({
            baseId,
            name,
            columns,
          });
          await invalidate();
          void navigate({
            to: "/b/$baseId/t/$tableId/{-$viewId}",
            params: { baseId, tableId: created.id },
          });
        }}
      />
    </NotebookPage>
  );
}
