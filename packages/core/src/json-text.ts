import { ceilingOf } from "./limits";
import { trimEndRun } from "./plain-text";

/**
 * The text of a JSON field: an object or a list, in one spelling, a space
 * after each colon and each comma and none elsewhere, which is how
 * PostgreSQL's jsonb and MySQL's JSON print a document. The engines that
 * keep a document as text are given that spelling. Nothing here reads a
 * number or a string of the document into a JavaScript value and writes
 * it back: a number of forty digits and `1.50` leave as they came, and one
 * with an exponent is written out digit by digit, as `jsonb` prints it.
 */

/** The longest document a JSON field takes, in its kept spelling. */
export const JSON_MAX_CHARS = ceilingOf("cell.json_chars");

/**
 * How deep a document nests at most: what MySQL's JSON type takes, the
 * lowest of the engines' limits.
 */
export const JSON_MAX_DEPTH = ceilingOf("cell.json_depth");

const SPACE = new Set([" ", "\t", "\n", "\r"]);

/**
 * Walks a text already known to be JSON, part by part: a string whole, a
 * bracket, a comma or a colon, or a run of anything else (a number,
 * `true`, `false`, `null`). Spaces between parts are skipped.
 */
function* parts(text: string): Generator<string> {
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (SPACE.has(char)) {
      at += 1;
      continue;
    }
    if (char === '"') {
      let end = at + 1;
      while (end < text.length && text.charAt(end) !== '"') {
        end += text.charAt(end) === "\\" ? 2 : 1;
      }
      yield text.slice(at, end + 1);
      at = end + 1;
      continue;
    }
    if ("{}[],:".includes(char)) {
      yield char;
      at += 1;
      continue;
    }
    let end = at + 1;
    while (
      end < text.length &&
      !SPACE.has(text.charAt(end)) &&
      !'{}[],:"'.includes(text.charAt(end))
    ) {
      end += 1;
    }
    yield text.slice(at, end);
    at = end;
  }
}

/**
 * True for what JSON allows in a key or a string and PostgreSQL's `jsonb`
 * refuses: a nul, and half of a surrogate pair.
 */
function unstorable(text: string): boolean {
  return text.includes("\u0000") || /\p{Cs}/u.test(text);
}

const NUMBER = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,9}))?$/;

/** The digits after the point a number of `jsonb` may have: the type's own scale. */
const JSONB_SCALE = 16_383;

/**
 * A number of a document as `jsonb` keeps it: with its digits, and an
 * exponent written out (`1.50e3` is `1500`, `1e-2` is `0.01`). `undefined`
 * for one too long written out, which ten typed characters can ask, and for
 * one the database's type does not hold.
 */
function writtenOut(part: string): string | undefined {
  const [, sign = "", whole = "", fraction = "", power = "0"] =
    NUMBER.exec(part) ?? [];
  if (whole === "") return undefined;
  const digits = `${whole}${fraction}`;
  const point = whole.length + Number(power);
  if (Math.abs(point) > JSON_MAX_CHARS) return undefined;
  const padded = digits
    .padStart(digits.length + Math.max(0, 1 - point), "0")
    .padEnd(point, "0");
  const at = Math.max(1, point);
  const decimals = padded.slice(at);
  if (decimals.length > JSONB_SCALE) return undefined;
  const integer = padded.slice(0, at).replace(/^0+(?=\d)/, "");
  const minus = /[1-9]/.test(digits) ? sign : "";
  return `${minus}${integer}${decimals && `.${decimals}`}`;
}

/** True for a part that is neither a string, a bracket nor a word. */
function isNumber(part: string): boolean {
  return /^[-\d]/.test(part);
}

/**
 * A typed text as the document a JSON field keeps, in its one spelling.
 * `undefined` when it is not JSON, is a bare value (`12`, `"a"`, `null`),
 * nests too deep, is too long, holds a number the database does not, or
 * names a key twice in one object: the database would keep the last, and
 * the first would be lost unsaid.
 */
