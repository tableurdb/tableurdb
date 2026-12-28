/**
 * What a telephone is asked to dial for a number as it was typed: its
 * digits, and the `+` that starts an international one. `+33 (0)1 …` writes
 * a zero that is dialled inside the country only. Null when it holds too
 * few digits to call.
 */
export function telephoneHref(typed: string): string | null {
  const text = typed.trim();
  const abroad = text.startsWith("+");
  const digits = (abroad ? text.replace(/\(0\)/, "") : text).replace(
    /[^0-9]/g,
    "",
  );
  return digits.length < 3 ? null : `tel:${abroad ? "+" : ""}${digits}`;
}
