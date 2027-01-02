import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { CHANGE_ACTIONS, CHANGE_SOURCES } from "@tableurdb/core";
import { Button, Label, Loading, Select, SkeletonRows } from "@tableurdb/ui";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState } from "react";
import { trpc, useTRPC } from "../../lib/trpc";
import { datedName, downloadCsv } from "../../lib/download";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../../lib/errors";
import { capitalised } from "../../lib/format";
import { useLocale, useWhen } from "../../lib/i18n";
import { SortHeader } from "../sort-header";
import {
  adminCell,
  AdminPageSizeSelect,
  AdminTable,
  AdminTableHead,
} from "./admin-list";
import { useAdminPageSize } from "./admin-page-size";
import { useReadsAll } from "./admin-access";
import { useChangeActionLabel } from "./change-labels";
import { InstantRange } from "./instant-range";
import {
  nextChanges,
  toggleChangesDir,
  trailRangeInvalid,
  type ChangesSearch,
} from "./trail-search";
import { changeSourceWord } from "../history/change-source";
import { LoadFailed } from "../shell/load-failed";
import { sayAndReport } from "../../lib/act";

/** A retention purge, as the trail tells it. */
function purgedText(events: number, before: string): string {
  return plural(events, {
    one: `# event from before ${before} deleted: the trail is kept for a time`,
    other: `# events from before ${before} deleted: the trail is kept for a time`,
  });
}

type ExportedItem = {
  kind: string;
  format: string;
  rows: number | null;
  into: string | null;
};

/** What an export took out: never a value, its kind and its format. */
function exportedWord({
  kind,
  format: written,
  into,
}: ExportedItem): MessageDescriptor | undefined {
  const format = written.toUpperCase();
  const copied = written === "copy";
  return {
    view: msg`A view's rows, as ${{ format }}`,
    print: msg`A view's rows, printed`,
    files: msg`A view's files, as ${{ format }}`,
    table: into
      ? msg`The table's rows, copied into ${{ base: into }}`
      : msg`The table's rows, copied into another base`,
    base: copied
      ? msg`The base's rows, copied into a new base`
      : msg`The base's file, as ${{ format }}`,
    access_report: msg`Who has access, as ${{ format }}`,
    access_review: msg`An access review, as ${{ format }}`,
    change_trail: msg`The change trail, as ${{ format }}`,
    sign_in_trail: msg`The sign-in trail, as ${{ format }}`,
    restore_point: copied
      ? msg`A restore point of the base, restored as a new base`
      : msg`A restore point of the base, kept on the instance`,
  }[kind];
}

