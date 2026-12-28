import { AppError } from "@tableurdb/core";
import { readingUntil } from "@tableurdb/db";
import { expect } from "vitest";
import type { SourcePools, Statement } from "./pools.js";
import { settledWithin } from "./relay.test-helpers.js";

/** How long a client's server is given to begin a slow statement. */
const BEGUN_MS = 500;

/**
 * Asks a source for something slow, leaves, and holds the read to what it
 * owes: the statement ended on the client's server, long before its time,
 * and the connection good for the next one.
 */
export async function leaveMidRead(
  pools: SourcePools,
  sourceId: string,
  slow: string,
  quick: Statement,
): Promise<void> {
  const page = new AbortController();
  const read = (statement: Statement, left: AbortSignal) =>
    readingUntil(left, () =>
      pools.read(sourceId, (run) => run(statement)),
    ).then(
      () => "read",
      (error: unknown) =>
        error instanceof AppError ? error.code : String(error),
    );
  const slowRead = read({ text: slow, values: [] }, page.signal);
  const early = await Promise.race([
    slowRead,
    new Promise((resolve) => setTimeout(resolve, BEGUN_MS, "under way")),
  ]);
  expect(early).toBe("under way");
  page.abort();
  expect(await settledWithin(slowRead, 5_000)).toBe("request_closed");
  // One who has left asks nothing more.
  expect(await read(quick, page.signal)).toBe("request_closed");
  for (let index = 0; index < 5; index += 1) {
    expect(await read(quick, new AbortController().signal)).toBe("read");
  }
}
