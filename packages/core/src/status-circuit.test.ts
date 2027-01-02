import { describe, expect, it } from "vitest";
import { AppError } from "./errors.js";
import { assertCircuitDefinition } from "./schemas.js";
import { sameDocument } from "./canonical-json.js";
import {
  assertCircuitEdit,
  circuitToCompare,
  definitionOf,
  assertProved,
  findAllowedTransition,
  hasStep,
  initialState,
  stateAllows,
  stateByKey,
  stepBetween,
  takesTransition,
  transitionKeyForStatus,
  transitionsFrom,
  type StatusCircuit,
} from "./status-circuit.js";
import type { Permission } from "./rbac.js";

/** Compliance's first three states, the last one sealed. */
const compliance: StatusCircuit = {
  id: "c1",
  key: "compliance",
  name: "Compliance",
  system: false,
  tableId: "t1",
  states: (
    [
      ["draft", false],
      ["submitted", false],
      ["locked", true],
    ] as const
  ).map(([key, sealed], position) => ({
    id: `s-${key}`,
    key,
    label: key,
    isInitial: position === 0,
    rowWritable: !sealed,
    writableFields: null,
    allowDelete: !sealed,
    seal: sealed,
    position,
  })),
  transitions: (
    [
      ["submit", "draft", "submitted", ["editor", "owner"]],
      ["lock", "submitted", "locked", ["owner"]],
      ["unlock", "locked", "draft", ["owner"]],
    ] as const
  ).map(([key, fromStateKey, toStateKey, roleKeys], position) => ({
    id: `t-${key}`,
    key,
    label: key,
    fromStateKey,
    toStateKey,
    requireReason: false,
    requireFields: [],
    signature: "none" as const,
    fourEyes: false,
    position,
    roleKeys: [...roleKeys],
    madeRoleIds: [],
  })),
};

