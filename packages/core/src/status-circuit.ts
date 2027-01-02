import { ownValue } from "./own-value.js";
import { AppError } from "./errors.js";
import {
  type Grant,
  type Permission,
  type Role,
  ROLES,
  roleGrants,
} from "./rbac.js";

/** Signature proof a transition may require (ADR 0124). */
export type TransitionSignature = "none" | "password" | "step_up";

export type StatusState = {
  id: string;
  key: string;
  label: string;
  isInitial: boolean;
  rowWritable: boolean;
  writableFields: string[] | null;
  allowDelete: boolean;
  seal: boolean;
  position: number;
};

export type StatusTransition = {
  id: string;
  key: string;
  label: string;
  fromStateKey: string;
  toStateKey: string;
  requireReason: boolean;
  requireFields: string[];
  signature: TransitionSignature;
  fourEyes: boolean;
  position: number;
  /** The four roles that may take it, by their keys. */
  roleKeys: string[];
  /** The made roles that may take it (ADR 0130). */
  madeRoleIds: string[];
};

export type StatusCircuit = {
  id: string;
  key: string;
  name: string;
  system: boolean;
  tableId: string | null;
  states: StatusState[];
  transitions: StatusTransition[];
};

export const SHIPPED_CIRCUIT_KEYS = [
  "compliance",
  "simple_review",
  "dual_approval",
] as const;

export type ShippedCircuitKey = (typeof SHIPPED_CIRCUIT_KEYS)[number];

/** Maps the former setStatus targets to compliance transition keys. */
export function transitionKeyForStatus(
  to: "submitted" | "locked" | "draft",
): "submit" | "lock" | "unlock" {
  if (to === "submitted") return "submit";
  if (to === "locked") return "lock";
  return "unlock";
}

export function initialState(circuit: StatusCircuit): StatusState {
  const state = circuit.states.find((item) => item.isInitial);
  if (!state) {
    throw new AppError("invalid_status");
  }
  return state;
}

export function stateByKey(
  circuit: StatusCircuit,
  key: string,
): StatusState | undefined {
  return circuit.states.find((item) => item.key === key);
}

/**
 * Whether a state lets TableurDB delete a row in it, or change these of its
 * fields. A table of TableurDB's own has its database's trigger say so; a
 * client's table, which has none, is held to this (ADR 0137).
 */
export function stateAllows(
  state: Pick<StatusState, "rowWritable" | "writableFields" | "allowDelete">,
  act: { delete: true } | { fields: readonly string[] },
): boolean {
  if ("delete" in act) return state.allowDelete;
  if (!state.rowWritable) return false;
  const allowed = state.writableFields;
  return (
    allowed === null || act.fields.every((field) => allowed.includes(field))
  );
}

/**
 * The step a row took between two states, as the circuit names it: the
 * first of its steps from one to the other, or null.
 */
export function stepBetween(
  circuit: StatusCircuit,
  from: string,
  to: string,
): StatusTransition | null {
  return (
    [...circuit.transitions]
      .sort((a, b) => a.position - b.position)
      .find((item) => item.fromStateKey === from && item.toStateKey === to) ??
    null
  );
}

/** Whether a circuit has this step, by its key. */
export const hasStep = (circuit: StatusCircuit, key: string): boolean =>
  circuit.transitions.some((step) => step.key === key);

/**
 * A circuit as its editor holds it (`circuitDefinitionSchema`): states and
 * steps in their order, each step with the roles it names. Its name is the
 * one given, for a template its own.
 */
export function definitionOf(
  circuit: StatusCircuit,
  name: string = circuit.name,
): {
  name: string;
  states: Array<{
    key: string;
    label: string;
    initial: boolean;
    writable: boolean;
    writableFields: string[] | null;
    delete: boolean;
    seal: boolean;
  }>;
  steps: Array<{
    key: string;
    label: string;
    from: string;
    to: string;
    reason: boolean;
    fields: string[];
    signature: TransitionSignature;
    fourEyes: boolean;
    roles: Role[];
    madeRoles: string[];
  }>;
} {
  return {
    name,
    states: [...circuit.states]
      .sort((a, b) => a.position - b.position)
      .map((state) => ({
        key: state.key,
        label: state.label,
        initial: state.isInitial,
        writable: state.rowWritable,
        writableFields: state.writableFields,
        delete: state.allowDelete,
        seal: state.seal,
      })),
    steps: [...circuit.transitions]
      .sort((a, b) => a.position - b.position)
      .map((step) => ({
        key: step.key,
        label: step.label,
        from: step.fromStateKey,
        to: step.toStateKey,
        reason: step.requireReason,
        fields: [...step.requireFields],
        signature: step.signature,
        fourEyes: step.fourEyes,
        roles: step.roleKeys.filter((key): key is Role =>
          (ROLES as readonly string[]).includes(key),
        ),
        madeRoles: [...step.madeRoleIds],
      })),
  };
}

