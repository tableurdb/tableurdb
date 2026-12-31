import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Tooltip,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  IndentDecrease,
  IndentIncrease,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { type DropPoint, useRowDrag, useRowDrop } from "../../lib/drag";
import type { RowItem } from "../../lib/types";
import { CellValueView } from "../fields/cell-value";
import { formatClass } from "../table/cell-format";
import { useTable } from "../table/table-context";
import { type cardColumns, drawnFields } from "./card-fields";
import type { ListLine } from "./list-lines";
import { lineSide, type LineSide, type ListWay } from "./list-moves";
import { OPEN_LINE } from "./open-row";

/** How far each level sits from the one above it. */
const INDENT = 20;
export const startOf = (level: number) => 12 + (level - 1) * INDENT;
/** Where a line's name starts, past its arrow. */
export const nameAt = (level: number) => startOf(level) + 24;

/** What shows on a line a pointer is on or the keyboard is in, and to a finger. */
const ON_LINE =
  "-my-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 group-focus-within/line:opacity-100 group-hover/line:opacity-100 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:opacity-100";

/** How the rows of a list are arranged by hand, as one line asks it. */
export type LineMoves = {
  draggable: boolean;
  sides: { nests: boolean; places: boolean };
  /** Whether the pointer holds a row. */
  carrying: boolean;
  /** Told the row the pointer holds, then none once it is let go of. */
  onCarry: (rowId: string | undefined) => void;
  /** Whether a row held over a side of this line would go there. */
  takes: (rowId: string, side: LineSide) => boolean;
  onDrop: (rowId: string, side: LineSide) => void;
  /** The steps it may take without being carried, each with its words. */
  ways: ReadonlyArray<{ way: ListWay; label: string }>;
  onWay: (way: ListWay) => void;
};

