import { plural } from "@lingui/core/macro";
import { type CellValue, ownValue } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { Button, cn, Loading, SkeletonText } from "@tableurdb/ui";
import { useQuery } from "@tanstack/react-query";
import { CalendarOff } from "lucide-react";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useRowDrag, useRowDrop } from "../../lib/drag";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useTableChanges } from "../../lib/realtime";
import { useTRPC } from "../../lib/trpc";
import type { RowItem } from "../../lib/types";
import type { RowsQuery } from "../grid/use-rows";
import type { HeldValue } from "../table/row-writes";
import { LoadFailed } from "../shell/load-failed";
import { useTable } from "../table/table-context";
import { EventChip } from "./calendar-parts";
import { someLeft } from "./undated-rows-model";
import { useRowTitle, useTitleFormat, VIEW_BODY } from "./view-common";

/** Rows the list reads; past them, it says how many there are. */
const LISTED_ROWS = 100;

/** What a view that places rows by a date reads of those that have none. */
export type UndatedRead = {
  tableId: string;
  /** The view's rows without a start; unset while no field places its rows. */
  query: RowsQuery | undefined;
  /** What the view's read comes down to, its stored settings included. */
  asked: string;
  /** The rows the view draws are there: these are read after them. */
  ready: boolean;
  /** Reads the view's rows again, and resolves once they are there. */
  readView: () => Promise<unknown>;
};

/**
 * The rows a calendar or a timeline cannot place: no day is theirs, and
 * nothing said they were there. They are counted in the view's bar, listed
 * beside its days, and given a day by dropping them on it.
 */
export function useUndatedRows(input: UndatedRead) {
  const { tableId, query, asked, ready, readView } = input;
  const api = useTRPC();
  const table = useTable();
  const [open, setOpen] = useState(false);
  // Rows dropped on a day, drawn there until the view has read them.
  const [placing, setPlacing] = useState<readonly RowItem[]>([]);
  const reads = ready && query !== undefined;
  const read = useQuery({
    ...api.rows.read.queryOptions({
      ...query,
      tableId,
      offset: 0,
      limit: LISTED_ROWS,
    }),
    enabled: reads,
  });
  const { data, refetch } = read;
  // A row that left the list has a day now, which the view has not read:
  // it reads the rows it holds, and those of its days when they are asked.
  const readAgain = async () => {
    const { data: now } = await refetch();
    if (data && now && someLeft(data, now)) await readView();
  };
  useTableChanges(reads ? tableId : undefined, readAgain);
  // At once for what the person did themselves: a date typed in the row's
  // panel, a drop undone.
  const saved = table.saveStatus === "saved";
  const onSaved = useEffectEvent(() => {
    if (reads) void readAgain();
  });
  useEffect(() => {
    if (saved) onSaved();
  }, [saved]);
  // Someone else filters the view: the query names the view alone, and does
  // not say it.
  const onAsked = useEffectEvent(() => {
    if (reads) void refetch({ cancelRefetch: false });
  });
  useEffect(() => {
    onAsked();
  }, [asked]);

  const place = async (row: RowItem, values: Record<string, HeldValue>) => {
    setPlacing((rows) => [...rows, { ...row, ...values }]);
    // The view has not read it: what it held is said, for the server to
    // compare with and for "Undo" to put back.
    const seen = Object.fromEntries(
      Object.keys(values).map((name) => [name, ownValue(row, name) ?? null]),
    ) as Record<string, CellValue>;
    const written = await table.carryRow(row.id, values, { seen });
    if (written) await Promise.all([readView(), refetch()]);
    setPlacing((rows) => rows.filter((item) => item.id !== row.id));
  };
  /** Its dates emptied, a row leaves the days and is listed here. */
  const takeOff = async (row: RowItem, values: Record<string, null>) => {
    const seen = Object.fromEntries(
      Object.keys(values).map((name) => {
        const had = ownValue(row, name);
        return [name, typeof had === "string" ? had : null];
      }),
    );
    if (await table.updateCells([{ rowId: row.id, values, seen }])) {
      await Promise.all([readView(), refetch()]);
    }
  };
  const placed = new Set(placing.map((row) => row.id));
  const listed = data?.rows ?? [];
  const rows = listed.filter((row) => !placed.has(row.id));
  return {
    open,
    setOpen,
    /** How many rows have no date, those on their way to a day left out. */
    total: (data?.total ?? listed.length) - (listed.length - rows.length),
    rows,
    loading: reads && read.isLoading,
    error: reads && read.isError ? read.error : null,
    placing,
    place,
    takeOff,
  };
}

type UndatedRows = ReturnType<typeof useUndatedRows>;

