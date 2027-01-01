import { cn, OptionBadge } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, type RefObject, useRef } from "react";
import { useRowDrop } from "../../lib/drag";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useNear } from "../../lib/near";
import { DROP_FOCUS } from "./kanban-stack";
import type { KanbanStack } from "./kanban-stacks";

/**
 * What a lane takes before it is drawn, in pixels: its longest stack, from its
 * head and its cards, up to where they scroll, and its own name and margins.
 */
const HEAD = 84;
const CARD = 54;
const SHORTEST = 48;
const TALLEST = 416;
const REST = 67;

function heightOf(cards: number): number {
  const list = Math.max(SHORTEST, cards * CARD);
  return REST + Math.min(TALLEST, HEAD + list);
}

/**
 * The name of a lane and its count, which stay at the top while its stacks go
 * under them, and fold them. A card dropped on it joins the lane in the stack
 * it is in. Out of reach it is no place to drop: the keyboard, which goes
 * through these in the order they come to be, finds it before its stacks.
 */
function LaneHead({
  lane,
  name,
  count,
  folded,
  reachable,
  onToggle,
  onDrop,
}: {
  lane: KanbanStack;
  name: string;
  count: number;
  folded: boolean;
  reachable: boolean;
  onToggle: () => void;
  onDrop: (rowId: string, from: number | undefined) => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const head = useRef<HTMLDivElement>(null);
  const { dropProps, isDropTarget } = useRowDrop(
    head,
    (rowId, _from, at) =>
      onDrop(rowId, at.carried?.rowId === rowId ? at.carried.index : undefined),
    { enabled: reachable },
  );
  const Chevron = folded ? ChevronRight : ChevronDown;
  return (
    <div
      {...dropProps}
      ref={head}
      role="group"
      aria-label={t`Lane ${{ name: name }}`}
      tabIndex={-1}
      className={cn(
        // What goes under it is kept clear of it by the board, which would
        // leave its place for the name itself.
        "sticky top-0 z-sticky -scroll-mt-12 border-b border-border bg-background py-1.5",
        DROP_FOCUS,
        isDropTarget && "outline-2 outline-primary",
      )}
    >
      <button
        type="button"
        aria-expanded={!folded}
        onClick={onToggle}
        className="sticky left-4 inline-flex -scroll-mt-12 max-w-[80vw] items-center gap-2 rounded-md px-1 py-0.5 text-sm hover:bg-muted"
      >
        <Chevron
          className="h-4 w-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
        {lane.color ? (
          <OptionBadge color={lane.color}>{name}</OptionBadge>
        ) : (
          <span className="truncate font-medium">{name}</span>
        )}{" "}
        <span className="text-xs text-muted-foreground">
          {formatNumber(count, locale)}
        </span>
      </button>
    </div>
  );
}

/**
 * A lane of a board: its head, and its stacks, drawn while it is near the
 * screen: a board has as many lanes as its field has values.
 */
export function KanbanLane({
  lane,
  count,
  tallest,
  folded,
  onToggle,
  onDrop,
  board,
  wanted,
  children,
}: {
  lane: KanbanStack;
  /** Its rows, as the database counts them. */
  count: number;
  /** The rows of its longest stack. */
  tallest: number;
  folded: boolean;
  onToggle: () => void;
  /** A card dropped on its name, and where it was. */
  onDrop: (rowId: string, from: number | undefined) => void;
  board: RefObject<HTMLElement | null>;
  /** Drawn wherever it is, for what is to be found in it. */
  wanted: boolean;
  children: () => ReactNode;
}) {
  const { t } = useLingui();
  const section = useRef<HTMLElement>(null);
  const { near, height } = useNear(section, board);
  const drawn = near || wanted;
  const name = lane.label || t`No value`;
  return (
    <section
      ref={section}
      data-lane={lane.id}
      aria-label={name}
      // Out of sight, it takes the place it had, or will have.
      style={
        folded || drawn ? undefined : { height: height ?? heightOf(tallest) }
      }
    >
      <LaneHead
        lane={lane}
        name={name}
        count={count}
        folded={folded}
        reachable={drawn}
        onToggle={onToggle}
        onDrop={onDrop}
      />
      {!folded && drawn ? (
        <div className="flex gap-3 px-4 pt-3 pb-4">{children()}</div>
      ) : null}
    </section>
  );
}
