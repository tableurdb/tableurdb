import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { passes, unreached } from "../../lib/errors";
import { useChannel } from "../../lib/realtime";
import type { ServerMessage } from "../../lib/realtime-connection";
import { trpc, type RouterInputs } from "../../lib/trpc";
import type { RowItem } from "../../lib/types";
import { ceilingOf, ownValue } from "@tableurdb/core";
import { groupPath } from "./group-layout";

const PAGE_SIZE = 100;
/** A page that failed is asked again no sooner than this. */
const RETRY_AFTER_MS = 5_000;
/** A read that got no answer is asked once more, this long after. */
const UNREACHED_AGAIN_MS = 1_000;
/**
 * Changes made elsewhere are re-read once per burst: this long after the
 * first one, plus a random part so the tabs of a table do not all ask at
 * the same instant.
 */
const RELOAD_DELAY_MS = 300;
const RELOAD_SPREAD_MS = 200;
/** Rows changed elsewhere are re-read together, this long after the first. */
const ROWS_DELAY_MS = 150;
/** A change is heard of no later than this after it is made, as a rule. */
const HEARD_WITHIN_MS = 1_000;
/** More changed rows than one read takes: the loaded pages are re-read. */
const MAX_ROWS_PER_READ = 500;
/** As many rows as a read can be kept to (`rowsReadInputSchema`). */
const MAX_ROWS_NAMED = ceilingOf("read.rows_per_page");

type ReadInput = RouterInputs["rows"]["read"];

export type RowsQuery = Omit<
  ReadInput,
  "offset" | "limit" | "tableId" | "timeZone" | "withGroups"
>;

/** Every group of a grouped read, and where its rows start when known. */
export type Groups = Array<{
  keys: unknown[];
  depth: number;
  count: number;
  start?: number;
}>;

/**
 * How a view reads its rows: page after page as it scrolls; the same,
 * with where each group starts (a grouped grid) or each stack (a kanban);
 * or one page of up to 1000 rows (the views that lay out what they hold on
 * the client).
 */
export type RowsLayout = "pages" | "grouped" | "stacks" | "onePage";

/**
 * The fields that say where a view has a row (`by`; under a search any may),
 * and what is read again once one of them has changed: the pages, for a row that
 * goes where it now belongs ("goes"); the pages too where the view places its
 * rows by itself, for what someone else changed ("placed"); the count of each
 * group alone, for a row that stays in sight ("counted"); nothing where no
 * change moves a row ("stays"). One changed here that the pages do not hold may
 * come in, by an undo for one: they are read again for it in every view that
 * names such a field.
 *
 * `across` are the fields its other rows are worked out from. Where a row goes,
 * they are among `by`; elsewhere the rows in sight are read again, each in its
 * place, and the others once they come there.
 */
export type Standing = {
  by: readonly string[] | "any";
  how: "goes" | "placed" | "counted" | "stays";
  across?: readonly string[];
};

/**
 * Asks for rows, and once more when no answer came: a laptop that goes
 * from one network to another loses what it had asked, and is answered a
 * moment later. The page's other reads do the same (`retry`,
 * `lib/trpc.ts`). What the server says, a refusal or a read too long, is
 * its answer, and is not asked again. `dropped` says that nobody waits
 * for these rows any more.
 */
async function askedAgain<T>(
  ask: () => Promise<T>,
  dropped: () => boolean,
): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!unreached(error) || dropped()) throw error;
    await new Promise((resolve) => setTimeout(resolve, UNREACHED_AGAIN_MS));
    if (dropped()) throw error;
    return ask();
  }
}

/**
 * The row open beside the view while no page holds it: opened by its link
 * far from what is read, or gone from what the view shows.
 */
export type RowApart = {
  rowId: string;
  /** As last read, and as changed here since. */
  row: RowItem | undefined;
  /**
   * Why there is no row: its first read is under way or failed, the reader
   * has no such row, or the one that was shown is there no more.
   */
  lacks?: "reading" | "failed" | "missing" | "gone";
  error?: unknown;
};

/** What rendering reads; a new object whenever a loaded row changes. */
type Snapshot = {
  total: number;
  /** True while a large client table's total is its engine's estimate. */
  totalEstimated: boolean;
  loading: boolean;
  /**
   * Why the first page could not be read, and no row is shown; cleared by
   * a refresh.
   */
  error: unknown;
  /**
   * Why a page further down could not be read, or any page read again,
   * while the rows already shown stay; cleared when that page is read, or
   * by a refresh.
   */
  moreError: unknown;
  /** Beside `moreError`: every row is there, as it was last read. */
  outdated: boolean;
  version: number;
  groups: Groups;
  /**
   * The groups as counted since, once a row has changed where it stands: it
   * stays in sight among those of the group it was in.
   */
  recounted: Groups | null;
  /**
   * Why the view's filter cannot be applied, if it cannot: it shows no
   * rows until fixed. `unreadable`: its settings no longer read; `gone`: it
   * names a field in the trash or deleted; `changed`: a field it names no
   * longer takes what it compares.
   */
  viewFilterBroken: ViewFilterFault | undefined;
  /**
   * What the view settles by a field hidden from who reads it, which reads as
   * empty to them: the rows it keeps, or their order and groups.
   */
  hiddenReading: "filter" | "order" | "place" | undefined;
  /** The row kept (`keep`), while no page holds it. */
  apart: RowApart | null;
};

/** Why a view's filter cannot be applied (`rows.read`). */
type ViewFilterFault = "unreadable" | "gone" | "changed";