/** A row of a list: its name and its fields on one line, under what holds it. */
export function ListLineView({
  id,
  line,
  index,
  current,
  name,
  nameClass,
  fields,
  tint,
  moves,
  onOpen,
  onHold,
  onToggle,
  onAddUnder,
  onKeyDown,
}: {
  id: string;
  line: ListLine;
  index: number;
  /** The one line that takes the Tab key. */
  current: boolean;
  name: string;
  nameClass: string | undefined;
  fields: ReturnType<typeof cardColumns>;
  tint: string | undefined;
  moves: LineMoves;
  onOpen: () => void;
  /** The keyboard, or a press, is on this line. */
  onHold: () => void;
  onToggle: () => void;
  /** Unset where no row may be added under this one. */
  onAddUnder: (() => void) | undefined;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  const { t } = useLingui();
  const table = useTable();
  const { row, level, children, folded } = line;
  const { sides, takes, onDrop, onCarry } = moves;
  const ref = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<LineSide | null>(null);
  // Let go of by Escape, a row leaves no line it was over.
  if (over && !moves.carrying) setOver(null);
  const sideAt = ({ down }: DropPoint) =>
    lineSide(down, ref.current?.offsetHeight ?? 0, sides);
  const { dragProps, isDragging } = useRowDrag(row.id, name, moves.draggable, {
    list: "list",
    index,
  });
  const rowId = row.id;
  useEffect(() => {
    if (!isDragging) return;
    onCarry(rowId);
    return () => onCarry(undefined);
  }, [isDragging, onCarry, rowId]);
  const { dropProps } = useRowDrop(
    ref,
    (dropped, _from, at) => onDrop(dropped, sideAt(at)),
    {
      enabled: sides.nests || sides.places,
      onOver: (at) => {
        const side = at && sideAt(at);
        const held = at?.carried?.rowId;
        setOver(side && held && takes(held, side) ? side : null);
      },
    },
  );
  const open = table.openRowId === row.id;
  const inside = children > 0 && !folded;
  return (
    <div
      ref={ref}
      role="none"
      {...dropProps}
      className={cn(
        "relative",
        over === "under" && "outline-2 -outline-offset-2 outline-primary",
      )}
    >
      {over === "before" || over === "after" ? (
        // Where the row dropped would land, as far in as it would be.
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute right-0 z-mark h-0.5 rounded-full bg-primary",
            over === "before" ? "-top-px" : "-bottom-px",
          )}
          style={{
            left: nameAt(over === "after" && inside ? level + 1 : level),
          }}
        />
      ) : null}
      <div
        {...dragProps}
        role="treeitem"
        aria-level={level}
        // By what it says, and not by what its buttons do.
        aria-labelledby={id}
        aria-expanded={children > 0 ? !folded : undefined}
        aria-selected={false}
        data-line={index}
        tabIndex={current ? 0 : -1}
        className={cn(
          "group/line relative flex cursor-pointer items-start gap-1 py-2 pr-4 hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          tint && `row-tint-${tint}`,
          open && OPEN_LINE,
          isDragging && "opacity-50",
        )}
        aria-current={open ? "true" : undefined}
        style={{ paddingLeft: startOf(level) }}
        onClick={() => {
          onHold();
          onOpen();
        }}
        onFocus={onHold}
        onKeyDown={onKeyDown}
      >
        {/* The arrow is the pointer's way; the keyboard has the arrow keys,
            and the row says whether it is unfolded. */}
        <span
          aria-hidden
          className={cn(
            "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground",
            children > 0 && "hover:bg-muted",
          )}
          onClick={
            children > 0
              ? (event) => {
                  event.stopPropagation();
                  onToggle();
                }
              : undefined
          }
        >
          {children === 0 ? null : folded ? (
            <ChevronRight className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </span>
        <span id={id} className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className={cn("truncate text-sm font-medium", nameClass)}>
              {name}
            </span>
            {folded ? (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {plural(line.children, {
                  one: `# row under it`,
                  other: `# rows under it`,
                })}
              </span>
            ) : null}
          </span>
          <LineFields row={row} columns={fields} />
        </span>
        {onAddUnder ? (
          <Tooltip content={t`Add a row under this one`}>
            <button
              type="button"
              aria-label={t`Add a row under ${{ name: name }}`}
              // One stop a line: Tab goes on from the line to its buttons.
              tabIndex={current ? 0 : -1}
              onClick={(event) => {
                event.stopPropagation();
                onAddUnder();
              }}
              className={ON_LINE}
            >
              <Plus className="h-4 w-4" aria-hidden />
            </button>
          </Tooltip>
        ) : null}
        {moves.ways.length > 0 ? (
          <LineMenu name={name} current={current} moves={moves} />
        ) : null}
      </div>
    </div>
  );
}

const WAY_ICONS = {
  up: ArrowUp,
  down: ArrowDown,
  in: IndentIncrease,
  out: IndentDecrease,
} as const;

/** What moves a row by one step without carrying it, as its keys do. */
function LineMenu({
  name,
  current,
  moves,
}: {
  name: string;
  current: boolean;
  moves: LineMoves;
}) {
  const { t } = useLingui();
  return (
    // A press in the menu is none on the line, which would open its row.
    <span
      role="none"
      className="contents"
      onClick={(event) => event.stopPropagation()}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t`Actions for ${{ name: name }}`}
            tabIndex={current ? 0 : -1}
            className={cn(ON_LINE, "aria-expanded:opacity-100")}
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-80">
          {moves.ways.map(({ way, label }) => {
            const Icon = WAY_ICONS[way];
            return (
              <DropdownMenuItem key={way} onSelect={() => moves.onWay(way)}>
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
                <span className="truncate">{label}</span>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

/** A row's chosen fields, on one line under its title: a name, a value. */
function LineFields({
  row,
  columns,
}: {
  row: RowItem;
  columns: ReturnType<typeof cardColumns>;
}) {
  const table = useTable();
  const shown = drawnFields(row, columns);
  if (shown.length === 0) return null;
  return (
    // A link stands on a line that opens its row: tall enough to be pointed at.
    <span className="flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 text-xs [&_a]:-my-1 [&_a]:py-1">
      {shown.map(({ column, value, error }) => (
        <span key={column.name} className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 text-muted-foreground">{column.label}</span>
          <span
            className={cn(
              "flex min-w-0",
              formatClass(table.formatOf?.(row, column.name)),
            )}
          >
            <CellValueView
              value={value}
              column={column}
              locale={table.locale}
              people={table.people}
              inColumn={false}
              oneLine
              unticked
              error={error}
            />
          </span>
        </span>
      ))}
    </span>
  );
}
