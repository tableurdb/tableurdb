/**
 * Whether a move from one address to another leaves the page: a step of
 * the same page, or its search, stays on it; another path leaves it.
 */
export function leavesPage(from: string, to: string): boolean {
  return trimmed(from) !== trimmed(to);
}

type Typed = string | number | boolean | null | undefined;

/**
 * Whether a form holds what was typed and not saved: each field as
 * typed, nothing while it was left alone, beside what is stored.
 */
export function typedOver(
  ...fields: ReadonlyArray<readonly [typed: Typed, stored: Typed]>
): boolean {
  return fields.some(
    ([typed, stored]) =>
      (typed ?? null) !== null && String(typed) !== String(stored ?? ""),
  );
}

function trimmed(path: string): string {
  let end = path.length;
  while (end > 1 && path[end - 1] === "/") end -= 1;
  return path.slice(0, end);
}
