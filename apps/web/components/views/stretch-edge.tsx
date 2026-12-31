import { cn } from "@tableurdb/ui";
import { type PointerEvent, useEffect, useEffectEvent, useState } from "react";
import type { RowItem } from "../../lib/types";
import { stretchedToDay, stretchedToMinute } from "./calendar-stretch";
import type { DayField } from "./view-days";

/** What the edge of a row is dragged by: whole days, or a day's hours. */
type Along = "days" | "hours";

/** Where an edge is dragged to: a day, and how far down its hours. */
type StretchPoint = { day: string; down: number | undefined };

type Held = {
  /** The row as it was when its edge was taken (ADR 0103). */
  row: RowItem;
  along: Along;
  /** The last day the pointer was over; none before it moves. */
  at: StretchPoint | null;
};

/** The day of the calendar's page drawn under a point of the window. */
function pointAt(x: number, y: number): StretchPoint | null {
  for (const element of document.elementsFromPoint(x, y)) {
    const drawn = element.closest<HTMLElement>("[data-day]");
    const day = drawn?.dataset.day;
    if (!drawn || day === undefined) continue;
    const hours = drawn.querySelector("[data-hours]");
    return {
      day,
      down: hours ? y - hours.getBoundingClientRect().top : undefined,
    };
  }
  return null;
}

/**
 * The end of a row dragged over a calendar's days. The row is drawn as it
 * would be at each step, on other days than the one it was taken on: the
 * window follows the pointer, not the edge, which leaves with its day.
 */
export function useStretch(input: {
  /** The dates the calendar places its rows by; it stretches none without. */
  start: DayField | undefined;
  end: DayField | undefined;
  onStretch: (row: RowItem, values: Record<string, string>) => void;
}) {
  const { start, end } = input;
  const [held, setHeld] = useState<Held | null>(null);
  const written = () => {
    if (!held?.at || !start || !end) return null;
    const { row, along } = held;
    const { day, down } = held.at;
    return along === "hours" && down !== undefined
      ? stretchedToMinute({ row, day, down, start, end })
      : stretchedToDay({ row, day, start, end });
  };
  const values = written();
  const holding = held !== null;
  const follow = useEffectEvent((x: number, y: number) => {
    const at = pointAt(x, y);
    if (held && at) setHeld({ ...held, at });
  });
  const drop = useEffectEvent(() => {
    setHeld(null);
    if (held && values) input.onStretch(held.row, values);
  });
  useEffect(() => {
    if (!holding) return;
    const listening = new AbortController();
    const { signal } = listening;
    window.addEventListener(
      "pointermove",
      (event) => follow(event.clientX, event.clientY),
      { signal },
    );
    window.addEventListener(
      "pointerup",
      () => {
        drop();
        // The click that ends it is of no day it would choose.
        const stop = (event: MouseEvent) => event.stopPropagation();
        window.addEventListener("click", stop, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", stop, true));
      },
      { signal },
    );
    window.addEventListener("pointercancel", () => setHeld(null), { signal });
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        setHeld(null);
      },
      { capture: true, signal },
    );
    return () => listening.abort();
  }, [holding]);
  return {
    /** The row held, as it would be: the page draws it so. */
    held: held && { row: { ...held.row, ...values }, along: held.along },
    take: (row: RowItem, along: Along) => setHeld({ row, along, at: null }),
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
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        "absolute rounded-sm hover:bg-primary/50 [@media(hover:none)]:hidden",
        along === "days"
          ? "inset-y-0 right-0 w-1.5 cursor-ew-resize"
          : "inset-x-0 bottom-0 h-1.5 cursor-ns-resize",
      )}
    />
  );
}
