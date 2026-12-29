import { Button, Popover, PopoverContent, PopoverTrigger } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useLayoutEffect, useState, type CSSProperties } from "react";
import { useFoldedNavigation } from "../../lib/narrow-screen";
import { finishProductTour, productTourDone } from "../../lib/product-tour";

type StepId = "sidebar" | "views" | "filter" | "rows" | "command";

const STEPS: StepId[] = ["sidebar", "views", "filter", "rows", "command"];
const STEP_COUNT = STEPS.length;

/**
 * Prefer the named anchor when it is on screen; otherwise the navigation
 * menu button (a phone keeps bases and search behind it).
 */
function resolveAnchor(id: StepId, folded: boolean): string {
  if (!folded) return id;
  if (id === "sidebar" || id === "command") {
    const preferred = document.querySelector(`[data-tour-anchor="${id}"]`);
    if (preferred && isOnScreen(preferred)) return id;
    return "nav-menu";
  }
  return id;
}

function isOnScreen(element: Element): boolean {
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0;
}

type Box = Pick<DOMRect, "top" | "left" | "width" | "height">;

/** What a step's card takes under its anchor, its longest text included. */
const CARD_ROOM = 240;
const SHORTEST_RING = 48;

/**
 * What the ring goes round. The navigation and the rows go down to the
 * window's end: the ring stops where the card needs the room, which would
 * otherwise be cut to what is left above them.
 */
function readAnchorBox(anchorId: string): Box | null {
  const element = document.querySelector(`[data-tour-anchor="${anchorId}"]`);
  if (!element || !isOnScreen(element)) return null;
  const { top, left, width, height } = element.getBoundingClientRect();
  const free = window.innerHeight - top - CARD_ROOM;
  return {
    top,
    left,
    width,
    height: Math.min(height, Math.max(free, SHORTEST_RING)),
  };
}

function sameBox(a: Box | null, b: Box | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.top === b.top &&
    a.left === b.left &&
    a.width === b.width &&
    a.height === b.height
  );
}

/**
 * A short first visit of the product chrome, once the table has rows.
 * Grid tips stay hidden while it runs; Skip, Finish, Escape or a click
 * elsewhere keep it done in this browser. Each step is a popover next to
 * its anchor, which closes on Escape and outside clicks as every popover
 * does.
 */
export function ProductTour({ onFinished }: { onFinished: () => void }) {
  const { t } = useLingui();
  const folded = useFoldedNavigation();
  const [active, setActive] = useState(() => !productTourDone());
  const [step, setStep] = useState(0);
  const [box, setBox] = useState<Box | null>(null);

  const stepId = STEPS[step] ?? "sidebar";
  const anchorId = active ? resolveAnchor(stepId, folded) : null;
  const viaMenu = anchorId === "nav-menu";

  function finish() {
    finishProductTour();
    setActive(false);
    onFinished();
  }

  useLayoutEffect(() => {
    if (!active || !anchorId) return;
    let cancelled = false;
    const update = () => {
      if (cancelled) return;
      // The anchor is read again four times a second, as a layout can move
      // without a resize or a scroll; an unchanged box draws nothing.
      const next = readAnchorBox(anchorId);
      setBox((current) => (sameBox(current, next) ? current : next));
    };
    const frame = window.requestAnimationFrame(update);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const timer = window.setInterval(update, 250);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      window.clearInterval(timer);
    };
  }, [active, anchorId]);

  let title = t`Your bases`;
  let body = t`Your bases and tables live here. Pin the ones you open often.`;
  if (stepId === "sidebar" && viaMenu) {
    body = t`Open the navigation to reach your bases and tables.`;
  } else if (stepId === "views") {
    title = t`Views`;
    body = t`Switch how you look at the rows: grid, form, kanban, and more.`;
  } else if (stepId === "filter") {
    title = t`Filter and search`;
    body = t`Narrow what the view shows with a filter, or search for a value.`;
  } else if (stepId === "rows") {
    title = t`Open a row`;
    body = folded
      ? t`Tap a card to open the row, with its fields, comments, and history.`
      : t`Press Space, or open a row, for its fields, comments, and history.`;
  } else if (stepId === "command") {
    title = t`Jump anywhere`;
    body = viaMenu
      ? t`Open the navigation, then Search, to jump to a base or a table. Press ? for every shortcut.`
      : t`Search jumps to a base or a table. Press ? for every shortcut.`;
  }

  if (!active) return null;

  const ring: CSSProperties | undefined = box
    ? {
        top: box.top - 4,
        left: box.left - 4,
        width: box.width + 8,
        height: box.height + 8,
      }
    : undefined;

  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) finish();
      }}
    >
      <PopoverTrigger>
        <button
          type="button"
          data-tour-ring
          className="pointer-events-none fixed z-menu rounded-md outline-2 outline-offset-2 outline-primary"
          style={
            ring ?? {
              top: 12,
              left: 12,
              width: 1,
              height: 1,
            }
          }
          aria-hidden
          tabIndex={-1}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 max-w-[min(20rem,calc(100vw-1.5rem))]"
        aria-label={t`Product tour`}
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2">
            <h2 className="text-sm font-medium">{title}</h2>
            <span className="shrink-0 text-xs text-muted-foreground">
              {t`${step + 1} of ${STEP_COUNT}`}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">{body}</p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button size="sm" variant="ghost" onClick={finish}>
              {t`Skip`}
            </Button>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={step === 0}
                onClick={() => setStep((current) => Math.max(0, current - 1))}
              >
                {t`Back`}
              </Button>
              {step + 1 >= STEP_COUNT ? (
                <Button size="sm" onClick={finish}>
                  {t`Finish`}
                </Button>
              ) : (
                <Button
                  size="sm"
                  onClick={() =>
                    setStep((current) => Math.min(STEP_COUNT - 1, current + 1))
                  }
                >
                  {t`Next`}
                </Button>
              )}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
