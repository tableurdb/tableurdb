/**
 * Client databases (ADR 0026, 0139). An administrator declares a source
 * with a dedicated account; it is saved only once a connection succeeds,
 * over verified TLS by default, or without TLS when that source opts in.
 * The password is written, never shown again.
 */
import { ownValue } from "@tableurdb/core";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDraft,
  DialogFooter,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Label,
  Loading,
  Select,
  SkeletonRows,
  Spinner,
  TableScroll,
} from "@tableurdb/ui";
import { ph, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { MoreHorizontal, Plus, ShieldAlert, Table2 } from "lucide-react";
import { sortRows } from "../../lib/sort-rows";
import { useColumnSort } from "../sort-header";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from "react";
import { toast } from "sonner";
import { sayAndReport, useAct } from "../../lib/act";
import { useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { raw } from "../../lib/known-text";
import { FIELD_LABELS } from "../fields/field-meta";
import { CodeSample } from "../shell/code-sample";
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
import { EngineMark } from "./engine-mark";
import { useKeyHeldText } from "../table/key-held-text";
import { RefreshFields } from "./refresh-fields";
import { intlLocale, formatInstant } from "../../lib/format";
import { useWhen } from "../../lib/i18n";
import { grants } from "../../lib/types";

type Source = RouterOutputs["admin"]["sources"]["list"][number];
type SourceTableItem =
  RouterOutputs["admin"]["sources"]["tableListing"]["tables"][number];
type Exposure = SourceTableItem["exposedIn"][number];
type Right = keyof Exposure["writes"];

/** A server's version without its build: "17.12", of "17.12 (Debian …)". */
function shortVersion(version: string | null): string {
  return version?.split(/[\s-]/)[0] ?? "—";
}

export function SourcesTab() {
  const { t } = useLingui();
  const when = useWhen();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const settings = useQuery(api.admin.sources.settings.queryOptions());
  const list = useQuery(api.admin.sources.list.queryOptions());
  const columns = useColumnSort<
    | "name"
    | "address"
    | "account"
    | "schema"
    | "version"
    | "replica"
    | "checked"
  >();
  const [pageSize, setPageSize] = useAdminPageSize();
  const { page, setPage, offset, limit } = useAdminPage(pageSize, columns.key);
  const [removing, setRemoving] = useState<Source | null>(null);
  const [browsing, setBrowsing] = useState<Source | null>(null);
  const allSources = list.data ?? [];
  const pageSources = sortRows(
    allSources,
    columns.sort,
    (source, key) => {
      if (key === "name") return source.name;
      if (key === "address") {
        return `${source.host}:${String(source.port)}/${source.database}`;
      }
      if (key === "account") return source.username;
      if (key === "schema") return source.sideSchema;
      if (key === "version") return source.serverVersion;
      if (key === "replica") return source.replicaHost;
      return source.checkedAt;
    },
    (source) => source.id,
  ).slice(offset, offset + limit);
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.admin.sources.list.queryKey(),
    });

  async function check(source: Source) {
    try {
      const result = await trpc.admin.sources.check.mutate({ id: source.id });
      toast.success(
        result.replicaServerVersion
          ? t`${{ name: source.name }} answers (primary ${{ version: result.serverVersion }}, replica ${{ replica: result.replicaServerVersion }})`
          : t`${{ name: source.name }} answers (version ${{ version: result.serverVersion }})`,
      );
      await refresh();
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }

  const allowed = settings.data?.allowedHosts ?? [];
  const impact = settings.data?.impact;
  const blockedListed = allSources.filter((source) => !source.hostAllowed);
  const plaintextSources = allSources.filter((source) => source.allowPlaintext);
  // A failed read is said; unread settings wait, rather than looking empty.
  const failed = [settings, list].find((read) => read.isError && !read.data);
  if (failed) return <LoadFailed error={failed.error} />;
  if (!settings.data) {
    return (
      <Loading>
        <SkeletonRows />
      </Loading>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {settings.data.allowPlaintext ? (
        <p
          role="alert"
          className="flex items-center gap-2 rounded-md border border-danger/40 bg-danger/10 p-2 text-sm"
        >
          <ShieldAlert className="h-4 w-4 text-danger" aria-hidden />
          {t`TABLEURDB_SOURCES_ALLOW_PLAINTEXT is on: sources connect without TLS. For development only.`}
        </p>
      ) : null}
      {!settings.data.allowPlaintext && plaintextSources.length > 0 ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-md border border-danger/40 bg-danger/10 p-2 text-sm"
        >
          <ShieldAlert
            className="mt-0.5 h-4 w-4 shrink-0 text-danger"
            aria-hidden
          />
          <span>
            {plural(plaintextSources.length, {
              one: `# source connects without encryption: the password and every row travel in clear on the network.`,
              other: `# sources connect without encryption: the password and every row travel in clear on the network.`,
            })}
          </span>
        </p>
      ) : null}
      {allowed.length === 0 ? (
        <p
          role="status"
          className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2 text-sm"
        >
          <ShieldAlert
            className="mt-0.5 h-4 w-4 shrink-0 text-warning"
            aria-hidden
          />
          <span>
            {t`No host is allowed: the operator sets TABLEURDB_SOURCES_ALLOWED_HOSTS. New sources cannot be added. Live tables and bases held in a source cannot reach the client; synced tables keep their last copy until the host is allowed again.`}
          </span>
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t`Allowed hosts, set by TABLEURDB_SOURCES_ALLOWED_HOSTS: ${{ hosts: allowed.join(", ") }}`}
        </p>
      )}
      {impact && impact.sources > 0 ? (
        <p className="text-sm text-muted-foreground">
          {plural(impact.sources, {
            one: `# source`,
            other: `# sources`,
          })}
          {" · "}
          {plural(impact.liveTables, {
            one: `# live table`,
            other: `# live tables`,
          })}
          {" · "}
          {plural(impact.syncedTables, {
            one: `# synced table`,
            other: `# synced tables`,
          })}
          {" · "}
          {plural(impact.hostedBases, {
            one: `# base held in a source`,
            other: `# bases held in a source`,
          })}
        </p>
      ) : null}
      {impact && impact.blockedSources > 0 ? (
        <p role="status" className="text-sm">
          {[
            plural(impact.blockedSources, {
              one: `# source refused by the allow list`,
              other: `# sources refused by the allow list`,
            }),
            impact.unreachableTables > 0
              ? plural(impact.unreachableTables, {
                  one: `# table cannot be read`,
                  other: `# tables cannot be read`,
                })
              : null,
            impact.frozenTables > 0
              ? plural(impact.frozenTables, {
                  one: `# synced table stays on its last copy`,
                  other: `# synced tables stay on their last copy`,
                })
              : null,
            impact.unreachableBases > 0
              ? plural(impact.unreachableBases, {
                  one: `# base held in a source cannot be read`,
                  other: `# bases held in a source cannot be read`,
                })
              : null,
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        </p>
      ) : null}
      {blockedListed.length > 0 && allowed.length > 0 ? (
        <p
          role="status"
          className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2 text-sm"
        >
          <ShieldAlert
            className="mt-0.5 h-4 w-4 shrink-0 text-warning"
            aria-hidden
          />
          <span>
            {plural(blockedListed.length, {
              one: `# declared source sits on a host outside the allow list: its connections are refused until the operator adds that host.`,
              other: `# declared sources sit on hosts outside the allow list: their connections are refused until the operator adds those hosts.`,
            })}
          </span>
        </p>
      ) : null}
      <div>
        {allowed.length === 0 ? (
          <Button size="sm" disabled>
            <Plus className="h-4 w-4" aria-hidden />
            {t`Add a source`}
          </Button>
        ) : (
          <Button size="sm" asChild>
            <Link to="/admin/sources/new">
              <Plus className="h-4 w-4" aria-hidden />
              {t`Add a source`}
            </Link>
          </Button>
        )}
      </div>
      {list.isLoading ? (
        <Loading>
          <SkeletonRows />
        </Loading>
      ) : null}
      {list.data?.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t`No source yet. Add one to show its tables in a base, read and written where they live.`}
        </p>
      ) : null}
      {allSources.length > 0 ? (
        <>
          <AdminTable label={t`Sources`}>
            <AdminTableHead className="text-muted-foreground">
              <tr>
                {columns.header("name", t`Name`, adminCell())}
                {columns.header("address", t`Address`, adminCell())}
                {columns.header("account", t`Account`, adminCell())}
                {columns.header("schema", t`Side schema`, adminCell())}
                {columns.header("version", t`Version`, adminCell())}
                {columns.header("replica", t`Replica`, adminCell())}
                {columns.header("checked", t`Checked`, adminCell())}
                <ActionsHead />
              </tr>
            </AdminTableHead>
            <tbody>
              {pageSources.map((source) => (
                <tr key={source.id} className="border-t border-border">
                  <td className={adminCell("font-medium")}>
                    <span className="flex items-center gap-1.5">
                      <EngineMark engine={source.engine} className="h-4 w-4" />
                      {source.name}
                      {source.allowPlaintext ? (
                        <span className="rounded border border-danger/40 bg-danger/10 px-1.5 py-0.5 text-micro font-normal text-foreground">
                          {t`Not encrypted`}
                        </span>
                      ) : null}
                      {!source.hostAllowed ? (
                        <span className="rounded border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-micro font-normal text-foreground">
                          {source.replicaBlocked
                            ? t`Replica host not allowed`
                            : t`Host not allowed`}
                        </span>
                      ) : null}
                    </span>
                  </td>
                  <td className={adminCell("font-mono text-xs")}>
                    {source.host}:{source.port}/{source.database}
                  </td>
                  <td className={adminCell()}>{source.username}</td>
                  <td className={adminCell("font-mono text-xs")}>
                    {source.sideSchema ? (
                      source.sideSchema
                    ) : (
                      <span className="text-muted-foreground">{t`Not set`}</span>
                    )}
                  </td>
                  <td className={adminCell()}>
                    {shortVersion(source.serverVersion)}
                  </td>
                  <td className={adminCell("text-xs")}>
                    {source.replicaHost ? (
                      <span className="font-mono">
                        {source.replicaHost}:{source.replicaPort}/
                        {source.replicaDatabase ?? source.database}
                        {source.replicaServerVersion
                          ? ` · ${shortVersion(source.replicaServerVersion)}`
                          : ""}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">
                        {t({ message: "None", context: "replica" })}
                      </span>
                    )}
                  </td>
                  <td className={adminCell()}>
                    {source.checkedAt ? when.instant(source.checkedAt) : "—"}
                  </td>
                  <ActionsCell>
                    <div className="flex items-center justify-end gap-1">
                      {/* On a phone the menu, which holds them too, is alone. */}
                      <span className="flex items-center gap-1 max-md:hidden">
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => setBrowsing(source)}
                        >
                          {t`Tables`}
                        </Button>
                        <Button size="xs" variant="ghost" asChild>
                          <Link
                            to="/admin/sources/$sourceId"
                            params={{ sourceId: source.id }}
                          >
                            {t`Edit`}
                          </Link>
                        </Button>
                      </span>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          aria-label={t`Actions for ${{ name: source.name }}`}
                          className="rounded p-1 hover:bg-muted"
                        >
                          <MoreHorizontal className="h-4 w-4" aria-hidden />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem
                            onSelect={() => setBrowsing(source)}
                          >
                            {t`Tables`}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() =>
                              void navigate({
                                to: "/admin/sources/$sourceId",
                                params: { sourceId: source.id },
                              })
                            }
                          >
                            {t`Edit`}
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => void check(source)}>
                            {t`Verify`}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="text-danger"
                            onSelect={() => setRemoving(source)}
                          >
                            {t`Delete`}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </ActionsCell>
                </tr>
              ))}
            </tbody>
          </AdminTable>
          <AdminPager
            total={allSources.length}
            offset={offset}
            pageSize={pageSize}
            onPageSize={setPageSize}
            onPrev={() => setPage(page - 1)}
            onNext={() => setPage(page + 1)}
          />
        </>
      ) : null}
      <Dialog
        open={browsing !== null}
        onOpenChange={(open) => !open && setBrowsing(null)}
      >
        <DialogContent
          savedAsLeft
          title={t`Tables of ${{ name: browsing?.name ?? "" }}`}
          description={t`What the source's account may read, and how each column will show. Tick the tables to show in a base: their rows stay with the client.`}
          wide
        >
          {browsing ? <SourceTables source={browsing} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        danger
        title={t`Delete the source ${{ name: removing?.name ?? "" }}?`}
        description={t`TableurDB forgets this source and its password. The client's database is not touched.`}
        confirmLabel={t`Delete`}
        onConfirm={async () => {
          if (!removing) return;
          await trpc.admin.sources.delete.mutate({ id: removing.id });
          await refresh();
        }}
      />
    </div>
  );
}

