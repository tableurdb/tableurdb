/**
 * Whether a cell still reads what its writer saw (ADR 0103).
 *
 * What a writer saw comes in two forms: as a read gave it, or as their own
 * last write sent it, which a page shows until it reads the row again. The
 * two differ where a field reads more than it is written with: a file reads
 * as its key, name and size, and is written as its key alone, and a link as
 * the id and the label of the row it leads to. Both sides are
 * therefore brought to what the field keeps before they are compared, so
 * that a person changing a cell twice in a row is not refused for the form
 * of their own write.
 */
import { cellText } from "./csv";
import { toDecimalString } from "./decimal";
import { comparedAs } from "./field-types";
import { canonicalDecimal, sameCell } from "./query/external-write";
import { compareCodeUnits } from "./text-order";
import { parseIsoInstant } from "./query/iso-instant";

/** Past this exponent a number is compared as it is spelled. */
const MAX_EXPONENT = 1_000;

const JSON_NUMBER = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

export function sameAsSeen(
  fieldType: string,
  current: unknown,
  seen: unknown,
): boolean {
  return sameFieldValue(
    fieldType,
    kept(fieldType, current),
    kept(fieldType, seen),
  );
}

/**
 * Two values of one field, compared as that field keeps them: a text to the
 * character, a number by value, an instant to the microsecond, a document
 * whatever the order of its keys and with every digit of its numbers. Empty
 * is only the same as empty.
 */
export function sameFieldValue(
  fieldType: string | undefined,
  left: unknown,
  right: unknown,
): boolean {
  if (
    left === null ||
    left === undefined ||
    right === null ||
    right === undefined
  ) {
    return (left ?? null) === (right ?? null);
  }
  switch (comparedAs(fieldType)) {
    case "text":
      return textOf(left) === textOf(right);
    case "document":
      return documentOf(left) === documentOf(right);
    case "instant": {
      const a = instantOf(left);
      const b = instantOf(right);
      return a !== null && b !== null ? a === b : sameCell(left, right);
    }
    case "checkbox":
    case "files":
    case "links":
    case "value":
      return sameCell(left, right);
  }
}

/**
 * A value as the key its row is found by, when a file's lines are matched
 * with a table's rows: one spelling for each value its field tells apart,
 * whoever wrote it, and nothing for an empty cell. A text is taken without
 * the spaces around it, which a file's cells often carry.
 */
export function keySpelling(fieldType: string, value: unknown): string {
  const text = cellText(value).trim();
  switch (comparedAs(fieldType)) {
    case "instant":
      return instantOf(value) ?? text;
    case "document":
      return (value ?? "") === "" ? "" : documentOf(value);
    case "links":
      return (value ?? "") === "" ? "" : linkIds(value).join("\n");
    case "value":
      // Its items apart: "a, b" is one option, or two.
      if (Array.isArray(value)) {
        return value.length === 0 ? "" : JSON.stringify(value);
      }
      return toDecimalString(text) ?? text;
    case "text":
    case "checkbox":
    case "files":
      return text;
  }
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** A cell as its field keeps it: an empty one is null, whatever said so. */
function kept(fieldType: string, value: unknown): unknown {
  if (value === undefined || value === null || value === "") return null;
  const as = comparedAs(fieldType);
  if (as === "checkbox") return value === true ? true : null;
  if (as === "document") return value;
  if (as === "links") {
    const ids = linkedIds(value);
    return ids.length === 0 ? null : ids;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    return value.map((item: unknown) =>
      as === "files" ? fileKey(item) : String(item),
    );
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") return ordered(value);
  return value;
}

/** The ids a link cell holds, read with their rows' labels or alone. */
function linkIds(value: unknown): string[] {
  const links: unknown[] = Array.isArray(value) ? value : [value];
  return links.map((link) =>
    String(
      link !== null && typeof link === "object" && "id" in link
        ? link.id
        : link,
    ),
  );
}

/** The rows a link cell leads to, in one order: none is before another. */
function linkedIds(value: unknown): string[] {
  const ids = linkIds(value).map((id) => id.toLowerCase());
  return [...new Set(ids)].sort(compareCodeUnits);
}

/** A file is its key: its name and size are read with it, not written. */
function fileKey(item: unknown): string {
  if (
    item !== null &&
    typeof item === "object" &&
    "key" in item &&
    typeof item.key === "string"
  ) {
    return item.key;
  }
  return String(item);
}

/**
 * A document in one spelling: its keys in order, each number by its exact
 * value and each string marked as one, so that `1` and `"1"` stay apart.
 * A text that is no document is compared as the text it is.
 */
function documentOf(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  try {
    return ordered(JSON.parse(text, exactValue));
  } catch {
    return `text:${text}`;
  }
}

function exactValue(
  _key: string,
  value: unknown,
  context?: { source?: string },
): unknown {
  if (typeof value === "string") return `s:${value}`;
  if (typeof value === "number") {
    return `n:${exactNumber(context?.source ?? String(value))}`;
  }
  return value;
}

/** A number's digits as they were written, `1e3` being `1000`. */
function exactNumber(source: string): string {
  const match = JSON_NUMBER.exec(source);
  if (!match) return source;
  const [, sign = "", whole = "", fraction = "", power = "0"] = match;
  const exponent = Number(power);
  if (Math.abs(exponent) > MAX_EXPONENT) return source.toLowerCase();
  const digits = `${whole}${fraction}`;
  const point = whole.length + exponent;
  const plain =
    point <= 0
      ? `0.${"0".repeat(-point)}${digits}`
      : point >= digits.length
        ? `${digits}${"0".repeat(point - digits.length)}`
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return canonicalDecimal(`${sign}${plain}`);
}

/** The same document whatever order its keys were written in. */
function ordered(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => compareCodeUnits(a, b)),
        )
      : item,
  );
}

/** The moment a date or a date and time names, to the tenth of a microsecond. */
function instantOf(value: unknown): string | null {
  const text = value instanceof Date ? value.toISOString() : value;
  if (typeof text !== "string") return null;
  const parsed = parseIsoInstant(text, 1, 7);
  if (!parsed) return null;
  const [whole = "", fraction = ""] = parsed.timestamp.split(".");
  return `${whole}.${fraction.padEnd(7, "0")}`;
}
