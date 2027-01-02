import { isEmail, isHttpUrl } from "@tableurdb/core";

/** A part of a text: words, or an address and where it leads. */
type WrittenPart = { text: string; href?: string };

/** What ends the sentence an address is in, or closes what it is set in. */
const AFTER = new Set(".,;:!?'\"*_~>]}»”’…");

/** An address without what follows it: its own brackets stay whole. */
function ended(address: string): string {
  let unopened = address.split(")").length - address.split("(").length;
  let end = address.length;
  while (end > 0) {
    const last = address[end - 1] ?? "";
    if (last === ")" && unopened > 0) unopened -= 1;
    else if (!AFTER.has(last)) break;
    end -= 1;
  }
  return address.slice(0, end);
}

/** The address a word holds, and where it begins; undefined where it has none. */
function addressIn(word: string): (WrittenPart & { at: number }) | undefined {
  const at = word.search(/https?:\/\/|mailto:/i);
  if (at >= 0) {
    const text = ended(word.slice(at));
    const leads = /^mailto:/i.test(text)
      ? isEmail(text.slice("mailto:".length))
      : isHttpUrl(text);
    return leads ? { at, text, href: text } : undefined;
  }
  if (!word.includes("@")) return undefined;
  const start = word.search(/[^("'<[{«“‘*_]/);
  const text = ended(word.slice(Math.max(start, 0)));
  return isEmail(text)
    ? { at: start, text, href: `mailto:${text}` }
    : undefined;
}

/**
 * A text cut where it holds an address one may open: a page of the web, by its
 * whole address, or a mailbox. Anything else is words, as it was written.
 */
export function writtenParts(text: string): WrittenPart[] {
  const parts: WrittenPart[] = [];
  let last = 0;
  for (const { 0: word, index } of text.matchAll(/\S+/g)) {
    const found = addressIn(word);
    if (!found?.href) continue;
    const from = index + found.at;
    if (from > last) parts.push({ text: text.slice(last, from) });
    parts.push({ text: found.text, href: found.href });
    last = from + found.text.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}
