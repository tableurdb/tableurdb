import type {
  Binding,
  DayOrder,
  DecimalMark,
  EngineCatalog,
  ImportCommitInput,
  PeopleByName,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { SheetRow } from "../import-file.js";
import type { AuditTx } from "./audit-context.js";
import type { TableRow } from "./engine.js";
import type { ImportCheckpoint, RefusedLine } from "./import-report.js";

/** Rows read, checked, and written together. */
export const IMPORT_BATCH = 500;

/** A file's data rows, read in batches, as many times as asked. */
export type ImportSource = {
  headers: readonly string[];
  /** Data rows in the file, for progress. */
  total: number;
  /** The rows from the first, `IMPORT_BATCH` at a time. */
  batches(): AsyncIterable<SheetRow[]>;
  /** Its cells may carry a CSV export's guard (`carriesGuard`). */
  guarded?: boolean;
};

/** Rows held in memory, numbered as a file's lines under its header. */
export function rowsSource(
  headers: readonly string[],
  rows: ReadonlyArray<readonly string[]>,
): ImportSource {
  const lines = rows.flatMap((cells, index) =>
    cells.some((cell) => cell.trim() !== "")
      ? [{ line: index + 2, cells: [...cells] }]
      : [],
  );
  return {
    headers,
    total: lines.length,
    async *batches() {
      for (let start = 0; start < lines.length; start += IMPORT_BATCH) {
        await Promise.resolve();
        yield lines.slice(start, start + IMPORT_BATCH);
      }
    },
  };
}

/** What an import is asked, and whom it tells how it goes. */
export type ImportRequest = {
  userId: string;
  table: TableRow;
  source: ImportSource;
  mapping: ImportCommitInput["mapping"];
  upsertSource?: number;
  addOptions: boolean;
  canManage: boolean;
  reason?: string;
  people?: PeopleByName;
  /** What the file's numbers use for decimals, when its reader said. */
  decimalMark?: DecimalMark;
  /** Which comes first in the file's dates, when its reader said. */
  dayOrder?: DayOrder;
  /** Where a day alone starts, in a field with no zone of its own. */
  timeZone?: string;
  /** Where the day a new row takes is read, when not there. */
  bornIn?: string;
  /** Columns already created with the table, in mapping order. */
  created?: readonly string[];
  /**
   * Called before it makes columns (none yet, `done` false), after each
   * with every column made so far, and once they are all made (`done`):
   * a second attempt makes none of them again.
   */
  onColumns?: (names: readonly string[], done: boolean) => Promise<void>;
  /**
   * Called before an import by key adds a row no key finds again (its
   * key cell is empty): it can no longer be taken up from its start.
   */
  onUnkeyed?: () => Promise<void>;
  /**
   * An import that only adds rows, taken up after the lines it had done
   * (ADR 0149; into a client's table, ADR 0236).
   */
  resume?: ImportCheckpoint;
  /**
   * Notes where an import stands, in the transaction of each write to
   * TableurDB's table: what it says is exactly what was kept. It throws
   * once another run has the import's job, and the write goes back with
   * it (ADR 0168). A client's table is written elsewhere: there it is
   * called before each batch or, with `committing`, after each write.
   */
  checkpoint?: (
    tx: AuditTx | Database,
    state: ImportCheckpoint,
  ) => Promise<void>;
  /**
   * An import that only adds rows to a client's table says, line by line,
   * what it kept (ADR 0236): called in the client's transaction, before it
   * commits, with the first line it writes, where the import stands once it
   * has committed, and the writes whose trail tells whether it did. It
   * throws as `checkpoint` does.
   */
  committing?: (writing: {
    from: number;
    lines: ImportCheckpoint;
    writes: readonly string[];
  }) => Promise<void>;
  /** Called after each batch with the lines it refused, as the file holds them. */
  onRefused?: (lines: readonly RefusedLine[]) => Promise<void>;
  /** Called after each batch with the lines read so far. */
  onProgress?: (done: number, total: number) => Promise<void>;
  /** Called once rows are committed, with how many so far. */
  onWritten?: (written: { inserted: number; updated: number }) => void;
  /**
   * A line with no key is refused: a file read again and again would add
   * it each time.
   */
  keyRequired?: boolean;
  /**
   * Say which rows there before the import had a key the file no longer
   * has. An import that does not read every key says none.
   */
  findGone?: boolean;
  /** What the trail says wrote its rows; an import when absent. */
  origin?: string;
  /** Take off a CSV export's apostrophe in text fields too. */
  stripTextGuard?: boolean;
  /** Names this import's one event; each batch updates its count. */
  eventKey: string;
  /**
   * The importer's reading of the table, with their row rule: a line
   * that would write or reach a row outside it is refused on its number.
   * Read again once an option is renamed under the import: the rule then
   * names it by its new name.
   */
  rowScope?: () => Promise<EngineCatalog>;
  /**
   * The last rename of the table's options as it was asked (`lastRename`):
   * the file says the names they had then, however long it waited and
   * however often it is taken up again. As it begins, when not said.
   */
  asOf?: string | null;
  /**
   * The importer's roles: a client's foreign key leads to another table,
   * which they must read (`keysOutOfReach`).
   */
  bindings?: readonly Binding[];
};

/**
 * Whether an import finds rows by a key: its key's source is one of the
 * mapping's, to a field or to a field it makes. Otherwise it only adds
 * rows, whatever `upsertSource` says.
 */
export function importKeyed(
  mapping: ImportCommitInput["mapping"],
  upsertSource: number | undefined,
): boolean {
  return (
    upsertSource !== undefined &&
    mapping.some(
      (entry) =>
        entry.source === upsertSource &&
        (entry.column !== undefined || entry.create !== undefined),
    )
  );
}
