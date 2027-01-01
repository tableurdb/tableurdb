import { holdUntilSent } from "../../lib/unsent-changes";
import { worthAsking } from "../../lib/errors";
import type { ViewConfig } from "../../lib/types";
import { readKey, saveQueue } from "./view-patch";
import type { ViewPatch } from "./view-toolbar";

/** A change of a view's settings. */
export type SettingsChange = {
  /** As the page draws it: each setting whole. */
  drawn: ViewPatch;
  /**
   * As it is sent: of a form, whose settings are one, those changed alone.
   * They go over what is stored by then, which someone else may have set.
   */
  parts: ViewPatch;
};

/** What was changed over the settings a page showed. */
export function changeOf(drawn: ViewPatch, shown: ViewConfig): SettingsChange {
  const from = shown.form;
  if (!drawn.form || !from) return { drawn, parts: drawn };
  const to = drawn.form;
  const names = new Set([...Object.keys(from), ...Object.keys(to)]);
  const form = Object.fromEntries(
    [...names]
      .map((name) => name as keyof typeof to)
      .filter(
        (name) => readKey({ of: from[name] }) !== readKey({ of: to[name] }),
      )
      .map((name) => [name, to[name]]),
  );
  return { drawn, parts: { ...drawn, form } };
}

/** One change after another, as one. */
function joined(one: SettingsChange, next: SettingsChange): SettingsChange {
  const parts = { ...one.parts, ...next.parts };
  if (one.parts.form && next.parts.form) {
    parts.form = { ...one.parts.form, ...next.parts.form };
  }
  return { drawn: { ...one.drawn, ...next.drawn }, parts };
}

/** The settings to store for a change, over those stored. */
const over = (parts: ViewPatch, stored: ViewConfig): ViewPatch =>
  parts.form && stored.form
    ? { ...parts, form: { ...stored.form, ...parts.form } }
    : parts;

/** What a page does around the saves of a view. */
export type AroundSaves = {
  send: (patch: ViewPatch) => Promise<unknown>;
  /** What is stored of the view, as it was last read. */
  stored: () => ViewConfig;
  readAgain: () => Promise<unknown>;
  saved: (change: ViewPatch) => void;
  /** Refused, and asking again would be too. */
  refused: (change: ViewPatch, cause: unknown) => void;
  /** Not saved, and waiting to be sent again. */
  waits: (change: ViewPatch, cause: unknown) => void;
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
    { change: SettingsChange; release: () => void }
  >();
  private readonly inTurn = saveQueue();

  /** Saves a change of a view after what waits of it, or that alone. */
  save = (
    viewId: string,
    around: AroundSaves,
    change?: SettingsChange,
  ): Promise<void> =>
    this.inTurn(async () => {
      const before = this.waiting.get(viewId);
      this.waiting.delete(viewId);
      try {
        // Someone else may have set the form while this waited.
        if (before?.change.parts.form) await around.readAgain();
        const left = await sendEach(
          [before?.change, change].filter((one) => one !== undefined),
          around,
        );
        if (left) {
          this.waiting.set(viewId, {
            change: left.change,
            release: holdUntilSent(),
          });
          around.waits(left.change.drawn, left.cause);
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
  changes: readonly SettingsChange[],
  around: AroundSaves,
): Promise<{ change: SettingsChange; cause: unknown } | undefined> {
  for (const [at, change] of changes.entries()) {
    try {
      await around.send(over(change.parts, around.stored()));
      await around.readAgain();
      around.saved(change.drawn);
    } catch (cause) {
      if (worthAsking(cause)) {
        const left = changes.slice(at);
        return {
          change: left.reduce((one, next) => joined(one, next)),
          cause,
        };
      }
      around.refused(change.drawn, cause);
    }
  }
  return undefined;
}
