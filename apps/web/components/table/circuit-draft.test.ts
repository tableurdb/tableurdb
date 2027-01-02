import type { CircuitDefinition } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  addState,
  addStep,
  keepState,
  keyFrom,
  leaveFrom,
  makeInitial,
  movesSent,
  overTheirs,
  removeState,
  setStateRules,
  statesHeld,
  statesToMove,
} from "./circuit-draft";

const empty: CircuitDefinition = { name: "Checks", states: [], steps: [] };

describe("a circuit's draft", () => {
  it("keys a state by its name, plain and unique", () => {
    expect(keyFrom("À vérifier", new Set(), "state")).toBe("a_verifier");
    expect(keyFrom("Done", new Set(["done"]), "state")).toBe("done_2");
    // A name of nothing a key keeps falls back.
    expect(keyFrom("— 1 —", new Set(), "state")).toBe("state");
  });

  it("makes its first state first, and a sealed state frozen", () => {
    let draft = addState(addState(empty, "Draft"), "Approved");
    expect(draft.states.map((state) => state.initial)).toEqual([true, false]);
    draft = setStateRules(draft, "approved", { seal: true });
    expect(draft.states[1]).toMatchObject({
      seal: true,
      writable: false,
      delete: false,
    });
    draft = makeInitial(draft, "approved");
    expect(draft.states.map((state) => state.initial)).toEqual([false, true]);
  });

  it("drops the steps of a state it drops, and keeps one state first", () => {
    let draft = addState(addState(empty, "Draft"), "Approved");
    draft = addStep(draft, "Approve");
    expect(draft.steps[0]).toMatchObject({
      key: "approve",
      from: "draft",
      to: "approved",
      roles: ["owner", "editor"],
    });
    draft = removeState(draft, "draft");
    expect(draft.steps).toEqual([]);
    expect(draft.states).toMatchObject([{ key: "approved", initial: true }]);
    // No step without two states to go between.
    expect(addStep(draft, "Nowhere").steps).toEqual([]);
  });

  it("says which states going leave rows to move, and how many", () => {
    const draft = addState(empty, "Draft");
    expect(
      statesToMove(
        [
          { key: "draft", label: "Draft" },
          { key: "submitted", label: "Submitted" },
          { key: "locked", label: "Locked" },
        ],
        draft,
        { draft: 3, submitted: 2 },
      ),
    ).toEqual([{ key: "submitted", label: "Submitted", rows: 2 }]);
  });

  it("moves the rows of a state that goes, to one that stays", () => {
    const draft = addState(addState(empty, "Draft"), "Approved");
    const saved = [{ key: "draft" }, { key: "submitted" }, { key: "locked" }];
    expect(
      movesSent(saved, draft, { submitted: "draft", locked: "approved" }),
    ).toEqual({ submitted: "draft", locked: "approved" });
    // Not to one that went since, nor from one that is back, or that the
    // circuit in place never had.
    expect(
      movesSent(saved, draft, {
        draft: "approved",
        submitted: "reviewed",
        reviewed: "draft",
        locked: "",
      }),
    ).toEqual({});
  });

  it("puts back a state whose rows are sealed, with the ways out of it", () => {
    const step = (from: string, key: string, to: string) => ({
      key,
      label: key,
      from,
      to,
      reason: false,
      fields: [],
      signature: "none" as const,
      fourEyes: false,
      roles: ["owner" as const],
      madeRoles: [],
    });
    const saved = {
      ...setStateRules(
        addState(addState(addState(empty, "Draft"), "Locked"), "Signed"),
        "locked",
        { seal: true },
      ),
      steps: [
        step("draft", "lock", "locked"),
        step("locked", "sign", "signed"),
        step("locked", "unlock", "draft"),
      ],
    };
    const other = addState(addState(empty, "Draft"), "Approved");
    const kept = keepState(other, saved, "locked");
    expect(kept.states.map((state) => [state.key, state.initial])).toEqual([
      ["draft", true],
      ["approved", false],
      ["locked", false],
    ]);
    expect(kept.states[2]).toMatchObject({ seal: true, writable: false });
    // Neither the step that led to it, nor the one to a state that went.
    expect(kept.steps.map((item) => item.key)).toEqual(["unlock"]);
    // Already there, or never in the circuit in place: nothing to put back.
    expect(keepState(kept, saved, "locked")).toBe(kept);
    expect(keepState(other, saved, "elsewhere")).toBe(other);
  });

  it("keeps apart what two people added under one key", () => {
    const opened = addState(addState(empty, "Draft"), "Sent");
    /** A state and a step to it, added to `opened`, then named. */
    const adding = (state: string, step: string): CircuitDefinition => {
      const added = addStep(addState(opened, "New state"), "New step");
      return {
        ...setStateRules(added, "new_state", { label: state }),
        steps: added.steps.map((one) => ({
          ...one,
          label: step,
          to: "new_state",
        })),
      };
    };
    const theirs = adding("Refused", "Refuse");
    const mine = { draft: adding("Approved", "Approve"), moves: {} };
    const { draft, moves } = overTheirs(
      { ...mine, moves: { sent: "new_state" } },
      opened,
      theirs,
    );
    expect(draft.states.map(({ key, label }) => [key, label])).toEqual([
      ["draft", "Draft"],
      ["sent", "Sent"],
      ["approved", "Approved"],
    ]);
    expect(draft.steps).toMatchObject([
      { key: "approve", label: "Approve", from: "draft", to: "approved" },
    ]);
    expect(moves).toEqual({ sent: "approved" });
    // Their state goes, and where its rows go is asked.
    expect(
      statesToMove(theirs.states, draft, { new_state: 1 }).map(
        ({ label }) => label,
      ),
    ).toEqual(["Refused"]);

    // Of one name, it is one state and one step; so is what was there before,
    // whoever gave it another name.
    expect(overTheirs(mine, opened, adding(" Approved", "Approve"))).toEqual(
      mine,
    );
    expect(overTheirs(mine, mine.draft, theirs)).toEqual(mine);
    // A key neither of them has, when its name makes one that is taken.
    const taken = addState(theirs, "Approved");
    expect(
      overTheirs(mine, opened, taken).draft.states.map(({ key }) => key),
    ).toEqual(["draft", "sent", "approved_2"]);
  });

  it("keys a name by its words from the first letter, joined once, and kept short", () => {
    expect(keyFrom("2 In  review!", new Set(), "state")).toBe("in_review");
    expect(keyFrom("Done", new Set(["done", "done_2"]), "state")).toBe(
      "done_3",
    );
    const long = keyFrom("word ".repeat(20), new Set(), "state");
    expect(long).toHaveLength(48);
    expect(long.startsWith("word_word")).toBe(true);
    // A word that starts with a digit is no start, even with letters in it.
    expect(keyFrom("2nd review", new Set(), "state")).toBe("review");
  });

  it("names a state or a step of no letters by what it is", () => {
    const draft = addState(addState(empty, "2026"), "1");
    expect(draft.states.map((state) => state.key)).toEqual([
      "state",
      "state_2",
    ]);
    expect(addStep(draft, "→").steps[0]?.key).toBe("step");
  });

  it("makes the next state first when the first goes, and keeps a first chosen elsewhere", () => {
    const three = addState(
      addState(addState(empty, "Draft"), "Review"),
      "Approved",
    );
    expect(
      removeState(three, "draft").states.map((state) => state.initial),
    ).toEqual([true, false]);
    const second = makeInitial(three, "review");
    expect(
      removeState(second, "approved").states.map((state) => state.initial),
    ).toEqual([false, true]);
  });

  it("keys a step apart from every other, whatever state each leaves", () => {
    let draft = addState(addState(empty, "Draft"), "Approved");
    draft = addStep(draft, "New step");
    draft = leaveFrom(draft, 0, "approved");
    draft = addStep(draft, "New step");
    draft = leaveFrom(draft, 1, "approved");
    expect(draft.steps.map(({ key, from }) => [key, from])).toEqual([
      ["new_step", "approved"],
      ["new_step_2", "approved"],
    ]);
    // Nor one of the circuit in place, which an automation may name.
    expect(addStep({ ...draft, steps: [] }, "New step", draft).steps).toEqual([
      expect.objectContaining({ key: "new_step_3" }),
    ]);
  });

  it("gives a step a key of its own where it meets another of the same", () => {
    const states = addState(
      addState(addState(empty, "Draft"), "Submitted"),
      "Approved",
    );
    const [reject] = addStep(states, "Reject").steps;
    if (!reject) throw new Error("no step");
    // As shipped: one key for two steps out of two states.
    const draft = {
      ...states,
      steps: [
        { ...reject, from: "submitted", to: "draft" },
        { ...reject, from: "approved", to: "draft" },
      ],
    };
    const met = leaveFrom(draft, 1, "submitted");
    expect(met.steps.map(({ key }) => key)).toEqual(["reject", "reject_2"]);
    expect(met.steps[1]).toMatchObject({ label: "Reject", from: "submitted" });
    // Nor one of the circuit in place, which an automation may name.
    const saved = { steps: [...draft.steps, { ...reject, key: "reject_2" }] };
    expect(leaveFrom(draft, 1, "submitted", saved).steps[1]?.key).toBe(
      "reject_3",
    );
    // Alone there, it keeps the one it had.
    expect(leaveFrom(draft, 0, "draft").steps[0]?.key).toBe("reject");
    expect(leaveFrom(draft, 9, "draft")).toBe(draft);
  });

  it("gives a new state no key that rows may hold", () => {
    const saved = addState(addState(empty, "Draft"), "New state");
    const without = removeState(saved, "new_state");
    const added = addState(without, "New state", saved.states);
    expect(added.states.map((state) => state.key)).toEqual([
      "draft",
      "new_state_2",
    ]);
    expect(
      statesToMove(saved.states, added, { new_state: 2 }).map(
        ({ key, rows }) => [key, rows],
      ),
    ).toEqual([["new_state", 2]]);
  });

  it("moves the rows whose state the circuit in place has no longer", () => {
    const draft = addState(empty, "Draft");
    const counts = { draft: 1, new_state: 4 };
    const held = statesHeld(draft.states, counts);
    expect(statesToMove(held, draft, counts)).toEqual([
      { key: "new_state", rows: 4 },
    ]);
    expect(movesSent(held, draft, { new_state: "draft" })).toEqual({
      new_state: "draft",
    });
    // Nor does a new state take them, or one added before they were known of.
    const added = addState(draft, "New state", held);
    expect(added.states.map(({ key }) => key)).toEqual([
      "draft",
      "new_state_2",
    ]);
    expect(
      overTheirs({ draft: addState(draft, "New state"), moves: {} }, draft, {
        ...draft,
        states: held,
      }).draft,
    ).toEqual(added);
  });

  it("asks nothing of a state someone added since, until theirs is read", () => {
    const opened = addState(empty, "Draft").states;
    const theirs = addState(addState(empty, "Draft"), "Late").states;
    const counts = { late: 2, waiting: 4 };
    const keys = (held: ReadonlyArray<{ key: string }>) =>
      held.map(({ key }) => key);
    expect(keys(statesHeld(opened, counts, theirs))).toEqual([
      "draft",
      "waiting",
    ]);
    expect(keys(statesHeld(theirs, counts))).toEqual([
      "draft",
      "late",
      "waiting",
    ]);
  });

  it("adds a state that writes and deletes, sealed by no one, first only alone", () => {
    const one = addState(empty, "Draft");
    expect(one.states).toEqual([
      {
        key: "draft",
        label: "Draft",
        initial: true,
        writable: true,
        writableFields: null,
        delete: true,
        seal: false,
      },
    ]);
    expect(addState(one, "Draft").states[1]).toMatchObject({
      key: "draft_2",
      initial: false,
    });
  });

  it("adds a step that asks nothing more, and keys it apart from its state's others", () => {
    let draft = addState(addState(empty, "Draft"), "Approved");
    draft = addStep(addStep(draft, "Approve"), "Approve");
    expect(draft.steps[1]).toEqual({
      key: "approve_2",
      label: "Approve",
      from: "draft",
      to: "approved",
      reason: false,
      fields: [],
      signature: "none",
      fourEyes: false,
      roles: ["owner", "editor"],
      madeRoles: [],
    });
  });

  it("keeps the steps and the first state that a state dropped did not hold", () => {
    let draft = addState(
      addState(addState(empty, "Draft"), "Review"),
      "Approved",
    );
    draft = addStep(draft, "Submit");
    const [submit] = draft.steps;
    if (!submit) throw new Error("no step");
    draft = {
      ...draft,
      steps: [
        submit,
        { ...submit, key: "approve", from: "review", to: "approved" },
      ],
    };
    const dropped = removeState(draft, "approved");
    expect(dropped.steps.map((step) => step.key)).toEqual(["submit"]);
    expect(dropped.states.map((state) => state.initial)).toEqual([true, false]);
    // A step that leads to the state dropped goes, as one that leaves it.
    expect(removeState(draft, "review").steps.map((step) => step.key)).toEqual(
      [],
    );
  });

  it("changes one state's rules and name, and leaves the others", () => {
    const draft = addState(addState(empty, "Draft"), "Approved");
    const changed = setStateRules(draft, "draft", {
      label: "First draft",
      delete: false,
    });
    expect(changed.states[0]).toMatchObject({
      key: "draft",
      label: "First draft",
      delete: false,
      writable: true,
    });
    expect(changed.states[1]).toEqual(draft.states[1]);
  });
});
