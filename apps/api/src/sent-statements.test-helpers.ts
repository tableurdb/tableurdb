import pg from "pg";
import { vi } from "vitest";

/**
 * What a session is given as it opens, before anyone uses it: the pool's,
 * whenever it needs one connection more, and no part of what a call asks.
 */
export const opensSession = (text: string) => text.startsWith("set timezone");

/** Each statement a call sends the database, in order. */
export async function statementsOf(
  call: () => Promise<unknown>,
): Promise<string[]> {
  const sent = vi.spyOn(pg.Client.prototype, "query");
  try {
    await call();
    return sent.mock.calls
      .map(([first]) =>
        typeof first === "string"
          ? first
          : ((first as { text?: string }).text ?? ""),
      )
      .filter((text) => !opensSession(text));
  } finally {
    sent.mockRestore();
  }
}
