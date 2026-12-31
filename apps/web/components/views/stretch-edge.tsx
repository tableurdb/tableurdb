import { cn } from "@tableurdb/ui";
import type { PointerEvent } from "react";
import type { RowItem } from "../../lib/types";
import { stretchedToDay, stretchedToMinute } from "./calendar-stretch";
import { type Along, type PagePoint, usePageDrag } from "./page-drag";
import type { DayField } from "./view-days";

/** A row held by its edge, as it was when the edge was taken (ADR 0103). */
type Held = { row: RowItem; along: Along; edge: string };

/** The end of a row dragged over a calendar's days, or down their hours. */
export function useStretch(input: {
  /** The dates the calendar places its rows by; it stretches none without. */
  start: DayField | undefined;
  end: DayField | undefined;
  onStretch: (row: RowItem, values: Record<string, string>) => void;
}) {
  const { start, end, onStretch } = input;
  const written = ({ row, along, edge }: Held, at: PagePoint | null) => {
    if (!at || !start || !end) return null;
    const { day, down } = at;
    return along === "hours" && down !== undefined
      ? stretchedToMinute({ row, day, down, edge, start, end })
      : stretchedToDay({ row, day, edge, start, end });
  };
  const { held, take } = usePageDrag<Held>((what, at) => {
    const values = written(what, at);
    if (values) onStretch(what.row, values);
    return true;
  });
  return {
    /** The row held, as it would be: the page draws it so. */
    held: held && {
      row: { ...held.what.row, ...written(held.what, held.at) },
      along: held.what.along,
    },
    /** Takes a row by its edge, on this day. */
    take: (row: RowItem, along: Along, edge: string) =>
      take({ row, along, edge }),
  };
}

/**
 * The edge of a row's last day, that a mouse or a pen drags to change its
 * end. A finger scrolls the page: the row's panel says the date.
 */
export function StretchEdge({
  along,
  onTake,
}: {
  along: Along;
  onTake: () => void;
}) {
  return (
    <span
      role="presentation"
      data-stretch={along}
      onPointerDown={(event: PointerEvent) => {
        if (event.button !== 0 || event.pointerType === "touch") return;
        // Neither a text chosen nor the row carried.
        event.preventDefault();
        onTake();
      }}
      onClick={(event) => event.stopPropagation()}
      className={cn(
        "absolute rounded-sm hover:bg-primary/50 [@media(hover:none)]:hidden",
        along === "days"
          ? "inset-y-0 right-0 w-1.5 cursor-ew-resize"
          : "inset-x-0 bottom-0 h-1.5 cursor-ns-resize",
      )}
    />
  );
}
