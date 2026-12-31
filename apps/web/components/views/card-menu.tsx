import {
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
import type { KanbanStack } from "./kanban-stacks";

/** An end of a stack, where a card is sent without being carried. */
export type StackEnd = "top" | "bottom";

/** Where a card may be sent. */
export type CardWays = {
  /** The other stacks that take it. */
  stacks: readonly KanbanStack[];
  /** The ends of its own that it is not at, where cards keep an order. */
  ends: readonly StackEnd[];
};

type CardMenuProps = {
  /** Read as the menu opens. */
  ways: () => CardWays;
  onSend: (to: { stack: KanbanStack } | { end: StackEnd }) => void;
};

/**
 * What moves a card without carrying it: to another stack, on the screen or
 * off it, or to an end of its own. It shows over the card a pointer is on or
 * the keyboard is in, and always under a finger, which points at nothing.
 */
export function CardMenu({ name, ...menu }: CardMenuProps & { name: string }) {
  const { t } = useLingui();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t`Actions for ${{ name: name }}`}
        className="absolute top-1.5 right-7 group-data-pictured/card:top-[7.875rem] inline-flex h-6 w-6 items-center justify-center rounded bg-card text-muted-foreground opacity-0 group-focus-within/card:opacity-100 group-hover/card:opacity-100 hover:bg-muted aria-expanded:opacity-100 pointer-coarse:opacity-100"
      >
        <MoreHorizontal className="h-3.5 w-3.5" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-72">
        <CardWaysItems {...menu} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CardWaysItems({ ways, onSend }: CardMenuProps) {
  const { t } = useLingui();
  const { stacks, ends } = ways();
  return (
    <>
      {stacks.length > 0 ? (
        <DropdownMenuSection title={t`Move to`}>
          {stacks.map((stack) => {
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
          })}
        </DropdownMenuSection>
      ) : null}
      {stacks.length > 0 && ends.length > 0 ? <DropdownMenuSeparator /> : null}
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
