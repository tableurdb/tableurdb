import { cutTo, type AppError, ceilingOf } from "@tableurdb/core";
import type { SheetRow } from "../import-file.js";

const MAX_ERRORS = ceilingOf("import.errors_listed");

type ImportError = {
  /** Line in the source file, the header being line 1. */
  line: number;
  column: string;
  value: string;
  message: "Invalid value" | "Row locked" | "Refused";
  /** What a client's database refused (ADR 0028), as an error code. */
  code?: string;
  detail?: string;
};

/** Why a line is refused, its number apart. */
export type Refusal = Omit<ImportError, "line">;

/** A line the import refused, as the file holds it, and each reason why. */
export type RefusedLine = {
  line: number;
  cells: readonly string[];
  refusals: Refusal[];
};

/** The refusals whose detail is the field at fault: its value is shown. */
const ABOUT_A_VALUE = new Set(["value_duplicate", "unique_value_too_long"]);

const byLine = (a: ImportError, b: ImportError) => a.line - b.line;

/**
 * Where an import that only adds rows stands in its file (ADR 0149): the
 * lines done, written in the transaction that wrote the last of them,
 * and what it counted and reported of them.
 */
export type ImportCheckpoint = {
  line: number;
  inserted: number;
  /** Rows an import by key changed, when it has some. */
  updated?: number;
  failed: number;
  emptyFormulas: number;
  errors: ImportError[];
};

/** A line whose key a later line of the file wrote again. */
type ReplacedLine = { line: number; by: number; key: string };

/** A key written by `line`, over the `earlier` lines of its batch. */
export type KeyedLine = {
  key: string;
  /** The key as the line says it. */
  said: string;
  line: number;
  earlier: readonly number[];
};

export type ImportCounts = {
  inserted: number;
  updated: number;
  /** Rows found by their key that held what their line says already. */
  unchanged: number;
  failed: number;
  errors: ImportError[];
  /** Lines replaced by a later one with the same key: the last one wins. */
  replaced: number;
  /** The first of them, each with the line that replaced it. */
  replacedLines: ReplacedLine[];
  /** Formula cells with no stored value, left empty. */
  emptyFormulas: number;
};

/**
 * A value quoted in a report, which is kept as JSON: a NUL is shown by its
 * picture, and a character cut in two by the replacement mark.
 */
function reportedText(text: string): string {
  return Buffer.from(text.replaceAll("\0", "\u2400")).toString();
}

/** What an import wrote, refused and replaced, one batch after another. */
export class ImportReport {
  inserted: number;
  updated = 0;
  unchanged = 0;
  private readonly errors: ImportError[];
  private replaced = 0;
  private readonly replacedLines: ReplacedLine[] = [];
  /** The last line that wrote each key, from one batch to the next. */
  private readonly keyLines = new Map<string, number>();
  /** What the batches before this one counted. */
  private before: { failed: number; emptyFormulas: number };
  /** Lines of this batch that were refused, each with its reasons. */
  private readonly refused = new Map<number, Refusal[]>();
  private batch: readonly SheetRow[] = [];

  /**
   * `resume`: where an import taken up again had stopped. `cellOf`: what a
   * line of the file holds for the field of a label.
   */
  constructor(
    resume?: ImportCheckpoint,
    private readonly cellOf: (row: SheetRow, label: string) => string = () =>
      "",
  ) {
    this.inserted = resume?.inserted ?? 0;
    this.errors = [...(resume?.errors ?? [])];
    this.before = {
      failed: resume?.failed ?? 0,
      emptyFormulas: resume?.emptyFormulas ?? 0,
    };
  }

  startBatch(rows: readonly SheetRow[]): void {
    const { failed, emptyFormulas } = this.countsTo(Infinity);
    this.before = { failed, emptyFormulas };
    this.refused.clear();
    this.batch = rows;
  }

  /** Refuses a line, once for each cell at fault: it counts as one. */
  refuse(line: number, refusal: Refusal): void {
    const said = { ...refusal, value: reportedText(refusal.value) };
    const before = this.refused.get(line);
    if (before) before.push(said);
    else this.refused.set(line, [said]);
    if (this.errors.length < MAX_ERRORS) this.errors.push({ line, ...said });
  }

  /** Refuses a line for what its write was answered. */
  refuseWrite(line: number, error: AppError): void {
    const row = ABOUT_A_VALUE.has(error.code)
      ? this.batch.find((item) => item.line === line)
      : undefined;
    this.refuse(line, {
      column: error.detail ?? "",
      value: row ? cutTo(this.cellOf(row, error.detail ?? ""), 80) : "",
      message: "Refused",
      code: error.code,
      ...(error.detail ? { detail: error.detail } : {}),
    });
  }

  /** This batch's refused lines, in the file's order. */
  refusedLines(): RefusedLine[] {
    return this.batch.flatMap(({ line, cells }) => {
      const refusals = this.refused.get(line);
      return refusals ? [{ line, cells, refusals }] : [];
    });
  }

  /** Counts the lines each key written replaced, a refused one's apart. */
  settleKeys(written: readonly KeyedLine[]): void {
    for (const { key, said, line, earlier } of written) {
      if (this.refused.has(line)) continue;
      const last = this.keyLines.get(key);
      for (const over of last === undefined ? earlier : [last, ...earlier]) {
        this.replaced += 1;
        if (this.replacedLines.length < MAX_ERRORS) {
          this.replacedLines.push({
            line: over,
            by: line,
            key: reportedText(cutTo(said, 80)),
          });
        }
      }
      this.keyLines.set(key, line);
    }
  }

  /** Where the import stands once the lines up to `line` are done. */
  stateAt(
    line: number,
    inserted: number,
    updated = this.updated,
  ): ImportCheckpoint {
    return {
      line,
      inserted,
      ...(updated > 0 ? { updated } : {}),
      ...this.countsTo(line),
      errors: this.errors.filter((error) => error.line <= line).sort(byLine),
    };
  }

  counts(): ImportCounts {
    return {
      inserted: this.inserted,
      updated: this.updated,
      unchanged: this.unchanged,
      ...this.countsTo(Infinity),
      // A batch finds the cells at fault first, then what its write refuses.
      errors: [...this.errors].sort(byLine),
      replaced: this.replaced,
      replacedLines: this.replacedLines,
    };
  }

  private countsTo(line: number): { failed: number; emptyFormulas: number } {
    return {
      failed:
        this.before.failed +
        [...this.refused.keys()].filter((refused) => refused <= line).length,
      emptyFormulas: this.batch.reduce(
        (sum, row) => (row.line <= line ? sum + (row.emptyFormulas ?? 0) : sum),
        this.before.emptyFormulas,
      ),
    };
  }
}
