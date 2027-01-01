import { describe, expect, it } from "vitest";
import { StepGivenUp, UndoStack, type UndoEntry } from "./undo-stack";

/** An entry that writes what it does into `log`. */
function entry(log: string[], name: string): UndoEntry {
  return {
    label: name,
    undo: () => {
      log.push(`undo ${name}`);
      return Promise.resolve();
    },
    redo: () => {
      log.push(`redo ${name}`);
      return Promise.resolve();
    },
  };
}

/**
 * An entry whose undo and redo wait until `release` is called, and no
 * longer once `free` is.
 */
function slow(log: string[], name: string) {
  let held = true;
  let release: () => void = () => undefined;
  const waiting = () =>
    held
      ? new Promise<void>((resolve) => {
          release = resolve;
        })
      : Promise.resolve();
  const step: UndoEntry = {
    label: name,
    undo: async () => {
      await waiting();
      log.push(`undo ${name}`);
    },
    redo: async () => {
      await waiting();
      log.push(`redo ${name}`);
    },
  };
  return {
    step,
    release: () => release(),
    free: () => {
      held = false;
    },
  };
}

/** A gesture whose save waits until `save` says whether it was applied. */
function saving(stack: UndoStack, log: string[], name: string) {
  let save: (applied: boolean) => void = () => undefined;
  const settled = new Promise<boolean>((resolve) => {
    save = resolve;
  });
  const made = stack.gesture(async (keep) => {
    if (await settled) keep(entry(log, name));
  });
  return (applied: boolean) => {
    save(applied);
    return made;
  };
}

/** Lets the stack's queued work reach its next wait. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A stack holding one step, "tags", whose undo and redo wait. */
function withSlowTags() {
  const log: string[] = [];
  const stack = new UndoStack(() => undefined);
  const tags = slow(log, "tags");
  stack.push(tags.step);
  return { log, stack, tags };
}

describe("UndoStack, a step undone from its own notice", () => {
  /** A step kept between one before it and one after it. */
  const between = (before: string[], after: string[]) => {
    const log: string[] = [];
    const stack = new UndoStack(() => undefined);
    const step = entry(log, "delete");
    for (const name of before) stack.push(entry(log, name));
    stack.push(step);
    for (const name of after) stack.push(entry(log, name));
    return { log, stack, step };
  };

  it("leaves the step before it to the next undo, and can be redone", async () => {
    const { log, stack, step } = between(["edit"], []);
    await stack.undoStep(step);
    await stack.redo();
    await stack.undoStep(step);
    await stack.undo();
    expect(log).toEqual([
      "undo delete",
      "redo delete",
      "undo delete",
      "undo edit",
    ]);
  });

  it("undoes that step under those made since, which stay", async () => {
    const { log, stack, step } = between([], ["edit"]);
    await stack.undoStep(step);
    await stack.undo();
    await expect(stack.undo()).resolves.toBeUndefined();
    expect(log).toEqual(["undo delete", "undo edit"]);
  });

  it("does nothing once the step was undone otherwise", async () => {
    const { log, stack, step } = between(["edit"], []);
    await stack.undo();
    await expect(stack.undoStep(step)).resolves.toBeUndefined();
    expect(log).toEqual(["undo delete"]);
  });

  it("puts the step back in its place when it is given up", async () => {
    const { log, stack, step } = between(["edit"], ["link"]);
    const undo = step.undo;
    step.undo = () => Promise.reject(new StepGivenUp());
    await expect(stack.undoStep(step)).resolves.toBeUndefined();
    step.undo = undo;
    await stack.undo();
    await stack.undo();
    await stack.undo();
    expect(log).toEqual(["undo link", "undo delete", "undo edit"]);
  });
});

describe("UndoStack, a step made while another is undone or redone", () => {
  it("lies above the step redone meanwhile, and is undone first", async () => {
    const { log, stack, tags } = withSlowTags();
    const undone = stack.undo();
    await settle();
    tags.release();
    await undone;
    // Ctrl Y, then a link chosen before the redo is saved.
    const redone = stack.redo();
    await settle();
    stack.push(entry(log, "link"));
    tags.release();
    await redone;
    tags.free();
    await expect(stack.undo()).resolves.toMatchObject({ label: "link" });
    expect(log).toEqual(["undo tags", "redo tags", "undo link"]);
  });

  it("clears what could be redone, the step undone meanwhile included", async () => {
    const { log, stack, tags } = withSlowTags();
    const undone = stack.undo();
    await settle();
    stack.push(entry(log, "link"));
    tags.release();
    await undone;
    tags.free();
    await expect(stack.redo()).resolves.toBeUndefined();
    await expect(stack.undo()).resolves.toMatchObject({ label: "link" });
    expect(log).toEqual(["undo tags", "undo link"]);
  });

  it.each([
    [
      "is not undone in place of a step asked for whose save failed",
      ["a"],
      "a",
    ],
    [
      "is left alone when nothing lay under the step whose save failed",
      [],
      undefined,
    ],
  ])("%s", async (_, under, first) => {
    const log: string[] = [];
    const stack = new UndoStack(() => undefined);
    for (const name of under) stack.push(entry(log, name));
    const save = saving(stack, log, "b");
    const undone = stack.undo();
    await settle();
    stack.push(entry(log, "c"));
    await save(false);
    expect((await undone)?.label).toBe(first);
    await expect(stack.undo()).resolves.toMatchObject({ label: "c" });
    expect(log).toEqual([...under.map((name) => `undo ${name}`), "undo c"]);
  });
});

