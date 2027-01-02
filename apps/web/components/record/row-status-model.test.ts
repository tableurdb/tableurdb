import type {
  Permission,
  StatusCircuit,
  StatusState,
  StatusTransition,
} from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  allowedTransitions,
  firstSteps,
  rowLets,
  statusSealed,
  statusShown,
  stepTaken,
} from "./row-status-model";

/** A state as the circuit's tests need it: sealed or not. */
function state(key: string, position: number, sealed = false): StatusState {
  return {
    id: key,
    key,
    label: key,
    isInitial: position === 0,
    rowWritable: !sealed,
    writableFields: null,
    allowDelete: !sealed,
    seal: sealed,
    position,
  };
}

/** A move between two states, open to the roles named. */
function move(
  key: string,
  [fromStateKey, toStateKey]: [string, string],
  roleKeys: string[],
): StatusTransition {
  return {
    id: key,
    key,
    label: key,
    fromStateKey,
    toStateKey,
    requireReason: false,
    requireFields: [],
    signature: "none",
    fourEyes: false,
    position: 0,
    roleKeys,
    madeRoleIds: [],
  };
}

const compliance: StatusCircuit = {
  id: "c1",
  key: "compliance",
  name: "Compliance",
  system: false,
  tableId: "t1",
  states: [
    state("draft", 0),
    state("submitted", 1),
    state("locked", 2, true),
    state("signed", 3, true),
  ],
  transitions: [
    move("submit", ["draft", "submitted"], ["editor", "owner"]),
    move("lock", ["submitted", "locked"], ["owner"]),
  ],
};

describe("statusShown", () => {
  it("shows the band once the review has begun", () => {
    expect(statusShown({ tableurdb_status: "submitted" }, compliance)).toBe(
      true,
    );
    expect(statusShown({ tableurdb_status: "locked" }, compliance)).toBe(true);
    expect(statusShown({ tableurdb_status: "signed" }, compliance)).toBe(true);
  });

  it("says nothing for the initial state or a row with no status", () => {
    expect(statusShown({ tableurdb_status: "draft" }, compliance)).toBe(false);
    expect(statusShown({ tableurdb_status: undefined }, compliance)).toBe(
      false,
    );
  });

  it("falls back to draft when no circuit is given", () => {
    expect(statusShown({ tableurdb_status: "submitted" })).toBe(true);
    expect(statusShown({ tableurdb_status: "draft" })).toBe(false);
  });
});

describe("firstSteps", () => {
  const keys = (
    status: string,
    role: Parameters<typeof firstSteps>[1],
    circuit: StatusCircuit | undefined = compliance,
  ) =>
    firstSteps({ tableurdb_status: status }, role, circuit).map(
      (item) => item.key,
    );

  it("offers an editor to submit a draft", () => {
    expect(keys("draft", "editor")).toEqual(["submit"]);
    expect(keys("draft", "owner")).toEqual(["submit"]);
  });

  it("offers every step out of the first state, and not the first alone", () => {
    const [submit] = compliance.transitions;
    if (!submit) throw new Error("the circuit has no step");
    const forked: StatusCircuit = {
      ...compliance,
      transitions: [
        ...compliance.transitions,
        { ...submit, id: "reject", key: "reject", toStateKey: "locked" },
      ],
    };
    expect(keys("draft", "owner", forked)).toEqual(["submit", "reject"]);
  });

  it("offers nothing past the draft, to a reader, or before the circuit is read", () => {
    expect(keys("submitted", "owner")).toEqual([]);
    expect(keys("draft", "viewer")).toEqual([]);
    expect(
      firstSteps({ tableurdb_status: "draft" }, "owner", undefined),
    ).toEqual([]);
  });
});

