/** What the views that draw their rows as cards share of a view's groups. */
import { MAX_GROUPS } from "@tableurdb/core";
import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import {
  type GridItem,
  groupLevels,
  hasStarts,
  readPrefix,
  viewItems,
} from "../grid/group-layout";
import { useGroupWords } from "../grid/group-words";
import type { ViewProps } from "./view-common";

const NONE_READ: never[] = [];
const NO_GROUPS: never[] = [];

/**
 * The rows and the headers a view draws, in order, and the groups folded.
 * `readOn` is the row to read next once the end is in view, for a read
 * that could not say where its groups start: its rows are laid out as they
 * are read.
 */
export function useGroupedItems(
  props: Pick<
    ViewProps,
    "rows" | "rowAt" | "total" | "groups" | "allColumns" | "canAdd"
  >,
  groupBy: ReadonlyArray<{ column: string }>,
): {
  items: GridItem[];
  collapsed: ReadonlySet<string>;
  toggle: (key: string) => void;
  readOn: number | undefined;
} {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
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
  const items = useMemo(
    () =>
      viewItems({
        total,
        levels: grouped ? groupLevels(groupBy, allColumns) : [],
        groups,
        readSoFar,
        collapsed,
        canAdd,
      }),
    [total, groupBy, allColumns, canAdd, grouped, groups, readSoFar, collapsed],
  );
  return {
    items,
    collapsed,
    toggle: (key) =>
      setCollapsed((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    readOn:
      grouped && !placed && readSoFar.length < total
        ? readSoFar.length
        : undefined,
  };
}

/** A group's header, which folds and unfolds its rows. */
export function GroupHeader(props: {
  group: Extract<GridItem, { type: "group" }>;
  columns: ViewProps["allColumns"];
  collapsed: boolean;
  onToggle: () => void;
}) {
  const { group } = props;
  const { locale } = useLocale();
  const words = useGroupWords(props.columns);
  const Arrow = props.collapsed ? ChevronRight : ChevronDown;
  return (
    <button
      type="button"
      aria-expanded={!props.collapsed}
      onClick={props.onToggle}
      className="flex min-h-8 w-full items-center gap-2 rounded-sm text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring"
      style={{ paddingLeft: group.depth * 16 }}
    >
      <Arrow className="h-4 w-4 shrink-0" aria-hidden />
      <span
        className={cn(
          "min-w-0 truncate",
          group.color &&
            `opt-${group.color} contrast-edge rounded-full px-2 text-xs`,
        )}
      >
        {words.title(group)}
      </span>
      <span className="text-xs font-normal text-muted-foreground">
        {formatNumber(group.count, locale)}
      </span>
    </button>
  );
}

/** That the view has more groups than a read counts. */
export function GroupLimit() {
  const { t } = useLingui();
  const { locale } = useLocale();
  const limit = formatNumber(MAX_GROUPS, locale);
  return (
    <p className="text-xs text-muted-foreground">
      {t`The first ${limit} groups are shown: filter the view to see the others.`}
    </p>
  );
}
