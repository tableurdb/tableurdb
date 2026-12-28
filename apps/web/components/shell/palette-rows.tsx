import {
  CommandGroup,
  CommandItem,
  CommandList,
  CommandStatus,
  useCommandSearch,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useCatalog } from "../../lib/session";
import { useTRPC, WHILE_SHOWN } from "../../lib/trpc";
import { tableAddress } from "../../lib/table-address";

/** What the server asks of a search: fewer characters match too much. */
const SEARCH_CHARS = 2;

/** The pause after the last key before the rows are asked for. */
const TYPING_MS = 250;

type RowHit = {
  tableId: string;
  tableName: string;
  baseId: string;
  baseName: string;
  rowId: string;
  label: string;
};

type RowSearch =
  | { state: "idle" | "searching" | "failed" }
  | {
      state: "done";
      hits: RowHit[];
      more: boolean;
      searched: number;
      tables: number;
    };

/**
 * The rows that hold what is typed, asked of the server a moment after
 * typing stops: of the open base, or of every table the person may read
 * when none is open. Only the answer to what is typed now is given: one
 * to an earlier text is not shown as this one's.
 */
function useRowSearch(
  baseId: string | undefined,
  searches: boolean,
  typed: string,
): RowSearch {
  const api = useTRPC();
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(typed), TYPING_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const wanted = searches && typed.length >= SEARCH_CHARS;
  const ready = wanted && asked === typed;
  const found = useQuery({
    ...api.rows.find.queryOptions(
      { ...(baseId ? { baseId } : {}), search: asked },
      WHILE_SHOWN,
    ),
    enabled: ready,
  });
  if (!wanted) return { state: "idle" };
  if (!ready) return { state: "searching" };
  if (found.isError) return { state: "failed" };
  if (!found.data) return { state: "searching" };
  return { state: "done", ...found.data };
}

/**
 * The palette's options, the rows after them, and what the search of
 * rows says: in text beside the list, never as an option that does
 * nothing.
 */
export function PaletteResults(props: {
  /** The base on screen; without one, every table the person reads. */
  baseId: string | undefined;
  /** Whether the person reads a table at all: else there is no row to ask for. */
  searches: boolean;
  go: (navigation: () => Promise<void>) => void;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const typed = useCommandSearch().trim();
  const catalog = useCatalog();
  const catalogFailed = catalog.isError && !catalog.data;
  const catalogPending = !catalog.data && !catalog.isError;
  const rows = useRowSearch(props.baseId, props.searches, typed);
  const hits = rows.state === "done" ? rows.hits : [];
  // What the search of rows says besides its rows, if anything.
  let note: string | undefined;
  if (rows.state === "failed") note = t`Rows could not be searched.`;
  else if (rows.state === "done" && rows.searched < rows.tables) {
    note =
      rows.searched === 0
        ? t`Rows could not be searched.`
        : t`Searched ${{ searched: rows.searched }} of ${{ tables: rows.tables }} tables. Open a table to search the others.`;
  } else if (rows.state === "done" && rows.more) {
    note = t`More rows match. Open a table and search there.`;
  }
  return (
    <>
      <CommandList>
        {props.children}
        {hits.length > 0 ? (
          <CommandGroup heading={t`Rows`}>
            {hits.map((hit) => (
              <CommandItem
                key={`${hit.tableId}:${hit.rowId}`}
                value={`row ${hit.tableId} ${hit.rowId}`}
                found
                onSelect={() =>
                  props.go(() =>
                    navigate({
                      to: "/b/$baseId/t/$tableId/{-$viewId}",
                      params: tableAddress(hit.baseId, hit.tableId),
                      search: { row: hit.rowId },
                    }),
                  )
                }
              >
                <Search className="h-4 w-4 opacity-70" aria-hidden />
                <span className="truncate">{hit.label}</span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {props.baseId
                    ? hit.tableName
                    : `${hit.tableName} · ${hit.baseName}`}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
      </CommandList>
      <CommandStatus
        empty={
          catalogFailed ? (
            t`Bases and tables could not be read.`
          ) : catalogPending ? (
            t`Loading`
          ) : rows.state === "searching" ? (
            t`Searching rows…`
          ) : (
            <span className="block px-2 py-4">
              <span className="font-medium text-foreground">
                {t`No results`}
              </span>
              <span className="mt-1 block">
                {note ??
                  t`Try another name, or a word from a row you can read.`}
              </span>
            </span>
          )
        }
        note={
          catalogFailed
            ? t`Bases and tables could not be read.`
            : catalogPending
              ? t`Loading`
              : rows.state === "searching"
                ? t`Searching rows…`
                : note
        }
      />
    </>
  );
}
