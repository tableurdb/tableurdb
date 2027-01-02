import {
  partsChanged,
  partsJoined,
  partsLeft,
  VIEW_SETTINGS,
  type ViewConfigPatch,
} from "@tableurdb/core";
import { holdUntilSent } from "../../lib/unsent-changes";
import type { ViewConfig } from "../../lib/types";
import type { ViewPatch } from "./view-toolbar";

/**
 * What to keep and send of a change, given as the settings it leads to: of one
 * that holds several (a form and what it asks, the widths by field, the fields
 * hidden), the parts that differ from those `shown` alone. What someone else
 * sets of the others meanwhile stays (ADR 0311).
 */
export function patchOf(change: ViewPatch, shown: ViewConfig): ViewConfigPatch {
  return Object.fromEntries(
    Object.entries(change).flatMap(([key, value]): [string, unknown][] => {
      const parting = VIEW_SETTINGS.within(key);
      if (!parting) return [[key, value]];
      const was = shown[key as keyof ViewPatch];
      const parts = partsChanged(parting, was, value);
      return Object.keys(parts).length > 0 ? [[key, parts]] : [];
    }),
  );
}

/** The texts of a form its author types, by the name of their setting. */
const FORM_TEXTS = new Set([
  "title",
  "description",
  "label",
  "text",
  "submitLabel",
  "successMessage",
  "redirectUrl",
]);

/** What was typed of a change to a form, wherever in it, to be given back. */
export function textsOf(change: unknown): string[] {
  if (!change || typeof change !== "object") return [];
  return Object.entries(change).flatMap(([setting, value]) =>
    typeof value === "string"
      ? FORM_TEXTS.has(setting)
        ? [value]
        : []
      : textsOf(value),
  );
}

/** One change after another, as one. */
export const joined = (one: ViewConfigPatch, next: ViewConfigPatch) =>
  partsJoined(VIEW_SETTINGS, one, next) as ViewConfigPatch;

/**
 * The settings still waiting for their save once `saved` is stored: a
 * setting changed again meanwhile keeps its newer value.
 */
export const withoutSaved = (local: ViewConfigPatch, saved: ViewConfigPatch) =>
  (partsLeft(VIEW_SETTINGS, local, saved) ?? {}) as ViewConfigPatch;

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