export type RowsState = Snapshot & {
  /** What was asked: another search, filter, or sort is another reading. */
  reading: string;
  rowAt: (index: number) => RowItem | undefined;
  ensure: (start: number, end: number) => void;
  refresh: () => void;
  /** The same, for what waits until the rows are there. */
  readAgain: () => Promise<unknown>;
  /** Resolves once the last reading of every page has answered. */
  readsEnd: () => Promise<void>;
  /** Reloads the pages loaded, once for a burst of changes others made. */
  refreshSoon: () => void;
  /** Rows currently loaded, in order, for selection math and clipboard. */
  loadedRows: () => RowItem[];
  /** Loads the index range, then resolves once every row in it is present. */
  waitFor: (start: number, end: number) => Promise<boolean>;
  patchLocal: (rowId: string, values: Record<string, unknown>) => void;
  /**
   * Says an edit of these rows is being saved; call what it returns once
   * the save has answered, then `readEdited`. Reads made meanwhile do not
   * replace the rows.
   */
  holdRows: (rowIds: readonly string[]) => () => void;
  /**
   * Reads what a change of these rows made here, saved or refused, may have
   * touched: the rows alone, or the pages where it moved one of them, as it does
   * when they are `carried`.
   */
  readEdited: (rowIds: string[], carried?: boolean) => Promise<void>;
  /**
   * Keeps every row where it is until what it returns is called: the pages are
   * then read again, if a change asked for it meanwhile.
   */
  holdPlaces: () => () => void;
  /**
   * Follows the row open beside the view as those of the pages are, even
   * where no page holds it (`apart`); null once none is open.
   */
  keep: (rowId: string | null) => void;
  /** Where a loaded row stands in the view; undefined if none is loaded. */
  indexOfRow: (rowId: string) => number | undefined;
  /** Where those of these rows stand that are loaded, all found at once. */
  indexesOf: (rowIds: ReadonlySet<string>) => Map<string, number>;
  /**
   * Where a row stands in the view, asked of the server when no page holds
   * it; null when the view leaves it out, undefined when it reads something
   * else by then, or that cannot be told.
   */
  placeOf: (rowId: string) => Promise<number | null | undefined>;
  /**
   * Which of these rows the view shows, the others being left out by its
   * filter or by what is searched; undefined as above.
   */
  shownAmong: (
    rowIds: readonly string[],
  ) => Promise<ReadonlySet<string> | undefined>;
  /** Whether the row still exists; undefined when that cannot be told. */
  rowExists: (rowId: string) => Promise<boolean | undefined>;
  /** Counts a large client table's rows exactly. */
  countExactly: () => Promise<void>;
};

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * The groups counted anew. A count stops at a ceiling, whichever groups it has
 * come to: one it does not name is then not known to be empty, and keeps the
 * count it had.
 */
export function countedAgain(had: Groups, now: Groups): Groups {
  if (now.length < ceilingOf("read.groups")) return now;
  const pathOf = ({ keys, depth }: Groups[number]) =>
    groupPath(keys.slice(0, depth));
  const named = new Set(now.map(pathOf));
  return [...now, ...had.filter((group) => !named.has(pathOf(group)))];
}

/** The kept row once a read finds none: gone, if it had been shown. */
const without = ({ rowId, row, lacks }: RowApart): RowApart => ({
  rowId,
  row: undefined,
  lacks: row || lacks === "gone" ? "gone" : "missing",
});

/**
 * The loaded pages of one query on one table, outside React: pages arrive
 * and change without a render each, and components read a snapshot. A
 * new query gets a new store; a closed one drops the pages still coming.
 */
export class RowPages {
  private pages = new Map<number, RowItem[]>();
  /** The read under way for each page, by its number in `asked`. */
  private readonly inflight = new Map<number, number>();
  /** How many times each page was asked: only its last read is kept. */
  private readonly asked = new Map<number, number>();
  /** The last reading of every page, over or not. */
  private lastReading: Promise<unknown> = Promise.resolve();
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;
  private reloading = false;
  private reloadAgain = false;
  private rowsTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly changedRows = new Set<string>();
  /**
   * The rows whose change was heard of while pages were under way: which of
   * those have read it cannot be told, and they are looked at again after.
   */
  private readonly late = new Set<string>();
  /** The pages as they were before those under way were asked. */
  private asBefore = new Map<number, RowItem[]>();
  /** The count of the groups under way, one at a time. */
  private counting: AbortController | undefined;
  private countTimer: ReturnType<typeof setTimeout> | undefined;
  private countAgain = false;
  /**
   * Counts the reads begun and the edits made, to tell which came first: what
   * a read gives is as old as its beginning.
   */
  private clock = 0;
  /** When the groups were last counted apart. */
  private countedAt = 0;
  /** When each page last failed: it is not asked again at once. */
  private readonly failed = new Map<number, number>();
  private readonly listeners = new Set<() => void>();
  private snapshot: Snapshot = {
    total: 0,
    totalEstimated: false,
    loading: true,
    error: null,
    moreError: null,
    outdated: false,
    version: 0,
    groups: [],
    recounted: null,
    viewFilterBroken: undefined,
    hiddenReading: undefined,
    apart: null,
  };
  private open = false;
  /** Tells the reads under way that nobody waits for them any more. */
  private left = new AbortController();
  /** The row open beside the view, whether a page holds it or not. */
  private kept: string | null = null;
  /**
   * Each row as last read or edited here, and when. A read begun before does
   * not replace it, on whichever page it brings the row: the edit's own read
   * brings what is stored.
   */
  private readonly known = new Map<
    string,
    { at: number; row: RowItem | undefined }
  >();

  /**
   * Rows whose edit is being saved, with how many saves are under way. A
   * read made meanwhile may see the row as it was before the save: it is
   * not taken, or a panel still open would start its next change from the
   * older value and save over the first.
   */
  private readonly saving = new Map<string, number>();
  /** Those whose place a change made here may have changed, not read since. */
  private readonly adrift = new Set<string>();
  /** Those changed here in what other rows are worked out from, as much. */
  private readonly told = new Set<string>();
  /**
   * The pages that may say what a row changed since was, and when it was heard
   * of: a read begun later is right. Those under way may too.
   */
  private readonly behind = new Map<number, number>();
  /** When each page was first there. */
  private readonly came = new Map<number, number>();
  /** The pages in sight: those of the rows asked for together (`ensure`). */
  private readonly inSight = new Set([0]);
  private asking = false;
  /** The reading of those in sight that are behind, one at a time. */
  private catchTimer: ReturnType<typeof setTimeout> | undefined;
  private catching = false;
  private catchAgain = false;
  /**
   * That reading found one changed. It is told of once the change is heard, as
   * any is: a value that never reads twice the same would have it go on for ever.
   */
  private foundChanged = false;
  private standing: Standing | undefined;

