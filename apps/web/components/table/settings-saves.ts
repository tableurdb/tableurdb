import type { ViewConfigPatch } from "@tableurdb/core";
import { holdUntilSent } from "../../lib/unsent-changes";
import { worthAsking } from "../../lib/errors";
import { joined, saveQueue } from "./view-patch";

/** What a page does around the saves of a view. */
export type AroundSaves = {
  send: (patch: ViewConfigPatch) => Promise<unknown>;
  readAgain: () => Promise<unknown>;
  saved: (change: ViewConfigPatch) => void;
  /** Refused, and asking again would be too. */
  refused: (change: ViewConfigPatch, cause: unknown) => void;
  /** Not saved, and waiting to be sent again. */
  waits: (change: ViewConfigPatch, cause: unknown) => void;
  /** Nothing of the view waits any more. */
  done: () => void;
};

/**
 * The saves of a page's views, one after another. A change the server never
 * answered waits, and the page is held for it: it goes when asked again, or
 * before the next change of its view, which is built on it.
 */
export class SettingsSaves {
  private readonly waiting = new Map<
    string,
    { change: ViewConfigPatch; release: () => void }
  >();
  private readonly inTurn = saveQueue();

  /** Saves a change of a view after what waits of it, or that alone. */
  save = (
    viewId: string,
    around: AroundSaves,
    change?: ViewConfigPatch,
  ): Promise<void> =>
    this.inTurn(async () => {
      const before = this.waiting.get(viewId);
      this.waiting.delete(viewId);
      try {
        const left = await sendEach(
          [before?.change, change].filter((one) => one !== undefined),
          around,
        );
        if (left) {
          this.waiting.set(viewId, {
            change: left.change,
            release: holdUntilSent(),
          });
          around.waits(left.change, left.cause);
        } else around.done();
      } finally {
        before?.release();
      }
    });

  /** What waits of a view is given up, or goes another way. */
  drop = (viewId: string): void => {
    this.waiting.get(viewId)?.release();
    this.waiting.delete(viewId);
  };
}

/** Sends changes in their order; gives those left once one is not answered. */
async function sendEach(
  changes: readonly ViewConfigPatch[],
  around: AroundSaves,
): Promise<{ change: ViewConfigPatch; cause: unknown } | undefined> {
  for (const [at, change] of changes.entries()) {
    try {
      await around.send(change);
      await around.readAgain();
      around.saved(change);
    } catch (cause) {
      if (worthAsking(cause)) {
        let left = change;
        for (const next of changes.slice(at + 1)) left = joined(left, next);
        return { change: left, cause };
      }
      around.refused(change, cause);
    }
  }
  return undefined;
}
