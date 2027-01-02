/** The order a field writes a date in, when it is not the reader's own. */
export type DateOrder = "month-first" | "year-first";

const ORDERS: Record<DateOrder, { parts: readonly string[]; between: string }> =
  {
    "month-first": { parts: ["month", "day", "year"], between: "/" },
    "year-first": { parts: ["year", "month", "day"], between: "-" },
  };

/**
 * A date's parts, drawn in the reader's language, put in another order: the
 * words stay theirs, which another language's own order would change. What
 * is around the day, the month and the year, such as the time, stays where
 * it is. A date not written as three parts and what is between them is left
 * as it is.
 */
export function inOrder<Part extends { type: string; text: string }>(
  written: readonly Part[],
  order: DateOrder | undefined,
): readonly Part[] {
  if (!order) return written;
  const { parts, between } = ORDERS[order];
  const from = written.findIndex(({ type }) => parts.includes(type));
  const date = written.slice(from, from + 5);
  const [first, second, third] = parts.map((type) =>
    date.find((part) => part.type === type),
  );
  const [, literal] = date;
  if (!first || !second || !third || literal?.type !== "literal") {
    return written;
  }
  const apart = { ...literal, text: between };
  return [
    ...written.slice(0, from),
    first,
    apart,
    second,
    apart,
    third,
    ...written.slice(from + 5),
  ];
}
