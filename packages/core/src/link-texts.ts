import { renderTemplate, templateKeys } from "./automation";

/** What a text of a field of links names, piece by piece. */
export type LinkPiece =
  /** The rows another field of links holds. */
  | { ids: readonly string[] }
  /** An identifier or a title; `items`, what it reads as when it is a list. */
  | { text: string; items: readonly string[] };

/** Nothing but what sets keys apart. */
const APART = /^[\s,;]*$/;

/** The texts of a JSON list, which a script or an answer gives; null for any other text. */
function jsonList(text: string): string[] | null {
  if (!text.startsWith("[")) return null;
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(read)) return null;
  const items = read.map((item: unknown) =>
    typeof item === "string" || typeof item === "number"
      ? String(item).trim()
      : null,
  );
  return items.every((item) => item !== null) ? items.filter(Boolean) : null;
}

function pieceOf(written: string): LinkPiece[] {
  const text = written.trim();
  if (text === "") return [];
  const listed = jsonList(text);
  if (listed) return listed.map((item) => ({ text: item, items: [item] }));
  const items = text
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? [{ text, items }] : [];
}

/**
 * The rows a text names in a field of links. Keys alone, however they are set
 * apart, are read one by one: what a value holds is never cut by the comma of
 * another. `linked` holds the rows of the fields of links, by name: written as
 * a text, they would be titles.
 */
export function linkPieces(
  template: string,
  values: Readonly<Record<string, string>>,
  linked: Readonly<Record<string, readonly string[]>>,
): LinkPiece[] {
  const keys = templateKeys(template);
  if (keys.length === 0 || !APART.test(renderTemplate(template, {}))) {
    return pieceOf(renderTemplate(template, values));
  }
  return keys.flatMap((key) =>
    Object.hasOwn(linked, key)
      ? [{ ids: linked[key] ?? [] }]
      : pieceOf(renderTemplate(`{{${key}}}`, values)),
  );
}
