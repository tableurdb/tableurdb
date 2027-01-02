import {
  AppError,
  assertCircuitEdit,
  type CircuitDefinition,
  circuitToCompare,
  definitionOf,
  stateAllows,
  type StatusCircuit,
  type StatusState,
  type StatusTransition,
  type TransitionSignature,
} from "@tableurdb/core";
import { type Database, type Tx } from "@tableurdb/db";
import { sql } from "kysely";
import { withAudit } from "./audit-context.js";
import { assertAsOpened } from "./over-others.js";

type Db = Database | Tx;

function asSignature(value: string): TransitionSignature {
  if (value === "password" || value === "step_up" || value === "none") {
    return value;
  }
  return "none";
}

async function loadCircuitById(
  db: Db,
  circuitId: string,
): Promise<StatusCircuit> {
  const circuit = await db
    .selectFrom("statusCircuits")
    .selectAll()
    .where("id", "=", circuitId)
    .executeTakeFirst();
  if (!circuit) {
    throw new AppError("no_row");
  }
  const states = await db
    .selectFrom("statusStates")
    .selectAll()
    .where("circuitId", "=", circuitId)
    .orderBy("position")
    .orderBy("key")
    .execute();
  const transitions = await db
    .selectFrom("statusTransitions")
    .selectAll()
    .where("circuitId", "=", circuitId)
    .orderBy("position")
    .orderBy("key")
    .execute();
  const grants =
    transitions.length === 0
      ? []
      : await db
          .selectFrom("statusTransitionGrants")
          .selectAll()
          .where(
            "transitionId",
            "in",
            transitions.map((item) => item.id),
          )
          .execute();
  const byTransition = new Map<string, { roles: string[]; made: string[] }>();
  for (const grant of grants) {
    const given = byTransition.get(grant.transitionId) ?? {
      roles: [],
      made: [],
    };
    if (grant.roleKey !== null) given.roles.push(grant.roleKey);
    if (grant.madeRoleId !== null) given.made.push(grant.madeRoleId);
    byTransition.set(grant.transitionId, given);
  }
  const stateKey = new Map(states.map((item) => [item.id, item.key]));
  return {
    id: circuit.id,
    key: circuit.key,
    name: circuit.name,
    system: circuit.system,
    tableId: circuit.tableId,
    states: states.map((item): StatusState => ({
      id: item.id,
      key: item.key,
      label: item.label,
      isInitial: item.isInitial,
      rowWritable: item.rowWritable,
      writableFields: item.writableFields,
      allowDelete: item.allowDelete,
      seal: item.seal,
      position: item.position,
    })),
    transitions: transitions.map((item): StatusTransition => {
      const fromStateKey = stateKey.get(item.fromStateId);
      const toStateKey = stateKey.get(item.toStateId);
      if (!fromStateKey || !toStateKey) {
        throw new AppError("invalid_status");
      }
      return {
        id: item.id,
        key: item.key,
        label: item.label,
        fromStateKey,
        toStateKey,
        requireReason: item.requireReason,
        requireFields: [...item.requireFields],
        signature: asSignature(item.signature),
        fourEyes: item.fourEyes,
        position: item.position,
        roleKeys: byTransition.get(item.id)?.roles ?? [],
        madeRoleIds: byTransition.get(item.id)?.made ?? [],
      };
    }),
  };
}

/** A circuit as it is told to who does not see some fields of its table. */
export function withoutFields(
  circuit: StatusCircuit,
  hidden: ReadonlySet<string>,
): StatusCircuit {
  if (hidden.size === 0) return circuit;
  const shown = (fields: readonly string[]) =>
    fields.filter((name) => !hidden.has(name));
  return {
    ...circuit,
    states: circuit.states.map((state) => ({
      ...state,
      // None is not any: null leaves them all open.
      writableFields: state.writableFields && shown(state.writableFields),
    })),
    transitions: circuit.transitions.map((step) => ({
      ...step,
      requireFields: shown(step.requireFields),
    })),
  };
}

/** The circuit owned by a table, or a shipped template when `tableId` is null. */
export async function loadTableCircuit(
  db: Db,
  tableId: string,
): Promise<StatusCircuit> {
  const row = await db
    .selectFrom("statusCircuits")
    .select("id")
    .where("tableId", "=", tableId)
    .executeTakeFirst();
  if (!row) {
    throw new AppError("no_row");
  }
  return loadCircuitById(db, row.id);
}