describe("allowedTransitions", () => {
  it("lists only what the role may take", () => {
    expect(
      allowedTransitions(compliance, "submitted", "owner").map(
        (item) => item.key,
      ),
    ).toEqual(["lock"]);
    expect(allowedTransitions(compliance, "submitted", "editor")).toEqual([]);
  });

  it("offers a step to a made role it names, which neither writes nor locks", () => {
    const named: StatusCircuit = {
      ...compliance,
      transitions: compliance.transitions.map((item) =>
        item.key === "lock" ? { ...item, madeRoleIds: ["v"] } : item,
      ),
    };
    const validator = {
      role: null,
      shipped: [],
      made: [{ id: "v", name: "Validator" }],
      permissions: ["rows.read", "rows.transition"] as Permission[],
    };
    expect(
      allowedTransitions(named, "submitted", validator).map((item) => item.key),
    ).toEqual(["lock"]);
    expect(allowedTransitions(compliance, "submitted", validator)).toEqual([]);
  });
});

describe("statusSealed", () => {
  it("reads seal from the circuit", () => {
    expect(statusSealed(compliance, "locked")).toBe(true);
    expect(statusSealed(compliance, "submitted")).toBe(false);
  });
});

describe("what a row's state lets the screens offer", () => {
  const states = [
    {
      key: "draft",
      label: "Draft",
      rules: { rowWritable: true, writableFields: null, allowDelete: true },
    },
    {
      key: "in_review",
      label: "In review",
      rules: {
        rowWritable: true,
        writableFields: ["note"],
        allowDelete: false,
      },
    },
    {
      key: "approved",
      label: "Approved",
      rules: { rowWritable: false, writableFields: null, allowDelete: false },
    },
  ];

  it("offers what the state lets change, and the delete it allows", () => {
    expect(
      rowLets({ tableurdb_status: "draft" }, states, { fields: ["amount"] }),
    ).toBe(true);
    expect(
      rowLets({ tableurdb_status: "in_review" }, states, { fields: ["note"] }),
    ).toBe(true);
    expect(
      rowLets({ tableurdb_status: "draft" }, states, { delete: true }),
    ).toBe(true);
    expect(rowLets({}, states, { fields: ["amount"] })).toBe(true);
  });

  it("holds back what a state forbids, compliance's words before the states are read", () => {
    expect(
      rowLets({ tableurdb_status: "in_review" }, states, {
        fields: ["amount"],
      }),
    ).toBe(false);
    expect(
      rowLets({ tableurdb_status: "in_review" }, states, { delete: true }),
    ).toBe(false);
    expect(
      rowLets({ tableurdb_status: "approved" }, states, { fields: [] }),
    ).toBe(false);
    expect(
      rowLets({ tableurdb_status: "locked" }, [], { fields: ["amount"] }),
    ).toBe(false);
    expect(
      rowLets({ tableurdb_status: "submitted" }, [], { fields: ["amount"] }),
    ).toBe(true);
  });
});

describe("stepTaken", () => {
  const circuit = {
    transitions: [
      move("submit", ["draft", "submitted"], []),
      move("sign", ["locked", "signed"], []),
      move("shelve", ["draft", "shelved"], []),
      move("refuse", ["submitted", "draft"], []),
      move("give_up", ["submitted", "draft"], []),
    ],
  } as unknown as StatusCircuit;
  const key = (action: string, from?: string, to?: string) =>
    stepTaken(circuit, { action, from, to })?.key;

  it("knows a step by its states, and by its key where the trail keeps it", () => {
    expect(key("sign", "locked", "signed")).toBe("sign");
    expect(key("transition", "draft", "shelved")).toBe("shelve");
    // A client's row, whose trail keeps no state.
    expect(key("submit")).toBe("submit");
  });

  it("names none that it cannot tell, or that the circuit no longer has", () => {
    expect(key("transition", "submitted", "draft")).toBeUndefined();
    expect(key("transition")).toBeUndefined();
    expect(key("lock", "submitted", "locked")).toBeUndefined();
    expect(key("sign", "submitted", "signed")).toBeUndefined();
    expect(stepTaken(undefined, { action: "sign" })).toBeUndefined();
  });
});