describe("status circuit", () => {
  it("knows the steps it has by their key", () => {
    expect(hasStep(compliance, "submit")).toBe(true);
    expect(hasStep(compliance, "submitted")).toBe(false);
    expect(hasStep({ ...compliance, transitions: [] }, "submit")).toBe(false);
  });

  it("is the same whatever the order of a step's roles, and nothing else", () => {
    const own = definitionOf(compliance);
    const same = (other: typeof own) =>
      sameDocument(circuitToCompare(own), circuitToCompare(other));
    const first = (change: Partial<(typeof own)["steps"][number]>) => ({
      ...own,
      steps: own.steps.map((step, at) =>
        at === 0 ? { ...step, ...change } : step,
      ),
    });
    expect(same({ ...own, name: " Compliance " })).toBe(true);
    expect(same(first({ roles: ["owner", "editor"] }))).toBe(true);
    expect(same(first({ roles: ["owner"] }))).toBe(false);
    expect(same(first({ label: "Send" }))).toBe(false);
    expect(same({ ...own, steps: [...own.steps].reverse() })).toBe(false);
  });

  it("names the compliance transition for each former setStatus target", () => {
    expect(transitionKeyForStatus("submitted")).toBe("submit");
    expect(transitionKeyForStatus("locked")).toBe("lock");
    expect(transitionKeyForStatus("draft")).toBe("unlock");
  });

  it("accepts the transitions the compliance circuit grants", () => {
    expect(
      findAllowedTransition(compliance, "draft", "submit", "editor").toStateKey,
    ).toBe("submitted");
    expect(
      findAllowedTransition(compliance, "submitted", "lock", "owner")
        .toStateKey,
    ).toBe("locked");
    expect(() =>
      findAllowedTransition(compliance, "submitted", "lock", "editor"),
    ).toThrow(AppError);
  });

  it("takes only the step asked, from the state the row is in", () => {
    // "lock" leaves from "submitted": a draft is not locked by it.
    expect(() =>
      findAllowedTransition(compliance, "draft", "lock", "owner"),
    ).toThrow(AppError);
    // From a draft, "submit" only: no other step is taken in its place.
    expect(() =>
      findAllowedTransition(compliance, "draft", "unlock", "owner"),
    ).toThrow(AppError);
    expect(
      findAllowedTransition(compliance, "locked", "unlock", "owner").key,
    ).toBe("unlock");
  });

  it("takes a signed step from who proved what it asks, and nothing else", () => {
    const codeOf = (...given: Parameters<typeof assertProved>) => {
      try {
        assertProved(...given);
        return "ok";
      } catch (error) {
        return error instanceof AppError ? error.code : "other";
      }
    };
    expect(codeOf({ signature: "none" })).toBe("ok");
    expect(codeOf({ signature: "none" }, "password")).toBe("ok");
    expect(codeOf({ signature: "password" }, "password")).toBe("ok");
    expect(codeOf({ signature: "password" })).toBe("invalid_status");
    expect(codeOf({ signature: "password" }, "step_up")).toBe("invalid_status");
    expect(codeOf({ signature: "step_up" }, "password")).toBe("invalid_status");
  });

  it("names the initial state", () => {
    expect(initialState(compliance).key).toBe("draft");
    const none = compliance.states.map((state) => ({
      ...state,
      isInitial: false,
    }));
    expect(() => initialState({ ...compliance, states: none })).toThrow(
      AppError,
    );
  });

  it("refuses a circuit edit that would leave a row without a state", () => {
    expect(() =>
      assertCircuitEdit({
        remainingStateKeys: ["draft", "submitted"],
        initialKey: "draft",
        rowStatusCounts: { locked: 2 },
        removedKeys: ["locked"],
        remap: {},
      }),
    ).toThrow(AppError);
    expect(() =>
      assertCircuitEdit({
        remainingStateKeys: ["draft", "submitted"],
        initialKey: "draft",
        rowStatusCounts: { locked: 2 },
        removedKeys: ["locked"],
        remap: { locked: "submitted" },
      }),
    ).not.toThrow();
  });

  it("moves only a removed state's rows, and only to a state that stays", () => {
    const edit =
      (
        remap: Record<string, string>,
        rowStatusCounts: Record<string, number> = { locked: 2 },
      ) =>
      () =>
        assertCircuitEdit({
          remainingStateKeys: ["draft", "submitted"],
          initialKey: "draft",
          rowStatusCounts,
          removedKeys: ["locked"],
          remap,
        });
    expect(edit({ locked: "gone" })).toThrow(AppError);
    // The rows of a state that stays are not moved by an edit.
    expect(edit({ locked: "draft", submitted: "draft" })).toThrow(AppError);
    // A removed state that holds no row needs nowhere to go.
    expect(edit({}, {})).not.toThrow();
  });

  it("counts a removed state's rows by its own key, whatever the key", () => {
    const edit =
      (
        rowStatusCounts: Record<string, number>,
        remap: Record<string, string> = {},
      ) =>
      () =>
        assertCircuitEdit({
          remainingStateKeys: ["draft"],
          initialKey: "draft",
          rowStatusCounts,
          removedKeys: ["constructor"],
          remap,
        });
    expect(edit({})).not.toThrow();
    expect(edit({ constructor: 2 })).toThrow(AppError);
    expect(edit({ constructor: 2 }, { constructor: "draft" })).not.toThrow();
  });

  it("finds a state by its key, and the steps that leave it", () => {
    expect(stateByKey(compliance, "locked")?.seal).toBe(true);
    expect(stateByKey(compliance, "gone")).toBeUndefined();
    expect(
      transitionsFrom(compliance, "draft").map((step) => step.key),
    ).toEqual(["submit"]);
    expect(transitionsFrom(compliance, "gone")).toEqual([]);
  });

  it("names the step between two states, the first in order of several", () => {
    const [submit, lock, unlock] = compliance.transitions;
    if (!submit || !lock || !unlock) throw new Error("three steps");
    const hurry = { ...submit, key: "hurry", position: -1 };
    const circuit = {
      ...compliance,
      transitions: [submit, lock, unlock, hurry],
    };
    expect(stepBetween(compliance, "draft", "submitted")?.key).toBe("submit");
    expect(stepBetween(circuit, "draft", "submitted")?.key).toBe("hurry");
    // Only that way, and only where a step goes.
    expect(stepBetween(compliance, "submitted", "draft")).toBeNull();
    expect(stepBetween(compliance, "draft", "locked")).toBeNull();
    // The circuit keeps the order it has.
    expect(circuit.transitions.map((step) => step.key)).toEqual([
      "submit",
      "lock",
      "unlock",
      "hurry",
    ]);
  });

  it("refuses removing the initial state without naming another", () => {
    expect(() =>
      assertCircuitEdit({
        remainingStateKeys: ["submitted"],
        initialKey: "draft",
        rowStatusCounts: {},
        removedKeys: ["draft"],
        remap: {},
      }),
    ).toThrow(AppError);
  });
});

