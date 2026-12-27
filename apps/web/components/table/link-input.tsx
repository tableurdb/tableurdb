import { Loading, SkeletonText } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { useErrorText } from "../../lib/errors";
import { useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { linkDetailText, linkTarget } from "../fields/link-actions";
import { useTable } from "./table-context";

/** One linked row, looked up by its label. */
export function LinkInput(props: {
  column: CatalogColumn;
  value: string;
  /** What the row it opens on is called, when it opens on one. */
  opensOn?: string;
  onChange: (id: string, label: string) => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const { table, tables, people, locale } = useTable();
  const target = linkTarget(props.column, tables);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [label, setLabel] = useState(props.opensOn ?? "");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), 200);
    return () => clearTimeout(timer);
  }, [query]);
  const candidates = useQuery(
    api.rows.linkCandidates.queryOptions({
      tableId: table.id,
      column: props.column.name,
      search: debounced || undefined,
      limit: 8,
    }),
  );
  return (
    <div className="flex flex-col gap-1">
      <input
        id={`form-${props.column.name}`}
        className="h-9 rounded-md border border-border bg-card px-3 text-sm"
        placeholder={t`Search a linked row`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {props.value ? (
        <p className="text-xs text-muted-foreground">
          {t`Chosen: ${{ label: label || props.value }}`}
        </p>
      ) : null}
      <ul
        className="flex max-h-32 flex-col overflow-y-auto rounded-md border border-border"
        aria-label={t`Suggested rows for ${{ field: props.column.label }}`}
      >
        {candidates.isLoading ? (
          <li className="p-2">
            <Loading>
              <SkeletonText lines={2} />
            </Loading>
          </li>
        ) : null}
        {candidates.isError && !candidates.data ? (
          <li className="p-2 text-xs text-danger">
            {errorText(candidates.error)}
          </li>
        ) : null}
        {!candidates.isLoading &&
        !candidates.isError &&
        (candidates.data?.rows.length ?? 0) === 0 ? (
          <li className="p-2 text-xs text-muted-foreground">
            {t`No matching row`}
          </li>
        ) : null}
        {(candidates.data?.rows ?? []).map((item) => (
          <li key={item.id}>
            <button
              type="button"
              aria-pressed={item.id === props.value}
              className="flex w-full items-center gap-2 px-2 py-1 text-left text-sm hover:bg-muted"
              onClick={() => {
                setLabel(item.label);
                props.onChange(
                  item.id === props.value ? "" : item.id,
                  item.label,
                );
              }}
            >
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{item.label || "—"}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {linkDetailText(item.details, target, { locale, people })}
                </span>
              </span>
              {item.id === props.value ? (
                <Check className="ml-auto h-4 w-4 text-primary" aria-hidden />
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
