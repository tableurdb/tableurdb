import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { passes, unreached } from "../../lib/errors";
import { useChannel } from "../../lib/realtime";
import type { ServerMessage } from "../../lib/realtime-connection";
import { trpc, type RouterInputs } from "../../lib/trpc";
import type { RowItem } from "../../lib/types";
import { ceilingOf, ownValue } from "@tableurdb/core";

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
/** More changed rows than one read takes: the loaded pages are re-read. */
const MAX_ROWS_PER_READ = 500;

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
   * the save has answered. Reads made meanwhile do not replace the rows.
   */
  holdRows: (rowIds: readonly string[]) => () => void;
  refetchIds: (rowIds: string[]) => Promise<void>;
  /**
   * Follows the row open beside the view as those of the pages are, even
   * where no page holds it (`apart`); null once none is open.
   */
  keep: (rowId: string | null) => void;
  /** Where a loaded row stands in the view; undefined if none is loaded. */
  indexOfRow: (rowId: string) => number | undefined;
  /**
   * Where a row stands in the view, asked of the server when no page holds
   * it; null when the view leaves it out, undefined when it reads something
   * else by then, or that cannot be told.
   */
  placeOf: (rowId: string) => Promise<number | null | undefined>;
  /** Whether the row still exists; undefined when that cannot be told. */
  rowExists: (rowId: string) => Promise<boolean | undefined>;
  /** Counts a large client table's rows exactly. */
  countExactly: () => Promise<void>;
};

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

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
  /** How many times the groups were counted again: only the last is told. */
  private recounts = 0;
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
    apart: null,
  };
  private open = false;
  /** Tells the reads under way that nobody waits for them any more. */
  private left = new AbortController();
  /** The row open beside the view, whether a page holds it or not. */
  private kept: string | null = null;
  /**
   * Local edits per row. A read that started before a row's latest edit
   * keeps the edited row: the edit's own read brings the stored one.
   */
  private readonly edits = new Map<string, number>();

  /**
   * Rows whose edit is being saved, with how many saves are under way. A
   * read made meanwhile may see the row as it was before the save: it is
   * not taken, or a panel still open would start its next change from the
   * older value and save over the first.
   */
  private readonly saving = new Map<string, number>();

  private editsOf(rowIds: Iterable<string>): Map<string, number> {
    return new Map([...rowIds].map((id) => [id, this.edits.get(id) ?? 0]));
  }

  /** `fresh`, unless the row was edited here since the read began. */
  private settled(
    fresh: RowItem,
    current: RowItem | undefined,
    before: Map<string, number>,
  ): RowItem {
    const edited =
      (this.edits.get(fresh.id) ?? 0) !== (before.get(fresh.id) ?? 0);
    return (edited || this.saving.has(fresh.id)) && current ? current : fresh;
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
    /** The fields that say where the view draws a row, if any does. */
    private readonly placedBy: readonly string[] = [],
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

  private holds(rowId: string): boolean {
    return this.paged(new Set([rowId]));
  }

  /** Whether a row read again is where the view drew it. */
  private stays(fresh: RowItem, shown: RowItem): boolean {
    return this.placedBy.every(
      (name) =>
        JSON.stringify(ownValue(fresh, name)) ===
        JSON.stringify(ownValue(shown, name)),
    );
  }

  /** Whether a page holds one of these rows. */
  private paged(rowIds: ReadonlySet<string>): boolean {
    return [...this.pages.values()].some((rows) =>
      rows.some((row) => rowIds.has(row.id)),
    );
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
    if (this.open && apart) await this.refetchIds([apart.rowId]);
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
    clearTimeout(this.reloadTimer);
    clearTimeout(this.rowsTimer);
    this.reloadTimer = undefined;
    this.rowsTimer = undefined;
    this.reloadAgain = false;
    this.changedRows.clear();
    // What it was reading is given up, on the server too: a filter typed on
    // a large table would leave a count behind it at each stop.
    this.left.abort();
    this.inflight.clear();
  }

  /** Read after an await: the store may have closed meanwhile. */
  private closed(): boolean {
    return !this.open;
  }

  /**
   * Reads one page. `again` asks for it even while a read of it is under
   * way, which may have begun before the change that calls for this one;
   * the answer of the older read is then dropped, whenever it arrives.
   */
  private async fetchPage(page: number, again = false) {
    if (!this.open || (this.inflight.has(page) && !again)) return;
    const ticket = (this.asked.get(page) ?? 0) + 1;
    this.asked.set(page, ticket);
    this.inflight.set(page, ticket);
    const superseded = () => this.asked.get(page) !== ticket;
    const before = new Map(this.edits);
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
      if (this.closed() || superseded()) return;
      this.failed.delete(page);
      const kept = this.keptRow();
      const current = new Map(
        (this.pages.get(page) ?? []).map((row) => [row.id, row]),
      );
      this.pages.set(
        page,
        result.rows.map((row) =>
          this.settled(row, current.get(row.id), before),
        ),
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
              recounted: null,
              viewFilterBroken: result.viewFilterBroken,
            }
          : {}),
      });
      if (left) void this.readApart();
    } catch (error) {
      // A client's database may refuse or time out: the view says so and
      // offers to try again, rather than waiting for ever.
      if (this.closed() || superseded()) return;
      this.failed.set(page, Date.now());
      // Rows read before a server that restarts, or a network that drops,
      // are still what the person works on.
      const stays = page > 0 || (this.pages.has(0) && passes(error));
      if (!stays || this.pages.size === 0) {
        this.publish({ loading: false, error });
      } else {
        // Rows already shown stay; the view says the rest did not come, or
        // that these are not read anew.
        const outdated = [...this.failed.keys()].every((failed) =>
          this.pages.has(failed),
        );
        this.publish({ moreError: error, outdated });
      }
    } finally {
      if (this.inflight.get(page) === ticket) this.inflight.delete(page);
    }
  }

  readonly ensure = (start: number, end: number) => {
    // A read that failed waits for "try again", or a few seconds for a
    // page further down: rendering never asks again in a loop.
    if (this.snapshot.error) return;
    const now = Date.now();
    const first = Math.max(0, Math.floor(start / this.pageSize));
    const last = Math.max(first, Math.floor(Math.max(end, 0) / this.pageSize));
    for (let page = first; page <= last; page += 1) {
      if (
        !this.pages.has(page) &&
        now - (this.failed.get(page) ?? 0) > RETRY_AFTER_MS &&
        page * this.pageSize < Math.max(this.snapshot.total, 1)
      ) {
        void this.fetchPage(page);
      }
    }
  };

  /** Asks for the range, then waits until each index in it has a row. */
  readonly waitFor = async (start: number, end: number): Promise<boolean> => {
    const deadline = Date.now() + 10_000;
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
      this.ensure(start, last);
      let ready = true;
      for (let index = start; index <= last; index += 1) {
        if (!this.rowAt(index)) {
          ready = false;
          break;
        }
      }
      if (ready) return true;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return false;
  };

  /** Why a page that failed did, while one still has. */
  private laterFailure(): unknown {
    return this.failed.size > 0 ? this.snapshot.moreError : null;
  }

  /**
   * Reads again every page already loaded, and the kept row where none
   * holds it; resolves when all answered.
   */
  readonly readAgain = (): Promise<unknown> => {
    const again = [...new Set([...this.pages.keys(), ...this.failed.keys()])];
    this.failed.clear();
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
    this.reloading = true;
    // The pages read again bring the changed rows with them.
    clearTimeout(this.rowsTimer);
    this.rowsTimer = undefined;
    this.changedRows.clear();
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

  /**
   * Others changed these rows: read them again, together with the ones
   * that change in the next moment, in one request.
   */
  readonly refetchIdsSoon = (rowIds: readonly string[]) => {
    if (!this.open || rowIds.length === 0) return;
    // A reload on its way, or under way, reads them too.
    if (this.reloading || this.reloadTimer !== undefined) {
      this.refreshSoon();
      return;
    }
    for (const id of rowIds) this.changedRows.add(id);
    if (this.changedRows.size > MAX_ROWS_PER_READ) {
      this.changedRows.clear();
      clearTimeout(this.rowsTimer);
      this.rowsTimer = undefined;
      this.refreshSoon();
      return;
    }
    this.rowsTimer ??= setTimeout(() => {
      this.rowsTimer = undefined;
      const ids = [...this.changedRows];
      this.changedRows.clear();
      // One the view has not read may have come among its days, or its places.
      if (this.placedBy.length > 0 && ids.some((id) => !this.holds(id))) {
        this.refreshSoon();
      } else {
        void this.refetchIds(ids);
      }
    }, ROWS_DELAY_MS);
  };

  readonly refetchIds = async (rowIds: string[]) => {
    const asked = rowIds.slice(0, MAX_ROWS_PER_READ);
    const wanted = new Set(asked);
    const apart = () => {
      const alone = this.snapshot.apart;
      return alone && wanted.has(alone.rowId) ? alone : null;
    };
    if (!this.paged(wanted) && !apart()) return;
    const before = this.editsOf(asked);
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
      // The rows stay as they were; the next change or refresh reads them.
      const alone = apart();
      if (alone?.lacks === "reading" && !this.closed())
        this.tell({ apart: { ...alone, lacks: "failed", error } });
      return;
    }
    if (this.closed()) return;
    const fresh = new Map(result.rows.map((row) => [row.id, row]));
    const moved: string[] = [];
    for (const [page, rows] of this.pages) {
      this.pages.set(
        page,
        rows.map((row) => {
          const read = fresh.get(row.id);
          if (!read) return row;
          const next = this.settled(read, row, before);
          if (!this.stays(next, row)) moved.push(row.id);
          return next;
        }),
      );
    }
    // Someone else moved it: it may have left what the view shows. What a
    // person moves here is in its place already, and stays in sight.
    if (moved.length > 0) this.refreshSoon();
    const alone = apart();
    const read = alone ? fresh.get(alone.rowId) : undefined;
    const change = alone && {
      apart: read
        ? { rowId: read.id, row: this.settled(read, alone.row, before) }
        : without(alone),
    };
    if (this.paged(wanted)) {
      this.publish(change ?? {});
      if (this.groups === "starts" && moved.length === 0) void this.recount();
    } else if (change) this.tell(change);
  };

  /**
   * Counts the rows of each group again, as their figures are: the two are
   * read side by side. A first page asked meanwhile counts them itself.
   */
  private async recount() {
    this.recounts += 1;
    const ticket = this.recounts;
    const first = this.asked.get(0);
    const result = await trpc.rows.read
      .query(
        {
          ...this.query,
          tableId: this.tableId,
          offset: 0,
          limit: 1,
          timeZone: TIME_ZONE,
          withTotal: false,
          withGroups: "counts",
        },
        { signal: this.left.signal },
      )
      // The counts stay as they were; the next change reads them.
      .catch(() => null);
    if (!result || this.closed()) return;
    if (ticket !== this.recounts || first !== this.asked.get(0)) return;
    this.tell({ recounted: result.groups });
  }

  readonly patchLocal = (rowId: string, values: Record<string, unknown>) => {
    this.edits.set(rowId, (this.edits.get(rowId) ?? 0) + 1);
    for (const [page, rows] of this.pages) {
      const index = rows.findIndex((row) => row.id === rowId);
      if (index >= 0) {
        const next = [...rows];
        next[index] = { ...rows[index], ...values } as RowItem;
        this.pages.set(page, next);
      }
    }
    const { apart } = this.snapshot;
    this.publish(
      apart?.row && apart.rowId === rowId
        ? { apart: { rowId, row: { ...apart.row, ...values } } }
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
        this.edits.set(id, (this.edits.get(id) ?? 0) + 1);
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
 * others, and a change may move a row that follows it (`rowsFollow`), or take
 * it out of the view: the pages are read again.
 */
export function readAfter(
  message: ServerMessage,
  follow: boolean,
): readonly string[] | "pages" | null {
  if (message.type === "rows" && message.op === "update") {
    return follow ? "pages" : message.rowIds;
  }
  return message.type === "rows" ? "pages" : null;
}

/**
 * Pages of rows fetched as they scroll into view. A grouped grid's first
 * page also says where each group starts, so its headers are laid out
 * before the rows under them are read; a kanban's, where each stack does.
 * Socket messages re-read changed rows by id, or reload the loaded pages.
 * A view that draws its rows where a field places them (`placedBy`: the dates
 * of a calendar, a map's places) reads its pages again when a change may have
 * brought a row in or taken one out; one whose rows `follow` their changes
 * (`rowsFollow`), at each change.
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
  placedBy: readonly string[] = [],
  follow = false,
): RowsState {
  const pageSize =
    layout === "onePage" ? ceilingOf("display.calendar_rows") : PAGE_SIZE;
  const groups =
    layout === "grouped" || layout === "stacks" ? "starts" : "none";
  const key = JSON.stringify([
    tableId,
    query,
    asked,
    pageSize,
    groups,
    placedBy,
  ]);
  const [store, setStore] = useState(
    () =>
      new RowPages(key, tableId, query, pageSize, groups, undefined, placedBy),
  );
  // Another query: start over with a store of its own.
  if (store.key !== key) {
    setStore(
      new RowPages(key, tableId, query, pageSize, groups, store, placedBy),
    );
  }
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
      const read = readAfter(message, follow);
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
      refetchIds: store.refetchIds,
      keep: store.keep,
      indexOfRow: store.indexOfRow,
      placeOf: store.placeOf,
      rowExists: store.rowExists,
      countExactly: store.countExactly,
    }),
    [snapshot, store],
  );
}