export function parseJsonDocument(text: string): string | undefined {
  const trimmed = text.trim();
  const first = trimmed.charAt(0);
  // The cheap refusals first: nothing of a long text is parsed.
  if (first !== "{" && first !== "[") return undefined;
  if (trimmed.length > JSON_MAX_CHARS * 10) return undefined;
  try {
    JSON.parse(trimmed, (key, value: unknown) => {
      if (unstorable(key)) throw new SyntaxError("unstorable");
      if (typeof value === "string" && unstorable(value)) {
        throw new SyntaxError("unstorable");
      }
      return value;
    });
  } catch {
    // Not JSON, nested past what the parser itself takes, or holding a
    // text the database does not.
    return undefined;
  }
  let kept = "";
  let depth = 0;
  // Each open object's keys, `null` for a list; a key comes after `{` or
  // a comma, inside an object.
  const open: Array<Set<string> | null> = [];
  let key = false;
  for (const typed of parts(trimmed)) {
    const part = isNumber(typed) ? writtenOut(typed) : typed;
    if (part === undefined) return undefined;
    if (part === "{" || part === "[") {
      depth += 1;
      if (depth > JSON_MAX_DEPTH) return undefined;
      open.push(part === "{" ? new Set() : null);
      key = part === "{";
    } else if (part === "}" || part === "]") {
      depth -= 1;
      open.pop();
      key = false;
    } else if (part === ",") {
      key = open.at(-1) instanceof Set;
    } else if (key) {
      // Two spellings of one key (`"a"`, `"\u0061"`) are one key.
      const name = JSON.parse(part) as string;
      const keys = open.at(-1);
      if (keys?.has(name)) return undefined;
      keys?.add(name);
      key = false;
    }
    kept += part === "," || part === ":" ? `${part} ` : part;
    if (kept.length > JSON_MAX_CHARS) return undefined;
  }
  return kept;
}

/** A number of a document, without the zeros that end its decimals. */
const unpadded = (part: string): string =>
  part.includes(".") ? trimEndRun(trimEndRun(part, "0"), ".") : part;

/**
 * Whether MySQL's JSON type keeps each number of a document as it is: it
 * holds a whole number in 64 bits, and any other as the nearest double.
 */
export function keptByMysql(document: string): boolean {
  for (const part of parts(document)) {
    if (!isNumber(part)) continue;
    const whole = /^-?\d{1,20}$/.test(part) ? BigInt(part) : undefined;
    if (whole !== undefined && whole >= -(2n ** 63n) && whole < 2n ** 64n) {
      continue;
    }
    const held = writtenOut(String(Number(part)));
    if (held === undefined || unpadded(held) !== unpadded(part)) return false;
  }
  return true;
}

/** True for a text a JSON field takes, however its parts are spaced. */
export function isJsonDocument(value: unknown): value is string {
  return typeof value === "string" && parseJsonDocument(value) !== undefined;
}

/**
 * A document set out to be read and edited: a member or an item a line,
 * two spaces a level. A text that is no document comes back as it is.
 */
export function prettyJson(text: string): string {
  if (parseJsonDocument(text) === undefined) return text;
  let out = "";
  let depth = 0;
  let previous = "";
  const line = () => `\n${"  ".repeat(depth)}`;
  for (const part of parts(text)) {
    if (part === "}" || part === "]") {
      depth -= 1;
      // An empty object or list stays on its line: `{}`, `[]`.
      out += previous === "{" || previous === "[" ? part : `${line()}${part}`;
    } else if (part === ",") {
      out += part;
    } else if (part === ":") {
      out += ": ";
    } else {
      // A value follows its member's name on the same line; a name, an
      // item, and whatever a list holds start a line of their own.
      out += previous === ":" || previous === "" ? part : `${line()}${part}`;
      if (part === "{" || part === "[") depth += 1;
    }
    previous = part;
  }
  return out;
}

/**
 * A document as the change trail keeps it, where a row's values are JSON
 * themselves and a document is the object or the list it is, back as the
 * text a cell holds.
 */
export function jsonCellText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object") return "";
  return parseJsonDocument(JSON.stringify(value)) ?? "";
}