describe("UndoStack, a gesture among others that have not ended", () => {
  it("leaves what could be redone when all of them are refused", async () => {
    const log: string[] = [];
    const sizes: number[] = [];
    const stack = new UndoStack((next) => sizes.push(next.future));
    stack.push(entry(log, "a"));
    await stack.undo();
    const [first, last] = [
      saving(stack, log, "first"),
      saving(stack, log, "last"),
    ];
    expect(sizes.at(-1)).toBe(0);
    await first(false);
    expect(sizes.at(-1)).toBe(0);
    await last(false);
    expect(sizes.at(-1)).toBe(1);
    await expect(stack.redo()).resolves.toMatchObject({ label: "a" });
  });

  it("leaves nothing to redo when one of them is saved", async () => {
    const log: string[] = [];
    const stack = new UndoStack(() => undefined);
    stack.push(entry(log, "a"));
    await stack.undo();
    const [first, last] = [
      saving(stack, log, "first"),
      saving(stack, log, "last"),
    ];
    await first(true);
    await last(false);
    await expect(stack.redo()).resolves.toBeUndefined();
  });

  it("is told of the undos asked before it, and can wait for them", async () => {
    const { log, stack, tags } = withSlowTags();
    stack.push(entry(log, "b"));
    const told: boolean[] = [];
    await stack.gesture((_, undoing) => {
      told.push(undoing !== undefined);
      return Promise.resolve();
    });
    // Two undone at once, then a change: it is none of the two.
    const undone = [stack.undo(), stack.undo()];
    const made = stack.gesture(async (keep, undoing) => {
      told.push(undoing !== undefined);
      await undoing;
      log.push("c");
      keep(entry(log, "c"));
    });
    await settle();
    expect(log).toEqual(["undo b"]);
    tags.release();
    await Promise.all([...undone, made]);
    expect(told).toEqual([false, true]);
    expect(log).toEqual(["undo b", "undo tags", "c"]);
    await expect(stack.undo()).resolves.toMatchObject({ label: "c" });
  });
});

