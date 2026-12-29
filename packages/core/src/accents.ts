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

/**
 * Letters of three forms, and the pattern that holds them all: a title's (ǅ),
 * a word's end (ς), a unit's (the ohm). PostgreSQL, putting case aside, tries a
 * sign's small letter and its capital: a third form is neither, and would not
 * even find itself. Alone in a class it is tried the same way, in a span it is
 * itself too.
 */
const THREE_FORMS: ReadonlyArray<readonly [forms: string, pattern: string]> = [
  ["Ǆǅǆ", String.raw`[\u01c4-\u01c6]`],
  ["Ǉǈǉ", String.raw`[\u01c7-\u01c9]`],
  ["Ǌǋǌ", String.raw`[\u01ca-\u01cc]`],
  ["Ǳǲǳ", String.raw`[\u01f1-\u01f3]`],
  ["Θθ\u03f4", String.raw`[\u03b8\u03f4]`],
  ["Σσς", String.raw`[\u03c3\u03c2]`],
  ["Ωω\u2126", String.raw`[\u03c9\u2126]`],
];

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
  // Latin letters with an accent end before Greek's own (U+1F00); the signs of
  // the kelvin and the ångström are letters too.
  const codes = Array.from({ length: 0x1f00 - 0xc0 }, (_, at) => 0xc0 + at);
  for (const code of [...codes, 0x212a, 0x212b]) {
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

/** Past the accents typed apart from a letter, which are part of it. */
function pastMarks(signs: readonly string[], from: number): number {
  let next = from;
  while (ONLY_MARKS.test(signs[next] ?? "")) next += 1;
  return next;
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
  let at = 0;
  while (at < signs.length) {
    const sign = signs[at] ?? "";
    at += 1;
    let letters = readSign(sign);
    if (letters === "") {
      const three = THREE_FORMS.find(([forms]) => forms.includes(sign));
      parts.push(three?.[1] ?? literalPattern(sign));
      continue;
    }
    at = pastMarks(signs, at);
    const next = readSign(signs[at]);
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
