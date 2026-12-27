import { coerceCellValue, isEmail, isHttpUrl } from "./cell-values";
import { OPTION_COLORS, type SelectOption } from "./field-config";
import type { WritableType } from "./field-types";
import { isIsoDateTime } from "./iso-date";
import {
  isAmbiguousDate,
  isWrittenAsLoss,
  readInstantText,
} from "./typed-text";
import { cutTo } from "./plain-text";

/** The few values that kept a column from the type of all its others. */
export type StrayValues = {
  fieldType: "number" | "date" | "datetime";
  count: number;
  /** The values looked at, the blank ones left out. */
  of: number;
  /** The first of them, cut short. */
  first: string;
};

export type InferredField = {
  fieldType: WritableType;
  options?: SelectOption[];
  stray?: StrayValues;
};

const SAMPLE = 2_000;
/** The options a single select is guessed with, at most. */
const SELECT_OPTIONS = 25;

/** The stray values a guess names: past so many, or one in ten, they are no slip. */
const STRAY_VALUES = 20;
/** What it quotes of the first of them. */
const STRAY_CHARS = 40;

const PLAIN = { config: {} };
/** An instant at midnight in UTC: a day, as many files write one. */
const MIDNIGHT = /T00:00(:00)?(\.0+)?(Z|[+-]00:00)$/;

/**
 * Whether digits are a code and no quantity: a postal code, an account or
 * a part number that begins with a zero, a telephone number that begins
 * with one or with a plus. A number field would keep `01000` as 1000.
 */
export function isDigitCode(value: string): boolean {
  const text = value.trim();
  return /^[+-]?0\s?\d/.test(text) || /^\+\d[\d\s]{6,}$/.test(text);
}

/** A type all of a column's values fit, or all but a few. */
class Candidate {
  private misses = 0;
  private first = "";
  private open = true;

  /** Whether another value may still tell something of it. */
  get asked(): boolean {
    return this.open;
  }

  get fitsAll(): boolean {
    return this.open && this.misses === 0;
  }

  miss(value: string): void {
    if (this.misses === 0) this.first = value;
    this.misses += 1;
    if (this.misses > STRAY_VALUES) this.close();
  }

  close(): void {
    this.open = false;
  }

  strays(seen: number): Omit<StrayValues, "fieldType"> | undefined {
    return this.open && this.misses > 0 && this.misses * 10 <= seen
      ? {
          count: this.misses,
          of: seen,
          first:
            this.first.length > STRAY_CHARS
              ? `${cutTo(this.first, STRAY_CHARS)}…`
              : this.first,
        }
      : undefined;
  }
}

/**
 * A field type guessed from text values seen one at a time, as many as
 * come: the same guess as `inferFieldType` makes of them all, holding
 * only what each candidate type still needs. Empty cells are ignored.
 */
export class FieldGuess {
  private seen = 0;
  private boolean = true;
  private readonly numbers = new Candidate();
  /** Whether every value is `(1)` or `1-`: a loss, or as well a reference. */
  private losses = true;
  /** Values that name a day or an instant; `timed`: one at least its time. */
  private readonly moments = new Candidate();
  private timed = false;
  private email = true;
  private url = true;
  private long = false;
  private short = true;
  private many = false;
  private readonly lowered = new Set<string>();
  private readonly distinct = new Set<string>();

  /**
   * `asked`: the file's reader will be asked what its commas are and which
   * comes first in its dates, so `1,234` counts as a number and `03/04/2026`
   * as a date. Otherwise they stay texts, kept as written.
   */
  constructor(private readonly asked = false) {}