  /** What keeps every row where it is (`holdPlaces`). */
  private holding = 0;
  /** The read of the pages that waits for it, and what begins it. */
  private held: { read: Promise<unknown>; begin: () => void } | undefined;
  /** Whether the last reading of every page has changed one yet. */
  private taken = false;

  private tick(): number {
    this.clock += 1;
    return this.clock;
  }

  /** A row as it is shown, or was before the pages being read dropped it. */
  private lastSeen(rowId: string): RowItem | undefined {
    return this.known.get(rowId)?.row ?? this.rowNow(rowId);
  }

  /** `fresh`, from a read begun `at`, unless the row is known from later. */
  private settled(fresh: RowItem, at: number): RowItem {
    const known = this.known.get(fresh.id);
    if (known?.row && this.saving.has(fresh.id)) {
      // Set aside, it is what the rows read with it were worked out from.
      if (this.moved(fresh, known.row)) this.adrift.add(fresh.id);
      if (this.tells(fresh, known.row)) this.told.add(fresh.id);
      return known.row;
    }
    if (known?.row && known.at > at) return known.row;
    this.known.set(fresh.id, { at, row: fresh });
    return fresh;
  }

  constructor(
    readonly key: string,
    private readonly tableId: string,
    private readonly query: RowsQuery,
    readonly pageSize: number,
    /** What the first page says of the groups; the next ones say nothing. */
    private readonly groups: "none" | "starts" = "none",
    /** The store it takes the place of: the row open beside stays open. */
    before?: RowPages,
  ) {
    if (before?.tableId === tableId && before.kept !== null) {
      this.kept = before.kept;
      this.snapshot = {
        ...this.snapshot,
        apart: this.apartNow(before.keptRow()),
      };
    }
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = () => this.snapshot;

  private tell(change: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.listeners) listener();
  }

  /** Tells that a row of the pages changed: the summaries are read again. */
  private publish(change: Partial<Omit<Snapshot, "version">> = {}) {
    this.tell({ ...change, version: this.snapshot.version + 1 });
  }

  /** Those of these rows that a page holds. */
  private onPages(rowIds: readonly string[]): string[] {
    const wanted = new Set(rowIds);
    const found = new Set<string>();
    for (const rows of this.pages.values())
      for (const { id } of rows) if (wanted.has(id)) found.add(id);
    return rowIds.filter((id) => found.has(id));
  }

  /**
   * Whether the pages may not say what one of these rows was before it changed:
   * none holds it, or one that has just come, and may have been read since.
   */
  private unknown(rowIds: readonly string[]): boolean {
    const now = Date.now();
    const before = [...this.pages].filter(
      ([page]) => now - (this.came.get(page) ?? 0) > HEARD_WITHIN_MS,
    );
    const known = new Set(
      before.flatMap(([, rows]) => rows.map(({ id }) => id)),
    );
    return rowIds.some((id) => !known.has(id));
  }

  /** Says what a change of a row may move, and what is then read again. */
  readonly stand = (standing: Standing | undefined) => {
    this.standing = standing;
  };

  /** Whether a row no longer stands where it did, as far as can be told. */
  private moved(now: RowItem, was: RowItem): boolean {
    const by = this.standing?.by ?? [];
    return by === "any" || differs(by, now, was);
  }

  /** Whether other rows are worked out from what has changed in a row. */
  private tells(now: RowItem, was: RowItem): boolean {
    return differs(this.standing?.across ?? [], now, was);
  }

  /** Whether a page holds one of these rows. */
  private paged(rowIds: ReadonlySet<string>): boolean {
    return [...this.pages.values()].some((rows) =>
      rows.some((row) => rowIds.has(row.id)),
    );
  }

  /** A row as a page holds it, or as it is open beside the view. */
  private rowNow(rowId: string): RowItem | undefined {
    const index = this.indexOfRow(rowId);
    if (index !== undefined) return this.rowAt(index);
    const { apart } = this.snapshot;
    return apart?.rowId === rowId ? apart.row : undefined;
  }

  /** The row open beside the view, as it is shown. */
  private keptRow(): RowItem | undefined {
    if (this.snapshot.apart) return this.snapshot.apart.row;
    const index = this.kept === null ? undefined : this.indexOfRow(this.kept);
    return index === undefined ? undefined : this.rowAt(index);
  }

  /** The kept row by itself, `last` as it was shown; null if a page has it. */
  private apartNow(last: RowItem | undefined): RowApart | null {
    const { kept } = this;
    if (kept === null || this.paged(new Set([kept]))) return null;
    const { apart } = this.snapshot;
    if (apart?.rowId === kept) return apart;
    return last
      ? { rowId: kept, row: last }
      : { rowId: kept, row: undefined, lacks: "reading" };
  }

  /** Reads the kept row by itself, if no page holds it. */
  private async readApart() {
    const { apart } = this.snapshot;
    if (this.open && apart) await this.readRows([apart.rowId]);
  }

  readonly keep = (rowId: string | null) => {
    if (this.kept === rowId) return;
    this.kept = rowId;
    const apart = this.apartNow(undefined);
    if (apart === this.snapshot.apart) return;
    this.tell({ apart });
    void this.readApart();
  };

  /** Starts loading; called again after a close, as Strict Mode does. */
  start() {
    this.open = true;
    this.left = new AbortController();
    void this.fetchPage(0);
    void this.readApart();
  }

  close() {
    this.open = false;
    this.forgetChanges();
    this.dropCount();
    // What it was reading is given up, on the server too: a filter typed on
    // a large table would leave a count behind it at each stop.
    this.left.abort();
    this.inflight.clear();
  }

  /** Asks no more for what changed until now: it is read, or nobody waits. */
  private forgetChanges() {
    clearTimeout(this.reloadTimer);
    clearTimeout(this.rowsTimer);
    clearTimeout(this.catchTimer);
    this.reloadTimer = undefined;
    this.rowsTimer = undefined;
    this.catchTimer = undefined;
    this.reloadAgain = false;
    this.changedRows.clear();
    this.late.clear();
  }