/**
 * The state keys and step keys of each table's circuit, in two reads for
 * any number of tables: what the API's document names. A table with no
 * circuit of its own follows compliance, as the database does.
 */
export async function circuitKeysOf(
  db: Db,
  tableIds: readonly string[],
): Promise<Map<string, { states: string[]; steps: string[] }>> {
  const keys = new Map<string, { states: string[]; steps: string[] }>();
  if (tableIds.length === 0) return keys;
  const circuits = await db
    .selectFrom("statusCircuits")
    .select(["id", "tableId"])
    .where((eb) =>
      eb.or([
        eb("tableId", "in", [...tableIds]),
        eb.and([eb("tableId", "is", null), eb("key", "=", "compliance")]),
      ]),
    )
    .execute();
  const ids = circuits.map((circuit) => circuit.id);
  const [states, steps] = await Promise.all([
    db
      .selectFrom("statusStates")
      .select(["circuitId", "key"])
      .where("circuitId", "in", ids)
      .orderBy("position")
      .orderBy("key")
      .execute(),
    db
      .selectFrom("statusTransitions")
      .select(["circuitId", "key"])
      .where("circuitId", "in", ids)
      .orderBy("position")
      .orderBy("key")
      .execute(),
  ]);
  const of = (circuitId: string) => ({
    states: states
      .filter((state) => state.circuitId === circuitId)
      .map((state) => state.key),
    steps: [
      ...new Set(
        steps
          .filter((step) => step.circuitId === circuitId)
          .map((step) => step.key),
      ),
    ],
  });
  const shipped = circuits.find((circuit) => circuit.tableId === null);
  for (const tableId of tableIds) {
    const own = circuits.find((circuit) => circuit.tableId === tableId);
    const circuit = own ?? shipped;
    if (circuit) keys.set(tableId, of(circuit.id));
  }
  return keys;
}

/** The states in which a circuit refuses what would be done to a row. */
export type ClosedStates = ReadonlySet<string>;

/**
 * The states in which a table's circuit refuses a row's end, or a change
 * of these fields, as the row trigger does (ADR 0124). For what the
 * trigger does not see: a many-to-many link, which is no column of its
 * row. Read in the transaction that writes, once the rows are locked. A
 * table with no circuit of its own follows compliance, as in the database.
 * With `born`, a row just made is given its links in its first state, as
 * it was its values.
 */
export async function closedStates(
  db: Db,
  tableId: string,
  act: Parameters<typeof stateAllows>[1],
  born = false,
): Promise<ClosedStates> {
  return new Set(
    (await stateRules(db, tableId))
      .filter((state) => !(born && state.isInitial) && !stateAllows(state, act))
      .map((state) => state.key),
  );
}

/**
 * Of these fields, those a row in this state lets nobody change: told
 * before anyone is asked for them.
 */
export async function fieldsHeld(
  db: Db,
  tableId: string,
  status: unknown,
  fields: readonly string[],
): Promise<ReadonlySet<string>> {
  const state = (await stateRules(db, tableId)).find(
    ({ key }) => key === status,
  );
  return new Set(
    state
      ? fields.filter((name) => !stateAllows(state, { fields: [name] }))
      : [],
  );
}

/** What each state of a table's circuit lets change, or compliance's. */
async function stateRules(db: Db, tableId: string) {
  const states = await db
    .selectFrom("statusStates as s")
    .innerJoin("statusCircuits as c", "c.id", "s.circuitId")
    .select([
      "c.tableId",
      "s.key",
      "s.isInitial",
      "s.rowWritable",
      "s.writableFields",
      "s.allowDelete",
    ])
    .where((eb) =>
      eb.or([
        eb("c.tableId", "=", tableId),
        eb.and([eb("c.tableId", "is", null), eb("c.key", "=", "compliance")]),
      ]),
    )
    .execute();
  const own = states.filter((state) => state.tableId !== null);
  return own.length > 0 ? own : states;
}

