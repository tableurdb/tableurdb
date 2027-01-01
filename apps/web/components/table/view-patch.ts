import {
  isParted,
  partsOf,
  sameDocument,
  type ViewConfigPatch,
} from "@tableurdb/core";
import { holdUntilSent } from "../../lib/unsent-changes";
import type { ViewConfig } from "../../lib/types";
import type { ViewPatch } from "./view-toolbar";

/**
 * What to keep and send of a change, given as the settings it leads to: of one
 * that holds several (a form, the widths by field, the fields hidden), the
 * parts that differ from those `shown` alone. What someone else sets of the
 * others meanwhile stays (ADR 0311).
 */
export function patchOf(change: ViewPatch, shown: ViewConfig): ViewConfigPatch {
  return Object.fromEntries(
    Object.entries(change).flatMap(([key, value]): [string, unknown][] => {
      if (!isParted(key)) return [[key, value]];
      const was = partsOf(shown[key]);
      const now = partsOf(value);
      const parts = Object.keys({ ...was, ...now })
        .filter((name) => !sameDocument(was[name], now[name]))
        .map((name) => [name, now[name] ?? null] as const);
      return parts.length > 0 ? [[key, Object.fromEntries(parts)]] : [];
    }),
  );
}

/** One change after another, as one. */
export function joined(
  one: ViewConfigPatch,
  next: ViewConfigPatch,
): ViewConfigPatch {
  const both: Record<string, unknown> = { ...one };
  for (const [key, value] of Object.entries(next)) {
    both[key] = isParted(key)
      ? { ...partsOf(both[key]), ...partsOf(value) }
      : value;
  }
  return both;
}

/**
 * The settings still waiting for their save once `saved` is stored: a
 * setting changed again meanwhile keeps its newer value.
 */
export function withoutSaved(
  local: ViewConfigPatch,
  saved: ViewConfigPatch,
): ViewConfigPatch {
  const waiting = (
    held: Record<string, unknown>,
    stored: Record<string, unknown>,
  ) => Object.entries(held).filter(([key, value]) => stored[key] !== value);
  return Object.fromEntries(
    waiting(local, saved).flatMap(([key, value]): [string, unknown][] => {
      if (!isParted(key)) return [[key, value]];
      const left = waiting(partsOf(value), partsOf(saved[key]));
      return left.length > 0 ? [[key, Object.fromEntries(left)]] : [];
    }),
  );
}

/**
 * Saves run one after another, in the order they were asked: two quick
 * changes of one setting are stored as they were made, the last one last.
 * A save that fails does not stop the next. A save waiting for its turn
 * holds the page: left then, it would never be sent. Once sent, the
 * browser finishes it (`outlivingFetch`).
 */
export function saveQueue(hold: () => () => void = holdUntilSent) {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(send: () => Promise<T>): Promise<T> => {
    const release = hold();
    const turn = () => {
      try {
        return send();
      } finally {
        release();
      }
    };
    const next = last.then(turn, turn);
    last = next.catch(() => undefined);
    return next;
  };
}

/**
 * What a read of the rows asks for, written the same whatever the order
 * of each object's keys: a setting kept locally and the same setting as
 * the server stored it give one key.
 */
export function readKey(settings: Record<string, unknown>): string {
  return JSON.stringify(settings, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        )
      : value,
  );
}