  /** Read after an await: the store may have closed meanwhile. */
  private closed(): boolean {
    return !this.open;
  }

  /**
   * Reads one page. `again` asks for it even while a read of it is under
   * way, which may have begun before the change that calls for this one;
   * the answer of the older read is then dropped, whenever it arrives, unless
   * it is the first of its page: as old as the pages shown beside it, it stands
   * there until they are all read anew.
   */
  private async fetchPage(page: number, again = false) {
    if (!this.open || (this.inflight.has(page) && !again)) return;
    const ticket = (this.asked.get(page) ?? 0) + 1;
    this.asked.set(page, ticket);
    if (this.inflight.size === 0) this.asBefore = new Map(this.pages);
    this.inflight.set(page, ticket);
    const at = this.tick();
    // The first page counts the groups itself.
    if (page === 0) this.dropCount();
    const superseded = () => this.asked.get(page) !== ticket;
    try {
      // The first page counts the rows; the next ones need not.
      const result = await askedAgain(
        () =>
          trpc.rows.read.query(
            {
              ...this.query,
              tableId: this.tableId,
              offset: page * this.pageSize,
              limit: this.pageSize,
              timeZone: TIME_ZONE,
              withTotal: page === 0,
              withGroups: page === 0 ? this.groups : "none",
            },
            { signal: this.left.signal },
          ),
        () => this.closed() || superseded(),
      );
      if (this.closed()) return;
      if (superseded() && (again || this.taken || this.pages.has(page))) return;
      if (again && this.holding > 0 && !this.taken) {
        // Every row is to stay where it is since this was asked. A page not
        // read before has none to keep.
        void this.readAgain();
        if (this.pages.has(page)) return;
      } else if (again) this.taken = true;
      this.failed.delete(page);
      if ((this.behind.get(page) ?? 0) < at) this.behind.delete(page);
      const kept = this.keptRow();
      if (!this.pages.has(page)) this.came.set(page, Date.now());
      this.pages.set(
        page,
        result.rows.map((row) => this.settled(row, at)),
      );
      let total = result.total ?? this.snapshot.total;
      let estimated =
        result.total === null
          ? this.snapshot.totalEstimated
          : result.totalEstimated;
      const end = page * this.pageSize + result.rows.length;
      if (page > 0 && result.rows.length === 0) {
        // Past the end: the table stops before this page, at its edge only
        // when the page before it is full. Rows deleted leave several such
        // pages, and the last to answer does not say where the end is.
        this.pages.delete(page);
        total = Math.min(total, end);
        if (this.pages.get(page - 1)?.length === this.pageSize) {
          estimated = false;
        }
      } else if (result.rows.length < this.pageSize) {
        // A short page is the end of the table: the total is known.
        total = end;
        estimated = false;
      } else if (estimated && end >= total) {
        // An estimate fell short: there is at least one page more.
        total = end + this.pageSize;
      }
      const apart = this.apartNow(kept);
      const left = apart !== null && apart !== this.snapshot.apart;
      this.publish({
        apart,
        total,
        totalEstimated: estimated,
        loading: false,
        error: null,
        moreError: this.laterFailure(),
        ...(page === 0
          ? {
              groups: result.groups,
              // Counted since it was asked, they stay so.
              recounted: this.countedAt > at ? this.snapshot.recounted : null,
              viewFilterBroken: result.viewFilterBroken,
              hiddenReading: result.hiddenReading,
            }
          : {}),
      });
      if (left) void this.readApart();
    } catch (error) {
      // A client's database may refuse or time out: the view says so and
      // offers to try again, rather than waiting for ever.
      if (this.closed() || superseded()) return;
      // Rows read before a server that restarts, or a network that drops,
      // are still what the person works on.
      const stays = page > 0 || (this.pages.has(0) && passes(error));
      if (stays && this.pages.size > 0) this.sayUnread([page], error);
      else {
        this.failed.set(page, Date.now());
        this.publish({ loading: false, error });
      }
    } finally {
      if (this.inflight.get(page) === ticket) {
        this.inflight.delete(page);
        if (this.inflight.size === 0) this.lookAgain();
        // Asked before a change of which it may say nothing.
        if (this.behind.has(page)) this.catchUpSoon();
      }
    }
  }

  /**
   * Rows already shown stay; the view says that the rest did not come, or that
   * these are not read anew, and offers to try again.
   */
  private sayUnread(pages: readonly number[], error: unknown) {
    for (const page of pages) {
      this.failed.set(page, Date.now());
      this.behind.delete(page);
    }
    const outdated = [...this.failed.keys()].every((page) =>
      this.pages.has(page),
    );
    this.publish({ moreError: error, outdated });
  }

  /** Looks at the rows that changed while the pages were being read. */
  private lookAgain() {
    const ids = [...this.late];
    const before = [...this.asBefore.values()];
    this.late.clear();
    this.asBefore.clear();
    this.forgetRows();
    if (ids.length === 0) return;
    const since = new Map(before.flat().map((row) => [row.id, row]));
    void this.seeChanged(ids, since);
  }

  /**
   * Lets go of what is known of rows no page holds any more, once they may be
   * as many as those held: looked for after each page, they would make each
   * one cost more than the one before.
   */
  private forgetRows() {
    if (this.known.size <= 2 * this.pages.size * this.pageSize) return;
    const shown = new Set(this.loadedRows().map((row) => row.id));
    for (const id of this.known.keys())
      if (!shown.has(id) && !this.saving.has(id) && id !== this.kept)
        this.known.delete(id);
  }

  /** The pages that hold the rows from one place to another. */
  private pagesOf(start: number, end: number): number[] {
    const first = Math.max(0, Math.floor(start / this.pageSize));
    const last = Math.max(first, Math.floor(Math.max(end, 0) / this.pageSize));
    return Array.from({ length: last - first + 1 }, (_, at) => first + at);
  }