export async function listCircuitTemplates(db: Db): Promise<StatusCircuit[]> {
  const rows = await db
    .selectFrom("statusCircuits")
    .select("id")
    .where("tableId", "is", null)
    .where("system", "=", true)
    .orderBy("key")
    .execute();
  const out: StatusCircuit[] = [];
  for (const row of rows) {
    out.push(await loadCircuitById(db, row.id));
  }
  return out;
}

/**
 * The source of what a circuit's change writes, each row it moves
 * included: such a move is no step, and four eyes looks past it.
 */
export const CIRCUIT_SOURCE = "circuit";

/**
 * Saves a table's circuit as its editor drew it, a template's included
 * (ADR 0124, 0130). Rows whose state goes need `remap`. The database's
 * owner does the change (`tableurdb_save_status_circuit`): it keeps a sealed row
 * sealed and writes the change, and each row moved, on the trail. What is
 * checked here first only says what is wrong in words.
 */
export async function saveTableCircuit(
  db: Database,
  input: {
    userId: string;
    tableId: string;
    circuit: CircuitDefinition;
    remap?: Record<string, string>;
    /** The one it takes the place of: another is refused (ADR 0311). */
    opened?: CircuitDefinition;
    physicalName: string;
    storage: "native" | "external";
    /** A client's table names its rows by a key, or has no states (ADR 0137). */
    keyed: boolean;
  },
): Promise<StatusCircuit> {
  if (input.storage === "external" && !input.keyed) {
    throw new AppError("external_table_no_key");
  }
  return withAudit(
    db,
    { userId: input.userId, tableId: input.tableId, source: CIRCUIT_SOURCE },
    async (tx) => {
      // One save at a time: the next one reads what this one leaves. A step
      // under way, which this one is about to wait for, may still name the
      // table in what it writes.
      await tx
        .selectFrom("dataTables")
        .select("id")
        .where("id", "=", input.tableId)
        .forNoKeyUpdate()
        .execute();
      const current = await loadTableCircuit(tx, input.tableId);
      assertAsOpened(
        circuitToCompare(definitionOf(current)),
        input.opened && circuitToCompare(input.opened),
        circuitToCompare(input.circuit),
      );
      const remainingKeys = input.circuit.states.map((state) => state.key);
      const initial = input.circuit.states.find((state) => state.initial)?.key;
      if (!initial) throw new AppError("invalid_status");
      const remap = input.remap ?? {};
      const rowStatusCounts = await statusCounts(tx, input);
      assertCircuitEdit({
        remainingStateKeys: remainingKeys,
        initialKey: initial,
        rowStatusCounts,
        removedKeys: [
          ...new Set([
            ...current.states.map((state) => state.key),
            ...Object.keys(rowStatusCounts),
          ]),
        ].filter((key) => !remainingKeys.includes(key)),
        remap,
      });
      await sql`
        select tableurdb_save_status_circuit(
          ${input.tableId}::uuid,
          ${JSON.stringify(input.circuit)}::jsonb,
          ${JSON.stringify(remap)}::jsonb
        )
      `.execute(tx);
      return loadTableCircuit(tx, input.tableId);
    },
  );
}

/**
 * How many rows each state holds, for the editor. A client's row with no
 * entry is in the first state, whichever it is, and is not counted: it
 * follows the circuit's first state without being moved.
 */
export function circuitCounts(
  db: Db,
  table: {
    tableId: string;
    physicalName: string;
    storage: "native" | "external";
  },
): Promise<Record<string, number>> {
  return statusCounts(db, table);
}

/** How many rows of the table each status holds. */
async function statusCounts(
  db: Db,
  input: {
    tableId: string;
    physicalName: string;
    storage: "native" | "external";
  },
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  if (input.storage === "native") {
    const rows = await sql<{ status: string; n: string }>`
      select "tableurdb_status" as status, count(*)::text as n
        from ${sql.table(input.physicalName)}
       group by "tableurdb_status"
    `.execute(db);
    for (const row of rows.rows) {
      counts[row.status] = Number(row.n);
    }
    return counts;
  }
  const rows = await db
    .selectFrom("externalStatuses")
    .select(["status", sql<string>`count(*)::text`.as("n")])
    .where("tableId", "=", input.tableId)
    .groupBy("status")
    .execute();
  for (const row of rows) {
    counts[row.status] = Number(row.n);
  }
  // A row with no entry is in the first state, whichever it is.
  return counts;
}
