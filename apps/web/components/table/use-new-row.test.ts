import { describe, expect, it, vi } from "vitest";
import { InOrder } from "../../lib/in-order";
import { UndoStack } from "../../lib/undo-stack";
import type { HowAdded } from "./row-writes";
import { addInTurn } from "./use-new-row";

/** What the page gives an addition, and the rows it marks as on their way. */
function page() {
  const coming: { rows: readonly Record<string, unknown>[] } = { rows: [] };
  const answers: Array<(id: string | undefined) => void> = [];
  const asked: Array<{ values: unknown } & Omit<HowAdded, "keep">> = [];
  const reads: Array<() => void> = [];
  const undone = new UndoStack(() => undefined);
  const adding = {
    add: (values?: Record<string, unknown>, how: HowAdded = {}) => {
      asked.push({ values, again: how.again, additions: how.additions });
      return new Promise<string | undefined>((resolve) => {
        answers.push(resolve);
      });
    },
    gesture: undone.gesture,
    inTurn: new InOrder().run,
    open: vi.fn(),
    mark: (
      next:
        | readonly Record<string, unknown>[]
        | ((
            rows: readonly Record<string, unknown>[],
          ) => readonly Record<string, unknown>[]),
    ) => {
      coming.rows = typeof next === "function" ? next(coming.rows) : next;
    },
    readsEnd: () =>
      new Promise<void>((resolve) => {
        reads.push(resolve);
      }),
  };
  return { adding, answers, asked, coming, reads, undone };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("a row added to be opened", () => {
  const [first, second] = [{ day: "14" }, { day: "21" }];

  it("waits for the one before, and is on its way until it is read", async () => {
    const { adding, answers, asked, coming, reads } = page();
    const made = [addInTurn(first, adding), addInTurn(second, adding)];
    await settled();
    expect(asked.map(({ values }) => values)).toEqual([first]);
    expect(coming.rows).toEqual([first, second]);
    answers[0]?.("one");
    await settled();
    expect(adding.open.mock.calls).toEqual([["one"]]);
    expect(asked.map(({ values }) => values)).toEqual([first, second]);
    expect(coming.rows).toEqual([first, second]);
    reads[0]?.();
    await settled();
    expect(coming.rows).toEqual([second]);
    answers[1]?.("two");
    expect(await Promise.all(made)).toEqual(["one", "two"]);
    expect(adding.open.mock.calls).toEqual([["one"], ["two"]]);
  });

  it("is on its way no more once refused, and is the same asked for again", async () => {
    const { adding, answers, asked, coming } = page();
    const lost = addInTurn(first, adding);
    await settled();
    answers[0]?.(undefined);
    expect(await lost).toBeUndefined();
    await settled();
    expect(coming.rows).toEqual([]);
    expect(adding.open).not.toHaveBeenCalled();
    const { again } = asked[0] ?? {};
    if (again) again();
    await settled();
    expect(coming.rows).toEqual([first]);
    answers[1]?.("one");
    await settled();
    expect(asked[1]?.values).toBe(first);
    expect(adding.open.mock.calls).toEqual([["one"]]);
    // By the name it had, which a row asked for anew does not take.
    void addInTurn(first, adding);
    await settled();
    const [lostOne, sameOne, another] = asked.map((one) => one.additions);
    expect(lostOne).toBeDefined();
    expect(sameOne).toBe(lostOne);
    expect(another).not.toBe(lostOne);
  });

  it("is what undo takes back, though it waits for the one before", async () => {
    const { adding, answers, asked, undone } = page();
    const step = (label: string) => ({
      label,
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
    });
    const add = (values?: Record<string, unknown>, how: HowAdded = {}) => {
      how.keep?.(step(String(values?.day)));
      return adding.add(values, how);
    };
    void addInTurn(first, { ...adding, add });
    void addInTurn(second, { ...adding, add });
    const back = undone.undo();
    await settled();
    expect(asked).toHaveLength(1);
    answers[0]?.("one");
    await settled();
    answers[1]?.("two");
    expect((await back)?.label).toBe("21");
  });
});
