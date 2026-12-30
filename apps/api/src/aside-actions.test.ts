import type { AutomationAction, AutomationStep } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { newlyAside } from "./aside-actions.js";

const OWN = "00000000-0000-4000-8000-000000000001";
const LOG = "00000000-0000-4000-8000-000000000002";

const write = (note: string): AutomationStep => ({
  type: "update_record",
  values: { note },
});
const aside = <Action extends AutomationAction>(action: Action): Action => ({
  ...action,
  aside: true,
});
const loop = (tableId: string, ...actions: AutomationStep[]) => ({
  type: "for_each" as const,
  tableId,
  limit: 5,
  actions,
});
const when = {
  conjunction: "and" as const,
  conditions: [{ column: "state", op: "is" as const, value: "won" }],
};
const branch = (then: AutomationStep[], otherwise?: AutomationStep[]) => ({
  type: "branch" as const,
  when,
  then, // NOSONAR: a stored JSON key holding steps, never a function
  ...(otherwise ? { otherwise } : {}),
});
/** What is asked of these, saved over those, as it is stored. */
const asked = (now: AutomationAction[], had: AutomationAction[] = []) =>
  JSON.parse(JSON.stringify(newlyAside(now, had, OWN))) as unknown;

describe("what is asked of an action set aside", () => {
  it("is nothing where none is", () => {
    expect(asked([write("a"), loop(LOG, write("b"))])).toEqual([]);
  });

  it("is what it names, as if it were not, without the others", () => {
    expect(asked([write("a"), aside(write("b"))])).toEqual([write("b")]);
    expect(
      asked([
        write("a"),
        loop(LOG, write("b"), aside(write("c"))),
        branch([write("d")], [aside(write("e"))]),
      ]),
    ).toEqual([loop(LOG, write("c")), branch([], [write("e")])]);
    // Aside whole, all its steps are.
    expect(asked([aside(loop(LOG, write("b"), aside(write("c"))))])).toEqual([
      loop(LOG, write("b"), write("c")),
    ]);
  });

  it("is nothing where the automation had it just so", () => {
    const script: AutomationAction = { type: "run_script", code: "return 1;" };
    const had = [
      write("a"),
      { ...script, removed: ["gone"] } as AutomationAction,
      loop(LOG, write("b")),
      branch([write("c")], [write("d")]),
    ];
    expect(asked([aside(write("a"))], had)).toEqual([]);
    expect(
      asked([{ ...aside(write("a")), goOn: true } as AutomationAction], had),
    ).toEqual([]);
    expect(asked([aside(script)], had)).toEqual([]);
    expect(asked([loop(LOG, aside(write("b")))], had)).toEqual([]);
    expect(asked([aside(loop(LOG, write("b")))], had)).toEqual([]);
    // Taken out of the condition it stood in, it is about the same rows.
    expect(asked([aside(write("d"))], had)).toEqual([]);
    expect(asked([aside(write("a "))], had)).toEqual([write("a ")]);
  });

  it("is all of it where it is now about the rows of another table", () => {
    const had = [write("a"), loop(LOG, write("b"))];
    expect(asked([loop(LOG, aside(write("a")))], had)).toEqual([
      loop(LOG, write("a")),
    ]);
    expect(asked([aside(write("b"))], had)).toEqual([write("b")]);
  });
});
