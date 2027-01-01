import { NoFault } from "./no-fault";

export type UndoEntry = {
  label: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
};

/** Says what undoes a gesture, once what it changed is saved. */
export type Keep = (entry: UndoEntry) => void;

/** A change and its place among the others, taken before it is saved. */
type Step = {
  /** None while it is being saved, and none once it was refused. */
  entry?: UndoEntry;
  /** Resolves once it is saved or refused. Absent for a change saved. */
  ends?: Promise<void>;
  /** It ended and left nothing to undo. */
  lost?: true;
};

export type UndoSizes = { past: number; future: number };

/**
 * What a step throws when the person gave it up, by leaving unanswered a
 * question it asked: nothing failed, and the step stays where it was.
 */
export class StepGivenUp extends NoFault {
  constructor() {
    super("Step given up");
    this.name = "StepGivenUp";
  }
}

/**
 * Changes kept for this session, 100 deep. A gesture has its place as soon as
 * it is made, whatever its saving waits for; undo waits for it to be saved
 * and passes over one that was refused or given up, which is not counted.
 * Undo and redo run one after the other, in the order asked. A change made
 * while one of them runs comes after it: it lies above the step redone, and
 * the step undone cannot be redone past it.
 *
 * A step whose undoing or redoing fails is dropped, so the steps before it
 * can still be undone: a row locked or deleted since refuses for good.
 * One whose failure `keepFailed` says will pass stays where it was, to be
 * tried again.
 * A step given up (`StepGivenUp`) stays too, and answers as if there had
 * been nothing to undo.
 */
export class UndoStack {
  private past: Step[] = [];
  private future: UndoEntry[] = [];
  /** What could be redone before the gestures that have not ended yet. */
  private aside: UndoEntry[] = [];
  /** Gestures that have not ended yet. */
  private unsettled = 0;
  private queue: Promise<unknown> = Promise.resolve();
  /** Undos and redos asked for, and not done yet. */
  private asked = 0;
  /** Changes kept so far, to tell those made while a step ran. */
  private made = 0;

  constructor(
    private readonly onChange: (sizes: UndoSizes) => void,
    private readonly options: {
      keepFailed?: (cause: unknown) => boolean;
    } = {},
  ) {}

  /** Keeps a change already saved. */
  push = (entry: UndoEntry): void => {
    this.aside = [];
    this.add({ entry });
  };

  /**
   * Makes a gesture, whose place is taken from the start: an undo asked while
   * it is being saved waits for it. One that keeps nothing was refused or
   * given up: what could be redone before it still can be. `undoing` ends with
   * the undos and redos asked before it, where some are still to be done.
   */
  gesture = async <T>(
    make: (keep: Keep, undoing: Promise<unknown> | undefined) => Promise<T>,
  ): Promise<T> => {
    let end: () => void = () => undefined;
    const step: Step = {
      ends: new Promise((resolve) => {
        end = resolve;
      }),
    };
    this.aside = [...this.aside, ...this.future];
    this.unsettled += 1;
    this.add(step);
    try {
      return await make(
        (entry) => {
          step.entry = entry;
        },
        this.asked > 0 ? this.queue : undefined,
      );
    } finally {
      this.unsettled -= 1;
      if (step.entry) this.aside = [];
      else step.lost = true;
      if (this.unsettled === 0) {
        this.future = [...this.aside, ...this.future];
        this.aside = [];
      }
      this.changed();
      end();
    }
  };

  private add(step: Step): void {
    this.past.push(step);
    this.made += 1;
    if (this.past.length > 100) this.past.shift();
    this.future = [];
    this.changed();
  }

  undo = (): Promise<UndoEntry | undefined> => {
    // The last change as it is asked, not as its turn comes.
    const { made } = this;
    return this.run(async () => {
      for (;;) {
        const at = this.under(made) - 1;
        if (at < 0) return undefined;
        const [step] = this.past.splice(at, 1);
        await step?.ends;
        if (!step?.entry) continue;
        return this.takeBack(step.entry, made, () => this.under(made));
      }
    });
  };

  /**
   * Undoes one step wherever it stands, as the button of its own notice
   * does: nothing once it is undone, and the next undo passes to the step
   * before it.
   */
  undoStep = (entry: UndoEntry): Promise<UndoEntry | undefined> =>
    this.run(async () => {
      const at = this.past.findIndex((step) => step.entry === entry);
      if (at < 0) return undefined;
      this.past.splice(at, 1);
      return this.takeBack(entry, this.made, () => at);
    });

  /** Undoes a step taken off; one given up goes back where `place` says. */
  private async takeBack(
    entry: UndoEntry,
    made: number,
    place: () => number,
  ): Promise<UndoEntry | undefined> {
    try {
      await entry.undo();
    } catch (cause) {
      const givenUp = cause instanceof StepGivenUp;
      if (givenUp || this.options.keepFailed?.(cause)) {
        this.past.splice(place(), 0, { entry });
      }
      if (givenUp) return undefined;
      throw cause;
    }
    // A change made meanwhile left nothing to redo, this step included.
    if (this.made === made) this.future.push(entry);
    return entry;
  }

  redo = (): Promise<UndoEntry | undefined> =>
    this.run(async () => {
      const made = this.made;
      const entry = this.future.pop();
      if (!entry) return undefined;
      try {
        await entry.redo();
      } catch (cause) {
        const givenUp = cause instanceof StepGivenUp;
        if (
          (givenUp || this.options.keepFailed?.(cause)) &&
          this.made === made
        ) {
          this.future.push(entry);
        }
        if (givenUp) return undefined;
        throw cause;
      }
      this.past.splice(this.under(made), 0, { entry });
      if (this.past.length > 100) this.past.shift();
      return entry;
    });

  /** Where a step ran from: under the changes made since `made` was read. */
  private under(made: number): number {
    return Math.max(0, this.past.length - (this.made - made));
  }

  private run<T>(step: () => Promise<T>): Promise<T> {
    this.asked += 1;
    const next = this.queue.then(step).finally(() => {
      this.asked -= 1;
      this.changed();
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private changed(): void {
    this.onChange({
      past: this.past.filter((step) => !step.lost).length,
      future: this.future.length,
    });
  }
}
