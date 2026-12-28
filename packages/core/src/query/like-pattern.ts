import type { DialectName } from "./dialect";

/**
 * What LIKE reads as more than itself: SQL Server reads `[` as the start
 * of a set of characters too. Oracle refuses an escape before anything
 * but `%`, `_` and the escape itself, and has no set.
 */
const LIKE_SPECIAL = /[\\%_]/g;
const LIKE_SPECIAL_SQLSERVER = /[\\%_[]/g;

/** A text as the pattern of what holds it, starts with it or ends with it. */
export function likePattern(
  value: string,
  mode: "contains" | "starts" | "ends",
  engine: DialectName,
): string {
  const special =
    engine === "sqlserver" ? LIKE_SPECIAL_SQLSERVER : LIKE_SPECIAL;
  const escaped = value.replace(special, (char) => `\\${char}`);
  if (mode === "starts") return `${escaped}%`;
  if (mode === "ends") return `%${escaped}`;
  return `%${escaped}%`;
}