  readonly ensure = (start: number, end: number) => {
    // A view asks for what it draws run by run, in one go (`useRowsInView`).
    if (!this.asking) {
      this.asking = true;
      this.inSight.clear();
      queueMicrotask(() => {
        this.asking = false;
      });
    }
    const pages = this.pagesOf(start, end);
    for (const page of pages) this.inSight.add(page);
    this.ask(pages);
    if (pages.some((page) => this.behind.has(page))) this.catchUpSoon();
  };

  /** Asks for those of these pages that are not read, nor under way. */
  private ask(pages: readonly number[]) {
    // A read that failed waits for "try again", or a few seconds for a
    // page further down: rendering never asks again in a loop.
    if (this.snapshot.error) return;
    const now = Date.now();
    for (const page of pages) {
      if (
        !this.pages.has(page) &&
        now - (this.failed.get(page) ?? 0) > RETRY_AFTER_MS &&
        page * this.pageSize < Math.max(this.snapshot.total, 1)
      ) {
        void this.fetchPage(page);
      }
    }
  }

  /**
   * Asks for the range, then waits until each index in it has a row, which says
   * what was so when this was asked.
   */
  readonly waitFor = async (start: number, end: number): Promise<boolean> => {
    const deadline = Date.now() + 10_000;
    let caughtUp = false;
    while (Date.now() < deadline) {
      if (this.closed() || this.snapshot.error) return false;
      // First page still on the way: we do not yet know how many rows exist.
      if (this.snapshot.loading && this.pages.size === 0) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        continue;
      }
      if (this.snapshot.total === 0) return true;
      const last = Math.min(end, this.snapshot.total - 1);
      if (last < start) return true;
      const pages = this.pagesOf(start, last);
      this.ask(pages);
      let ready = true;
      for (let index = start; index <= last; index += 1) {
        if (!this.rowAt(index)) {
          ready = false;
          break;
        }
      }
      if (ready && caughtUp) return true;
      if (ready) {
        caughtUp = true;
        await this.catchUp(pages);
      } else await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return false;
  };

  /** Why a page that failed did, while one still has. */
  private laterFailure(): unknown {
    return this.failed.size > 0 ? this.snapshot.moreError : null;
  }

  /**
   * Reads again every page already loaded, and the kept row where none
   * holds it; resolves when all answered. What changed until now is read
   * with them. While every row is to stay where it is, this waits.
   */
  readonly readAgain = (): Promise<unknown> => {
    if (this.holding > 0) {
      if (!this.held) {
        let begin = () => {};
        const read = new Promise<void>((resolve) => {
          begin = resolve;
        }).then(() => (this.open ? this.readAgain() : undefined));
        this.held = { read, begin };
      }
      this.lastReading = this.held.read;
      return this.held.read;
    }
    this.forgetChanges();
    this.taken = false;
    const again = [
      ...new Set([
        ...this.pages.keys(),
        ...this.failed.keys(),
        ...this.inflight.keys(),
      ]),
    ];
    this.failed.clear();
    this.asBefore = new Map(this.pages);
    if (this.snapshot.error || this.snapshot.moreError) {
      this.publish({
        ...(this.snapshot.error ? { loading: true, error: null } : {}),
        moreError: null,
      });
    }
    const pages = again.length > 0 ? again : [0];
    this.lastReading = Promise.all([
      this.readApart(),
      ...pages.map((page) => this.fetchPage(page, true)),
    ]);
    return this.lastReading;
  };

  readonly readsEnd = async (): Promise<void> => {
    // One asked meanwhile takes the place of the one waited for.
    let waited: Promise<unknown> | undefined;
    while (waited !== this.lastReading) {
      waited = this.lastReading;
      await waited;
    }
  };

  /** Reloads the pages already loaded, now: what the person just did. */
  readonly refresh = () => {
    void this.readAgain();
  };

  /**
   * Others changed the table: reload, once for a burst of changes. A
   * script that writes ten rows a second makes each open tab read again
   * when the burst pauses or its last reload has answered, not ten times
   * a second; a change that lands during a reload calls for one more.
   */
  readonly refreshSoon = () => {
    if (!this.open) return;
    if (this.reloading) {
      this.reloadAgain = true;
      return;
    }
    if (this.reloadTimer !== undefined) return;
    this.reloadTimer = setTimeout(
      () => {
        this.reloadTimer = undefined;
        void this.reload();
      },
      RELOAD_DELAY_MS + Math.random() * RELOAD_SPREAD_MS,
    );
  };

  private async reload() {
    if (!this.open) return;
    if (this.holding > 0) {
      void this.readAgain();
      return;
    }
    this.reloading = true;
    try {
      await this.readAgain();
    } finally {
      this.reloading = false;
      if (this.reloadAgain) {
        this.reloadAgain = false;
        this.refreshSoon();
      }
    }
  }

