import {
  initialState,
  stateAllows,
  stateByKey,
  transitionsFrom,
  type StatusCircuit,
  type StatusTransition,
} from "@tableurdb/core";
import { takesTransition } from "@tableurdb/core";
import { grants, type Grant } from "../../lib/types";
import type { RowStateChoice } from "../fields/use-row-states";

/** A row as these rules read it: its status column, when it has one. */
type WithStatus = Readonly<Record<string, unknown>>;

const LEGACY_INITIAL = "draft";

function circuitInitial(circuit: StatusCircuit | undefined): string {
  return circuit ? initialState(circuit).key : LEGACY_INITIAL;
}

/**
 * Whether a row's panel shows its status band: once it has left the
 * circuit's initial state (compliance: draft). Rows with no status stay
 * hidden.
 */
export function statusShown(
  row: WithStatus,
  circuit?: StatusCircuit | null,
): boolean {
  if (typeof row.tableurdb_status !== "string") return false;
  return row.tableurdb_status !== circuitInitial(circuit ?? undefined);
}

/** Transitions the role may take from `fromKey`, in circuit order. */
export function allowedTransitions(
  circuit: StatusCircuit,
  fromKey: string,
  role: Grant | null,
): StatusTransition[] {
  return transitionsFrom(circuit, fromKey)
    .filter((item) => takesTransition(item, role))
    .sort((a, b) => a.position - b.position);
}

/**
 * The steps a row's panel offers from its menu, all of those its reader may
 * take: while the row is in its circuit's first state, whose band is not
 * drawn.
 */
export function firstSteps(
  row: WithStatus,
  role: Grant | null,
  circuit: StatusCircuit | undefined,
): StatusTransition[] {
  if (!circuit || !grants(role, "rows.transition")) return [];
  const { key } = initialState(circuit);
  return row.tableurdb_status === key
    ? allowedTransitions(circuit, key, role)
    : [];
}

/**
 * The step an event of a row's history tells, as its circuit now has it: by
 * the two states it went between and, for the four the trail keeps under
 * their own key, by that key. None where more than one could be it.
 */
export function stepTaken(
  circuit: StatusCircuit | undefined,
  event: { action: string; from?: unknown; to?: unknown },
): StatusTransition | undefined {
  const known = event.from !== undefined && event.to !== undefined;
  const taken = (circuit?.transitions ?? []).filter(
    (step) =>
      (event.action === "transition" ? known : step.key === event.action) &&
      (!known ||
        (step.fromStateKey === event.from && step.toStateKey === event.to)),
  );
  return taken.length === 1 ? taken[0] : undefined;
}

/** Whether the row's status is a sealed state on its circuit. */
export function statusSealed(
  circuit: StatusCircuit | null | undefined,
  status: string,
): boolean {
  if (circuit) {
    return stateByKey(circuit, status)?.seal === true;
  }
  return status === "locked" || status === "signed";
}

/**
 * Whether a row's state lets these of its fields change, or the row go, as
 * the server holds it (ADR 0124, 0137): a screen offers no more. A row of
 * a table whose states are not read yet is held to compliance's words.
 */
export function rowLets(
  row: WithStatus,
  states: readonly RowStateChoice[],
  act: { delete: true } | { fields: readonly string[] },
): boolean {
  const key = row.tableurdb_status;
  if (typeof key !== "string") return true;
  const rules = states.find((state) => state.key === key)?.rules;
  if (!rules) return key !== "locked" && key !== "signed";
  return stateAllows(rules, act);
}
