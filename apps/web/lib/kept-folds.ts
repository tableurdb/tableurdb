import { useState, useSyncExternalStore } from "react";
import { z } from "zod";
import type { SearchMemory } from "./remembered-search";
import { useSession } from "./session";
import { sumOf } from "./sum-of";

/** Where the browser keeps what is folded in its views. */
const STORED_AS = "tableurdb_folds";
/** Views kept, and folds of each: those folded longest ago are forgotten. */
const MOST_VIEWS = 50;
const MOST_FOLDS = 1000;

/** What is folded, as far as a view's lines are laid out by it. */
export type Folded = Pick<ReadonlySet<string>, "has">;

type Sums = ReadonlySet<string>;
const NONE: Sums = new Set();

const storedSchema = z.array(z.tuple([z.string(), z.array(z.string())]));

/**
 * What one folded in each view: the rows under a row, the rows of a group. A
 * group is named by its value, so that a sum of it is kept and never the words.
 */
export class KeptFolds {
  private readonly views = new Map<string, Sums>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly memory: SearchMemory) {}

  private stored(): Map<string, readonly string[]> {
    try {
      const raw: unknown = JSON.parse(this.memory.getItem(STORED_AS) ?? "[]");
      return new Map(storedSchema.parse(raw));
    } catch {
      // Written by another version, or by hand: every view opens unfolded.
      return new Map();
    }
  }

  /** The same set until something is folded or unfolded in the view. */
  of(view: string): Sums {
    const held = this.views.get(view);
    if (held) return held;
    const stored = this.stored().get(view);
    const sums = stored ? new Set(stored) : NONE;
    this.views.set(view, sums);
    return sums;
  }

  keep(view: string, sums: Sums): void {
    this.views.set(view, sums);
    // Read again: another tab may have written its own views since.
    const stored = this.stored();
    stored.delete(view);
    if (sums.size > 0) stored.set(view, [...sums].slice(-MOST_FOLDS));
    try {
      this.memory.setItem(
        STORED_AS,
        JSON.stringify([...stored].slice(-MOST_VIEWS)),
      );
    } catch {
      // Refused, or full: the folds last as long as the page.
    }
    this.tell();
  }

  /** Forgets them all, the browser's store included. */
  forget(): void {
    this.views.clear();
    try {
      this.memory.removeItem(STORED_AS);
    } catch {
      // Refused: nothing was kept there.
    }
    this.tell();
  }

  readonly listen = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private tell(): void {
    for (const listener of this.listeners) listener();
  }
}

const browser: SearchMemory = {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: (key) => localStorage.removeItem(key),
};

/** A page that keeps nothing once it is left: a public link's. */
const nowhere: SearchMemory = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

const folds = new KeptFolds(browser);

/** Forgets what was folded in every view. */
export function forgetFolds(): void {
  folds.forget();
}

export type Folds = Folded & {
  toggle: (key: string) => void;
  /** Folds these, and nothing else. */
  only: (keys: readonly string[]) => void;
};

/**
 * What the person signed in folded in a view, found again when they come back
 * to it: a session may end with no page open to forget it, and the next one on
 * this browser be someone else's. `by` is what puts its rows under others,
 * since another field folds other groups. Without a view, it lasts as long as
 * what shows it.
 */
export function useFolds(view: string | undefined, by: string): Folds {
  const [own] = useState(() => new KeptFolds(nowhere));
  const store = view === undefined ? own : folds;
  const person = useSession().data?.id ?? "";
  const name = `${view ?? ""}:${sumOf(`${person}:${by}`)}`;
  const sums = useSyncExternalStore(store.listen, () => store.of(name));
  return {
    has: (key) => sums.has(sumOf(key)),
    toggle: (key) => {
      const next = new Set(store.of(name));
      const sum = sumOf(key);
      if (!next.delete(sum)) next.add(sum);
      store.keep(name, next);
    },
    only: (keys) => store.keep(name, new Set(keys.map((key) => sumOf(key)))),
  };
}
