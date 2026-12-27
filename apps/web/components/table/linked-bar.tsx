import { cellText } from "@tableurdb/core";
import { textLink, Tooltip } from "@tableurdb/ui";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Link2, X } from "lucide-react";
import { tableAddress } from "../../lib/table-address";
import { useTRPC } from "../../lib/trpc";
import type { LinkedScope } from "./linked-scope";

/**
 * Says that the table shows the rows linked to one row alone, which its name
 * opens again, and gives the whole table back.
 */
export function LinkedBar(props: {
  baseId: string;
  tableId: string;
  viewId: string | undefined;
  scope: LinkedScope;
}) {
  const { t } = useLingui();
  const { baseId, tableId, viewId, scope } = props;
  const { table, column, rowId } = scope;
  const api = useTRPC();
  const read = useQuery(
    api.rows.get.queryOptions({ tableId: table.id, rowIds: [rowId] }),
  );
  const row = read.data?.rows[0];
  const primary = table.columns.find((item) => item.isPrimary);
  const title = primary && row ? cellText(row[primary.name]) : "";
  const name = read.data ? title || t`Untitled` : "…";
  return (
    <div
      role="group"
      aria-label={t`Linked rows`}
      className="flex min-w-0 items-center gap-1.5 border-b border-border bg-marked px-3 py-1 text-xs"
    >
      <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">
        {read.data && !row ? (
          t`Only the rows linked to a row that cannot be found (${{ table: table.name }}, ${{ field: column.label }})`
        ) : (
          <Trans>
            Only the rows linked to{" "}
            <Link
              to="/b/$baseId/t/$tableId/{-$viewId}"
              params={tableAddress(baseId, table.id)}
              search={{ row: rowId }}
              className={textLink()}
            >
              {name}
            </Link>{" "}
            ({table.name}, {column.label})
          </Trans>
        )}
      </span>
      <Tooltip content={t`Show every row`}>
        <Link
          to="/b/$baseId/t/$tableId/{-$viewId}"
          params={{ baseId, tableId, viewId }}
          search={{}}
          aria-label={t`Show every row`}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </Link>
      </Tooltip>
    </div>
  );
}