/**
 * Reads again where a source's tables stand once one changed, and the bases
 * they show in: from TableurDB's own database, so that a box ticked here
 * asks nothing more of the client's.
 */
function useSourceReread(sourceId: string): () => Promise<unknown> {
  const api = useTRPC();
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      [
        api.admin.sources.exposures.queryKey({ id: sourceId }),
        api.catalog.list.queryKey(),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
}

/** A list this short is read whole: it has no search. */
const SHORT_LIST = 10;

/** A table ticked to be exposed, whether or not the list still shows it. */
type ChosenTable = Pick<SourceTableItem, "schema" | "name" | "exposedIn">;

/** What the source's account may read, as introspection found it. */
function SourceTables(props: { source: Source }) {
  const { t, i18n } = useLingui();
  const api = useTRPC();
  const reread = useSourceReread(props.source.id);
  // A search reaches the tables a list of this source stops before.
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const tables = useQuery({
    ...api.admin.sources.tableListing.queryOptions({
      id: props.source.id,
      ...(search ? { search } : {}),
    }),
    placeholderData: keepPreviousData,
    retry: false,
  });
  // Where each exposed table stands, read again while a copy or a first
  // check is under way: the source itself is not asked again.
  const exposures = useQuery({
    ...api.admin.sources.exposures.queryOptions({ id: props.source.id }),
    refetchInterval: (query) =>
      Object.values(query.state.data ?? {}).some((items) =>
        items.some(
          (item) =>
            (item.sync !== null &&
              item.sync.syncedAt === null &&
              item.sync.errorCode === null) ||
            (item.watch !== null && item.watch.checkedAt === null),
        ),
      )
        ? 2_000
        : 15_000,
  });
  // The bases the administrator works in: exposed tables show there.
  const bases = useQuery(api.catalog.list.queryOptions());
  const [baseId, setBaseId] = useState("");
  // Ticked tables by name, kept through a search: the others of a long list
  // are looked for one after another.
  const [chosen, setChosen] = useState<ReadonlyMap<string, ChosenTable>>(
    new Map(),
  );
  const { busy, run } = useAct(reread);
  if (tables.isLoading)
    return (
      <Loading>
        <SkeletonRows />
      </Loading>
    );
  if (unreadable(tables)) return <LoadFailed error={tables.error} part />;
  const list = tables.data?.tables ?? [];
  const truncated = tables.data?.truncated ?? false;
  if (list.length === 0 && !search) {
    return (
      <p className="text-sm text-muted-foreground">
        {t`The account may read no table: grant it SELECT on the tables to expose.`}
      </p>
    );
  }
  const owned = (bases.data ?? []).filter((base) =>
    grants(base.role, "schema.manage"),
  );
  const keyOf = (table: { schema: string; name: string }) =>
    `${table.schema}.${table.name}`;
  // The list says it too, as of when the client's database was asked.
  const exposedIn = (table: ChosenTable) =>
    exposures.data
      ? (ownValue(exposures.data, keyOf(table)) ?? [])
      : table.exposedIn;
  // Until one is picked: the base this source's tables already show in.
  const exposedBase = list
    .flatMap(exposedIn)
    .find((item) => owned.some((base) => base.id === item.baseId))?.baseId;
  const target =
    owned.find((base) => base.id === (baseId || exposedBase)) ?? owned[0];
  const exposureIn = (table: ChosenTable) =>
    target === undefined
      ? undefined
      : exposedIn(table).find((item) => item.baseId === target.id);
  const picked = [...chosen.values()].filter(
    (table) => target !== undefined && !exposureIn(table),
  );
  const number = new Intl.NumberFormat(intlLocale(i18n.locale));

  async function expose() {
    if (!target || picked.length === 0) return;
    await run(async () => {
      const result = await trpc.admin.sources.expose.mutate({
        sourceId: props.source.id,
        baseId: target.id,
        tables: picked.map((table) => ({
          schema: table.schema,
          name: table.name,
        })),
      });
      toast.success(
        plural(
          { count: result.tableIds.length },
          {
            one: `# table added to ${ph({ base: target.name })}`,
            other: `# tables added to ${ph({ base: target.name })}`,
          },
        ),
      );
      setChosen(new Map());
    });
  }

  function find(next: string) {
    setTyped(next);
    setSearch(next.trim());
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Tables ticked one search after another, and not exposed yet. */}
      <DialogDraft changed={picked.length > 0} />
      {owned.length === 0 && bases.data ? (
        <p role="status" className="text-sm text-warning">
          {t`Create a base first: exposed tables show there.`}
        </p>
      ) : null}
      {truncated || search || list.length > SHORT_LIST ? (
        <form
          role="search"
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
            event.preventDefault();
            find(typed);
          }}
        >
          <Label htmlFor="source-table-search" className="sr-only">
            {t`Find a table by its schema or name`}
          </Label>
          <Input
            id="source-table-search"
            type="search"
            className="max-w-xs"
            maxLength={128}
            placeholder={t`Schema or table name`}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={tables.isFetching}>
            {t`Search`}
          </Button>
          {search ? (
            <Button type="button" variant="ghost" onClick={() => find("")}>
              {t`Show the list`}
            </Button>
          ) : null}
        </form>
      ) : null}
      {truncated ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t`Only the first ${{ count: number.format(list.length) }} tables are listed: search by schema or name to reach the others.`}
        </p>
      ) : null}
      {search && list.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t`No table matches this search.`}
        </p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {list.map((table) => {
          const rights = [
            t`read`,
            ...(table.privileges.insert ? [t`insert`] : []),
            ...(table.privileges.update ? [t`update`] : []),
            ...(table.privileges.delete ? [t`delete`] : []),
          ];
          const name = keyOf(table);
          const exposure = exposureIn(table);
          const already = exposure !== undefined;
          return (
            <li
              key={name}
              className="flex flex-wrap items-start gap-x-2 rounded-md border border-border pl-3"
            >
              <Checkbox
                className="mt-2.5 shrink-0"
                aria-label={t`Expose ${{ table: name }}`}
                disabled={already || target === undefined}
                checked={already || chosen.has(name)}
                onChange={(event) => {
                  const next = new Map(chosen);
                  if (event.target.checked) next.set(name, table);
                  else next.delete(name);
                  setChosen(next);
                }}
              />
              <details className="min-w-0 flex-1">
                <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 py-2 pr-3 text-sm">
                  <span className="font-mono font-medium">{name}</span>
                  <span className="text-xs text-muted-foreground">
                    {table.kind === "view" ? t`view` : t`table`}
                    {table.estimatedRows !== null
                      ? ` · ${t`~${{ rows: number.format(table.estimatedRows) }} rows`}`
                      : ""}
                    {" · "}
                    {table.primaryKey.length > 0
                      ? t`key ${{ key: table.primaryKey.join(", ") }}`
                      : t`no primary key: read-only`}
                    {" · "}
                    {rights.join(", ")}
                    {already ? ` · ${t`already in this base`}` : ""}
                  </span>
                </summary>
                <SourceColumns columns={table.columns} />
              </details>
              {exposure ? (
                <TableWrites
                  table={table}
                  exposure={exposure}
                  sourceId={props.source.id}
                />
              ) : null}
              {exposure ? (
                <div className="basis-full pr-3 pb-2">
                  <RefreshFields tableId={exposure.tableId} />
                </div>
              ) : null}
              <WithoutIndex advice={table.indexAdvice} />
              {exposure ? (
                <TableSync
                  exposure={exposure}
                  sourceId={props.source.id}
                  changeColumns={table.watchColumns}
                />
              ) : null}
              {exposure && !exposure.sync && table.primaryKey.length > 0 ? (
                <TableWatch
                  table={table}
                  exposure={exposure}
                  sourceId={props.source.id}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
      {exposures.isError && !exposures.data ? (
        <LoadFailed error={exposures.error} part />
      ) : null}
      {bases.isError && !bases.data ? (
        <LoadFailed error={bases.error} part />
      ) : bases.isLoading ? (
        <Loading>
          <SkeletonRows rows={1} />
        </Loading>
      ) : owned.length === 0 ? null : (
        // In view whatever the list's length: the button was under the last
        // table of some hundreds.
        <DialogFooter className="sticky -bottom-4 -mx-1 mt-0 border-t border-border bg-card px-1 py-3">
          <div className="flex flex-1 items-center gap-2">
            <Label htmlFor="expose-base">{t`Base`}</Label>
            <Select
              id="expose-base"
              value={target?.id ?? ""}
              onChange={(event) => setBaseId(event.target.value)}
            >
              {owned.map((base) => (
                <option key={base.id} value={base.id}>
                  {base.name}
                </option>
              ))}
            </Select>
          </div>
          <Button
            disabled={busy || picked.length === 0}
            onClick={() => void expose()}
          >
            {busy ? <Spinner /> : <Table2 className="h-4 w-4" aria-hidden />}
            {plural(
              { count: picked.length },
              { one: `Expose # table`, other: `Expose # tables` },
            )}
          </Button>
        </DialogFooter>
      )}
    </div>
  );
}

/**
 * The writes an administrator enables on an exposed table (ADR 0006):
 * editing, adding, and deleting rows apart, within the account's rights.
 */
function TableWrites(props: {
  table: SourceTableItem;
  exposure: Exposure;
  sourceId: string;
}) {
  const { t } = useLingui();
  const reread = useSourceReread(props.sourceId);
  const { busy, run } = useAct(reread);
  // The switch moves at once; it goes back if the server refuses.
  const [pending, setPending] = useState<Partial<Exposure["writes"]>>({});
  // A box is disabled while its change saves, which drops the focus: it
  // goes back to the box once saved, for people on the keyboard.
  const boxes = useRef(new Map<Right, HTMLInputElement>());
  const [last, setLast] = useState<Right | null>(null);
  useEffect(() => {
    if (busy || !last) return;
    const box = boxes.current.get(last);
    const active = document.activeElement;
    const lost =
      !active ||
      active === document.body ||
      active.getAttribute("role") === "dialog";
    if (box && !box.disabled && lost) box.focus();
  }, [busy, last]);
  const { table, exposure } = props;
  const writes = { ...exposure.writes, ...pending };
  const keyHeld = useKeyHeldText();
  if (exposure.keyHeld) {
    return (
      <p className="basis-full pb-2 text-xs text-warning">
        {keyHeld(exposure.keyHeld)}
      </p>
    );
  }
  if (table.primaryKey.length === 0) {
    return (
      <p className="basis-full pb-2 text-xs text-muted-foreground">
        {t`Without a primary key, this table stays read-only.`}
      </p>
    );
  }
  const rights: Array<{ key: Right; label: string; grant: string }> = [
    { key: "update", label: t`Edit rows`, grant: "UPDATE" },
    { key: "insert", label: t`Add rows`, grant: "INSERT" },
    { key: "delete", label: t`Delete rows`, grant: "DELETE" },
  ];
  const missing = rights
    .filter((right) => !table.privileges[right.key])
    .map((right) => right.grant);

  async function toggle(key: Right, value: boolean) {
    setPending({ ...pending, [key]: value });
    await run(() =>
      trpc.admin.sources.setWrites.mutate({
        tableId: exposure.tableId,
        [key]: value,
      }),
    );
    setPending({});
  }

  return (
    <div
      role="group"
      aria-label={t`Writes allowed in this base`}
      className="flex basis-full flex-wrap items-center gap-x-4 gap-y-1 pt-1 pr-3 pb-2 text-sm"
    >
      {rights.map((right) => (
        <label key={right.key} className="flex items-center gap-1.5">
          <Checkbox
            ref={(box) => {
              if (box) boxes.current.set(right.key, box);
              else boxes.current.delete(right.key);
            }}
            checked={writes[right.key]}
            disabled={busy || !table.privileges[right.key]}
            onChange={(event) => {
              setLast(right.key);
              void toggle(right.key, event.target.checked);
            }}
          />
          {right.label}
        </label>
      ))}
      {missing.length > 0 ? (
        <span className="text-xs text-muted-foreground">
          {t`The account lacks ${{ rights: missing.join(", ") }} on this table.`}
        </span>
      ) : null}
    </div>
  );
}

/** A column name that usually holds a row's last change. */
const CHANGED = /(updated|modified|changed|modif|last_update|maj|edited)/i;

/** The whole number typed, brought within its bounds; null where none is. */
function wholeWithin(
  typed: string | null,
  least: number,
  most: number,
): number | null {
  const number = Math.round(Number(typed));
  return typed?.trim() && Number.isFinite(number)
    ? Math.min(most, Math.max(least, number))
    : null;
}

/**
 * Where the table is read (ADR 0034): live in the client's database, or
 * from a copy in TableurDB refreshed every few minutes, for a DBA who
 * refuses live queries. What the last refresh did shows.
 */
function TableSync(props: {
  exposure: Exposure;
  sourceId: string;
  /** Client columns that tell changes: the incremental mode reads them. */
  changeColumns: ReadonlyArray<{ name: string }>;
}) {
  const { t, i18n } = useLingui();
  const errorText = useErrorText();
  const reread = useSourceReread(props.sourceId);
  const { exposure } = props;
  const sync = exposure.sync;
  // What is set and not saved yet, null while it is left alone: what shows
  // is then what is saved, whoever saved it.
  const [minutes, setMinutes] = useState<string | null>(null);
  const [mode, setMode] = useState<"full" | "incremental" | null>(null);
  const [changeColumn, setChangeColumn] = useState<string | null>(null);
  const [fullEvery, setFullEvery] = useState<string | null>(null);
  const { busy, run } = useAct(reread);
  /** Saves what changes and nothing else: the rest may be someone else's. */
  const save = (part: {
    intervalMinutes?: number | null;
    syncMode?: "full" | "incremental";
    changeColumn?: string;
    fullEvery?: number;
  }) =>
    run(() =>
      trpc.admin.sources.setSync.mutate({
        tableId: exposure.tableId,
        opened: sync ? "copy" : "live",
        ...part,
      }),
    );
  const shownMode = mode ?? sync?.syncMode ?? "full";
  const id = `sync-${exposure.tableId}`;
  return (
    <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 pr-3 pb-2 text-sm">
      <Label htmlFor={id} className="text-sm">
        {t`Reading`}
      </Label>
      <Select
        id={id}
        value={sync ? "copy" : "live"}
        disabled={busy}
        onChange={(event) =>
          void save(
            event.target.value === "live" ? { intervalMinutes: null } : {},
          )
        }
      >
        <option value="live">{t`Live in the client's database`}</option>
        <option value="copy">{t`Copy in TableurDB`}</option>
      </Select>
      {sync ? (
        <>
          <label className="flex items-center gap-1.5">
            {t`refreshed every`}
            <Input
              aria-label={t`Interval in minutes`}
              className="h-8 w-20"
              inputMode="numeric"
              value={minutes ?? String(sync.intervalMinutes)}
              disabled={busy}
              onChange={(event) => setMinutes(event.target.value)}
              onBlur={async () => {
                const intervalMinutes = wholeWithin(minutes, 1, 10_080);
                if (
                  intervalMinutes !== null &&
                  intervalMinutes !== sync.intervalMinutes
                )
                  await save({ intervalMinutes });
                setMinutes(null);
              }}
            />
            {t`min`}
          </label>
          <label className="flex items-center gap-1.5">
            {t`mode`}
            <Select
              aria-label={t`Refresh mode`}
              className="h-8"
              value={shownMode}
              disabled={busy}
              onChange={async (event) => {
                const next = event.target.value as "full" | "incremental";
                setMode(next);
                // Incremental waits for its column: saved once it is chosen.
                if (next === "incremental" && !sync.changeColumn) return;
                if (next !== sync.syncMode) await save({ syncMode: next });
                setMode(null);
              }}
            >
              <option value="full">{t`Full copy`}</option>
              <option value="incremental">{t`Incremental`}</option>
            </Select>
          </label>
          {shownMode === "incremental" ? (
            <>
              <label className="flex items-center gap-1.5">
                {t`change column`}
                <Select
                  aria-label={t`Change column`}
                  className="h-8 w-44 font-mono text-xs"
                  value={changeColumn ?? sync.changeColumn ?? ""}
                  disabled={busy || props.changeColumns.length === 0}
                  onChange={async (event) => {
                    const next = event.target.value;
                    if (!next) return;
                    setChangeColumn(next);
                    // The two are one choice: a full copy reads no column.
                    await save({ syncMode: "incremental", changeColumn: next });
                    setChangeColumn(null);
                    setMode(null);
                  }}
                >
                  <option value="">{t`Choose a column`}</option>
                  {props.changeColumns.map((column) => (
                    <option key={column.name} value={column.name}>
                      {column.name}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex items-center gap-1.5">
                {t`full reconcile every`}
                <Input
                  aria-label={t`Full reconcile every N refreshes`}
                  className="h-8 w-20"
                  inputMode="numeric"
                  value={fullEvery ?? String(sync.fullEvery)}
                  disabled={busy}
                  onChange={(event) => setFullEvery(event.target.value)}
                  onBlur={async () => {
                    const wanted = wholeWithin(fullEvery, 1, 10_080);
                    if (wanted !== null && wanted !== sync.fullEvery)
                      await save({ fullEvery: wanted });
                    setFullEvery(null);
                  }}
                />
                {t`refreshes`}
              </label>
            </>
          ) : null}
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(() =>
                trpc.admin.sources.syncNow.mutate({
                  tableId: exposure.tableId,
                }),
              )
            }
          >
            {t`Refresh now`}
          </Button>
          <span role="status" className="text-xs text-muted-foreground">
            {sync.errorCode
              ? errorText({ data: { reason: { code: sync.errorCode } } })
              : sync.syncedAt
                ? `${t`Copied on ${{ date: formatInstant(sync.syncedAt, i18n.locale) }}`} · ${plural(sync.rows ?? 0, { one: `# row`, other: `# rows` })} · ${plural(sync.changes, { 0: "no change", one: `# row changed`, other: `# rows changed` })}`
                : t`First copy in progress: the table is read live until then`}
          </span>
          <p className="basis-full text-xs text-muted-foreground">
            {shownMode === "incremental" && props.changeColumns.length === 0
              ? t`No column of this table tells when a row changes (a date and time set on every change, or a rowversion): keep the full copy.`
              : shownMode === "incremental"
                ? t`Incremental upserts rows that moved since the last pass; a full reconcile (deletes included) runs every ${{ count: sync.fullEvery }} refreshes.`
                : t`The table is read from its copy: it can no longer be changed in TableurDB, and its changes arrive with each refresh, deletes included.`}
          </p>
        </>
      ) : null}
    </div>
  );
}

/**
 * How changes other applications make in the table are told (ADR 0031):
 * a column the database sets on every change, or SQL Server's Change
 * Tracking, checked on an interval. What the last check found shows.
 */
function TableWatch(props: {
  table: SourceTableItem;
  exposure: Exposure;
  sourceId: string;
}) {
  const { t, i18n } = useLingui();
  const errorText = useErrorText();
  const reread = useSourceReread(props.sourceId);
  const { table, exposure } = props;
  const watch = exposure.watch;
  const current =
    watch === null
      ? ""
      : watch.method === "change_tracking"
        ? "change_tracking"
        : `column:${watch.column ?? ""}`;
  // As typed and not saved yet; null while it is left alone.
  const [interval, setIntervalText] = useState<string | null>(null);
  const { busy, run } = useAct(reread);
  const suggested = table.watchColumns.find((column) =>
    CHANGED.test(column.name),
  );

  /** Saves what changes and nothing else: the rest may be someone else's. */
  const save = (part: {
    method?: "column" | "change_tracking" | null;
    column?: string;
    intervalSeconds?: number;
  }) =>
    run(() =>
      trpc.admin.sources.setWatch.mutate({
        tableId: exposure.tableId,
        ...part,
      }),
    );

  const time = (value: Date | string | null) =>
    value === null
      ? ""
      : new Date(value).toLocaleTimeString(intlLocale(i18n.locale), {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
  const id = `watch-${exposure.tableId}`;
  return (
    <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 pr-3 pb-2 text-sm">
      <Label htmlFor={id} className="text-sm">
        {t`Changes made elsewhere`}
      </Label>
      <Select
        id={id}
        value={current}
        disabled={busy}
        onChange={(event) => {
          const choice = event.target.value;
          void save(
            choice.startsWith("column:")
              ? { method: "column", column: choice.slice("column:".length) }
              : { method: choice === "change_tracking" ? choice : null },
          );
        }}
      >
        <option value="">{t`Not watched`}</option>
        {table.changeTracking ? (
          <option value="change_tracking">{t`SQL Server Change Tracking`}</option>
        ) : null}
        {table.watchColumns.map((column) => (
          <option key={column.name} value={`column:${column.name}`}>
            {column === suggested
              ? t`Column ${{ column: column.name }} (suggested)`
              : t`Column ${{ column: column.name }}`}
          </option>
        ))}
      </Select>
      {watch ? (
        <>
          <label className="flex items-center gap-1.5">
            {t`every`}
            <Input
              aria-label={t`Interval in seconds`}
              className="h-8 w-20"
              inputMode="numeric"
              value={interval ?? String(watch.intervalSeconds)}
              disabled={busy}
              onChange={(event) => setIntervalText(event.target.value)}
              onBlur={async () => {
                const intervalSeconds = wholeWithin(interval, 5, 86_400);
                if (
                  intervalSeconds !== null &&
                  intervalSeconds !== watch.intervalSeconds
                )
                  await save({ intervalSeconds });
                setIntervalText(null);
              }}
            />
            {t`s`}
          </label>
          <span role="status" className="text-xs text-muted-foreground">
            {watch.errorCode
              ? errorText({ data: { reason: { code: watch.errorCode } } })
              : watch.checkedAt
                ? `${t`Checked at ${{ time: time(watch.checkedAt) }}`} · ${plural(watch.changes, { 0: "no change", one: `# row changed`, other: `# rows changed` })}`
                : t`First check under way`}
          </span>
        </>
      ) : table.watchColumns.length === 0 && !table.changeTracking ? (
        <span className="text-xs text-muted-foreground">
          {t`No date and time column of the last change: changes other applications make show at the next read.`}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The links and the views' sorts no index serves, and what the client's own
 * administrator would run: TableurDB changes nothing in a database it reads.
 */
function WithoutIndex(props: { advice: SourceTableItem["indexAdvice"] }) {
  const { t } = useLingui();
  const lacking = (serves: "link" | "sort") => {
    const advice = props.advice.filter((one) => one.serves === serves);
    return {
      columns: advice.map((one) => one.columns.join(" + ")).join(", "),
      statements: advice.map((one) => one.statement).join("\n"),
    };
  };
  const [links, sorts] = [lacking("link"), lacking("sort")];
  return (
    <>
      {links.columns ? (
        <IndexesToMake statements={links.statements}>
          {t`No index on ${{ columns: links.columns }}: finding the rows of a link reads this whole table. The database's administrator can run:`}
        </IndexesToMake>
      ) : null}
      {sorts.columns ? (
        <IndexesToMake statements={sorts.statements}>
          {t`No index on ${{ columns: sorts.columns }}: each page of a view sorted this way sorts this whole table. The database's administrator can run:`}
        </IndexesToMake>
      ) : null}
    </>
  );
}

function IndexesToMake(props: { statements: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 basis-full flex-col gap-1 pr-3 pb-2">
      <p className="text-xs text-muted-foreground">{props.children}</p>
      <CodeSample text={props.statements} />
    </div>
  );
}

/** The columns of one table a source can read, sorted while the page is open. */
function SourceColumns({ columns }: { columns: SourceTableItem["columns"] }) {
  const { t } = useLingui();
  const sorting = useColumnSort<"name" | "type" | "field">();
  const rows = sortRows(
    columns,
    sorting.sort,
    (column, key) => {
      if (key === "name") return column.name;
      if (key === "type") return column.type;
      return column.field.fieldType;
    },
    (column) => column.name,
  );
  return (
    <TableScroll label={t`Columns`}>
      <table className="w-full border-t border-border text-xs">
        <AdminTableHead>
          <tr>
            {sorting.header("name", t`Column`, adminCell())}
            {sorting.header("type", t`Source type`, adminCell())}
            {sorting.header("field", t`Field`, adminCell())}
          </tr>
        </AdminTableHead>
        <tbody>
          {rows.map((column) => (
            <tr key={column.name} className="border-t border-border">
              <td className={adminCell("font-mono")}>{column.name}</td>
              <td className={adminCell("font-mono text-muted-foreground")}>
                {column.type}
              </td>
              <td className={adminCell()}>
                {t(
                  FIELD_LABELS[column.field.fieldType] ??
                    raw(column.field.fieldType),
                )}
                {column.field.readOnly ? ` · ${t`read-only`}` : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}
