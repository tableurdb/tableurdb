/**
 * When a dashboard's figures were read, what reads them again, and what gives
 * them the whole screen (ADR 0304): in the app and on a public link alike.
 */
import { Button, cn, Tooltip } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { CloudOff, Maximize, Minimize, RefreshCw } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useFullScreen, useScreenSwitch } from "../../lib/full-screen";
import { useWhen } from "../../lib/i18n";
import { useToday } from "../views/use-clock";
import { dayOf, READER_DAY } from "../views/view-days";
import { type FiguresStand, figuresRead, isFigure } from "./read-again";

const SHOWN = { type: "active", predicate: isFigure } as const;

/** Whether the page holds figures, and since when they stand. */
function useFigures(): { any: boolean } & FiguresStand {
  const queries = useQueryClient().getQueryCache();
  // Values that compare by themselves, not an object made each time.
  const shown = () => queries.findAll(SHOWN);
  const subscribe = (changed: () => void) => queries.subscribe(changed);
  return {
    any: useSyncExternalStore(subscribe, () => shown().length > 0),
    at: useSyncExternalStore(subscribe, () => figuresRead(shown())?.at ?? null),
    late: useSyncExternalStore(
      subscribe,
      () => figuresRead(shown())?.late ?? "none",
    ),
  };
}

/** A moment as this page says it: its time alone, when it was today. */
function useMoment(at: number | null): { text: string; today: boolean } {
  const when = useWhen();
  const day = useToday(READER_DAY);
  if (at === null) return { text: "", today: false };
  const today = dayOf(new Date(at).toISOString(), READER_DAY) === day;
  return { text: today ? when.clock(at) : when.instant(at), today };
}

/** Since when the figures on the page stand, as they are read. */
export function FiguresReadAt() {
  const { t } = useLingui();
  const { any, at, late } = useFigures();
  const { text, today } = useMoment(at);
  if (!any) return null;
  if (late !== "none") {
    return (
      <Late aloud>
        {at === null
          ? t`Not read yet: the server does not answer.`
          : late === "some"
            ? today
              ? t`Some figures have not been read again since ${{ time: text }}.`
              : t`Some figures have not been read again since ${{ moment: text }}.`
            : late === "all"
              ? today
                ? t`Not read again since ${{ time: text }}.`
                : t`Not read again since ${{ moment: text }}.`
              : today
                ? t`Not read again since ${{ time: text }}: the server does not answer.`
                : t`Not read again since ${{ moment: text }}: the server does not answer.`}
      </Late>
    );
  }
  // Another choice in a filter reads them all: the line keeps its place.
  if (at === null) return <p className="h-4" aria-hidden />;
  return (
    <p className="text-xs text-muted-foreground">
      {today
        ? t`Figures read at ${{ time: text }}`
        : t`Figures read on ${{ moment: text }}`}
    </p>
  );
}

/** Of when the rows are, for a table read from a copy of a client's. */
export function CopyFollowed({ at }: { at: number | string | null }) {
  const { t } = useLingui();
  const when = useWhen();
  if (at === null) return null;
  return (
    <p role="note" className="text-xs text-muted-foreground">
      {t`Figures follow the copy of ${{ date: when.instant(at) }}`}
    </p>
  );
}

/** Said aloud once, by the page: a mark under each figure would say it over. */
function Late({ children, aloud }: { children: string; aloud?: boolean }) {
  return (
    <p
      role={aloud ? "status" : undefined}
      className="flex items-start gap-1 text-xs text-warning"
    >
      <CloudOff className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
      {children}
    </p>
  );
}

/**
 * Under a figure that could not be read again where others were: the line of
 * the page counts it among some, and this says that it is one of them.
 */
export function NotReadSince({
  read,
}: {
  read: { data: unknown; dataUpdatedAt: number; isRefetchError: boolean };
}) {
  const { t } = useLingui();
  const { late } = useFigures();
  const { text, today } = useMoment(read.dataUpdatedAt);
  if (late !== "some" || !read.isRefetchError) return null;
  return (
    <div className="shrink-0 border-t border-border px-3 py-1">
      <Late>
        {today
          ? t`Not read again since ${{ time: text }}.`
          : t`Not read again since ${{ moment: text }}.`}
      </Late>
    </div>
  );
}

/** Reads the figures of the page again, and gives it the whole screen. */
export function FiguresButtons({
  onRead,
  arranging,
}: {
  /** What the page shows beside its figures is read again too. */
  onRead: () => void;
  /** Its figures are being arranged, not read from afar. */
  arranging?: boolean;
}) {
  const { t } = useLingui();
  const client = useQueryClient();
  const { any } = useFigures();
  const fullScreen = useFullScreen();
  const turnScreen = useScreenSwitch();
  const [reading, setReading] = useState(false);
  /** How the last press ended, for a screen reader. */
  const [said, setSaid] = useState("");
  const readAgain = async () => {
    // Pressed twice, what is on its way would be asked for anew.
    if (reading) return;
    setReading(true);
    setSaid("");
    onRead();
    await client.refetchQueries(SHOWN);
    setReading(false);
    // Refused or out of reach: the page says which, and why.
    const missed = client
      .getQueryCache()
      .findAll(SHOWN)
      .some(
        ({ state }) => state.error !== null || state.fetchStatus === "paused",
      );
    setSaid(
      missed
        ? t`Some figures could not be read again.`
        : t`The figures were read again.`,
    );
  };
  const again = t`Read the figures again`;
  const screen = fullScreen ? t`Leave full screen` : t`Full screen`;
  const Screen = fullScreen ? Minimize : Maximize;
  return (
    <>
      <p role="status" className="sr-only">
        {said}
      </p>
      {any ? (
        <Tooltip content={again} side="bottom">
          <Button
            size="icon"
            variant="ghost"
            aria-label={again}
            aria-busy={reading || undefined}
            onClick={() => void readAgain()}
          >
            <RefreshCw
              className={cn("h-4 w-4", reading && "animate-spin")}
              aria-hidden
            />
          </Button>
        </Tooltip>
      ) : null}
      {turnScreen && !arranging ? (
        <Tooltip content={screen} side="bottom">
          <Button
            size="icon"
            variant="ghost"
            aria-label={screen}
            onClick={turnScreen}
          >
            <Screen className="h-4 w-4" aria-hidden />
          </Button>
        </Tooltip>
      ) : null}
    </>
  );
}