  readonly holdPlaces = () => {
    this.holding += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holding -= 1;
      if (this.holding > 0) return;
      this.held?.begin();
      this.held = undefined;
    };
  };

  /**
   * Others changed these rows: read them again, together with the ones
   * that change in the next moment, in one request.
   */
  readonly refetchIdsSoon = (rowIds: readonly string[]) => {
    if (!this.open) return;
    // A reload about to begin reads them too. One under way may have read them
    // before: lines that stay until the view is read anew may not follow on.
    if (this.reloadTimer !== undefined) return;
    if (this.reloading && this.standing?.how !== "goes") {
      this.refreshSoon();
      return;
    }
    // Asked now: a page that has just come no longer has once they are read.
    this.askOthers(rowIds);
    for (const id of rowIds) this.changedRows.add(id);
    if (this.inflight.size > 0) for (const id of rowIds) this.late.add(id);
    if (this.changedRows.size > MAX_ROWS_PER_READ) {
      this.forgetChanges();
      this.refreshSoon();
      return;
    }
    this.rowsTimer ??= setTimeout(() => {
      this.rowsTimer = undefined;
      // One being saved is read once its save has answered (`readEdited`).
      const ids = [...this.changedRows].filter((id) => !this.saving.has(id));
      this.changedRows.clear();
      if (ids.length > 0) void this.seeChanged(ids);
    }, ROWS_DELAY_MS);
  };

  /** Reads rows others changed, and soon after what that may have moved. */
  private async seeChanged(
    rowIds: string[],
    since?: ReadonlyMap<string, RowItem>,
  ) {
    const { by = [], how } = this.standing ?? {};
    const comes = by.length > 0 && (how === "goes" || how === "placed");
    // One the view has not read may have come among its days, or its places.
    if (comes && this.unknown(rowIds)) this.refreshSoon();
    else {
      // The pages read since may be without one they held then.
      this.askOthers(rowIds);
      if (await this.readRows(rowIds, since)) this.placeSoon();
      if (this.foundChanged) this.fallBehind();
    }
  }

  /** What changed in a row is not always known: the others may say it. */
  private askOthers(rowIds: readonly string[]) {
    const { across = [] } = this.standing ?? {};
    if (across.length > 0 && this.unknown(rowIds)) this.fallBehind();
  }

  /** A row has changed, and what the others say of it with it. */
  private fallBehind() {
    this.foundChanged = false;
    const heard = this.tick();
    for (const page of [...this.pages.keys(), ...this.inflight.keys()])
      this.behind.set(page, heard);
    this.catchUpSoon();
  }

  /** Reads again, in a moment, the rows in sight that are behind. */
  private catchUpSoon() {
    // The pages read again do as much.
    if (!this.open || this.reloadTimer !== undefined) return;
    this.catchTimer ??= setTimeout(
      () => void this.catchUpInSight(),
      RELOAD_DELAY_MS + Math.random() * RELOAD_SPREAD_MS,
    );
  }

  /** The same now, for the row open beside the view too, wherever it is. */
  private async catchUpInSight() {
    clearTimeout(this.catchTimer);
    this.catchTimer = undefined;
    if (this.catching) {
      this.catchAgain = true;
      return;
    }
    this.catching = true;
    const open = this.kept === null ? undefined : this.indexOfRow(this.kept);
    const beside = open === undefined ? [] : this.pagesOf(open, open);
    await Promise.all([
      this.readApart(),
      this.catchUp([...new Set([...this.inSight, ...beside])]),
    ]);
    this.catching = false;
    if (!this.catchAgain) return;
    this.catchAgain = false;
    this.catchUpSoon();
  }

  /** Reads again those of these pages that are behind, each row in its place. */
  private async catchUp(pages: readonly number[]) {
    const late = pages.filter((page) => this.behind.has(page));
    const atOnce = Math.max(1, Math.floor(MAX_ROWS_PER_READ / this.pageSize));
    let moved = false;
    for (let from = 0; from < late.length && this.open; from += atOnce) {
      const part = late
        .slice(from, from + atOnce)
        // One being read anew is left to that.
        .filter((page) => this.behind.has(page) && !this.inflight.has(page));
      const at = this.clock;
      const ids = part.flatMap(
        (page) => this.pages.get(page)?.map(({ id }) => id) ?? [],
      );
      try {
        for (let row = 0; row < ids.length; row += MAX_ROWS_PER_READ) {
          const asked = ids.slice(row, row + MAX_ROWS_PER_READ);
          moved = (await this.readRows(asked, undefined, true)) || moved;
        }
      } catch (error) {
        if (!this.closed()) this.sayUnread(part, error);
        continue;
      }
      for (const page of part)
        if ((this.behind.get(page) ?? 0) <= at) this.behind.delete(page);
    }
    if (moved) this.placeSoon();
  }

  /** Reads again, in a moment, what says where the rows stand. */
  private placeSoon() {
    if (!this.open) return;
    if (this.standing?.how === "counted") this.countSoon();
    else this.refreshSoon();
  }

  readonly readEdited = async (rowIds: string[], carried = false) => {
    if (this.closed()) return;
    const { by = [], how, across = [] } = this.standing ?? {};
    // One that is being saved again is looked at after that save.
    const over = rowIds.filter((id) => !this.saving.has(id));
    const adrift = over.some((id) => this.adrift.has(id));
    // What a link changed in one the pages do not hold is not known.
    const unread = this.onPages(rowIds).length < rowIds.length;
    const tells =
      over.some((id) => this.told.has(id)) || (unread && across.length > 0);
    for (const id of over) {
      this.adrift.delete(id);
      this.told.delete(id);
    }
    const comes = unread && by.length > 0;
    const goes = how === "goes" && adrift;
    if (carried || comes || goes || rowIds.length > MAX_ROWS_PER_READ) {
      const read = this.readAgain();
      if (this.holding === 0) {
        await read;
        return;
      }
    }
    // Those a page under way may leave out for now are read after it too.
    if (this.inflight.size > 0) for (const id of over) this.late.add(id);
    const counts = how === "counted" && adrift;
    if (counts) void this.recount();
    if (tells) {
      this.fallBehind();
      void this.catchUpInSight();
    }
    const moved = await this.readRows(rowIds);
    if (this.foundChanged) this.fallBehind();
    if (!moved) return;
    if (how === "counted") {
      if (!counts) void this.recount();
    } else if (how === "goes") {
      const read = this.readAgain();
      if (this.holding === 0) await read;
    } else this.refreshSoon();
  };

  /**
   * Reads rows by their ids, and says whether one of them no longer stands
   * where the pages have it, or had it in `since`, as far as can be told.
   * `catchingUp`, nobody is told of rows that are as they were, and a read that
   * fails is the caller's to say.
   */
  private async readRows(
    rowIds: string[],
    since?: ReadonlyMap<string, RowItem>,
    catchingUp = false,
  ): Promise<boolean> {
    const asked = rowIds.slice(0, MAX_ROWS_PER_READ);
    const wanted = new Set(asked);
    const apart = () => {
      const alone = this.snapshot.apart;
      return alone && wanted.has(alone.rowId) ? alone : null;
    };
    const held = this.onPages(asked);
    // One a page held before those just read has gone where none is read.
    const stays = (this.standing?.how ?? "stays") === "stays";
    if (held.length === 0 && !apart())
      return !stays && asked.some((id) => since?.has(id));
    // Heard of and met among the others, one is still to be looked at: that is
    // when the rows read before it are told of.
    if (!catchingUp) for (const id of asked) this.changedRows.delete(id);
    const at = this.tick();
    let result;
    try {
      result = await askedAgain(
        () =>
          trpc.rows.get.query({
            tableId: this.tableId,
            rowIds: asked,
            timeZone: TIME_ZONE,
          }),
        () => this.closed(),
      );
    } catch (error) {
      if (catchingUp) throw error;
      // The rows stay as they were; the next change or refresh reads them.
      const alone = apart();
      if (alone?.lacks === "reading" && !this.closed())
        this.tell({ apart: { ...alone, lacks: "failed", error } });
      return false;
    }
    if (this.closed()) return false;
    const fresh = new Map(result.rows.map((row) => [row.id, row]));
    // One that no page holds any more may have crossed from one not read yet
    // to one read before.
    let moved = this.onPages(held).length < held.length;
    let changed = !catchingUp;
    const see = (read: RowItem | undefined, was: RowItem | undefined) => {
      const next = read && this.settled(read, at);
      if (read && next !== read) {
        // Changed here since, its own read tells, but not what was in doubt.
        if (since && this.saving.has(read.id)) this.adrift.add(read.id);
        else if (since) moved = true;
        // Another page has brought it meanwhile, from where it stands now.
        else if (next && was && this.moved(next, was)) moved = true;
      } else if (!read || !was || this.moved(read, was)) moved = true;
      if (next && was && this.tells(next, was)) {
        if (catchingUp) this.foundChanged = true;
        else this.fallBehind();
      }
      changed ||=
        next !== undefined &&
        was !== undefined &&
        differs(Object.keys(next), next, was);
      return next;
    };
    if (since) for (const id of asked) see(fresh.get(id), since.get(id));
    for (const [page, rows] of this.pages) {
      this.pages.set(
        page,
        rows.map((row) => {
          if (!wanted.has(row.id)) return row;
          // Out of its reader's reach, it has left the view.
          return see(fresh.get(row.id), row) ?? row;
        }),
      );
    }
    const alone = apart();
    const read = alone ? fresh.get(alone.rowId) : undefined;
    const change = alone && {
      apart: read
        ? { rowId: read.id, row: this.settled(read, at) }
        : without(alone),
    };
    if (changed && this.paged(wanted)) this.publish(change ?? {});
    else if (change) this.tell(change);
    return !stays && moved;
  }

  /** Gives up the count of the groups, on its way or under way. */
  private dropCount() {
    clearTimeout(this.countTimer);
    this.countTimer = undefined;
    this.countAgain = false;
    this.counting?.abort();
    this.counting = undefined;
  }

  /**
   * Others moved rows: the groups are counted again as the pages are read
   * again (`refreshSoon`), one count at a time.
   */
  private countSoon() {
    if (this.counting) {
      this.countAgain = true;
      return;
    }
    this.countTimer ??= setTimeout(
      () => void this.recount(),
      RELOAD_DELAY_MS + Math.random() * RELOAD_SPREAD_MS,
    );
  }

  /**
   * Counts the rows of each group again, as their figures are: the two are
   * read side by side. It takes the place of a count under way, as a first
   * page asked meanwhile takes its own.
   */
  private async recount() {
    this.dropCount();
    const own = new AbortController();
    this.counting = own;
    const at = this.tick();
    const result = await askedAgain(
      () =>
        trpc.rows.read.query(
          {
            ...this.query,
            tableId: this.tableId,
            offset: 0,
            limit: 1,
            timeZone: TIME_ZONE,
            withTotal: false,
            withGroups: "counts",
          },
          { signal: own.signal },
        ),
      () => this.counting !== own,
    )
      // The counts stay as they were; the next change reads them.
      .catch(() => null);
    if (this.counting !== own) return;
    this.counting = undefined;
    if (result) {
      this.countedAt = at;
      const { recounted, groups } = this.snapshot;
      this.tell({
        recounted: countedAgain(recounted ?? groups, result.groups),
      });
    }
    if (this.countAgain) {
      this.countAgain = false;
      this.countSoon();
    }
  }

  readonly patchLocal = (rowId: string, values: Record<string, unknown>) => {
    const row = this.lastSeen(rowId);
    const next = row && { ...row, ...values };
    this.known.set(rowId, { at: this.tick(), row: next });
    let held = false;
    for (const [page, rows] of this.pages) {
      if (!next || !rows.some(({ id }) => id === rowId)) continue;
      held = true;
      this.pages.set(
        page,
        rows.map((one) => (one.id === rowId ? next : one)),
      );
    }
    if (row && next && this.tells(next, row)) this.told.add(rowId);
    // One no page holds may come in, where something places the rows.
    const placed = this.standing?.by.length !== 0;
    if (placed && (!held || !next || this.moved(next, row)))
      this.adrift.add(rowId);
    if (!next) return;
    const { apart } = this.snapshot;
    this.publish(
      apart?.row && apart.rowId === rowId
        ? { apart: { rowId, row: next } }
        : {},
    );
  };

  readonly holdRows = (rowIds: readonly string[]) => {
    const held = [...new Set(rowIds)];
    for (const id of held) {
      this.saving.set(id, (this.saving.get(id) ?? 0) + 1);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const id of held) {
        const left = (this.saving.get(id) ?? 1) - 1;
        if (left > 0) this.saving.set(id, left);
        else this.saving.delete(id);
        // A read that began during the save is older than its outcome.
        this.known.set(id, { at: this.tick(), row: this.lastSeen(id) });
      }
    };
  };

  readonly countExactly = async () => {
    const result = await trpc.rows.read
      .query(
        {
          ...this.query,
          tableId: this.tableId,
          offset: 0,
          limit: 1,
          timeZone: TIME_ZONE,
          exactTotal: true,
          withGroups: "none",
        },
        { signal: this.left.signal },
      )
      .catch((error: unknown) => {
        // Given up with the rows it was to count: nobody is told.
        if (this.closed()) return null;
        throw error;
      });
    if (this.closed() || !result || result.total === null) return;
    this.publish({
      total: result.total,
      totalEstimated: result.totalEstimated,
    });
  };

  readonly rowAt = (index: number) =>
    this.pages.get(Math.floor(index / this.pageSize))?.[index % this.pageSize];

  readonly indexOfRow = (rowId: string): number | undefined => {
    for (const [page, rows] of this.pages) {
      const place = rows.findIndex((row) => row.id === rowId);
      if (place >= 0) return page * this.pageSize + place;
    }
    return undefined;
  };

  readonly indexesOf = (rowIds: ReadonlySet<string>): Map<string, number> => {
    const found = new Map<string, number>();
    for (const [page, rows] of this.pages) {
      for (const [place, { id }] of rows.entries()) {
        if (rowIds.has(id) && !found.has(id))
          found.set(id, page * this.pageSize + place);
      }
    }
    return found;
  };

  readonly placeOf = async (
    rowId: string,
  ): Promise<number | null | undefined> => {
    const loaded = this.indexOfRow(rowId);
    if (loaded !== undefined) return loaded;
    try {
      const { before, known } = await trpc.rows.place.query({
        ...this.query,
        tableId: this.tableId,
        rowId,
        timeZone: TIME_ZONE,
      });
      // A place among other rows once another reading took this one's.
      return this.closed() || !known ? undefined : before;
    } catch {
      // Not known: the view stays where it is.
      return undefined;
    }
  };

  readonly shownAmong = async (
    rowIds: readonly string[],
  ): Promise<ReadonlySet<string> | undefined> => {
    const shown = new Set<string>();
    try {
      for (let from = 0; from < rowIds.length; from += MAX_ROWS_NAMED) {
        const named = rowIds.slice(from, from + MAX_ROWS_NAMED);
        const read = await trpc.rows.read.query({
          ...this.query,
          tableId: this.tableId,
          rowIds: named,
          limit: named.length,
          timeZone: TIME_ZONE,
          withTotal: false,
          withGroups: "none",
        });
        if (this.closed() || read.viewFilterBroken) return undefined;
        for (const { id } of read.rows) shown.add(id);
      }
    } catch {
      // Not known: nothing is said of them.
      return undefined;
    }
    return shown;
  };

  readonly rowExists = async (rowId: string): Promise<boolean | undefined> => {
    try {
      const { rows } = await trpc.rows.get.query({
        tableId: this.tableId,
        rowIds: [rowId],
        timeZone: TIME_ZONE,
      });
      return rows.some((row) => row.id === rowId);
    } catch {
      // Not known: what is being typed is not given up on a failed read.
      return undefined;
    }
  };

  readonly loadedRows = () =>
    [...this.pages.entries()]
      .sort(([left], [right]) => left - right)
      .flatMap(([, rows]) => rows);
}