describe("takesTransition", () => {
  const made = (permissions: Permission[]) => ({
    role: null,
    shipped: [],
    made: [{ id: "m", name: "Made" }],
    permissions,
  });
  const to = (roleKeys: string[], madeRoleIds: string[] = []) => ({
    roleKeys,
    madeRoleIds,
  });

  it("opens a step to the roles it names, as before", () => {
    expect(takesTransition(to(["owner", "editor"]), "editor")).toBe(true);
    expect(takesTransition(to(["owner"]), "editor")).toBe(false);
    expect(takesTransition(to(["owner"]), null)).toBe(false);
    // A viewer takes no step, even one given to viewers: it takes none.
    expect(takesTransition(to(["viewer"]), "viewer")).toBe(false);
  });

  it("opens it to a made role that takes steps, by the act each of the four stands for", () => {
    const writes = made(["rows.read", "rows.write", "rows.transition"]);
    expect(takesTransition(to(["editor"]), writes)).toBe(true);
    expect(takesTransition(to(["owner"]), writes)).toBe(false);
    expect(
      takesTransition(
        to(["owner"]),
        made(["rows.read", "rows.lock", "rows.transition"]),
      ),
    ).toBe(true);
    // Writing without taking steps is not enough.
    expect(
      takesTransition(to(["editor"]), made(["rows.read", "rows.write"])),
    ).toBe(false);
  });

  it("opens it to what the step names, whatever else is held", () => {
    // A viewer who also holds a made role that takes steps.
    const viewerAndMade = {
      role: "viewer" as const,
      shipped: [],
      made: [{ id: "m", name: "Made" }],
      permissions: [
        "rows.read",
        "data.export",
        "api.access",
        "rows.transition",
      ] as Permission[],
    };
    expect(takesTransition(to(["owner"]), viewerAndMade)).toBe(false);
    expect(takesTransition(to(["viewer"]), viewerAndMade)).toBe(true);
    // A step that names made roles alone opens to no other.
    expect(
      takesTransition(
        to([], ["other"]),
        made(["rows.read", "rows.write", "rows.lock", "rows.transition"]),
      ),
    ).toBe(false);
    // One made role the step names is enough, among several held.
    expect(
      takesTransition(to([], ["m"]), {
        role: null,
        shipped: [],
        made: [
          { id: "a", name: "A" },
          { id: "m", name: "Made" },
        ],
        permissions: ["rows.read", "rows.transition"],
      }),
    ).toBe(true);
  });

  it("opens it to a made role the step names, which neither writes nor locks", () => {
    const validates = made(["rows.read", "rows.transition"]);
    expect(takesTransition(to(["owner"], ["m"]), validates)).toBe(true);
    expect(takesTransition(to(["owner"], ["other"]), validates)).toBe(false);
    expect(takesTransition(to(["owner"], ["m"]), made(["rows.read"]))).toBe(
      false,
    );
  });
});

