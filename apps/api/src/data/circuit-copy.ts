/**
 * A copy's status circuit and its rows' states (ADR 0167), the same way for
 * a restore point, a base's copy, and a table's. The copy has an opened
 * circuit while its rows and links are written. Each row then goes straight
 * to its state, by a step its trigger holds it to and records. The circuit
 * it keeps comes last.
 */
import {
  AppError,
  buildCopiedStatus,
  type CircuitDefinition,
  copiedState,
  definitionOf,
  openedCircuit,
} from "@tableurdb/core";
import type { Database, Tx } from "@tableurdb/db";
import { sql } from "kysely";
import { runRows, withAudit } from "./audit-context.js";
import { listCircuitTemplates, loadTableCircuit } from "./status-circuits.js";

/** A table being made as a copy, and the circuit it will keep. */
export type CircuitCopy = {
  readonly userId: string;
  readonly tableId: string;
  readonly physicalName: string;
  readonly source: "snapshot" | "duplicate";
  readonly circuit: CircuitDefinition;
  readonly opened: ReturnType<typeof openedCircuit>;
  /** Whether the table has the opened circuit now. */
  open: boolean;
};

/** A row to put in its state: its number in the copy, its source's state. */
export type RowState = { seq: string; status: string };

/** Whether a circuit has the state a row of its table is in. */
export function hasState(circuit: CircuitDefinition, key: string): boolean {
  return circuit.states.some((state) => state.key === key);
}

/**
 * Refuses to copy a row that is in none of the states of the circuit read
 * for its copy. Either the circuit changed meanwhile, or the table's own
 * lacks that state too: an earlier version left the row in one that is gone.
 */
export async function assertInCircuit(
  db: Database,
  circuit: CircuitDefinition,
  source: { id: string; name: string },
  status: string,
): Promise<void> {
  if (hasState(circuit, status)) return;
  const now = definitionOf(await loadTableCircuit(db, source.id));
  throw hasState(now, status)
    ? new AppError("circuit_changed")
    : new AppError("state_gone", source.name);
}

/**
 * A table's circuit, and the one its copy is given: none when it is the
 * one a new table has.
 */
export async function circuitToCopy(
  db: Database,
  tableId: string,
): Promise<{
  circuit: CircuitDefinition;
  given: CircuitDefinition | undefined;
}> {
  const own = definitionOf(await loadTableCircuit(db, tableId));
  const shipped = (await listCircuitTemplates(db)).find(
    (template) => template.key === "compliance",
  );
  const asNew = shipped && written(definitionOf(shipped)) === written(own);
  return { circuit: own, given: asNew ? undefined : own };
}

/** A circuit to compare: a step's roles come in no order of their own. */
function written(circuit: CircuitDefinition): string {
  const sorted = <T extends string>(names: readonly T[]) =>
    [...names].sort((a, b) => a.localeCompare(b));
  return JSON.stringify({
    ...circuit,
    steps: circuit.steps.map((step) => ({
      ...step,
      roles: sorted(step.roles),
      madeRoles: sorted(step.madeRoles),
    })),
  });
}

async function save(
  db: Database,
  copy: CircuitCopy,
  circuit: CircuitDefinition,
): Promise<void> {
  const { userId, tableId, source } = copy;
  await withAudit(db, { userId, tableId, source }, async (tx) => {
    await sql`
      select tableurdb_save_status_circuit(
        ${tableId}::uuid,
        ${JSON.stringify(circuit)}::jsonb,
        '{}'::jsonb
      )
    `.execute(tx);
  });
}

/** The circuit without the made roles that are gone since it was copied. */
async function withRolesHere(
  db: Database | Tx,
  circuit: CircuitDefinition,
): Promise<CircuitDefinition> {
  const named = [...new Set(circuit.steps.flatMap((step) => step.madeRoles))];
  if (named.length === 0) return circuit;
  const here = new Set(
    (
      await db
        .selectFrom("madeRoles")
        .select("id")
        .where("id", "in", named)
        .execute()
    ).map((role) => role.id),
  );
  return {
    ...circuit,
    steps: circuit.steps.map((step) => ({
      ...step,
      madeRoles: step.madeRoles.filter((id) => here.has(id)),
    })),
  };
}

/**
 * Starts a copy, before its first row: given a circuit of its own, the
 * table is in it at once, opened, so that its rows start in its first
 * state.
 */
export async function startCircuitCopy(
  db: Database,
  input: Pick<CircuitCopy, "userId" | "tableId" | "source"> & {
    circuit: CircuitDefinition | undefined;
  },
): Promise<CircuitCopy> {
  const { physicalName } = await db
    .selectFrom("dataTables")
    .select("physicalName")
    .where("id", "=", input.tableId)
    .executeTakeFirstOrThrow();
  const circuit =
    input.circuit ?? definitionOf(await loadTableCircuit(db, input.tableId));
  const copy: CircuitCopy = {
    ...input,
    physicalName,
    circuit,
    opened: openedCircuit(circuit),
    open: false,
  };
  if (input.circuit) await openCopy(db, copy);
  return copy;
}

async function openCopy(db: Database, copy: CircuitCopy): Promise<void> {
  if (copy.open) return;
  await save(db, copy, copy.opened.circuit);
  copy.open = true;
}

/**
 * Puts rows in their state, once their links are made: a row in its first
 * state stays there. Answers how many had to move, how many did, and how
 * many came without the signature their state said they had.
 */
export async function placeCopiedRows(
  db: Database,
  copy: CircuitCopy,
  rows: readonly RowState[],
): Promise<{ asked: number; moved: number; signed: number }> {
  const { first, stepTo } = copy.opened;
  const byState = new Map<string, string[]>();
  let signed = 0;
  for (const row of rows) {
    const to = copiedState(copy.circuit, row.status);
    if (to.signed) signed += 1;
    if (to.key === first) continue;
    const seqs = byState.get(to.key) ?? [];
    byState.set(to.key, seqs);
    seqs.push(row.seq);
  }
  let asked = 0;
  let moved = 0;
  for (const [to, seqs] of byState) {
    await openCopy(db, copy);
    const [placed] = await withAudit(
      db,
      {
        userId: copy.userId,
        tableId: copy.tableId,
        action: stepTo.get(to),
        source: copy.source,
      },
      (tx) =>
        runRows(
          tx,
          buildCopiedStatus({
            table: copy.physicalName,
            seqs,
            from: first,
            to,
          }),
        ),
    );
    asked += seqs.length;
    moved += Number(placed?.count ?? 0);
  }
  return { asked, moved, signed };
}

/** Ends a copy: the table has the circuit it keeps. */
export async function endCircuitCopy(
  db: Database,
  copy: CircuitCopy,
): Promise<void> {
  if (!copy.open) return;
  await save(db, copy, await withRolesHere(db, copy.circuit));
  copy.open = false;
}