/**
 * What a message on the table's channel has read again: the rows it
 * names, every page loaded, or nothing. Rows added or removed move the
 * others: the pages are read again.
 */
export function readAfter(
  message: ServerMessage,
): readonly string[] | "pages" | null {
  if (message.type !== "rows") return null;
  return message.op === "update" ? message.rowIds : "pages";
}

/** Whether two states of a row say otherwise in one of these fields. */
const differs = (names: readonly string[], now: RowItem, was: RowItem) =>
  names.some(
    (name) =>
      JSON.stringify(ownValue(now, name)) !==
      JSON.stringify(ownValue(was, name)),
  );

/**
 * Pages of rows fetched as they scroll into view. A grouped grid's first
 * page also says where each group starts, so its headers are laid out
 * before the rows under them are read; a kanban's, where each stack does.
 * Socket messages re-read changed rows by id, or reload the loaded pages.
 * `standing` says which changes of a row have more than that row read again.
 * Nothing is read while `ready` is false: what the read will ask is not
 * settled (a table's views are on their way), and rows read now would be
 * read again.
 *
 * `asked` is what the read comes down to, the view's stored settings
 * included: the query names the view alone, and stays the same when someone
 * else sorts or filters it.
 */
export function useRows(
  tableId: string,
  query: RowsQuery,
  asked: string,
  layout: RowsLayout,
  ready = true,
  standing?: Standing,
): RowsState {
  const pageSize =
    layout === "onePage" ? ceilingOf("display.calendar_rows") : PAGE_SIZE;
  const groups =
    layout === "grouped" || layout === "stacks" ? "starts" : "none";
  const key = JSON.stringify([tableId, query, asked, pageSize, groups]);
  const [store, setStore] = useState(
    () => new RowPages(key, tableId, query, pageSize, groups),
  );
  // Another query: start over with a store of its own.
  if (store.key !== key) {
    setStore(new RowPages(key, tableId, query, pageSize, groups, store));
  }
  useEffect(() => {
    store.stand(standing);
  }, [store, standing]);
  useEffect(() => {
    if (!ready) return;
    store.start();
    return () => {
      store.close();
    };
  }, [store, ready]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useChannel(tableId, {
    message: (message) => {
      // What others did is read once per burst, not once per message.
      const read = readAfter(message);
      if (read === "pages") store.refreshSoon();
      else if (read) store.refetchIdsSoon(read);
    },
    // Every tab comes back at once when the server does: spread out.
    resync: () => {
      store.refreshSoon();
    },
  });

  return useMemo(
    () => ({
      ...snapshot,
      rowAt: store.rowAt,
      ensure: store.ensure,
      reading: store.key,
      waitFor: store.waitFor,
      refresh: store.refresh,
      readAgain: store.readAgain,
      readsEnd: store.readsEnd,
      refreshSoon: store.refreshSoon,
      loadedRows: store.loadedRows,
      patchLocal: store.patchLocal,
      holdRows: store.holdRows,
      readEdited: store.readEdited,
      holdPlaces: store.holdPlaces,
      keep: store.keep,
      indexOfRow: store.indexOfRow,
      indexesOf: store.indexesOf,
      placeOf: store.placeOf,
      shownAmong: store.shownAmong,
      rowExists: store.rowExists,
      countExactly: store.countExactly,
    }),
    [snapshot, store],
  );
}
