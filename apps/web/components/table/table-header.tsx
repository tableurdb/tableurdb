import { Avatar, Tooltip } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { ENGINE_NAMES } from "../../lib/limits";
import { peopleOf, type Presence } from "../../lib/presence";
import { useCatalog } from "../../lib/session";
import { useTRPC } from "../../lib/trpc";
import type { CatalogTable, Grant, ViewItem } from "../../lib/types";
import { ENGINE_MARKS, EngineMark } from "../admin/engine-mark";
import type { LinkedAddress } from "./linked-scope";
import { canEditView } from "./table-rights";
import { ViewTabs } from "./view-tabs";

export { CopyNote } from "./source-reach";

/** One line: the table, where it lives, its views, who is here. */
export function TableHeader({
  baseId,
  table,
  views,
  seesEveryField,
  bound,
  activeId,
  rowId,
  linked,
  role,
  presence,
  onDuplicateView,
  onTakeSettings,
}: {
  baseId: string;
  table: CatalogTable;
  views: ViewItem[];
  seesEveryField: boolean;
  /** They are kept to some of the table's views. */
  bound: boolean;
  activeId: string | undefined;
  /** The row open beside the view. */
  rowId: string | undefined;
  /** The linked rows the page is kept to (`LinkedAddress`). */
  linked: LinkedAddress;
  role: Grant | null;
  presence: readonly Presence[];
  onDuplicateView: (viewId: string) => void;
  /** Set where the open view may take another's settings. */
  onTakeSettings: (() => void) | undefined;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const baseName = catalog.data?.find((item) => item.id === baseId)?.name;
  const api = useTRPC();
  const queryClient = useQueryClient();
  const tableId = table.id;
  const writes = table.external?.writes;
  const readOnly =
    writes !== undefined && !writes.insert && !writes.update && !writes.delete;
  const here = peopleOf(presence);
  const more = `+${here.others.length}`;
  const others = new Intl.ListFormat(intlLocale(locale)).format(
    here.others.map((peer) => peer.name),
  );
  return (
    // On a phone the views have a line of their own, under the table's name:
    // beside it they were left the width of one icon, and none on a page
    // read at 400 %. A window too low for two lines keeps one, shared.
    <header className="flex shrink-0 items-center gap-x-3 border-b border-border bg-card pr-2 pl-4 max-md:tall:flex-wrap md:h-11">
      <div className="flex min-w-0 items-center gap-2 max-md:h-11 max-md:low:max-w-1/2 md:shrink-0">
        <div className="flex min-w-0 items-center gap-1 text-base md:max-w-80">
          {baseName ? (
            // The way back to the table's base; the table's name is the
            // page's heading, not a step of the way.
            <nav
              aria-label={t`Breadcrumb`}
              className="flex min-w-0 items-center gap-1 max-md:low:hidden"
            >
              <Link
                to="/b/$baseId"
                params={{ baseId }}
                className="max-w-36 truncate text-muted-foreground hover:text-foreground hover:underline"
              >
                {baseName}
              </Link>
              <ChevronRight
                className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
            </nav>
          ) : null}
          <h1 className="max-w-48 truncate font-semibold">{table.name}</h1>
        </div>
        {table.external ? (
          // A client's table (ADR 0006): its name in the database, always in view.
          <Tooltip
            content={
              readOnly
                ? `${ENGINE_NAMES[table.external.engine]} · ${t`Changes are not allowed on this table: an administrator can enable them in its source`}`
                : ENGINE_NAMES[table.external.engine]
            }
          >
            <button
              type="button"
              className="inline-flex h-[22px] max-w-56 items-center gap-1.5 rounded-md border border-border bg-background px-2 font-mono text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <EngineMark
                engine={table.external.engine}
                className="h-3.5 w-3.5"
                title={ENGINE_MARKS[table.external.engine].label}
              />
              <span className="truncate">
                {table.external.schema}.{table.external.name}
              </span>
              {/* Said where it is read: typing in a cell did nothing. */}
              {readOnly ? (
                <span className="shrink-0 font-sans font-medium">
                  {t`Read only`}
                </span>
              ) : null}
            </button>
          </Tooltip>
        ) : null}
      </div>
      <ViewTabs
        baseId={baseId}
        tableId={tableId}
        views={views}
        seesEveryField={seesEveryField}
        bound={bound}
        activeId={activeId}
        rowId={rowId}
        linked={linked}
        role={role}
        userCanEditView={(view) => canEditView(view, role, bound)}
        onChanged={() =>
          queryClient.invalidateQueries({
            queryKey: api.catalog.views.queryKey({ tableId }),
          })
        }
        onDuplicate={onDuplicateView}
        onTakeSettings={onTakeSettings}
        onCreated={(view) =>
          void navigate({
            to: "/b/$baseId/t/$tableId/{-$viewId}",
            params: { baseId: baseId, tableId: tableId, viewId: view.id },
            search: linked,
          })
        }
        className="flex-1 self-stretch max-md:tall:order-last max-md:tall:h-9 max-md:tall:basis-full"
      />
      <div
        role="group"
        className="flex shrink-0 items-center gap-1"
        aria-label={t`People here`}
      >
        {here.named.map((peer) => (
          <Tooltip key={peer.userId} content={peer.name}>
            <button
              type="button"
              aria-label={peer.name}
              className="rounded-full focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Avatar name={peer.name} />
            </button>
          </Tooltip>
        ))}
        {here.others.length > 0 ? (
          <Tooltip content={others}>
            <button
              type="button"
              aria-label={`${more} ${others}`}
              className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-muted px-1 text-micro font-medium text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {more}
            </button>
          </Tooltip>
        ) : null}
      </div>
    </header>
  );
}