/**
 * A circuit to compare with another (`sameDocument`): a step's roles come in
 * no order of their own, and the spaces around a name are not kept.
 */
export function circuitToCompare(
  circuit: ReturnType<typeof definitionOf>,
): ReturnType<typeof definitionOf> {
  const sorted = <T extends string>(names: readonly T[]) =>
    [...names].sort((a, b) => a.localeCompare(b));
  return {
    name: circuit.name.trim(),
    states: circuit.states.map((state) => ({
      ...state,
      label: state.label.trim(),
    })),
    steps: circuit.steps.map((step) => ({
      ...step,
      label: step.label.trim(),
      roles: sorted(step.roles),
      madeRoles: sorted(step.madeRoles),
    })),
  };
}

export function transitionsFrom(
  circuit: StatusCircuit,
  fromKey: string,
): StatusTransition[] {
  return circuit.transitions.filter((item) => item.fromStateKey === fromKey);
}

/**
 * The act that stands for each of the four in a circuit's grants, for a
 * made role (ADR 0128): a transition given to editors is open to a made
 * role that writes rows, one given to owners to a made role that locks
 * them.
 */
const ACT_OF_KEY: Record<Role, Permission> = {
  viewer: "rows.read",
  commenter: "rows.comment",
  editor: "rows.write",
  owner: "rows.lock",
  reader: "rows.comment",
  contributor: "rows.write",
  validator: "rows.transition",
};

/**
 * Whether what applies on a table may take a step: it takes steps at all
 * (`rows.transition`), and the step names its role, one of the four or a
 * made role it holds, or one of the four by the act that stands for it.
 */
export function takesTransition(
  step: Pick<StatusTransition, "roleKeys" | "madeRoleIds">,
  grant: Grant | null | undefined,
): boolean {
  if (grant == null || !roleGrants(grant, "rows.transition")) return false;
  if (typeof grant === "string") return step.roleKeys.includes(grant);
  if (grant.role !== null && step.roleKeys.includes(grant.role)) return true;
  if (grant.shipped.some((role) => step.roleKeys.includes(role))) return true;
  if (grant.made.some((made) => step.madeRoleIds.includes(made.id))) {
    return true;
  }
  return step.roleKeys.some(
    (key) =>
      (ROLES as readonly string[]).includes(key) &&
      roleGrants(grant, ACT_OF_KEY[key as Role]),
  );
}

/**
 * The step `transitionKey` names from the state `fromKey`, when the grant
 * may take it: refused as a step that does not exist otherwise.
 */
export function findAllowedTransition(
  circuit: StatusCircuit,
  fromKey: string,
  transitionKey: string,
  grant: Grant,
): StatusTransition {
  const match = circuit.transitions.find(
    (item) =>
      item.fromStateKey === fromKey &&
      item.key === transitionKey &&
      takesTransition(item, grant),
  );
  if (!match) {
    throw new AppError("invalid_status");
  }
  return match;
}

/**
 * Refuses a signed step to whom another proof was asked than its own, or
 * none: two steps of one key may ask each theirs, and the row may have moved
 * from the one to the other since.
 */
export function assertProved(
  step: Pick<StatusTransition, "signature">,
  proved: TransitionSignature = "none",
): void {
  if (step.signature !== "none" && step.signature !== proved) {
    throw new AppError("invalid_status");
  }
}

/**
 * Refuses a circuit edit that would leave a row without a state, or remove
 * the only / initial state without a replacement. `removedKeys` are the
 * states it takes away, and any that rows are in and the circuit in place has
 * no longer.
 */
export function assertCircuitEdit(input: {
  remainingStateKeys: readonly string[];
  initialKey: string;
  rowStatusCounts: Readonly<Record<string, number>>;
  removedKeys: readonly string[];
  remap: Readonly<Record<string, string>>;
}): void {
  if (input.remainingStateKeys.length === 0) {
    throw new AppError("invalid_status");
  }
  if (!input.remainingStateKeys.includes(input.initialKey)) {
    throw new AppError("invalid_status");
  }
  const remaining = new Set(input.remainingStateKeys);
  for (const key of input.removedKeys) {
    const count = ownValue(input.rowStatusCounts, key) ?? 0;
    if (count === 0) continue;
    const target = ownValue(input.remap, key);
    if (!target || !remaining.has(target)) {
      throw new AppError("invalid_status");
    }
  }
  for (const [from, to] of Object.entries(input.remap)) {
    if (!input.removedKeys.includes(from) || !remaining.has(to)) {
      throw new AppError("invalid_status");
    }
  }
}
