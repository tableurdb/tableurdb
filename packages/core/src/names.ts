import { z } from "zod";
import { RESERVED_COLUMN_NAMES } from "./field-types";
import { AppError } from "./errors";
import { ceilingOf } from "./limits";
import { cutTo, trimRuns } from "./plain-text";

export const COLUMN_NAME = /^[a-z_][a-z0-9_]*$/;

export const columnNameSchema = z.string().regex(COLUMN_NAME).max(63);

/**
 * What no name holds: control characters, line and paragraph breaks, and
 * the marks that turn the direction of a text around, with which a name
 * could be read as another. The inside of a class of a pattern (`u`).
 */
export const NOT_IN_A_NAME =
  "\\p{Cc}\\p{Zl}\\p{Zp}\\u202A-\\u202E\\u2066-\\u2069";

/**
 * Names of bases, tables, views, folders, dashboards, widgets, groups,
 * and people: any text of one line that holds a letter or a digit, so
 * that there is something to read, to sort, and to search. A sign of
 * money, a comma, a percent sign, a dash, a picture: all are text.
 */
/** The characters such a name holds, which a field typing one keeps to. */
export const NAME_CHARS = ceilingOf("name.chars");

/** The longest password an account takes; the shortest is the instance's. */
export const PASSWORD_CHARS = ceilingOf("auth.password_chars");

export const labelSchema = z
  .string()
  .trim()
  .min(1)
  .max(NAME_CHARS)
  .regex(new RegExp(`^(?=.*[\\p{L}\\p{N}])[^${NOT_IN_A_NAME}]+$`, "u"));

/**
 * Words that came from elsewhere on one line, whole: what no name holds
 * becomes a space, and runs of spaces one.
 */
export function onOneLine(text: string): string {
  return text
    .replace(new RegExp(`[${NOT_IN_A_NAME}]`, "gu"), " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Words that came from elsewhere (a file, an import, an identity
 * provider) as a name may hold them: on one line, and cut to a name's
 * length. The result is still to be asked of `labelSchema`: nothing may
 * be left.
 */
export function tidyLabel(text: string): string {
  return cutTo(onOneLine(text), NAME_CHARS).trim();
}

/** The most characters a file's name keeps, its extension included. */
const FILENAME_CHARS = 200;

/** Cuts a file's name too long before its extension, never inside a character. */
export function shortFilename(name: string): string {
  if (name.length <= FILENAME_CHARS) return name;
  const extension = /\.[^.\s]{1,16}$/.exec(name)?.[0] ?? "";
  return `${cutTo(name, FILENAME_CHARS - extension.length).trim()}${extension}`;
}

/** The longest label of a field, as typed on a screen or sent. */
export const FIELD_LABEL_CHARS = 100;

/** Column labels: any printable text except braces, which delimit formula references. */
export const columnLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(FIELD_LABEL_CHARS)
  .regex(/^[^\p{Cc}{}]+$/u);

export function isReservedColumnName(name: string): boolean {
  return RESERVED_COLUMN_NAMES.has(name) || name.startsWith("tableurdb_");
}

/** Letters that stand for two, or carry a stroke, which no form takes apart. */
const WHOLE_LETTERS: Readonly<Record<string, string>> = {
  œ: "oe",
  Œ: "Oe",
  æ: "ae",
  Æ: "Ae",
  ß: "ss",
  ø: "o",
  Ø: "O",
  ł: "l",
  Ł: "L",
  đ: "d",
  Đ: "D",
};

/** A text without its accents: `Main d'œuvre` becomes `Main d'oeuvre`. */
function unaccented(text: string): string {
  return text
    .replace(/[œŒæÆßøØłŁđĐ]/g, (letter) => WHOLE_LETTERS[letter] ?? letter)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * A name in capitals run together, as a program names a type: `Purchase
 * orders (€)` becomes `PurchaseOrders`. Empty when the text holds no letter
 * or digit of the Latin alphabet.
 */
export function pascalName(text: string): string {
  return unaccented(text)
    .split(/[^A-Za-z0-9]+/)
    .map((word) => word.slice(0, 1).toUpperCase() + word.slice(1))
    .join("");
}

/**
 * Derives a stable snake_case column name from a label, unique against
 * `taken`. `Prix TTC (€)` becomes `prix_ttc`, a clash becomes `prix_ttc_2`.
 */
export function deriveColumnName(
  label: string,
  taken: ReadonlySet<string>,
): string {
  const base =
    trimRuns(
      unaccented(label)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_"),
      "_",
    ).slice(0, 48) || "field";
  const safe =
    /^[0-9]/.test(base) || isReservedColumnName(base) ? `f_${base}` : base;
  if (!taken.has(safe)) {
    return safe;
  }
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${safe}_${suffix}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
  throw new AppError("invalid_column");
}
