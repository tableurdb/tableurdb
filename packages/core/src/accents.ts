/** A text with its case and its accents put aside: "Société" reads "societe". */
export function folded(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** What was typed as a pattern that holds it alone: none of it is one. */
export function literalPattern(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`);
}

/** The accents a letter may carry beside it, written apart from it. */
const MARKS = String.raw`[\u0300-\u036f]*`;
const ONLY_MARKS = /^[\u0300-\u036f]+$/;

/** Letters a stroke or a lost dot sets apart, which Unicode does not take apart. */
const STRUCK: Readonly<Record<string, string>> = {
  ł: "l",
  ø: "o",
  đ: "d",
  ħ: "h",
  ŧ: "t",
  ı: "i",
};

/** Two letters written as one, in both cases, and with an accent of their own. */
const JOINED: ReadonlyMap<string, string> = new Map([
  ["ss", "ßẞ"],
  ["oe", "œŒ"],
  ["ae", "æÆǽǼǣǢ"],
]);

/** The Latin letter another is, accents aside; undefined for any other sign. */
function latinLetter(sign: string): string | undefined {
  const [letter = "", ...marks] = sign.normalize("NFD").toLowerCase();
  const base = STRUCK[letter] ?? letter;
  if (!/^[a-z]$/.test(base)) return undefined;
  return marks.length === 0 || ONLY_MARKS.test(marks.join(""))
    ? base
    : undefined;
}

/**
 * A sign by its number, which a database takes whatever it writes its texts
 * in, and reads as this sign where that is UTF-8 (`CLIENT_POSTGRES`).
 */
const numbered = (code: number) => `\\u${code.toString(16).padStart(4, "0")}`;
const numberOf = (sign: string) => numbered(sign.codePointAt(0) ?? 0);

/** Each Latin letter as a pattern of all it is written with. */
const kept: { patterns?: ReadonlyMap<string, string> } = {};

function letterPatterns(): ReadonlyMap<string, string> {
  if (kept.patterns) return kept.patterns;
  const spans = new Map<string, Array<[from: number, to: number]>>();
  // Latin letters with an accent end before Greek's own (U+1F00).
  for (let code = 0xc0; code < 0x1f00; code++) {
    const letter = latinLetter(String.fromCodePoint(code));
    if (letter === undefined) continue;
    const held = spans.get(letter) ?? [];
    const last = held.at(-1);
    if (last?.[1] === code - 1) last[1] = code;
    else held.push([code, code]);
    spans.set(letter, held);
  }
  kept.patterns = new Map(
    Array.from("abcdefghijklmnopqrstuvwxyz", (letter) => {
      const others = (spans.get(letter) ?? []).map(([from, to]) =>
        from === to ? numbered(from) : `${numbered(from)}-${numbered(to)}`,
      );
      return [letter, `[${letter}${others.join("")}]${MARKS}`];
    }),
  );
  return kept.patterns;
}

/** What a sign is looked for as: a letter, two, or none where it is itself. */
function readSign(sign: string | undefined): string {
  if (!sign) return "";
  for (const [pair, joined] of JOINED) if (joined.includes(sign)) return pair;
  return latinLetter(sign) ?? "";
}

/** The last sign of a letter: the accents typed apart from it are part of it. */
function pastMarks(signs: readonly string[], letter: number): number {
  let last = letter;
  while (ONLY_MARKS.test(signs[last + 1] ?? "")) last += 1;
  return last;
}

/**
 * The pattern of a text looked for whatever its accents, for an expression
 * that puts case aside: `societe` finds "Société", and `société` "Societe".
 * PostgreSQL and the page read it alike. The accents of Latin letters only:
 * elsewhere a mark may be the letter itself (й, が), and is looked for as it
 * was typed.
 */
export function accentPattern(text: string): string {
  const patterns = letterPatterns();
  const one = (letter: string) => patterns.get(letter) ?? letter;
  const signs = Array.from(text);
  const parts: string[] = [];
  for (let at = 0; at < signs.length; at++) {
    const sign = signs[at] ?? "";
    let letters = readSign(sign);
    if (letters === "") {
      // A sigma that ends a word is one still.
      parts.push(/[σς]/iu.test(sign) ? "[σς]" : literalPattern(sign));
      continue;
    }
    at = pastMarks(signs, at);
    const next = readSign(signs[at + 1]);
    if (next.length === 1 && JOINED.has(letters + next)) {
      letters += next;
      at = pastMarks(signs, at + 1);
    }
    const joined = Array.from(JOINED.get(letters) ?? "", numberOf);
    parts.push(
      joined.length > 0
        ? `(?:${Array.from(letters, one).join("")}|[${joined.join("")}]${MARKS})`
        : one(letters),
    );
  }
  return parts.join("");
}
