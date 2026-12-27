import { cellDisplay, type Locale } from "@tableurdb/core";
import type { Collaborator } from "./types";

type Column = Parameters<typeof cellDisplay>[1] & { config: unknown };

/** Whether a field's text is Markdown, drawn with its formatting. */
export function isFormatted(
  column: Pick<Column, "fieldType" | "config">,
): boolean {
  return (
    column.fieldType === "long_text" &&
    (column.config as { richText?: unknown }).richText === true
  );
}

/** Backticks that close on the line they open are code in a line. */
const FENCE = /^ {0,3}(?:```[^`]*$|~~~)/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}(?:>[ \t]?)+/;
const HEADING = /^ {0,3}#{1,6}[ \t]+/;
const TASK = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\][ \t]+/;
const BULLET = /^([ \t]*)[-*+][ \t]+/;
/** Code in a line, which keeps its marks: split out before the others go. */
const CODE = /((?<!`)`+[^`]+`+)/;
const LINK = /!?\[([^[\]]*)\]\([^()\s]*(?:[ \t]+"[^"]*")?\)/g;
const STARS = /(?<![*\\])(\*{1,3})([^*\s](?:[^*]*[^*\s\\])?)\1(?!\*)/g;
const LOW_LINES = /(?<![\w\\])(_{1,3})([^_\s](?:[^_]*[^_\s\\])?)\1(?!\w)/g;
const STRUCK = /(?<![~\\])~~([^~\s](?:[^~]*[^~\s\\])?)~~(?!~)/g;
const ESCAPED = /\\([!-/:-@[-`{-~])/g;

/** Words in bold inside words in italics, or the reverse: one pass each. */
function unmarked(text: string): string {
  return text
    .replace(LINK, "$1")
    .replace(STARS, "$2")
    .replace(STARS, "$2")
    .replace(LOW_LINES, "$2")
    .replace(LOW_LINES, "$2")
    .replace(STRUCK, "$1")
    .replace(ESCAPED, "$1");
}

/**
 * A formatted text without its marks, where there is no room to draw it: a
 * grid's line, a card, a name. Its lines stay, a list's items keep a dot, a
 * task its box. Each pattern stops at the mark it looks for, so that a text
 * made to be slow is read in one go.
 */
export function withoutMarks(text: string): string {
  let inCode = false;
  return text
    .split("\n")
    .flatMap((line) => {
      if (FENCE.test(line)) {
        inCode = !inCode;
        return [];
      }
      if (inCode) return [line];
      if (RULE.test(line)) return [];
      return [
        line
          .replace(QUOTE, "")
          .replace(HEADING, "")
          .replace(TASK, (_match, indent: string, tick: string) =>
            tick === " " ? `${indent}☐ ` : `${indent}☑ `,
          )
          .replace(BULLET, "$1• ")
          .split(CODE)
          .map((part, index) =>
            index % 2 === 0 ? unmarked(part) : part.replaceAll("`", ""),
          )
          .join(""),
      ];
    })
    .join("\n")
    .trim();
}

/**
 * A value as the page writes it on a line. What copies it, compares it or
 * edits it takes `cellDisplay`, which holds a formatted text as it was typed.
 */
export function shownText(
  value: unknown,
  column: Column,
  locale: Locale,
  people: ReadonlyMap<string, Collaborator>,
): string {
  const text = cellDisplay(value, column, locale, people);
  return isFormatted(column) ? withoutMarks(text) : text;
}
