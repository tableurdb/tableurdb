/** One form of a page: whether it holds what was not saved, and its question. */
export type LeaveGuard = {
  holds: () => boolean;
  ask: () => Promise<boolean>;
};

/** What the page on the screen holds unsaved, a guard for each of its forms. */
export class LeaveGuards {
  private readonly guards = new Set<LeaveGuard>();

  /** Until the answer is called, as its form goes. */
  add(guard: LeaveGuard): () => void {
    this.guards.add(guard);
    return () => {
      this.guards.delete(guard);
    };
  }

  holds(): boolean {
    return this.holding() !== undefined;
  }

  /** Whether the person leaves it all: asked once, and only for something. */
  async letGo(): Promise<boolean> {
    return (await this.holding()?.ask()) ?? true;
  }

  private holding(): LeaveGuard | undefined {
    return [...this.guards].find((guard) => guard.holds());
  }
}

/** One per tab. */
export const leaveGuards = new LeaveGuards();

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
