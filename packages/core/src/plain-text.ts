/**
 * Edits on texts that come from outside (a client's type names, numbers,
 * labels) done in one pass. A regular expression such as `/0+$/` or
 * `/\(.*$/` is tried again at every position: on a long text built for it,
 * a run of `0` or `(`, it turns quadratic.
 */

/** `text` without `char` repeated at its end: `12.500`, `"0"` → `12.5`. */
export function trimEndRun(text: string, char: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === char) end -= 1;
  return text.slice(0, end);
}

/** `text` without `char` repeated at either end: `__a_b__` → `a_b`. */
export function trimRuns(text: string, char: string): string {
  let start = 0;
  while (start < text.length && text[start] === char) start += 1;
  return trimEndRun(text.slice(start), char);
}

/**
 * At most `length` code units of `text`, never half a character: one past
 * the first 65,536 (an emoji) takes two, and a JSON column refuses a text
 * that ends on the first.
 */
export function cutTo(text: string, length: number): string {
  if (text.length <= length) return text;
  const last = text.charCodeAt(length - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? length - 1 : length);
}

/**
 * `text` in `length` code units, an ellipsis last where it is cut: after a
 * line, or after a word where that line would leave out most of it. A number
 * cut in its middle would be read as another.
 */
export function cutBetween(text: string, length: number): string {
  if (text.length <= length) return text;
  const room = cutTo(text, length - 2);
  const line = room.lastIndexOf("\n");
  if (line >= length / 2) return `${room.slice(0, line).trimEnd()}\n…`;
  const word = Math.max(line, room.lastIndexOf(" "));
  return word >= length / 2 ? `${room.slice(0, word).trimEnd()} …` : `${room}…`;
}

/** `text` up to the first `char`, or whole: `decimal(10,2)` → `decimal`. */
export function cutAt(text: string, char: string): string {
  const at = text.indexOf(char);
  return at < 0 ? text : text.slice(0, at);
}

/** `text` up to its first white space, or whole: `int unsigned` → `int`. */
export function cutAtSpace(text: string): string {
  const at = text.search(/\s/);
  return at < 0 ? text : text.slice(0, at);
}

/**
 * `text` without each `(…)` group, up to the first `)` after its `(`:
 * `timestamp(3) with time zone` → `timestamp with time zone`. A `(` that
 * no `)` closes stays, with what follows it.
 */
export function withoutGroups(text: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const open = text.indexOf("(", from);
    if (open < 0) break;
    const close = text.indexOf(")", open + 1);
    if (close < 0) break;
    out += text.slice(from, open);
    from = close + 1;
  }
  return out + text.slice(from);
}

/**
 * `text` without everything from its first `(` to its last `)`:
 * `numeric(12,2)[]` → `numeric[]`. Without both, `text` stays.
 */
export function withoutOuterGroup(text: string): string {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  return open >= 0 && close > open
    ? text.slice(0, open) + text.slice(close + 1)
    : text;
}

/** A NUL, or half of a surrogate pair: `u` reads a whole pair as one. */
const UNWRITABLE = /[\0\p{Cs}]/u;
const ALL_UNWRITABLE = /[\0\p{Cs}]/gu;

/** A text as it can be kept, what cannot be (`UNWRITABLE`) marked as lost. */
export function writableText(text: string): string {
  return text.replaceAll(ALL_UNWRITABLE, "\uFFFD");
}

/** A value met in the walk of an input, and the steps that lead to it. */
type Met = { value: unknown; step?: string | number; under?: Met };

function pathOf(met: Met): Array<string | number> {
  const steps: Array<string | number> = [];
  for (let at: Met | undefined = met; at; at = at.under) {
    if (at.step !== undefined) steps.push(at.step);
  }
  return steps.reverse();
}

/**
 * Where a value from outside first holds a text nothing can keep, by the steps
 * to it, if it does: PostgreSQL's text takes no NUL, its JSON no half of a
 * surrogate pair, and a name lookup throws on either. Objects and arrays are
 * walked with a list, not by recursion: a body may be nested as deep as its
 * size allows. What is under an `echoed` key is what the caller read and sends
 * back to compare, which a client's database may hold.
 */
export function unwritableTextAt(
  value: unknown,
  echoed: ReadonlySet<string> = new Set(),
): Array<string | number> | undefined {
  const pending: Met[] = [{ value }];
  for (let met = pending.pop(); met; met = pending.pop()) {
    const item = met.value;
    if (typeof item === "string") {
      if (UNWRITABLE.test(item)) return pathOf(met);
    } else if (Array.isArray(item)) {
      for (let step = item.length - 1; step >= 0; step -= 1) {
        pending.push({ value: item[step] as unknown, step, under: met });
      }
    } else if (typeof item === "object" && item !== null) {
      // A plain object, or the bare kind a query string parses into; a
      // buffer, a date or a stream has a longer line of prototypes.
      const kind = Object.getPrototypeOf(item) as object | null;
      if (kind !== null && Object.getPrototypeOf(kind) !== null) continue;
      const entries = Object.entries(item);
      if (entries.some(([key]) => UNWRITABLE.test(key))) return pathOf(met);
      for (const [step, inner] of entries.reverse()) {
        if (!echoed.has(step)) pending.push({ value: inner, step, under: met });
      }
    }
  }
  return undefined;
}

/** Whether a value from outside holds a text nothing can keep. */
export function holdsUnwritableText(value: unknown): boolean {
  return unwritableTextAt(value) !== undefined;
}