describe("a circuit as its editor saves it", () => {
  it("holds a circuit read back, its steps with whom they name", () => {
    const drawn = definitionOf(compliance);
    expect(() => assertCircuitDefinition(drawn)).not.toThrow();
    expect(drawn.steps.find((step) => step.key === "lock")).toMatchObject({
      from: "submitted",
      to: "locked",
      roles: ["owner"],
      madeRoles: [],
    });
  });

  it("reads back each step whole, and both lists in their order", () => {
    // Stored out of order, a step asking fields and naming a made role
    // and a role key no longer shipped.
    const [draft, submitted, locked] = compliance.states;
    const [submit, lock, unlock] = compliance.transitions;
    if (!draft || !submitted || !locked || !submit || !lock || !unlock) {
      throw new Error("the circuit has three states and three steps");
    }
    const drawn = definitionOf({
      ...compliance,
      states: [locked, draft, submitted],
      transitions: [
        unlock,
        {
          ...submit,
          requireFields: ["amount"],
          roleKeys: ["editor", "manager"],
          madeRoleIds: ["made-1"],
        },
        lock,
      ],
    });
    expect(drawn.states.map((state) => state.key)).toEqual([
      "draft",
      "submitted",
      "locked",
    ]);
    expect(drawn.steps.map((step) => step.key)).toEqual([
      "submit",
      "lock",
      "unlock",
    ]);
    expect(drawn.steps[0]).toMatchObject({
      fields: ["amount"],
      roles: ["editor"],
      madeRoles: ["made-1"],
    });
  });

  it("refuses a circuit with no first state or two, a sealed state that writes, or a step to nowhere", () => {
    const drawn = definitionOf(compliance);
    const refused = (change: (copy: typeof drawn) => void) => {
      const copy = structuredClone(drawn);
      change(copy);
      try {
        assertCircuitDefinition(copy);
        return true;
      } catch {
        return false;
      }
    };
    expect(
      refused((copy) => {
        for (const state of copy.states) state.initial = true;
      }),
    ).toBe(false);
    expect(
      refused((copy) => {
        for (const state of copy.states) state.initial = false;
      }),
    ).toBe(false);
    expect(
      refused((copy) => {
        const sealed = copy.states.find((state) => state.seal);
        if (sealed) sealed.writable = true;
      }),
    ).toBe(false);
    expect(
      refused((copy) => {
        const first = copy.steps[0];
        if (first) first.to = "nowhere";
      }),
    ).toBe(false);
    expect(
      refused((copy) => {
        const first = copy.steps[0];
        if (first) copy.steps.push({ ...first });
      }),
    ).toBe(false);
  });
});

describe("a circuit's definition, held together", () => {
  const drawn = definitionOf(compliance);
  const outcome = (change: (copy: typeof drawn) => void) => {
    const copy = structuredClone(drawn);
    change(copy);
    try {
      assertCircuitDefinition(copy);
      return "held";
    } catch (error) {
      return error instanceof AppError ? error.code : error;
    }
  };

  it("refuses a state's key twice, a step to its own state, or whom a step names twice", () => {
    expect(outcome(() => undefined)).toBe("held");
    expect(
      outcome((copy) => {
        const later = copy.states.find((state) => !state.initial);
        if (later) copy.states.push({ ...later });
      }),
    ).toBe("invalid_status");
    expect(
      outcome((copy) => {
        const first = copy.steps[0];
        if (first) first.to = first.from;
      }),
    ).toBe("invalid_status");
    expect(
      outcome((copy) => {
        const named = copy.steps.find((step) => step.roles.length > 0);
        if (named) named.roles = [...named.roles, ...named.roles];
      }),
    ).toBe("invalid_status");
    expect(
      outcome((copy) => {
        const first = copy.steps[0];
        if (first) first.madeRoles = ["made-1", "made-1"];
      }),
    ).toBe("invalid_status");
    expect(
      outcome((copy) => {
        const first = copy.steps[0];
        if (first) first.madeRoles = ["made-1", "made-2"];
      }),
    ).toBe("held");
  });
});

describe("what a state lets TableurDB write", () => {
  const state = (
    writable: boolean,
    fields: string[] | null,
    remove: boolean,
  ) => ({
    rowWritable: writable,
    writableFields: fields,
    allowDelete: remove,
  });

  it("lets a writable state change any field, or only those it names", () => {
    expect(stateAllows(state(true, null, true), { fields: ["a", "b"] })).toBe(
      true,
    );
    expect(stateAllows(state(true, ["a"], true), { fields: ["a"] })).toBe(true);
    expect(stateAllows(state(true, ["a"], true), { fields: ["a", "b"] })).toBe(
      false,
    );
  });

  it("refuses a change of a state that is not writable, and a delete it forbids", () => {
    expect(stateAllows(state(false, null, true), { fields: ["a"] })).toBe(
      false,
    );
    expect(stateAllows(state(false, null, true), { delete: true })).toBe(true);
    expect(stateAllows(state(true, null, false), { delete: true })).toBe(false);
  });
});