describe("UndoStack", () => {
  it("undoes an edit still being saved once it is, and redoes it in order", async () => {
    const log: string[] = [];
    const stack = new UndoStack(() => undefined);
    stack.push(entry(log, "a"));
    const save = saving(stack, log, "b");
    // Ctrl Z, then Ctrl Y, before the edit is saved.
    const undone = stack.undo();
    const redone = stack.redo();
    await Promise.resolve();
    expect(log).toEqual([]);
    await save(true);
    await expect(undone).resolves.toMatchObject({ label: "b" });
    await expect(redone).resolves.toMatchObject({ label: "b" });
    expect(log).toEqual(["undo b", "redo b"]);
  });

  it("reaches the last gesture made, whichever is saved first", async () => {
    const log: string[] = [];
    const stack = new UndoStack(() => undefined);
    const saveFirst = saving(stack, log, "first");
    const saveLast = saving(stack, log, "last");
    const undone = [stack.undo(), stack.undo()];
    await saveFirst(true);
    await settle();
    expect(log).toEqual([]);
    await saveLast(true);
    await Promise.all(undone);
    expect(log).toEqual(["undo last", "undo first"]);
  });

  it("counts a gesture from when it is made, and no more once it is refused", async () => {
    const log: string[] = [];
    const sizes: number[] = [];
    const stack = new UndoStack((next) => sizes.push(next.past));
    const save = saving(stack, log, "refused");
    expect(sizes.at(-1)).toBe(1);
    await save(false);
    expect(sizes.at(-1)).toBe(0);
    const failed = stack.gesture(() => Promise.reject(new Error("offline")));
    await expect(failed).rejects.toThrow("offline");
    expect(sizes.at(-1)).toBe(0);
    await expect(stack.undo()).resolves.toBeUndefined();
  });

  it("passes over an edit whose save failed, and has nothing past the first", async () => {
    const log: string[] = [];
    const sizes: number[] = [];
    const stack = new UndoStack((next) => sizes.push(next.past));
    stack.push(entry(log, "a"));
    await saving(stack, log, "failed")(false);
    await expect(stack.undo()).resolves.toMatchObject({ label: "a" });
    await expect(stack.undo()).resolves.toBeUndefined();
    expect(log).toEqual(["undo a"]);
    expect(sizes.at(-1)).toBe(0);
  });

  it("still redoes what it could before a gesture that was refused", async () => {
    const log: string[] = [];
    const sizes: Array<{ past: number; future: number }> = [];
    const stack = new UndoStack((next) => sizes.push(next));
    for (const name of ["a", "b", "c"]) stack.push(entry(log, name));
    await stack.undo();
    const save = saving(stack, log, "refused");
    expect(sizes.at(-1)).toEqual({ past: 3, future: 0 });
    // Another is undone while the gesture waits: it is redone first.
    const undone = stack.undo();
    await save(false);
    await undone;
    expect(sizes.at(-1)).toEqual({ past: 1, future: 2 });
    await stack.redo();
    await stack.redo();
    expect(log).toEqual(["undo c", "undo b", "redo b", "redo c"]);
    // One that was saved leaves nothing to redo, as ever.
    await stack.undo();
    await saving(stack, log, "saved")(true);
    await expect(stack.redo()).resolves.toBeUndefined();
  });

  it("drops a step whose undo failed, so the one before still undoes", async () => {
    const log: string[] = [];
    const stack = new UndoStack(() => undefined);
    stack.push({
      label: "a",
      undo: () => {
        log.push("undo a");
        return Promise.resolve();
      },
      redo: () => Promise.resolve(),
    });
    stack.push({
      label: "b",
      undo: () => Promise.reject(new Error("row locked")),
      redo: () => Promise.resolve(),
    });
    await expect(stack.undo()).rejects.toThrow("row locked");
    await expect(stack.undo()).resolves.toMatchObject({ label: "a" });
    expect(log).toEqual(["undo a"]);
  });

  it("keeps a step whose undo or redo failed for a moment, when asked to", async () => {
    const log: string[] = [];
    let failUndo = true;
    let failRedo = true;
    const stack = new UndoStack(() => undefined, {
      keepFailed: (cause) => !String(cause).includes("for good"),
    });
    stack.push({
      label: "a",
      undo: () => {
        if (failUndo) return Promise.reject(new Error("undo failed"));
        log.push("undo");
        return Promise.resolve();
      },
      redo: () => {
        if (failRedo) return Promise.reject(new Error("redo failed"));
        log.push("redo");
        return Promise.resolve();
      },
    });
    await expect(stack.undo()).rejects.toThrow("undo failed");
    expect(log).toEqual([]);
    failUndo = false;
    await expect(stack.undo()).resolves.toMatchObject({ label: "a" });
    await expect(stack.redo()).rejects.toThrow("redo failed");
    expect(log).toEqual(["undo"]);
    failRedo = false;
    await expect(stack.redo()).resolves.toMatchObject({ label: "a" });
    expect(log).toEqual(["undo", "redo"]);

    // One refused for good leaves those before it to be undone.
    stack.push({
      label: "b",
      undo: () => Promise.reject(new Error("refused for good")),
      redo: () => Promise.resolve(),
    });
    await expect(stack.undo()).rejects.toThrow("refused for good");
    await expect(stack.undo()).resolves.toMatchObject({ label: "a" });
  });

  it("keeps a step the person gave up, and reports nothing", async () => {
    const log: string[] = [];
    const sizes: Array<{ past: number; future: number }> = [];
    let answered = false;
    const stack = new UndoStack((next) => sizes.push(next));
    // A step that asks why before it writes: unanswered, it does nothing.
    const asks = () => {
      if (!answered) return Promise.reject(new StepGivenUp());
      log.push("done");
      return Promise.resolve();
    };
    stack.push({ label: "a", undo: asks, redo: asks });
    await expect(stack.undo()).resolves.toBeUndefined();
    expect(sizes.at(-1)).toEqual({ past: 1, future: 0 });
    answered = true;
    await expect(stack.undo()).resolves.toMatchObject({ label: "a" });
    answered = false;
    await expect(stack.redo()).resolves.toBeUndefined();
    expect(sizes.at(-1)).toEqual({ past: 0, future: 1 });
    expect(log).toEqual(["done"]);
  });
});
