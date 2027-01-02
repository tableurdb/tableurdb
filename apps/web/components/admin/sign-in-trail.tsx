import { plural } from "@lingui/core/macro";
import { SIGN_IN_ACTIONS } from "@tableurdb/core";
import { Button, Label, Loading, Select, SkeletonRows } from "@tableurdb/ui";
import { useQuery } from "@tanstack/react-query";
import { useLingui } from "@lingui/react/macro";
import { Download } from "lucide-react";
import { useState } from "react";
import { datedName, downloadCsv } from "../../lib/download";
import { useErrorText } from "../../lib/errors";
import { trpc, useTRPC } from "../../lib/trpc";
import { useWhen } from "../../lib/i18n";
import { SortHeader } from "../sort-header";
import {
  adminCell,
  AdminPageSizeSelect,
  AdminTable,
  AdminTableHead,
} from "./admin-list";
import { useAdminPageSize } from "./admin-page-size";
import { useAuthLabels } from "./auth-labels";
import { useReadsAll } from "./admin-access";
import { InstantRange } from "./instant-range";
import {
  nextSignIns,
  toggleSignInDir,
  trailRangeInvalid,
  type SignInSearch,
} from "./trail-search";
import { pageTurns } from "../../lib/page-turns";
import { LoadFailed } from "../shell/load-failed";
import { sayAndReport } from "../../lib/act";

/** The trail's own purge, as it tells it (ADR 0154). */
function purgedText(events: number): string {
  return plural(events, {
    one: `# event deleted: the trail is kept for a time`,
    other: `# events deleted: the trail is kept for a time`,
  });
}

/** The sign-in trail (ADR 0042): sign-ins, failures, and admin actions. */
export function SignInTrail({
  search,
  onSearch,
}: {
  search: SignInSearch;
  onSearch: (update: (current: SignInSearch) => SignInSearch) => void;
}) {
  const { t } = useLingui();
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
  const oldestFirst = (search.dir ?? "desc") === "asc";
  const trail = useQuery({
    ...api.admin.authAudit.queryOptions({
      userId: search.user,
      action: search.action,
      from: search.from,
      to: search.to,
      direction: search.dir ?? "desc",
      cursor: cursors.at(-1),
      limit: pageSize,
    }),
    enabled: !invalid,
    placeholderData: invalid ? undefined : (previous) => previous,
  });
  const turns = pageTurns(cursors, trail.data, trail.isPlaceholderData);
  const person = trail.data?.events.find(
    (event) => event.userName !== null,
  )?.userName;
  const labels = useAuthLabels();
  async function exportCsv() {
    try {
      const file = await trpc.admin.exportAuthAudit.mutate({
        userId: search.user,
        action: search.action,
        from: search.from,
        to: search.to,
        direction: search.dir ?? "desc",
      });
      downloadCsv(datedName("tableurdb-sign-ins", "csv"), file.csv);
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex max-w-full flex-col gap-1">
          <Label htmlFor="sign-in-action">{t`Event`}</Label>
          <Select
            reads
            id="sign-in-action"
            className="w-auto max-w-full min-w-52"
            value={search.action ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              onSearch((current) =>
                nextSignIns(current, {
                  action: SIGN_IN_ACTIONS.find((item) => item === value),
                }),
              );
            }}
          >
            <option value="">{t({ message: "All", context: "events" })}</option>
            {SIGN_IN_ACTIONS.map((value) => (
              <option key={value} value={value}>
                {labels.action(value)}
              </option>
            ))}
          </Select>
        </div>
        <InstantRange
          from={search.from}
          to={search.to}
          invalid={invalid}
          onChange={(next) => onSearch((current) => nextSignIns(current, next))}
        />
        {readsAll ? (
          <Button
            reads
            size="sm"
            variant="outline"
            onClick={() => void exportCsv()}
          >
            <Download className="h-4 w-4" aria-hidden />
            {t`Export as CSV`}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {trail.data
          ? t`Events are kept ${{ days: trail.data.retentionDays }} days, then deleted. ${{ total: trail.data.total }} events kept now. An email, a password, or a token is never stored.`
          : null}
      </p>
      {search.user ? (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          {person
            ? t`Only the events of ${{ name: person }}.`
            : t`Only the events of one account.`}
          <Button
            reads
            size="xs"
            variant="outline"
            onClick={() =>
              onSearch((current) => nextSignIns(current, { user: undefined }))
            }
          >
            {t`Show every account`}
          </Button>
        </p>
      ) : null}
      {trail.isLoading && !invalid ? (
        <Loading>
          <SkeletonRows />
        </Loading>
      ) : null}
      {trail.isError && !invalid ? (
        <LoadFailed error={trail.error} part />
      ) : null}
      {/* The table comes in the place of its wait, with its pager: drawn
          empty above them, it moved twice as its first page came. */}
      {invalid || trail.isLoading ? null : (
        <>
          <AdminTable label={t`Sign-ins`} tableClassName="text-xs">
            <AdminTableHead>
              <tr>
                <SortHeader
                  label={t`Date`}
                  active
                  descending={!oldestFirst}
                  onSort={() => onSearch(toggleSignInDir)}
                  className={adminCell()}
                />
                <th className={adminCell()}>{t`Event`}</th>
                <th className={adminCell()}>{t`Account`}</th>
                <th className={adminCell()}>{t`How`}</th>
                <th className={adminCell()}>{t`By`}</th>
                <th className={adminCell()}>{t`Address`}</th>
              </tr>
            </AdminTableHead>
            <tbody>
              {trail.data?.events.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className={adminCell("py-3 text-muted-foreground")}
                  >
                    {t`No event matches. Sign-ins, failures, and what administrators change show here, with the address.`}
                  </td>
                </tr>
              ) : null}
              {(trail.data?.events ?? []).map((event) => (
                <tr key={event.id} className="border-t border-border">
                  <td className={adminCell("whitespace-nowrap")}>
                    {date(event.occurredAt)}
                  </td>
                  <td className={adminCell()}>
                    <span
                      className={
                        event.action === "login_failure" ||
                        event.action === "proof_failed"
                          ? "font-medium text-danger"
                          : undefined
                      }
                    >
                      {labels.action(event.action)}
                    </span>
                    {event.detail ? (
                      <span className="block text-muted-foreground">
                        {event.action === "trail_purged"
                          ? purgedText(Number(event.detail))
                          : event.action === "acting_as_started"
                            ? event.detail
                            : labels.detail(event.detail)}
                      </span>
                    ) : null}
                  </td>
                  <td className={adminCell()}>{event.userName ?? "—"}</td>
                  <td className={adminCell()}>{labels.method(event.method)}</td>
                  <td className={adminCell()}>{event.actorName ?? "—"}</td>
                  <td className={adminCell("font-mono")}>{event.ip ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </AdminTable>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              reads
              size="sm"
              variant="ghost"
              disabled={!turns.back}
              onClick={() => setCursors((current) => current.slice(0, -1))}
            >
              {oldestFirst ? t`Older` : t`Newer`}
            </Button>
            <Button
              reads
              size="sm"
              variant="ghost"
              disabled={turns.on === null}
              onClick={() => {
                const next = turns.on;
                if (next) setCursors((current) => [...current, next]);
              }}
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
