import {
  cutTo,
  AppError,
  cellText,
  type CellValue,
  type EngineCatalog,
  type EngineColumn,
  EVENT_COLUMNS,
  keptOptionRenamed,
  leavesEmpty,
  MAX_READ_LIMIT,
  ownValue,
  readCellValue,
  refusalDetail,
  sameAsSeen,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { cellsNotTaking, refusedFileCells } from "../attachments.js";
import type { SheetRow } from "../import-file.js";
import { fileCellsOf, keysOutOfReach, linkIds } from "../services/rows.js";
import {
  type FileColumn,
  type ImportColumns,
  type ImportKey,
  namedNow,
} from "./import-columns.js";
import { unguardedCell } from "./import-options.js";
import type { ImportReport, KeyedLine, Refusal } from "./import-report.js";
import type { ImportRequest } from "./import-request.js";
import { outsideSelection } from "./link-selection.js";
import { rulesOwner } from "./acting-context.js";
import { readByIds, rowsNotWritable, visibleFields } from "./rows.js";

const TITLE = EVENT_COLUMNS.indexOf("title");
const IDENTIFIER = EVENT_COLUMNS.indexOf("identifier");

/** A line of the file, read as its columns hold it. */
type ReadLine = { line: number; values: Record<string, CellValue> };
/** A line that adds a row; `key`: what later lines find it by. */
type NewRow = ReadLine & { key?: string };
/** A line that changes a row. */
type ChangedRow = ReadLine & { rowId: string };

/** What a batch of lines writes. */
export type ImportRows = {
  inserts: NewRow[];
  updates: ChangedRow[];
  /** The keys it writes, each with the lines that wrote it. */
  keyed: KeyedLine[];
};

/**
 * A row found by its key; `existing`: it was there before the import.
 * `twins` are the rows after it with the same key: no line finds them, and
 * they leave with it.
 */
export type KnownRow = {
  id: string;
  locked: boolean;
  existing: boolean;
  twins?: string[];
};

/** One cell of a line, as its field reads it, under its options' names now. */
function readCell(
  input: ImportRequest,
  column: FileColumn,
  row: SheetRow,
  index: number,
): ReturnType<typeof readCellValue> {
  // A list of the file is read as its items, never split again.
  const cell =
    row.lists?.[index] ??
    unguardedCell(
      column,
      row.cells[index] ?? "",
      input.stripTextGuard === true,
      input.source.guarded === true,
    );
  const reading = readCellValue(column, cell, {
    ...(input.people ? { people: input.people } : {}),
    ...(input.decimalMark ? { decimalMark: input.decimalMark } : {}),
    ...(input.dayOrder ? { dayOrder: input.dayOrder } : {}),
    ...(input.timeZone ? { timeZone: input.timeZone } : {}),
  });
  return "refused" in reading || !column.since
    ? reading
    : { value: column.since.reduce(keptOptionRenamed, reading.value) };
}

/**
 * The keys of a file, those of its refused lines included: a row whose line
 * holds a bad cell elsewhere has not left the file. Once a key cannot be
 * read, nothing tells whose it was, and no row is said to be gone.
 */
export class FileKeys {
  private readonly seen = new Set<string>();
  private whole = true;

  constructor(
    private readonly input: ImportRequest,
    private readonly column: FileColumn,
    private readonly by: ImportKey,
  ) {}

  read(rows: readonly SheetRow[]): void {
    const index = this.input.upsertSource ?? 0;
    for (const row of rows) {
      const reading = row.unreadable?.includes(index)
        ? undefined
        : readCell(this.input, this.column, row, index);
      if (!reading || "refused" in reading) {
        this.whole = false;
        continue;
      }
      const key = this.by.spelled(reading.value);
      if (key !== "") this.seen.add(key);
    }
  }

  /** The rows there before the import that no line of the file names. */
  gone(known: ReadonlyMap<string, KnownRow>): string[] {
    if (!this.whole) return [];
    const left = [...known].filter(
      ([key, row]) => row.existing && !this.seen.has(key),
    );
    // A file that names no row is a file cut short or served empty.
    if (left.length > 0 && this.seen.size === 0) {
      throw new AppError("import_file_empty");
    }
    return left.flatMap(([, row]) => [row.id, ...(row.twins ?? [])]);
  }
}

/** Reads each line's cells; a line with a bad one is refused, each named. */
export function readLines(
  input: ImportRequest,
  columns: ImportColumns,
  rows: readonly SheetRow[],
  report: ImportReport,
): ReadLine[] {
  const { source } = input;
  return rows.flatMap((row) => {
    const values: Record<string, CellValue> = {};
    const refusals: Refusal[] = [];
    // An event with no date to keep is named, and why it has none said once.
    if (row.why && row.unreadable?.some((at) => columns.targets.has(at))) {
      const at = row.cells[TITLE]?.trim() ? TITLE : IDENTIFIER;
      report.refuse(row.line, {
        column: source.headers[at] ?? "",
        value: cutTo(row.cells[at] ?? "", 80),
        message: "Refused",
        code: row.why,
      });
      return [];
    }
    const refuse = (index: number, why: Partial<Refusal> = {}) => {
      refusals.push({
        column: source.headers[index] ?? "",
        value: cutTo(row.cells[index] ?? "", 80),
        message: "Invalid value",
        ...why,
      });
    };
    for (const [index, name] of columns.targets) {
      const column = columns.importable.get(name);
      if (!column) continue;
      if (row.unreadable?.includes(index)) {
        refuse(index);
        continue;
      }
      const reading = readCell(input, column, row, index);
      if ("refused" in reading) {
        const { refused } = reading;
        const detail = refusalDetail(refused);
        refuse(index, {
          ...(refused.code === "invalid_cell" ? {} : { code: refused.code }),
          ...(detail === undefined ? {} : { detail }),
        });
        continue;
      }
      values[name] = reading.value;
    }
    for (const refusal of refusals) report.refuse(row.line, refusal);
    return refusals.length > 0 ? [] : [{ line: row.line, values }];
  });
}

/** Lines of a batch that write the same row: the last one wins. */
type Merged = KeyedLine & { values: Record<string, CellValue> };

function merge(
  before: Merged | undefined,
  { key, said }: Pick<Merged, "key" | "said">,
  item: ReadLine,
) {
  return {
    key,
    said,
    line: item.line,
    values: { ...before?.values, ...item.values },
    earlier: before ? [...before.earlier, before.line] : [],
  };
}

/**
 * Finds the row each line's key names: the line changes it, or adds one
 * when no row has that key. A key repeated in the file writes the same
 * row, and the report names the lines the last one replaced. A key that
 * several rows of the table hold, a row sealed, or one that its importer
 * may not change, refuses its line.
 */
export async function matchKeys(
  db: Database,
  input: ImportRequest,
  { scope }: Pick<ImportColumns, "scope">,
  known: ReadonlyMap<string, KnownRow>,
  by: ImportKey,
  lines: readonly ReadLine[],
  report: ImportReport,
): Promise<ImportRows> {
  const keyHeader = input.source.headers[input.upsertSource ?? 0] ?? "";
  const refuse = (line: number, said: string, why: Partial<Refusal>) => {
    report.refuse(line, {
      column: keyHeader,
      value: cutTo(said, 80),
      message: "Refused",
      ...why,
    });
  };
  const inserts: NewRow[] = [];
  const added = new Map<string, Merged>();
  const changes = new Map<string, Merged & { existing: boolean }>();
  for (const item of lines) {
    const value = ownValue(item.values, by.name);
    const key = by.spelled(value);
    const said = cellText(value).trim();
    const match = known.get(key);
    if (key === "" && input.keyRequired) {
      refuse(item.line, said, { code: "value_required", detail: keyHeader });
    } else if (key === "") {
      inserts.push(item);
    } else if (!match) {
      added.set(key, merge(added.get(key), { key, said }, item));
    } else if (match.twins) {
      // Which of them the line means, nothing says: none is written.
      refuse(item.line, said, { code: "key_shared" });
    } else if (match.locked) {
      refuse(item.line, said, { message: "Row locked", code: "row_locked" });
    } else {
      changes.set(match.id, {
        ...merge(changes.get(match.id), { key, said }, item),
        existing: match.existing,
      });
    }
  }
  const outside = scope
    ? await rowsNotWritable(
        db,
        scope,
        [...changes].flatMap(([rowId, change]) =>
          change.existing
            ? [{ rowId, fields: Object.keys(change.values) }]
            : [],
        ),
      )
    : [];
  for (const id of outside) {
    const change = changes.get(id);
    if (!change) continue;
    changes.delete(id);
    refuse(change.line, change.said, { code: "access_denied" });
  }
  return {
    inserts: [
      ...inserts,
      ...[...added.values()].map(({ key, line, values }) => ({
        key,
        line,
        values,
      })),
    ],
    updates: [...changes].map(([rowId, { line, values }]) => ({
      rowId,
      line,
      values,
    })),
    keyed: [...added.values(), ...changes.values()],
  };
}

/** Leaves out the lines `why` gives a reason to refuse. */
function refuseLines(
  rows: ImportRows,
  report: ImportReport,
  why: (item: NewRow | ChangedRow) => Refusal | undefined,
): ImportRows {
  const allowed = (item: NewRow | ChangedRow) => {
    const refusal = why(item);
    if (refusal) report.refuse(item.line, refusal);
    return !refusal;
  };
  return {
    ...rows,
    inserts: rows.inserts.filter(allowed),
    updates: rows.updates.filter(allowed),
  };
}

/** A required field: a new row fills it, a change never empties it. */
function refuseBlanks(
  columns: ImportColumns,
  rows: ImportRows,
  report: ImportReport,
): ImportRows {
  const required = columns.own.filter((column) => column.required);
  return refuseLines(rows, report, (item) => {
    const added = !("rowId" in item);
    const values = added ? { ...columns.born, ...item.values } : item.values;
    const blank = required.find(
      (column) =>
        (added || Object.hasOwn(values, column.name)) &&
        leavesEmpty(column, values),
    );
    return (
      blank && {
        column: blank.label,
        value: "",
        message: "Refused",
        code: "value_required",
        detail: blank.label,
      }
    );
  });
}

export function labelOf(columns: ImportColumns, name: string): string {
  return columns.own.find((column) => column.name === name)?.label ?? name;
}

/** An import names files as any write does: those its writer may name. */
async function refuseFiles(
  db: Database,
  input: ImportRequest,
  columns: ImportColumns,
  rows: ImportRows,
  report: ImportReport,
): Promise<ImportRows> {
  const { writer } = columns;
  const cells = [...rows.inserts, ...rows.updates].flatMap((item) =>
    fileCellsOf(
      writer,
      item.values,
      "rowId" in item ? item.rowId : undefined,
    ).map((cell) => ({ ...cell, line: item.line })),
  );
  const byLine = (refused: typeof cells) =>
    new Map(refused.map((cell) => [cell.line, cell.field]));
  const notTaken = byLine(await cellsNotTaking(db, writer, cells));
  const unnamed = byLine(
    await refusedFileCells(db, writer, input.userId, cells),
  );
  return refuseLines(rows, report, (item) => {
    const refused = unnamed.get(item.line);
    const field = refused ?? notTaken.get(item.line);
    return field === undefined
      ? undefined
      : {
          column: labelOf(columns, field),
          value: "",
          message: "Refused",
          code: refused === undefined ? "file_not_taken" : "invalid_attachment",
        };
  });
}

/** The keys these rows hold in a client's link field, by row. */
async function keysHeld(
  db: Database,
  engine: EngineCatalog,
  column: EngineColumn,
  rowIds: readonly string[],
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const held = new Map<string, ReadonlySet<string>>();
  for (let from = 0; from < rowIds.length; from += MAX_READ_LIMIT) {
    const rows = await readByIds(
      db,
      engine,
      rowIds.slice(from, from + MAX_READ_LIMIT),
      "UTC",
      [column.name],
    );
    for (const row of rows) {
      held.set(row.id, new Set(linkIds(ownValue(row, column.name))));
    }
  }
  return held;
}

/**
 * A client's key that names a row its importer may not read is refused on
 * its line, whether that row is there or not; so is one outside its field's
 * selection, unless its row holds it already.
 */
async function refuseKeys(
  db: Database,
  input: ImportRequest,
  columns: ImportColumns,
  rows: ImportRows,
  report: ImportReport,
): Promise<ImportRows> {
  const lines = [...rows.inserts, ...rows.updates];
  const refused = new Map<
    number,
    {
      field: string;
      key: string;
      code: "access_denied" | "link_outside_selection";
    }
  >();
  const rowOf = new Map(rows.updates.map((item) => [item.line, item.rowId]));
  for (const column of columns.linked) {
    const keys = lines.flatMap(({ line, values }) => {
      const key = ownValue(values, column.name);
      return typeof key === "string" && key !== "" ? [{ line, key }] : [];
    });
    const outside = await keysOutOfReach(
      db,
      columns.writer,
      input.bindings ?? [],
      column,
      keys.map(({ key }) => key),
    );
    for (const { line, key } of keys) {
      if (outside.has(key) && !refused.has(line)) {
        refused.set(line, { field: column.name, key, code: "access_denied" });
      }
    }
    if (column.config.selectFrom === undefined) continue;
    const held = await keysHeld(db, columns.writer, column, [
      ...rowOf.values(),
    ]);
    const added = keys.filter(
      ({ line, key }) => held.get(rowOf.get(line) ?? "")?.has(key) !== true,
    );
    const unselected = await outsideSelection(
      db,
      columns.writer,
      column,
      added.map(({ key }) => key),
      rulesOwner(input.userId),
    );
    for (const { line, key } of added) {
      if (unselected.has(key) && !refused.has(line)) {
        refused.set(line, {
          field: column.name,
          key,
          code: "link_outside_selection",
        });
      }
    }
  }
  return refuseLines(rows, report, (item) => {
    const refusal = refused.get(item.line);
    return (
      refusal && {
        column: labelOf(columns, refusal.field),
        value: cutTo(refusal.key, 80),
        message: "Refused",
        code: refusal.code,
      }
    );
  });
}

/**
 * Leaves alone the rows that hold what their line says already: they keep
 * the date of their last change, their history, and what starts when a row
 * changes. Only fields the importer may read are compared, so the count
 * tells them nothing they could not see.
 */
async function leaveUnchanged(
  db: Database,
  columns: ImportColumns,
  rows: ImportRows,
  report: ImportReport,
): Promise<ImportRows> {
  const { writer, importable } = columns;
  const fields = [
    ...new Set(rows.updates.flatMap((item) => Object.keys(item.values))),
  ];
  const seen = visibleFields(writer, fields);
  if (rows.updates.length === 0 || seen?.length !== fields.length) return rows;
  const current = await readByIds(
    db,
    writer,
    rows.updates.map((item) => item.rowId),
    "UTC",
    fields,
  );
  const held = new Map(current.map((row) => [row.id, row]));
  const updates = rows.updates.filter(({ rowId, values }) => {
    const row = held.get(rowId);
    return (
      !row ||
      Object.entries(namedNow(columns, values)).some(
        ([name, value]) =>
          !sameAsSeen(
            importable.get(name)?.fieldType ?? "text",
            ownValue(row, name),
            value,
          ),
      )
    );
  });
  report.unchanged += rows.updates.length - updates.length;
  return { ...rows, updates };
}

/** The rows of a batch that may be written, the others refused by line. */
export async function allowedRows(
  db: Database,
  input: ImportRequest,
  columns: ImportColumns,
  rows: ImportRows,
  report: ImportReport,
): Promise<ImportRows> {
  const filled = refuseBlanks(columns, rows, report);
  const reached = await refuseFiles(db, input, columns, filled, report);
  const allowed = await refuseKeys(db, input, columns, reached, report);
  return leaveUnchanged(db, columns, allowed, report);
}
