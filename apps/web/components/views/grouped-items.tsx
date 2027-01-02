/** What the views that draw their rows as cards share of a view's groups. */
import { MAX_GROUPS } from "@tableurdb/core";
import { cn, Tooltip } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useMemo, useRef } from "react";
import { useRowDrop } from "../../lib/drag";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { type Folded, useFolds } from "../../lib/kept-folds";
import {
  type GridItem,
  type GroupLevel,
  type HeldRow,
  groupLevels,
  hasStarts,
  readPrefix,
  unfoldOver,
  viewItems,
} from "../grid/group-layout";
import type { ViewProps } from "./view-common";

const NONE_READ: never[] = [];
const NO_GROUPS: never[] = [];
const NO_LEVELS: never[] = [];

/**
 * The rows and the headers a view draws, in order, and the groups folded,
 * kept under the view's name (`useFolds`) where it has one. `readOn` is the
 * row to read next once the end is in view, for a read that could not say
 * where its groups start: its rows are laid out as they are read.
 */
export function useGroupedItems(
  props: Pick<ViewProps, "total" | "groups" | "allColumns" | "canAdd"> & {
    rows: readonly HeldRow[];
    rowAt: (index: number) => HeldRow | undefined;
  },
  groupBy: ReadonlyArray<{ column: string }>,
  view: string | undefined,
): {
  items: GridItem[];
  levels: readonly GroupLevel[];
  collapsed: Folded;
  toggle: (key: string) => void;
  /** Whether every group is folded, and what folds or opens them all. */
  allFolded: boolean;
  foldAll: () => void;
  /** Opens the folded group that holds the row at a place, if one does. */
  unfold: (place: number) => boolean;
  readOn: number | undefined;
} {
  const collapsed = useFolds(
    view,
    groupBy.map(({ column }) => column).join(","),
  );
  const { rows, rowAt, total, allColumns, canAdd } = props;
  const grouped = groupBy.length > 0;
  const groups = props.groups ?? NO_GROUPS;
  const placed = grouped && hasStarts(groups);
  const readSoFar = useMemo(
    () =>
      grouped && !placed && rows.length > 0 ? readPrefix(rowAt) : NONE_READ,
    [grouped, placed, rowAt, rows],
  );
  const levels = useMemo(
    () => (grouped ? groupLevels(groupBy, allColumns) : NO_LEVELS),
    [grouped, groupBy, allColumns],
  );
  const items = useMemo(
    () =>
      viewItems({
        total,
        levels,
        groups,
        readSoFar,
        collapsed,
        canAdd,
      }),
    [total, levels, canAdd, groups, readSoFar, collapsed],
  );
  const outermost = items.flatMap((item) =>
    item.type === "group" && item.depth === 0 ? [item.key] : [],
  );
  const allFolded =
    outermost.length > 0 && outermost.every((key) => collapsed.has(key));
  return {
    items,
    levels,
    collapsed,
    allFolded,
    foldAll: () => collapsed.only(allFolded ? [] : outermost),
    unfold: (place) => unfoldOver(items, place, collapsed),
    toggle: collapsed.toggle,
    readOn:
      grouped && !placed && readSoFar.length < total
        ? readSoFar.length
        : undefined,
  };
}

/**
 * A group's header, which folds and unfolds its rows. It adds a row to the
 * group and takes one dropped on it, where the group's fields can be set.
 */
export function GroupHeader(props: {
  group: Extract<GridItem, { type: "group" }>;
  /** What its rows hold, in words (`useGroupWords`). */
  title: string;
  collapsed: boolean;
  onToggle: () => void;
  onAdd?: (() => void) | undefined;
  onTake?: ((rowId: string, seen: string | undefined) => void) | undefined;
}) {
  const { t } = useLingui();
  const { group, title, onAdd, onTake } = props;
  const { locale } = useLocale();
  const Arrow = props.collapsed ? ChevronRight : ChevronDown;
  const add = t`Add a row to ${{ group: title }}`;
  const ref = useRef<HTMLDivElement>(null);
  const { dropProps, isDropTarget } = useRowDrop(
    ref,
    (rowId, _from, { seen }) => onTake?.(rowId, seen),
    { enabled: onTake !== undefined },
  );
  return (
    <div
      ref={ref}
      // A place to drop a card, reached with Tab while one is carried.
      {...(onTake
        ? { ...dropProps, role: "group", "aria-label": title, tabIndex: -1 }
        : {})}
      className={cn(
        "flex min-h-8 items-center gap-1 rounded-sm focus-visible:outline-2 focus-visible:outline-ring",
        isDropTarget && "outline-2 outline-primary",
      )}
      style={{ paddingLeft: group.depth * 16 }}
    >
      <button
        type="button"
        aria-expanded={!props.collapsed}
        onClick={props.onToggle}
        className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-sm text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Arrow className="h-4 w-4 shrink-0" aria-hidden />
        <span
          className={cn(
            "min-w-0 truncate",
            group.color &&
              `opt-${group.color} contrast-edge rounded-full px-2 text-xs`,
          )}
        >
          {title}
        </span>
        <span className="text-xs font-normal text-muted-foreground">
          {formatNumber(group.count, locale)}
        </span>
      </button>
      {onAdd ? (
        <Tooltip content={add}>
          <button
            type="button"
            aria-label={add}
            onClick={onAdd}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Plus className="h-4 w-4" aria-hidden />
          </button>
        </Tooltip>
      ) : null}
    </div>
  );
}

/**
 * That the view has more groups than a read counts, and how its reader sees
 * the others: a public link's has a search alone.
 */
export function GroupLimit({ searched }: { searched?: boolean }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const limit = formatNumber(MAX_GROUPS, locale);
  return (
    <p className="text-xs text-muted-foreground">
      {searched
        ? t`The first ${limit} groups are shown: search to see the others.`
        : t`The first ${limit} groups are shown: filter the view to see the others.`}
    </p>
  );
}
