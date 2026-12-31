import { ceilingOf } from "@tableurdb/core";
import { Button, cn, Loading, SkeletonRows } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useSearch } from "../../lib/use-search";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useLocale } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { optionsOf } from "../fields/cell-value";
import { LoadFailed } from "../shell/load-failed";
import { CardOpener } from "../views/card-opener";
import { FoldedStack, OpenStack, StacksLeftOut } from "../views/kanban-parts";
import { boardCardFields, boardStacks } from "./link-board";
import {
  copyGuard,
  OpenedRow,
  RowFields,
  SearchField,
  TIME_ZONE,
  useLinkAskedAgain,
  useRowNames,
  type LinkRow,
} from "./link-rows";

/** How many cards a stack shows at first, and how many more when asked. */
const STACK_PAGE = 25;

/** The most rows one read gives: a stack shows no more of its cards. */
const STACK_ROWS = ceilingOf("read.rows_per_page");

/** What a link's board asks of its link, whatever the stack. */
type BoardLink = {
  token: string;
  access: string | undefined;
  /** What the visitor looks for, once they have stopped typing. */
  search: string;
};

/**
 * One stack of a link's board: its cards, read by the value they share,
 * some at first and more when asked. Folded, or holding no row, it reads
 * nothing.
 */
function LinkStack({
  link,
  id,
  label,
  color,
  count,
  folded,
  onToggle,
  children,
}: {
  link: BoardLink;
  /** The value its rows hold in the stack's field; empty for none. */
  id: string;
  label: string;
  color?: string | undefined;
  count: number;
  folded: boolean;
  onToggle: () => void;
  /** A card, drawn from one of its rows. */
  children: (row: LinkRow) => ReactNode;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const [shown, setShown] = useState(STACK_PAGE);
  const reads = count > 0 && !folded;
  // The cards shown stay while more are read, or what a search finds.
  const read = useQuery({
    ...api.share.rows.queryOptions({
      token: link.token,
      access: link.access,
      offset: 0,
      limit: shown,
      search: link.search || undefined,
      timeZone: TIME_ZONE,
      stack: id,
    }),
    enabled: reads,
    placeholderData: keepPreviousData,
  });
  useLinkAskedAgain(link.token, read.error, "invalid_group");
  const stack = { label, color, count, onToggle };
  if (folded) return <FoldedStack {...stack} />;
  // A stack that holds no row shows none, whatever it read before.
  const rows = reads ? (read.data?.rows ?? []) : [];
  const total = read.data?.total ?? count;
  return (
    <OpenStack {...stack}>
      <div className="min-h-12 flex-1 overflow-y-auto">
        <ul className="flex flex-col gap-2">
          {rows.map((row) => (
            <li
              key={String(row.id)}
              className="relative rounded-sm border border-border bg-card p-2.5 text-sm hover:border-strong-border"
            >
              {children(row)}
            </li>
          ))}
        </ul>
        {reads && read.isLoading ? (
          <Loading>
            <SkeletonRows rows={3} columns={1} />
          </Loading>
        ) : null}
        {reads && read.isError && !read.data ? (
          <LoadFailed error={read.error} part />
        ) : null}
        {reads && read.data && rows.length < total ? (
          <div className="flex justify-center pt-2">
            {shown >= STACK_ROWS ? (
              <p className="text-xs text-muted-foreground">
                {t`Only the first 1,000 rows are shown.`}
              </p>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                aria-busy={read.isPlaceholderData}
                onClick={() =>
                  setShown((current) =>
                    Math.min(STACK_ROWS, current + STACK_PAGE),
                  )
                }
              >
                {t`Show more`}
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </OpenStack>
  );
}

/**
 * A kanban's link, drawn as the board its maker sees: a stack for each
 * option of the field it stacks by, in their order, each card in the stack
 * of its value. Nothing is carried or added from here; a card opens on the
 * fields the link shows of its row.
 */
export function PublicKanban({
  token,
  access,
  columns,
  kanban,
  titleColumn,
  cardFields,
  allowCopy,
}: {
  token: string;
  access: string | undefined;
  columns: readonly CatalogColumn[];
  /** The field the server stacks the rows by, and counts them of. */
  kanban: { stack: string; hideEmpty: boolean; closed: string[] };
  titleColumn?: string | undefined;
  /** The fields its view names for a card, among those the link shows. */
  cardFields?: readonly string[] | undefined;
  allowCopy: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const api = useTRPC();
  // A phone's card lets its name go on to a second line.
  const narrow = useNarrowScreen();
  const search = useSearch();
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<LinkRow | null>(null);
  // How many rows each stack holds: the board is laid out from them, and
  // keeps its stacks while what a search finds is counted.
  const counted = useQuery({
    ...api.share.rows.queryOptions({
      token,
      access,
      offset: 0,
      limit: 1,
      search: search.asked || undefined,
      timeZone: TIME_ZONE,
      stacks: true,
    }),
    placeholderData: keepPreviousData,
  });
  // Stacks refused: the link is no longer a board's that shows the field
  // it stacks by.
  useLinkAskedAgain(token, counted.error, "invalid_group");
  const { titleField, title, titleFormat } = useRowNames(columns, titleColumn);
  const stackColumn = columns.find((column) => column.name === kanban.stack);
  const total = counted.data?.total ?? 0;
  const { stacks: visible, cut } = boardStacks(
    stackColumn ? optionsOf(stackColumn) : [],
    counted.data?.stacks ?? [],
    kanban,
    locale,
  );
  const fields = boardCardFields(columns, {
    title: titleField,
    stack: kanban.stack,
    named: cardFields,
  });
  const allFolded =
    visible.length > 0 && visible.every((item) => folded.has(item.id));
  const toggle = (id: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const guard = copyGuard(allowCopy);
  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col", guard.className)}
      onCopy={guard.onCopy}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2">
        <SearchField value={search.typed} onChange={search.setTyped} />
        {counted.data ? (
          <span className="text-xs text-muted-foreground">
            {plural(counted.data.total, { one: "# row", other: "# rows" })}
          </span>
        ) : null}
        {search.asked &&
        counted.data &&
        !counted.isPlaceholderData &&
        total === 0 ? (
          <span role="status" className="text-xs text-muted-foreground">
            {t`No row matches this search.`}
          </span>
        ) : null}
        {visible.length > 1 ? (
          // Every stack folded to its name and count, or opened again.
          <button
            type="button"
            className="ml-auto inline-flex min-h-6 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            onClick={() =>
              setFolded(
                allFolded ? new Set() : new Set(visible.map((item) => item.id)),
              )
            }
          >
            {allFolded ? (
              <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden />
            )}
            {allFolded ? t`Expand all` : t`Collapse all`}
          </button>
        ) : null}
      </div>
      {counted.isLoading ? (
        <Loading className="flex-1 overflow-hidden p-3">
          <SkeletonRows rows={8} columns={4} />
        </Loading>
      ) : null}
      {counted.isError && !counted.data ? (
        <LoadFailed error={counted.error} part />
      ) : null}
      {counted.data && visible.length === 0 && !search.asked ? (
        <p className="p-4 text-sm text-muted-foreground">
          {t`No rows in this view.`}
        </p>
      ) : null}
      {/* Laid out once its columns are counted: before that it would
          show every one of them empty. */}
      {counted.data ? (
        <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
          {visible.map((item) => (
            <LinkStack
              key={item.id || "__empty"}
              link={{ token, access, search: search.asked }}
              id={item.id}
              label={item.label}
              color={item.color}
              count={item.count}
              folded={folded.has(item.id)}
              onToggle={() => toggle(item.id)}
            >
              {(row) => (
                <>
                  <CardOpener
                    name={title(row)}
                    onOpen={() => setOpened(row)}
                    className={titleFormat(row)}
                    twoLines={narrow}
                  />
                  {/* A link among the fields stands above the button that
                      covers the card, tall enough to be pointed at. */}
                  <div className="[&_a]:relative [&_a]:py-1">
                    <RowFields row={row} columns={fields} />
                  </div>
                </>
              )}
            </LinkStack>
          ))}
          {cut ? <StacksLeftOut searched /> : null}
        </div>
      ) : null}
      {opened ? (
        <OpenedRow
          row={opened}
          title={title(opened)}
          columns={columns.filter((column) => column !== titleField)}
          allowCopy={allowCopy}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </div>
  );
}
