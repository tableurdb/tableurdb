/**
 * Places for work done in a request: so many at once for one holder, and so
 * many in all, so that neither one automation called in a hurry nor many of
 * them take the process.
 */
export class RunSeats {
  readonly #held = new Map<string, number>();
  #all = 0;

  constructor(
    private readonly each: number,
    private readonly all: number,
  ) {}

  /** Takes a place for `holder`: what gives it back, or null when none is left. */
  enter(holder: string): (() => void) | null {
    const held = this.#held.get(holder) ?? 0;
    if (held >= this.each || this.#all >= this.all) return null;
    this.#held.set(holder, held + 1);
    this.#all += 1;
    let given = false;
    return () => {
      if (given) return;
      given = true;
      const left = (this.#held.get(holder) ?? 1) - 1;
      if (left > 0) this.#held.set(holder, left);
      else this.#held.delete(holder);
      this.#all -= 1;
    };
  }
}