  add(raw: string): void {
    const value = raw.trim();
    if (value === "") return;
    this.seen += 1;
    if (this.boolean) {
      if (
        coerceCellValue({ fieldType: "boolean", ...PLAIN }, value) === undefined
      ) {
        this.boolean = false;
      } else if (this.lowered.size <= 4) {
        this.lowered.add(value.toLowerCase());
      }
    }
    if (this.losses && !isWrittenAsLoss(value)) this.losses = false;
    if (this.numbers.asked) {
      // One code among numbers makes them codes: none is a slip.
      if (isDigitCode(value)) this.numbers.close();
      else if (
        coerceCellValue(
          { fieldType: "number", ...PLAIN },
          value,
          this.asked ? { decimalMark: "." } : {},
        ) === undefined
      ) {
        this.numbers.miss(value);
      }
    }
    // A day among times is the one at midnight, as a workbook holds it.
    if (this.moments.asked && !this.isDay(value)) {
      if (this.isInstant(value)) this.timed = true;
      else this.moments.miss(value);
    }
    if (this.email && !isEmail(value)) this.email = false;
    if (this.url && !isHttpUrl(value)) this.url = false;
    if (value.length > 255 || value.includes("\n")) this.long = true;
    if (value.length > 40) this.short = false;
    if (!this.many) {
      this.distinct.add(value);
      if (this.distinct.size > SELECT_OPTIONS) this.many = true;
    }
  }

  /** A day, or the midnight in UTC that stands for one. */
  private isDay(value: string): boolean {
    if (isIsoDateTime(value)) return MIDNIGHT.test(value);
    return (
      coerceCellValue({ fieldType: "date", ...PLAIN }, value) !== undefined ||
      (this.asked && isAmbiguousDate(value) && !/[\sT]\d/.test(value))
    );
  }

  /** A day and its time, with its zone or without: `2026-07-01 14:30`. */
  private isInstant(value: string): boolean {
    return (
      readInstantText(value, {
        timeZone: "UTC",
        ...(this.asked && isAmbiguousDate(value)
          ? { order: "day-first" as const }
          : {}),
      }) !== undefined
    );
  }

  /** The values that alone kept the column from a number or a date. */
  private stray(): StrayValues | undefined {
    const number = this.losses ? undefined : this.numbers.strays(this.seen);
    const moment = this.moments.strays(this.seen);
    if (number && (!moment || number.count <= moment.count)) {
      return { fieldType: "number", ...number };
    }
    return moment && { fieldType: this.timed ? "datetime" : "date", ...moment };
  }

  /**
   * The guess so far. A short list of repeated values becomes a single
   * select with options; numbers or dates but for a few values are a text
   * that names the first of them, never a list of choices.
   */
  result(): InferredField {
    if (this.seen === 0) return { fieldType: "text" };
    if (this.boolean && this.lowered.size <= 4) return { fieldType: "boolean" };
    if (this.numbers.fitsAll && !this.losses) return { fieldType: "number" };
    if (this.moments.fitsAll) {
      return { fieldType: this.timed ? "datetime" : "date" };
    }
    if (this.email) return { fieldType: "email" };
    if (this.url) return { fieldType: "url" };
    const stray = this.stray();
    if (stray) return { fieldType: this.long ? "long_text" : "text", stray };
    if (this.long) return { fieldType: "long_text" };
    const repeated =
      this.seen >= 5 &&
      !this.many &&
      this.distinct.size <= Math.min(SELECT_OPTIONS, Math.floor(this.seen / 2));
    if (repeated && this.short) {
      return {
        fieldType: "single_select",
        options: [...this.distinct].map((name, index) => ({
          name: cutTo(name, 80),
          color: OPTION_COLORS[index % OPTION_COLORS.length] ?? "gray",
        })),
      };
    }
    return { fieldType: "text" };
  }
}

/**
 * Guesses a field type from imported text values, the first 2,000 of
 * them. Empty cells are ignored. A short list of repeated values becomes
 * a single select with options.
 */
export function inferFieldType(
  raw: readonly string[],
  asked = false,
): InferredField {
  const guess = new FieldGuess(asked);
  for (const value of raw.slice(0, SAMPLE)) guess.add(value);
  return guess.result();
}