/** How many rows have no date, in the view's bar: it lists them, or not. */
export function UndatedButton({ undated }: { undated: UndatedRows }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const narrow = useNarrowScreen();
  const { open, total } = undated;
  if (total <= 0 && !open) return null;
  const label = t`${plural(total, {
    one: "# without a date",
    other: "# without a date",
  })}`;
  return (
    <Button
      size="xs"
      variant={open ? "outline" : "ghost"}
      className="gap-1"
      aria-expanded={open}
      aria-label={narrow ? label : undefined}
      onClick={() => undated.setOpen(!open)}
    >
      <CalendarOff className="h-3.5 w-3.5" aria-hidden />
      {narrow ? formatNumber(total, locale) : label}
    </Button>
  );
}

/** A row of the list: it opens its row, and is carried to a day. */
function UndatedRow(props: {
  row: RowItem;
  label: string;
  draggable: boolean;
  tint: string | undefined;
  format: string;
}) {
  const table = useTable();
  // By mouse or touch; from the keyboard, the date is given in the record.
  const { dragProps, isDragging } = useRowDrag(
    props.row.id,
    props.label,
    props.draggable,
  );
  return (
    <EventChip
      {...dragProps}
      label={props.label}
      time=""
      part={undefined}
      tint={props.tint}
      format={props.format}
      style={isDragging ? { opacity: 0.5 } : undefined}
      onClick={() => table.openRecord(props.row.id)}
    />
  );
}

/** The list as a place to carry a row of the days, which loses its dates. */
export type TakesOff = {
  /** Any row of the days may be dropped here, which the list says. */
  offered: boolean;
  /** Where the list is, for a view that carries its rows by itself. */
  ref?: RefObject<HTMLElement | null>;
  /** Such a view holds a row over it. */
  lit?: boolean;
  /** What a row dropped here becomes, for one that is dragged and dropped. */
  drop?: {
    /** Whether it is a row of the days, whose dates may all be emptied. */
    takes: (rowId: string) => boolean;
    onTake: (rowId: string) => void;
  };
};

/**
 * The rows without a date, beside the days of the view; on a phone, in
 * their place.
 */
export function UndatedList({
  undated,
  titleColumn,
  movable,
  tintOf,
  off,
}: {
  undated: UndatedRows;
  titleColumn: string | undefined;
  /** Whether the reader may give the row its date by dropping it on a day. */
  movable: (row: RowItem) => boolean;
  tintOf: ((row: RowItem) => string | undefined) | undefined;
  /** Unset where no row is carried here. */
  off: TakesOff | undefined;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const ownRef = useRef<HTMLElement>(null);
  const ref = off?.ref ?? ownRef;
  const [over, setOver] = useState(false);
  const drop = off?.drop;
  const { dropProps } = useRowDrop(
    ref,
    (rowId) => {
      if (drop?.takes(rowId)) drop.onTake(rowId);
    },
    {
      enabled: drop !== undefined,
      onOver: (at) =>
        setOver(at?.carried ? drop?.takes(at.carried.rowId) === true : false),
    },
  );
  const narrow = useNarrowScreen();
  const title = useRowTitle(titleColumn);
  const titleFormat = useTitleFormat(titleColumn);
  const { rows } = undated;
  const shown = formatNumber(rows.length, locale);
  const total = formatNumber(undated.total, locale);
  return (
    <section
      {...dropProps}
      ref={ref}
      aria-label={t`Rows without a date`}
      className={cn(
        "flex flex-col gap-1.5 overflow-y-auto px-3 py-2",
        over || off?.lit ? "bg-selection" : "bg-card",
        narrow ? VIEW_BODY : "w-56 shrink-0 border-l border-border",
      )}
    >
      <h2 className="text-xs font-semibold">{t`Rows without a date`}</h2>
      {undated.loading ? (
        <Loading>
          <SkeletonText lines={3} />
        </Loading>
      ) : null}
      {undated.error ? <LoadFailed error={undated.error} part /> : null}
      {!undated.loading && !undated.error && undated.total <= 0 ? (
        <p className="text-xs text-muted-foreground">
          {t`No row without a date.`}
        </p>
      ) : null}
      {!narrow && rows.some(movable) ? (
        <p className="text-xs text-muted-foreground">
          {t`Drop a row on a day, or open it to give it a date.`}
        </p>
      ) : null}
      {!narrow && off?.offered ? (
        <p className="text-xs text-muted-foreground">
          {t`A row dropped here loses its dates.`}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.id}>
            <UndatedRow
              row={row}
              label={title(row)}
              draggable={movable(row)}
              tint={tintOf?.(row)}
              format={titleFormat(row)}
            />
          </li>
        ))}
      </ul>
      {undated.total > rows.length ? (
        <p className="text-micro text-muted-foreground">
          {t`The first ${shown} of ${total} rows`}
        </p>
      ) : null}
    </section>
  );
}