/** The change trail: what was written, by whom, from where. */
export function ChangesTrail({
  search,
  onSearch,
}: {
  search: ChangesSearch;
  onSearch: (update: (current: ChangesSearch) => ChangesSearch) => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const date = useWhen().instant;
  const errorText = useErrorText();
  // An auditor exports too: the export is on the trail under their name.
  const readsAll = useReadsAll();
  const api = useTRPC();
  const invalid = trailRangeInvalid(search);
  const [cursors, setCursors] = useState<string[]>([]);
  const [pageSize, setPageSize] = useAdminPageSize();
  const serial = JSON.stringify(search);
  const [seen, setSeen] = useState(serial);
  if (serial !== seen) {
    setSeen(serial);
    setCursors([]);
  }
  const cursor = cursors.at(-1);
  const oldestFirst = (search.dir ?? "desc") === "asc";
  const log = useQuery({
    ...api.admin.audit.queryOptions({
      action: search.action,
      source: search.source || undefined,
      from: search.from,
      to: search.to,
      direction: search.dir ?? "desc",
      cursor,
      limit: pageSize,
    }),
    enabled: !invalid,
    placeholderData: invalid ? undefined : (previous) => previous,
  });
  const exported = (item: ExportedItem) => {
    const word = exportedWord(item);
    const what = word ? t(word) : item.kind;
    return item.rows === null
      ? what
      : `${what} · ${plural(item.rows, { one: "# row", other: "# rows" })}`;
  };
  const actionLabel = useChangeActionLabel();
  const sourceLabel = (source: string) =>
    capitalised(changeSourceWord(source, t), locale);
  // What an event of the catalog changed, by the table it wrote. Events
  // from before the trail kept that say "Structure", as they did.
  const accessLabel = (kind: string | null) =>
    kind
      ? {
          api_token: t`API tokens`,
          application: t`Applications`,
          admin_token: t`Administration API`,
          scim_token: t`Provisioning (SCIM)`,
          feed: t`Calendar feed`,
          link: t`Public link`,
          inbound_hook: t`Webhook address`,
        }[kind]
      : undefined;
  const catalogLabel = (table: string | null) =>
    (table
      ? {
          data_tables: t`Table`,
          data_columns: t`Field`,
          relations: t`Link`,
          role_bindings: t`Role`,
          attributions: t`Role`,
          table_acls: t`Row and field rules`,
          column_acls: t`Row and field rules`,
          shares: t`Public link`,
          invitations: t`Invitation`,
          webhooks: t`Webhook`,
          automations: t`Automation`,
          groups: t`Group of accounts`,
          group_members: t`Member of a group`,
          group_roles: t`Role of a group`,
          calendar_feeds: t`Calendar feed`,
          scim_tokens: t`Provisioning (SCIM)`,
          sources: t`Source`,
          relaxations: t`Relaxed requirement`,
          external_watches: t`Watched table`,
          external_syncs: t`Synced table`,
          bases: t`Base`,
          views: t`View`,
          row_templates: t`Row template`,
          dashboards: t`Dashboard`,
          dashboard_widgets: t`Dashboard widget`,
          table_folders: t`Folder`,
          restore_points: t`Restore point`,
          restore_schedules: t`Restore points made by themselves`,
        }[table]
      : undefined) ?? t`Structure`;
  async function exportCsv() {
    try {
      const file = await trpc.admin.exportAudit.mutate({
        action: search.action,
        source: search.source || undefined,
        from: search.from,
        to: search.to,
        direction: search.dir ?? "desc",
      });
      downloadCsv(datedName("tableurdb-audit", "csv"), file.csv);
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="audit-action">{t`Action`}</Label>
          <Select
            reads
            id="audit-action"
            className="w-44"
            value={search.action ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              onSearch((current) =>
                nextChanges(current, {
                  action: CHANGE_ACTIONS.find((item) => item === value),
                }),
              );
            }}
          >
            <option value="">
              {t({ message: "All", context: "actions" })}
            </option>
            {CHANGE_ACTIONS.map((value) => (
              <option key={value} value={value}>
                {actionLabel(value)}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex max-w-full flex-col gap-1">
          <Label htmlFor="audit-source">{t`Source`}</Label>
          <Select
            reads
            id="audit-source"
            className="w-auto max-w-full min-w-44"
            value={search.source ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              onSearch((current) =>
                nextChanges(current, { source: value || undefined }),
              );
            }}
          >
            <option value="">
              {t({ message: "All", context: "what changes came through" })}
            </option>
            {/* One of an address kept from before, which has no word here. */}
            {search.source &&
            !(CHANGE_SOURCES as readonly string[]).includes(search.source) ? (
              <option value={search.source}>{search.source}</option>
            ) : null}
            {CHANGE_SOURCES.map((value) => (
              <option key={value} value={value}>
                {sourceLabel(value)}
              </option>
            ))}
          </Select>
        </div>
        <InstantRange
          from={search.from}
          to={search.to}
          invalid={invalid}
          onChange={(next) => onSearch((current) => nextChanges(current, next))}
        />
        {readsAll ? (
          <Button
            reads
            size="sm"
            variant="outline"
            className="ml-auto"
            onClick={() => void exportCsv()}
          >
            <Download className="h-4 w-4" aria-hidden />
            {t`Export as CSV`}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {t`The log shows who changed which fields. Values stay in each row's history, behind the table's access rights.`}
      </p>
      {log.isLoading && !invalid ? (
        <Loading>
          <SkeletonRows />
        </Loading>
      ) : null}
      {log.isError && !invalid ? <LoadFailed error={log.error} part /> : null}
      {/* The table comes in the place of its wait, with its pager: drawn
          empty above them, it moved twice as its first page came. */}
      {invalid || log.isLoading ? null : (
        <>
          <AdminTable label={t`Changes`} tableClassName="text-xs">
            <AdminTableHead>
              <tr>
                <SortHeader
                  label={t`Date`}
                  active
                  descending={!oldestFirst}
                  onSort={() => onSearch(toggleChangesDir)}
                  className={adminCell()}
                />
                <th className={adminCell()}>{t`Author`}</th>
                <th className={adminCell()}>{t`Table`}</th>
                <th className={adminCell()}>{t`Action`}</th>
                <th className={adminCell()}>{t`Fields`}</th>
                <th className={adminCell()}>{t`Reason`}</th>
                <th className={adminCell()}>{t`Source`}</th>
              </tr>
            </AdminTableHead>
            <tbody>
              {log.data?.events.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className={adminCell("py-3 text-muted-foreground")}
                  >
                    {t`Nothing matches. Every write to a base, its fields, and its roles shows here, and every export, with who made it.`}
                  </td>
                </tr>
              ) : null}
              {(log.data?.events ?? []).map((event) => (
                <tr key={event.id} className="border-t border-border align-top">
                  <td className={adminCell("whitespace-nowrap")}>
                    {date(event.occurredAt)}
                  </td>
                  <td className={adminCell()}>
                    {event.actingName
                      ? t`${event.userName ?? "—"}, acting as ${event.actingName}`
                      : (event.userName ?? "—")}
                  </td>
                  <td className={adminCell()}>
                    {event.tableName
                      ? `${event.baseName ?? ""} / ${event.tableName}`
                      : (event.baseName ?? "—")}
                    {event.recordId ? (
                      <span className="block font-mono text-micro text-muted-foreground">
                        {event.recordId.slice(0, 8)}
                      </span>
                    ) : null}
                  </td>
                  <td className={adminCell()}>
                    {event.action === "catalog"
                      ? (accessLabel(event.accessKind) ??
                        catalogLabel(event.catalogTable))
                      : actionLabel(event.action)}
                  </td>
                  <td className={adminCell()}>
                    {event.exported
                      ? exported(event.exported)
                      : event.opened?.endedAt
                        ? t`${{ base: event.baseName ?? "—" }}, closed by the administrator who had opened it, on ${{ date: date(event.opened.endedAt) }}`
                        : event.opened
                          ? t`${{ base: event.baseName ?? "—" }}, opened by an administrator to read it, until ${{ date: date(event.opened.until) }}`
                          : event.purged
                            ? purgedText(
                                event.purged.events,
                                date(event.purged.before),
                              )
                            : event.fields
                                .map((name) =>
                                  name === "tableurdb_position"
                                    ? t`the row's place`
                                    : name === "tableurdb_status"
                                      ? t`the row's status`
                                      : name,
                                )
                                .join(", ") || "—"}
                  </td>
                  <td className={adminCell()}>{event.reason ?? "—"}</td>
                  <td className={adminCell()}>
                    {event.source ? sourceLabel(event.source) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </AdminTable>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              reads
              size="sm"
              variant="ghost"
              disabled={cursors.length === 0}
              onClick={() => setCursors((current) => current.slice(0, -1))}
            >
              {oldestFirst ? t`Older` : t`Newer`}
            </Button>
            <Button
              reads
              size="sm"
              variant="ghost"
              disabled={!log.data?.next}
              onClick={() =>
                log.data?.next &&
                setCursors((current) => [...current, log.data.next as string])
              }
            >
              {oldestFirst ? t`Newer` : t`Older`}
            </Button>
            <AdminPageSizeSelect
              size={pageSize}
              onChange={(size) => {
                setPageSize(size);
                setCursors([]);
              }}
            />
          </div>
        </>
      )}
    </div>
  );
}
