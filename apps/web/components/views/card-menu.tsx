import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSection,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  OptionBadge,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { ArrowDownToLine, ArrowUpToLine, MoreHorizontal } from "lucide-react";
import { useRef } from "react";
import type { CatalogColumn } from "../../lib/types";
import { FieldIcon } from "../fields/field-meta";
import type { KanbanStack } from "./kanban-stacks";

/** An end of a stack, where a card is sent without being carried. */
export type StackEnd = "top" | "bottom";

/** Where a card may be sent. */
export type CardWays = {
  /** The other stacks that take it, in its lane where the board has some. */
  stacks: readonly KanbanStack[];
  /** Its stack in the other lanes that take it. */
  lanes: readonly KanbanStack[];
  /** The ends of its own that it is not at, where cards keep an order. */
  ends: readonly StackEnd[];
};

/** What moves a card, where something may. */
export type CardMoves = {
  /** Read as the menu opens. */
  ways: () => CardWays;
  onSend: (to: { stack: KanbanStack } | { end: StackEnd }) => void;
};

type CardMenuProps = {
  /** The fields it shows that are changed on it, empty ones included. */
  changes: readonly CatalogColumn[];
  onChange: (column: CatalogColumn, button: Element | null) => void;
  moves?: CardMoves | undefined;
};

/**
 * What changes a card's fields without opening its row, one that is empty and
 * so not drawn among them, and moves it without carrying it: to another
 * stack, on the screen or off it, or to an end of its own. It shows over the
 * card a pointer is on or the keyboard is in, and always under a finger,
 * which points at nothing.
 */
export function CardMenu({
  name,
  className,
  ...menu
}: CardMenuProps & { name: string; className?: string }) {
  const { t } = useLingui();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={button}
        aria-label={t`Actions for ${{ name: name }}`}
        className={cn(
          "absolute inline-flex h-6 w-6 items-center justify-center rounded bg-card text-muted-foreground opacity-0 group-focus-within/card:opacity-100 group-hover/card:opacity-100 hover:bg-muted aria-expanded:opacity-100 pointer-coarse:opacity-100",
          className,
        )}
      >
        <MoreHorizontal className="h-3.5 w-3.5" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-72">
        <CardMenuItems
          {...menu}
          onChange={(column) => menu.onChange(column, button.current)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The fields changed on a row without opening it, as its menu lists them. */
export function ChangeItems({
  columns,
  onChange,
}: {
  columns: readonly CatalogColumn[];
  onChange: (column: CatalogColumn) => void;
}) {
  const { t } = useLingui();
  if (columns.length === 0) return null;
  return (
    <DropdownMenuSection title={t`Change`}>
      {columns.map((column) => (
        <DropdownMenuItem
          key={column.name}
          textValue={column.label}
          onSelect={() => onChange(column)}
        >
          <FieldIcon fieldType={column.fieldType} />
          <span className="truncate">{column.label}</span>
        </DropdownMenuItem>
      ))}
    </DropdownMenuSection>
  );
}

const NO_MOVES: CardWays = { stacks: [], lanes: [], ends: [] };

function CardMenuItems({
  changes,
  onChange,
  moves,
}: Omit<CardMenuProps, "onChange"> & {
  onChange: (column: CatalogColumn) => void;
}) {
  const { t } = useLingui();
  const { stacks, lanes, ends } = moves?.ways() ?? NO_MOVES;
  const onSend = (to: Parameters<CardMoves["onSend"]>[0]) => moves?.onSend(to);
  const places = (among: readonly KanbanStack[]) =>
    among.map((stack) => {
      const label = stack.label || t`No value`;
      return (
        <DropdownMenuItem
          key={stack.id || "__empty"}
          textValue={label}
          onSelect={() => onSend({ stack })}
        >
          {stack.color ? (
            <OptionBadge color={stack.color}>{label}</OptionBadge>
          ) : (
            <span className="truncate">{label}</span>
          )}
        </DropdownMenuItem>
      );
    });
  return (
    <>
      <ChangeItems columns={changes} onChange={onChange} />
      {changes.length > 0 && stacks.length + lanes.length + ends.length > 0 ? (
        <DropdownMenuSeparator />
      ) : null}
      {stacks.length > 0 ? (
        <DropdownMenuSection title={t`Move to`}>
          {places(stacks)}
        </DropdownMenuSection>
      ) : null}
      {stacks.length > 0 && lanes.length > 0 ? <DropdownMenuSeparator /> : null}
      {lanes.length > 0 ? (
        <DropdownMenuSection title={t`Move to the lane`}>
          {places(lanes)}
        </DropdownMenuSection>
      ) : null}
      {stacks.length + lanes.length > 0 && ends.length > 0 ? (
        <DropdownMenuSeparator />
      ) : null}
      {ends.includes("top") ? (
        <DropdownMenuItem onSelect={() => onSend({ end: "top" })}>
          <ArrowUpToLine className="h-4 w-4" aria-hidden />
          {t`Move to the top`}
        </DropdownMenuItem>
      ) : null}
      {ends.includes("bottom") ? (
        <DropdownMenuItem onSelect={() => onSend({ end: "bottom" })}>
          <ArrowDownToLine className="h-4 w-4" aria-hidden />
          {t`Move to the bottom`}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}
