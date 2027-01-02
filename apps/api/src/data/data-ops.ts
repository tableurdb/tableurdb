import {
  copyName,
  cutTo,
  AppError,
  type Binding,
  effectiveTableRole,
  tableRules,
  isHomeTable,
  type BaseTemplate,
  buildDuplicateJunction,
  buildDuplicateComments,
  buildDuplicateRows,
  buildFilesHeld,
  buildFilesOfComments,
  buildFilesOfRows,
  buildDuplicateSelfLinks,
  buildDuplicateStates,
  buildDuplicateTexts,
  buildLastNumber,
  buildPeopleOutside,
  buildSequenceAfter,
  CELL_TEXT_LIMITS,
  cellText,
  DUPLICATE_CHUNK,
  type CellValue,
  type ColumnDefinition,
  CREATABLE_TYPES,
  deriveColumnName,
  type EngineCatalog,
  type ErrorCode,
  type FieldType,
  fieldsSeenWhole,
  type FilterGroup,
  filterColumnNames,
  filterWithin,
  type FormulaExpr,
  formulaReferences,
  isWritableType,
  type LinkSelection,
  listText,
  type MadeNames,
  localizeTemplate,
  templateOn,
  madeNames,
  normalizeViewConfig,
  type ReadSpec,
  rowAfter,
  ceilingOf,
  takingOut,
  ownValue,
  viewConfigWithin,
} from "@tableurdb/core";
import { demand } from "../access/declaration.js";
import { runStatement, type Database } from "@tableurdb/db";
import { sql } from "kysely";
import { isDeepStrictEqual } from "node:util";
import { type Reader, readerEngine } from "./acl.js";
import {
  type AuditContext,
  runRows,
  withAudit,
  type AuditTx,
} from "./audit-context.js";
import {
  assertInCircuit,
  circuitToCopy,
  type CircuitCopy,
  endCircuitCopy,
  placeCopiedRows,
  startCircuitCopy,
} from "./circuit-copy.js";
import { insertComputed } from "./computed.js";
import { FilesOfCopy } from "./copied-files.js";
import {
  columnConfig,
  engineGivingBack,
  loadEngine,
  loadEngines,
  sortColumns,
  type ColumnRow,
  type TableRow,
} from "./engine.js";
import {
  keepButtonCondition,
  addReadingFields,
  keepLinkSettings,
  OFFERS_NONE,
  placeFields,
  type ReadingField,
} from "./field-copies.js";
import { stampsOf } from "./field-stamps.js";
import { selectionFilter } from "./link-selection.js";
import { moveTableToFolder } from "./folders.js";
import { heldColumnNames, liveBase, liveView } from "./live.js";
import { addRelation, setLinks } from "./relations.js";
import { readAlike, readMoving } from "./live-reads.js";
import {
  baseCollaboratorIds,
  idsInOrder,
  inOneSnapshot,
  readPage,
  writeColumns,
  type RowRecord,
  type WriteContext,
} from "./rows.js";
import type { FileStore } from "../files/store.js";
import type { ReadBudget } from "../read-budget.js";
import { insertNativeBatch, updateNativeBatch } from "../services/rows.js";
import { updateExternalRows } from "../sources/writes.js";
import {
  addColumn,
  insertTable,
  purgeColumn,
  setPrimaryColumn,
} from "./schema-ops.js";
import { trashColumn } from "./trash.js";
import { closedStates } from "./status-circuits.js";
import { copyRowTemplates, rowTemplatesToCopy } from "./row-templates.js";
import { createView } from "./views.js";
import { queueSortIndexes } from "./sort-indexes.js";

/**
 * Rows read whole into memory: a table's keys for an import that updates
 * by key, a base snapshot's rows, a field copied with its values. A table
 * copy reads none (ADR 0065).
 */
export const MAX_COPY_ROWS = ceilingOf("copy.max_rows");
const PAGE = 1000;
const BATCH = 500;

const COMPUTED_TYPES = new Set<FieldType>(["lookup", "rollup"]);
const LINK_TYPES = new Set<FieldType>([
  "relation_one_to_many",
  "relation_many_to_many",
]);

function writeContext(
  userId: string,
  table: { id: string; physicalName: string; baseId: string },
  source: string,
): WriteContext {
  return {
    userId,
    tableId: table.id,
    physicalName: table.physicalName,
    baseId: table.baseId,
    reason: null,
    source,
  };
}

/** A read value back into a writable cell; empty arrays stay empty. */
export function toCell(value: unknown): CellValue {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    return value.map((item) =>
      item && typeof item === "object" && "key" in item
        ? String((item as { key: unknown }).key)
        : String(item),
    );
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  return null;
}

function creatable(fieldType: FieldType): ColumnDefinition["fieldType"] {
  const found = CREATABLE_TYPES.find((type) => type === fieldType);
  if (!found) {
    throw new AppError("invalid_column");
  }
  return found;
}

/** A field as it is made again elsewhere: in a copy, or from a snapshot. */
export function definitionOf(column: ColumnRow): ColumnDefinition {
  const config = { ...(column.config ?? {}) };
  const expr = config.expr as FormulaExpr | undefined;
  delete config.expr;
  delete config.inverseOf;
  return {
    name: column.name,
    label: column.label,
    fieldType: creatable(column.fieldType),
    description: column.description ?? undefined,
    requireReason: column.requireReason,
    required: column.required,
    unique: column.isUnique,
    config,
    formula: column.fieldType === "formula" ? expr : undefined,
  };
}

/**
 * The fields a copy is made with, its links and what reads others apart. One
 * that follows others (ADR 0274) follows those the copy has; with none left
 * it stays behind, since it would tell the row's last change instead.
 */
function storedWithin(
  own: readonly ColumnRow[],
  links: readonly ColumnRow[],
): ColumnRow[] {
  const stored = own.filter(
    (column) =>
      !LINK_TYPES.has(column.fieldType) &&
      !COMPUTED_TYPES.has(column.fieldType) &&
      column.fieldType !== "formula",
  );
  const names = new Set([...stored, ...links].map((column) => column.name));
  return stored.flatMap((column) => {
    const { watch } = columnConfig(column);
    if (!watch) return [column];
    const within = watch.filter((name) => names.has(name));
    return within.length > 0
      ? [{ ...column, config: { ...column.config, watch: within } }]
      : [];
  });
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */

/**
 * Builds every table of a template, then its two-way links, rollups,
 * sample rows, and views. Sample rows are audited with source `template`,
 * and dated from `today`: what a template says is due next week is due
 * the week after the base is made.
 */
export async function applyTemplate(
  db: Database,
  userId: string,
  baseId: string,
  source: BaseTemplate,
  names: MadeNames = madeNames(),
  today: Date = new Date(),
): Promise<string[]> {
  // Written in the asker's language: the base is theirs to read.
  const template = templateOn(localizeTemplate(source, names.locale), today);
  const ids = new Map<string, string>();
  for (const table of template.tables) {
    const created = await insertTable(db, userId, {
      baseId,
      name: table.name,
      columns: table.columns,
      viewName: names.grid,
    });
    ids.set(table.key, created.id);
  }
  const rowIds = new Map<string, string[]>();
  const made = await loadEngines(db, [...ids.values()], () => true);
  for (const table of template.tables) {
    const tableId = ids.get(table.key);
    if (!tableId || !table.rows?.length) continue;
    const engine = made.engineOf(tableId);
    const physical = made.rows.tables.find((item) => item.id === tableId);
    if (!physical) continue;
    const writable = new Set(writeColumns(engine).map((column) => column.name));
    const values = table.rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).filter(([key]) => writable.has(key)),
      ),
    );
    rowIds.set(
      table.key,
      await insertNativeBatch(
        db,
        engine,
        writeContext(userId, physical, "template"),
        values,
      ),
    );
  }
  for (const link of template.links ?? []) {
    const from = ids.get(link.from);
    const to = ids.get(link.to);
    if (!from || !to) continue;
    const created = await addRelation(db, userId, {
      tableId: from,
      label: link.label,
      kind: link.multiple ? "many_to_many" : "one_to_many",
      targetTableId: to,
      twoWay: true,
      inverseLabel: link.inverseLabel,
      name: link.name,
      inverseName: link.inverseName,
    });
    if (!link.rows?.length) continue;
    const fromRows = rowIds.get(link.from) ?? [];
    const toRows = rowIds.get(link.to) ?? [];
    const { engine, rows } = await loadEngine(db, from, () => true);
    const physical = rows.tables.find((item) => item.id === from);
    const column = engine.table.columns.find(
      (item) => item.name === created.name,
    );
    if (!physical || !column) continue;
    const byRow = new Map<string, string[]>();
    for (const [fromIndex, toIndex] of link.rows) {
      const rowId = fromRows[fromIndex];
      const targetId = toRows[toIndex];
      if (rowId && targetId) {
        byRow.set(rowId, [...(byRow.get(rowId) ?? []), targetId]);
      }
    }
    for (const [rowId, targetIds] of byRow) {
      await setLinks(db, engine, {
        userId,
        tableId: from,
        physicalName: physical.physicalName,
        column,
        rowId,
        targetIds: link.multiple ? targetIds : targetIds.slice(0, 1),
        reason: null,
        source: "template",
      });
    }
  }
  for (const computed of template.computed ?? []) {
    const tableId = ids.get(computed.table);
    if (!tableId) continue;
    await insertComputed(
      db,
      userId,
      {
        tableId,
        label: computed.label,
        relation: computed.relation,
        target: computed.target,
        fn: computed.fn,
      },
      () => true,
    );
  }
  // Read again: the links and rollups above added fields.
  const linked = await loadEngines(db, [...ids.values()], () => true);
  for (const table of template.tables) {
    const tableId = ids.get(table.key);
    if (!tableId || !table.views?.length) continue;
    const engine = linked.engineOf(tableId);
    for (const view of table.views) {
      await createView(db, engine, userId, {
        tableId,
        name: view.name,
        viewType: view.viewType,
        config: view.config,
        ownerId: null,
      });
    }
  }
  return [...ids.values()];
}

/* ------------------------------------------------------------------ */
/* Duplication                                                         */
/* ------------------------------------------------------------------ */

type ReadAllSpec = Omit<ReadSpec, "limit" | "offset" | "fields" | "after">;

/**
 * Reads every row in pages of 1000, each once though rows go meanwhile:
 * pages counted by an offset alone would skip a row for each one deleted
 * before it. Rows kept in TableurDB's database (its tables, a client's
 * copy) are read in one snapshot; a client's live rows, in their key's
 * order, page after page by their key, or in a sort's as `readMoving`
 * does; those of a view without a key as `readAlike` does. Without sorts,
 * each page starts after the last row of the one before, by its key or its
 * place, and is found by the index: an offset walks every row before it,
 * and a table's last pages took longest. Rows grouped or sorted come in that
 * order, as a grid shows them, put in it once (`readInOrder`). A table past `max` rows
 * (`MAX_COPY_ROWS`) is refused with `over`, never cut there: a file or a
 * copy short of its last rows would read as whole. What a request holds
 * of the rows it keeps is counted against its `budget`, when it has one.
 */
export async function readAll(
  db: Database,
  engine: EngineCatalog,
  fields: string[],
  onPage: (rows: RowRecord[]) => void | Promise<void>,
  base: ReadAllSpec = {},
  max: number = MAX_COPY_ROWS,
  over: ErrorCode = "too_many_rows",
  budget?: ReadBudget,
): Promise<void> {
  return inOneSnapshot(db, engine, (within) =>
    readPages(within, engine, fields, onPage, base, { max, over, budget }),
  );
}

/**
 * A table of TableurDB's database read whole in the order of its groups and
 * sorts: its ids in that order, then the rows of each page of them. A page
 * found by its offset sorted the table again, whole, for each thousand rows.
 */
async function readInOrder(
  db: Database,
  engine: EngineCatalog,
  fields: string[],
  onPage: (rows: RowRecord[]) => void | Promise<void>,
  base: ReadAllSpec,
  {
    max,
    over,
    budget,
  }: { max: number; over: ErrorCode; budget: ReadBudget | undefined },
): Promise<void> {
  const reader = {
    fields,
    ...(base.me === undefined ? {} : { me: base.me }),
    ...(base.timeZone === undefined ? {} : { timeZone: base.timeZone }),
  };
  let given = 0;
  for await (const ids of idsInOrder(db, engine, { ...base, fields })) {
    given += ids.length;
    if (given > max) throw new AppError(over);
    const { rows } = await readPage(
      db,
      engine,
      { ...reader, rowIds: ids, limit: ids.length },
      { total: false, groups: "none", ...(budget ? { budget } : {}) },
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    await onPage(ids.flatMap((id) => byId.get(id) ?? []));
  }
  // A read of nothing says so, as one in its key's order does.
  if (given === 0) await onPage([]);
}

async function readPages(
  db: Database,
  engine: EngineCatalog,
  fields: string[],
  onPage: (rows: RowRecord[]) => void | Promise<void>,
  base: ReadAllSpec,
  {
    max,
    over,
    budget,
  }: { max: number; over: ErrorCode; budget: ReadBudget | undefined },
): Promise<void> {
  const external = engine.table.external;
  const inKeyOrder =
    (base.sort?.length ?? 0) === 0 &&
    (base.groupBy?.length ?? 0) === 0 &&
    !base.newestFirst;
  if (external && !external.synced) {
    const keyed = external.key.length > 0;
    // A view without a key has nothing to tell a row read again from one
    // like it: in a sort's order, its pages go by their count alone.
    const reader = inKeyOrder
      ? keyed
        ? null
        : readAlike
      : keyed
        ? readMoving
        : null;
    if (reader) {
      let given = 0;
      await reader(
        (spec, counted = false) =>
          readPage(db, engine, spec, {
            total: counted,
            countUpTo: Infinity,
            groups: "none",
            ...(budget ? { budget } : {}),
          }),
        async (rows) => {
          given += rows.length;
          if (given > max) throw new AppError(over);
          await onPage(rows);
        },
        { ...base, fields },
      );
      return;
    }
  }
  const byKey = !external?.synced && inKeyOrder;
  if (!byKey && (!external || external.synced)) {
    return readInOrder(db, engine, fields, onPage, base, { max, over, budget });
  }
  let after: string | undefined;
  for (let offset = 0; offset < max; offset += PAGE) {
    const limit = Math.min(PAGE, max - offset);
    const spec: ReadSpec = {
      ...base,
      limit,
      fields,
      place: byKey && !external,
    };
    if (!byKey) spec.offset = offset;
    else if (after !== undefined) spec.after = after;
    const page = await readPage(db, engine, spec, {
      total: false,
      groups: "none",
      ...(budget ? { budget } : {}),
    });
    // Where the next page starts, then the rows as any read gives them.
    const last = page.rows.at(-1);
    const next = !last ? "" : external ? last.id : rowAfter(last);
    if (spec.place) for (const row of page.rows) delete row.tableurdb_place;
    await onPage(page.rows);
    if (page.rows.length < limit) return;
    after = next;
  }
  const next: ReadSpec = { ...base, limit: 1, fields: [] };
  if (!byKey) next.offset = max;
  else if (after !== undefined) next.after = after;
  const beyond = await readPage(db, engine, next, {
    total: false,
    groups: "none",
  });
  if (beyond.rows.length > 0) throw new AppError(over);
}

const NOTHING_COPIED = {
  copied: 0,
  signed: 0,
  peopleDropped: 0,
  textsCut: 0,
  filesMissing: 0,
  filesNoRoom: 0,
};

/**
 * Copies a table's rows into its copy in SQL, `DUPLICATE_CHUNK` rows a
 * transaction, under the audit triggers (ADR 0065). A link to another
 * table is copied with its row; a link to the table itself, or a
 * many-to-many one, once every row exists, through the sequence number
 * each copied row keeps. The files its rows hold are copied too, each into a
 * file of the copy's own (ADR 0280).
 */
async function copyRows(
  db: Database,
  userId: string,
  input: {
    files: FileStore;
    source: TableRow;
    engine: EngineCatalog;
    copyId: string;
    circuit: CircuitCopy;
    /** The source's link fields, by the name each has in the copy. */
    links: ReadonlyMap<string, string>;
    /** The links whose names the copy keeps, as text. */
    named: LinksAsNames | undefined;
    /** Who a field of people may hold where it goes; everyone, at home. */
    people: readonly string[] | undefined;
    total: number | null;
    onProgress?: (done: number, total: number | null) => Promise<void>;
  },
): Promise<{
  copied: number;
  signed: number;
  peopleDropped: number;
  textsCut: number;
  filesMissing: number;
  filesNoRoom: number;
}> {
  const target = await loadEngine(db, input.copyId, () => true);
  const physical = target.rows.tables.find((item) => item.id === input.copyId);
  if (!physical) {
    throw new AppError("no_row");
  }
  const own = new Set(writeColumns(input.engine).map((column) => column.name));
  const taken = writeColumns(target.engine).filter(
    (column) =>
      own.has(column.name) &&
      !input.named?.columns.some((link) => link.name === column.name),
  );
  const [holds] = await runStatement(
    db,
    buildFilesHeld({
      table: input.source.physicalName,
      tableId: input.source.id,
      toTableId: input.copyId,
      columns: taken
        .filter((column) => column.fieldType === "attachment")
        .map((column) => column.name),
    }),
  );
  const files = new FilesOfCopy(db, input.files, {
    from: input.source.id,
    to: input.copyId,
    userId,
  });
  // All of them, or none: a copy does not fill what is left of a quota.
  const withFiles = await files.fit({
    count: Number(holds?.count ?? 0),
    size: Number(holds?.size ?? 0),
  });
  const columns = taken
    .filter((column) => withFiles || column.fieldType !== "attachment")
    .map((column) => ({
      from: column.name,
      to: column.name,
      holdsPeople: column.fieldType === "user",
      holdsFiles: column.fieldType === "attachment",
    }));
  const holding = columns.filter((column) => column.holdsPeople);
  const linked = [...input.links].flatMap(([oldName, newName]) => {
    const from = input.engine.table.columns.find(
      (column) => column.name === oldName,
    )?.relation;
    const to = target.engine.table.columns.find(
      (column) => column.name === newName,
    )?.relation;
    return from && to
      ? [{ from, to, field: newName, self: to.targetTableId === input.copyId }]
      : [];
  });
  for (const link of linked) {
    if (
      link.from.kind === "one_to_many" &&
      !link.self &&
      link.from.fkColumn &&
      link.to.fkColumn
    ) {
      columns.push({
        from: link.from.fkColumn,
        to: link.to.fkColumn,
        holdsPeople: false,
        holdsFiles: false,
      });
    }
  }
  // Each kept under the field's own name, which the copy's has too.
  const stamps = (await stampsOf(db, input.copyId)).map(({ column }) => column);
  const audit = {
    userId,
    tableId: input.copyId,
    source: "duplicate",
    keepRowState: true,
  };
  const nothing = { ...NOTHING_COPIED, ...files.left };
  // What the table holds now: a row it gains meanwhile stays with it. The
  // copy numbers its own past those from the start, as it is there to be
  // written while it fills.
  const [held] = await runStatement(
    db,
    buildLastNumber(input.source.physicalName),
  );
  const upto = typeof held?.last === "string" ? held.last : "0";
  if (upto === "0") return nothing;
  await withAudit(db, audit, (tx) =>
    runRows(
      tx,
      buildSequenceAfter({ table: physical.physicalName, last: upto }),
    ),
  );
  const ranges: Array<{ after: string; upto: string }> = [];
  let after = "0";
  let done = 0;
  // The rows are there: only a cancellation is asked about.
  const stillWanted = async () => input.onProgress?.(done, input.total);
  const ofFiles = columns.filter((column) => column.holdsFiles);
  for (;;) {
    // The files first: a row names none the copy does not have.
    const [next] =
      ofFiles.length > 0
        ? await runStatement(
            db,
            buildFilesOfRows({
              from: input.source.physicalName,
              columns: ofFiles.map((column) => column.from),
              after,
              upto,
              limit: DUPLICATE_CHUNK,
            }),
          )
        : [];
    const chunk = await files.carry(next?.files, stillWanted, (settle) =>
      withAudit(db, audit, async (tx) => {
        const [written] = await runRows(
          tx,
          buildDuplicateRows({
            from: input.source.physicalName,
            to: physical.physicalName,
            toTableId: input.copyId,
            columns,
            stamps,
            people: input.people,
            after,
            upto: typeof next?.last === "string" ? next.last : upto,
            limit: DUPLICATE_CHUNK,
          }),
        );
        settle(written);
        return written;
      }),
    );
    // From the last row written: one put back since their files were listed
    // leaves the last of them for the next turn. When all of them went
    // meanwhile, the copy goes on past them.
    const last = chunk?.last ?? next?.last;
    if (typeof last !== "string") break;
    ranges.push({ after, upto: last });
    after = last;
    done += Number(chunk?.count ?? 0);
    await input.onProgress?.(done, input.total);
  }
  if (ranges.length === 0) return nothing;
  // Each copied row's comments come along, on the row of its number.
  for (const range of ranges) {
    const said = {
      from: input.source.physicalName,
      to: physical.physicalName,
      fromTableId: input.source.id,
      toTableId: input.copyId,
      ...range,
    };
    const [carried] = withFiles
      ? await runStatement(db, buildFilesOfComments(said))
      : [];
    await files.carry(carried?.files, stillWanted, (settle) =>
      db.transaction().execute(async (tx) => {
        const [written] = await runRows(
          tx,
          buildDuplicateComments({ ...said, withFiles }),
        );
        settle(written);
        return written;
      }),
    );
  }
  for (const link of linked) {
    for (const range of ranges) {
      if (link.from.kind === "one_to_many") {
        const { fkColumn: fromColumn } = link.from;
        const { fkColumn: toColumn } = link.to;
        if (!link.self || !fromColumn || !toColumn) continue;
        await withAudit(db, audit, (tx) =>
          runRows(
            tx,
            buildDuplicateSelfLinks({
              from: input.source.physicalName,
              to: physical.physicalName,
              fromColumn,
              toColumn,
              ...range,
            }),
          ),
        );
      } else if (link.from.junction && link.to.junction) {
        const { junction: fromJunction } = link.from;
        const { junction: toJunction } = link.to;
        await withAudit(db, audit, (tx) =>
          runRows(
            tx,
            buildDuplicateJunction({
              from: input.source.physicalName,
              to: physical.physicalName,
              fromJunction,
              toJunction,
              self: link.self,
              field: link.field,
              userId,
              tableId: input.copyId,
              ...range,
            }),
          ),
        );
      }
    }
  }
  const textsCut = input.named
    ? await copyNames(db, audit, input.named, {
        to: physical.physicalName,
        upto,
        onPage: stillWanted,
      })
    : 0;
  // Each row's state last: a locked row takes no link.
  let signed = 0;
  let placed = "0";
  for (;;) {
    const states = await runStatement(
      db,
      buildDuplicateStates({
        from: input.source.physicalName,
        to: physical.physicalName,
        first: input.circuit.opened.first,
        after: placed,
        upto,
        limit: PAGE,
      }),
    );
    const last = states.at(-1);
    if (!last) break;
    placed = String(last.seq);
    for (const { status } of states) {
      await assertInCircuit(
        db,
        input.circuit.circuit,
        input.source,
        String(status),
      );
    }
    const { signed: without } = await placeCopiedRows(
      db,
      input.circuit,
      states.map((row) => ({
        seq: String(row.seq),
        status: String(row.status),
      })),
    );
    signed += without;
  }
  let peopleDropped = 0;
  if (input.people && holding.length > 0) {
    const [outside] = await runStatement(
      db,
      buildPeopleOutside({
        table: input.source.physicalName,
        columns: holding.map((column) => column.from),
        people: input.people,
      }),
    );
    peopleDropped = Number(outside?.count ?? 0);
  }
  return { copied: done, signed, peopleDropped, textsCut, ...files.left };
}

/**
 * The links of a table whose copy goes to another base, which holds none of
 * the rows they lead to: what the copy keeps of each is the names of those
 * rows, as whoever copies reads them.
 */
type LinksAsNames = { engine: EngineCatalog; columns: ColumnRow[] };

/**
 * A link's names go with the copy where its reader may read the table it
 * leads to. One made from that table is its field, and stays with it.
 */
async function linksAsNames(
  db: Database,
  source: TableRow,
  own: readonly ColumnRow[],
  reader: Reader,
): Promise<LinksAsNames | undefined> {
  const { engine } = await readerEngine(db, source.id, reader);
  const columns = own.filter((column) => {
    const relation = engine.table.columns.find(
      (item) => item.id === column.id,
    )?.relation;
    return (
      relation?.direction === "forward" &&
      relation.targetTableId !== source.id &&
      engine.readable(relation.targetTableId)
    );
  });
  return columns.length > 0 ? { engine, columns } : undefined;
}

/** The names a link's cell shows, a row without one left out. */
function linkedNames(value: unknown): string {
  return Array.isArray(value)
    ? listText(value.map((item) => cellText([item])).filter(Boolean))
    : cellText(value);
}

/**
 * Writes the names a row's links showed into the copy of that row, for the
 * rows copied: up to the number `upto`. How many cells held more than a
 * text takes is given back.
 */
async function copyNames(
  db: Database,
  audit: AuditContext,
  named: LinksAsNames,
  input: { to: string; upto: string; onPage: () => Promise<void> },
): Promise<number> {
  const columns = named.columns.map((column) => column.name);
  const upto = BigInt(input.upto);
  let cut = 0;
  await readAll(
    db,
    named.engine,
    columns,
    async (page) => {
      const rows = page.flatMap((row) => {
        // A row the table gained since has no copy, and its number may be
        // that of a row added to the copy.
        if (BigInt(String(row.tableurdb_seq)) > upto) return [];
        const texts = columns.map((name) => {
          const names = linkedNames(ownValue(row, name));
          const text = cutTo(names, CELL_TEXT_LIMITS.long_text);
          if (text !== names) cut += 1;
          return text || null;
        });
        return texts.some((text) => text !== null)
          ? [{ seq: String(row.tableurdb_seq), texts }]
          : [];
      });
      if (rows.length > 0) {
        await withAudit(db, audit, (tx) =>
          runRows(tx, buildDuplicateTexts({ to: input.to, columns, rows })),
        );
      }
      await input.onPage();
    },
    {},
    // The copy's rows have no ceiling (ADR 0065), nor have their names.
    Infinity,
  );
  return cut;
}

/**
 * Whether someone may copy a table with its rows. Copying them takes them
 * out of the table, an export; and the copy carries no field or row rule,
 * so it is refused to whom such rules apply there, in the roles that let
 * them export. Asked when the copy is asked for, and again when the job
 * runs.
 */
export function assertMayCopyRows(
  reader: { userId: string; bindings: readonly Binding[] },
  table: { id: string; baseId: string },
): void {
  demand(
    effectiveTableRole(reader.bindings, table.id, table.baseId),
    "data.export",
  );
  const out = takingOut(reader.bindings);
  if (tableRules(out, table.id, table.baseId)?.narrows) {
    throw new AppError("copy_under_rules");
  }
}

/**
 * The lookups, rollups and formulas a table's copy can have: those that
 * read what it has, through the links in `linkedTo` (the table each leads
 * to).
 */
function readingCopied(
  own: readonly ColumnRow[],
  sourceId: string,
  stored: readonly ColumnRow[],
  linkedTo: ReadonlyMap<string, string>,
): ColumnRow[] {
  let reading = own.filter(
    (column) =>
      COMPUTED_TYPES.has(column.fieldType) || column.fieldType === "formula",
  );
  for (;;) {
    const names = new Set([
      ...[...stored, ...reading].map((column) => column.name),
      ...linkedTo.keys(),
    ]);
    const next = reading.filter((column) => {
      const { expr, relation = "", target = "" } = columnConfig(column);
      if (column.fieldType === "formula") {
        return (
          expr !== undefined &&
          formulaReferences(expr).every((name) => names.has(name))
        );
      }
      const linked = linkedTo.get(relation);
      return linked !== undefined && (linked !== sourceId || names.has(target));
    });
    if (next.length === reading.length) return next;
    reading = next;
  }
}

/**
 * The rows a link of a table to itself offers in the table's copy, which
 * has its own rows and, of its views, the first: what a view kept is said
 * as its filter.
 */
async function ownSelection(
  db: Database,
  engine: EngineCatalog,
  name: string,
  kept: ReadonlySet<string>,
  userId: string,
): Promise<LinkSelection | undefined> {
  const column = engine.table.columns.find((item) => item.name === name);
  if (!column) return undefined;
  try {
    // Checked for who copies; its "me" stays to be read for who picks.
    const scope = await selectionFilter(db, column, engine, userId);
    const filter = scope.filter ?? scope.within;
    return filter && { filter: filterWithin(filter, kept) };
  } catch (error) {
    // Its view or its filter no longer reads: it offers no row, nor does
    // the copy.
    if (error instanceof AppError) return OFFERS_NONE;
    throw error;
  }
}

/** The names of a base's tables: no two of them share one. */
async function tableNames(db: Database, baseId: string): Promise<Set<string>> {
  const tables = await db
    .selectFrom("dataTables")
    .select("name")
    .where("baseId", "=", baseId)
    .where("deletedAt", "is", null)
    .execute();
  return new Set(tables.map((table) => table.name));
}

/** Refuses a name a table of the base has, before anything is copied. */
export async function assertNameFree(
  db: Database,
  baseId: string,
  name: string,
): Promise<void> {
  if ((await tableNames(db, baseId)).has(name)) {
    throw new AppError("table_already_exists");
  }
}

/**
 * Makes the table of a copy under the name asked or, without one, under the
 * table's own in another base, else the first of a copy's that is free. Two
 * copies made at once may find the same one: the second takes the next.
 */
async function insertCopy(
  db: Database,
  userId: string,
  source: TableRow,
  input: Omit<Parameters<typeof insertTable>[2], "name"> & {
    name?: string | undefined;
    names: MadeNames;
  },
): Promise<{ id: string }> {
  const { name: asked, names, ...table } = input;
  for (let tried: string | undefined; ;) {
    const taken = await tableNames(db, input.baseId);
    const free =
      input.baseId !== source.baseId && !taken.has(source.name)
        ? source.name
        : copyName(names, source.name, taken);
    try {
      return await insertTable(db, userId, { ...table, name: asked ?? free });
    } catch (error) {
      const meanwhile =
        error instanceof AppError && error.code === "table_already_exists";
      if (asked !== undefined || !meanwhile || free === tried) throw error;
      tried = free;
    }
  }
}

/** Refuses a base in the trash, or one whose tables live in a source. */
export async function assertTakesCopies(
  db: Database,
  baseId: string,
): Promise<void> {
  const base = await db
    .selectFrom("bases")
    .select("homeSourceId")
    .where("id", "=", baseId)
    .where(liveBase())
    .executeTakeFirst();
  if (!base) throw new AppError("unknown_base");
  if (base.homeSourceId) throw new AppError("source_home_not_duplicated");
}

/**
 * Copies a table, into its base or `into` another: stored and system
 * columns, formulas, outgoing links, and the lookups and rollups over them,
 * its status circuit, plus the first view's settings. A base has no link to
 * another (ADR 0017): there, a link to another table becomes the names it
 * showed, what reads through it is `left`, and a field of people holds those
 * with a role on that base. With `withData`, rows and their
 * links come too, audited as inserts with source `duplicate`, with their
 * dates, authors, and status: a row is as closed in the copy, and comes
 * without its signature (ADR 0167). A file belongs to exactly one table: the
 * copy has its own of each, where there is room for them all (ADR 0280).
 */
export async function duplicateTable(
  db: Database,
  userId: string,
  source: TableRow,
  input: {
    /** Where the files its rows hold are, and those of the copy go. */
    files: FileStore;
    /** Left out, the first free one, in the words of `names`. */
    name?: string | undefined;
    names?: MadeNames;
    withData: boolean;
    /** Another base than the table's, and who takes the copy there. */
    into?: { baseId: string; reader: Reader };
    /** In the transaction that makes the copy: its job notes it. */
    onCreated?: (tx: AuditTx, id: string) => Promise<void>;
    /** Called after each page of copied rows. */
    onProgress?: (done: number, total: number | null) => Promise<void>;
  },
): Promise<{
  id: string;
  rows: number;
  signaturesLeft?: number;
  /** People its fields hold who have no role where it goes: left out. */
  peopleDropped?: number;
  /** Cells whose links have more names than a text holds: cut. */
  textsCut?: number;
  /** Files the store no longer has. */
  filesMissing?: number;
  /** Files a quota has no room for: left with the table they are in. */
  filesNoRoom?: number;
  /** The fields a copy in another base lacks, by their labels. */
  left: string[];
}> {
  // Copying a client's table into TableurDB is the synced mode, not yet.
  // A table this product created in a source is writable, and still not
  // duplicated: its links are the source's own columns, which are not
  // added from here.
  if (source.storage === "external") {
    throw new AppError(
      isHomeTable(source)
        ? "source_home_not_duplicated"
        : "external_table_read_only",
    );
  }
  const baseId = input.into?.baseId ?? source.baseId;
  const elsewhere = baseId !== source.baseId;
  if (elsewhere) await assertTakesCopies(db, baseId);
  const { engine, rows } = await loadEngine(db, source.id, () => true);
  let total: number | null = null;
  if (input.withData) {
    // The rows never leave the database (ADR 0065): no ceiling but its own.
    const counted = await readPage(
      db,
      engine,
      { limit: 1, fields: [] },
      { total: true },
    );
    total = counted.total ?? 0;
  }
  await input.onProgress?.(0, total);
  const own = sortColumns(
    rows.columns.filter((column) => column.tableId === source.id),
  );
  // The links it takes, made once it exists: a field may follow one.
  const taken = own.filter((column) => {
    const relation = engine.table.columns.find(
      (item) => item.id === column.id,
    )?.relation;
    return (
      relation?.direction === "forward" &&
      (!elsewhere || relation.targetTableId === source.id)
    );
  });
  const stored = storedWithin(own, taken);
  const named =
    input.into && elsewhere
      ? await linksAsNames(db, source, own, input.into.reader)
      : undefined;
  const created = await insertCopy(db, userId, source, {
    baseId,
    name: input.name,
    names: input.names ?? madeNames(),
    later: taken.map((column) => column.name),
    description: source.description ?? undefined,
    trailReads: source.trailReads,
    columns: [
      ...stored.map(definitionOf),
      ...(named?.columns ?? []).map((link) => ({
        name: link.name,
        label: link.label,
        fieldType: "long_text" as const,
        description: link.description ?? undefined,
      })),
    ],
    ...(input.onCreated ? { onCreated: input.onCreated } : {}),
  });
  const circuit = await startCircuitCopy(db, {
    userId,
    tableId: created.id,
    source: "duplicate",
    circuit: (await circuitToCopy(db, source.id)).given,
  });
  // The copy lands beside its source, at the end of the same folder.
  if (source.folderId && !elsewhere) {
    await moveTableToFolder(db, userId, {
      tableId: created.id,
      folderId: source.folderId,
    });
  }

  const links = new Map<string, string>();
  const linkedTo = new Map<string, string>();
  const made: Array<{ id: string; column: ColumnRow; target: string }> = [];
  for (const column of own.filter((item) => LINK_TYPES.has(item.fieldType))) {
    const engineColumn = engine.table.columns.find(
      (item) => item.id === column.id,
    );
    const relation = engineColumn?.relation;
    if (!relation || relation.direction !== "forward") continue;
    if (elsewhere && relation.targetTableId !== source.id) continue;
    const added = await addRelation(db, userId, {
      tableId: created.id,
      name: column.name,
      label: column.label,
      kind: relation.kind,
      targetTableId:
        relation.targetTableId === source.id
          ? created.id
          : relation.targetTableId,
    });
    links.set(column.name, added.name);
    linkedTo.set(column.name, relation.targetTableId);
    made.push({ id: added.id, column, target: relation.targetTableId });
  }
  // A two-way link's other end stays with the source, and what reads
  // through it: the copy has neither.
  const reading = readingCopied(own, source.id, stored, linkedTo);
  const kept = new Set(
    [...stored, ...made.map((link) => link.column), ...reading].map(
      (column) => column.name,
    ),
  );
  // What names this table's fields through a link to itself names the
  // copy's, which lacks some.
  const within = (filter: FilterGroup, target: string | undefined) =>
    target === source.id ? filterWithin(filter, kept) : filter;
  await addReadingFields(
    db,
    userId,
    reading.map((column): ReadingField => {
      if (column.fieldType === "formula") {
        return { tableId: created.id, formula: definitionOf(column) };
      }
      const { relation, target, fn, filter, number } = columnConfig(column);
      return {
        tableId: created.id,
        name: column.name,
        label: column.label,
        description: column.description ?? undefined,
        relation: relation ?? "",
        target: target ?? "",
        fn,
        filter: filter && within(filter, linkedTo.get(relation ?? "")),
        number,
      };
    }),
  );
  for (const { id, column, target } of made) {
    const { selectFrom } = columnConfig(column);
    await keepLinkSettings(
      db,
      userId,
      { tableId: created.id, id },
      {
        description: column.description,
        selectFrom:
          selectFrom && target === source.id
            ? await ownSelection(db, engine, column.name, kept, userId)
            : selectFrom,
      },
    );
  }
  // A button acts on no row of the copy where its condition names a field
  // that stayed, rather than on them all; and where whoever takes the copy
  // was not told of it, since the copy would tell them.
  const conditions = stored.flatMap((column) => {
    const when = columnConfig(column).button?.when;
    return when ? [{ name: column.name, when }] : [];
  });
  const reads =
    conditions.length > 0 && input.into
      ? (await readerEngine(db, source, input.into.reader)).engine
      : undefined;
  for (const { name, when } of conditions) {
    const told = !reads || fieldsSeenWhole(reads, filterColumnNames(when));
    const within = told ? filterWithin(when, kept) : OFFERS_NONE.filter;
    if (!isDeepStrictEqual(within, when)) {
      const copied = { tableId: created.id, name };
      await keepButtonCondition(db, userId, copied, within);
    }
  }
  await placeFields(
    db,
    userId,
    created.id,
    own.map((column) => column.name),
  );
  const primary = own.find((column) => column.isPrimary);
  if (primary && kept.has(primary.name)) {
    await setPrimaryColumn(db, userId, created.id, primary.name);
  }
  // The first that is everyone's: a personal one is its owner's alone.
  const firstView = await db
    .selectFrom("views")
    .selectAll()
    .where("tableId", "=", source.id)
    .where("ownerId", "is", null)
    .where(liveView())
    .orderBy("position", "asc")
    .limit(1)
    .executeTakeFirst();
  const copyView = await db
    .selectFrom("views")
    .selectAll()
    .where("tableId", "=", created.id)
    .limit(1)
    .executeTakeFirst();
  // A link kept as names stands where it stood, shown or hidden; what
  // filtered or grouped by it asked for rows the copy does not lead to.
  const shown = new Set([
    ...kept,
    ...(named?.columns ?? []).map((column) => column.name),
  ]);
  if (firstView && copyView) {
    const { filter, ...rest } = normalizeViewConfig(
      firstView.config,
      firstView.viewType,
    );
    // A filter on a field the copy lacks would show none of its rows.
    const config =
      filter && filterColumnNames(filter).every((name) => kept.has(name))
        ? { ...rest, filter }
        : rest;
    const { fieldOrder, hiddenFields } = viewConfigWithin(config, shown);
    await withAudit(
      db,
      { userId, tableId: created.id, source: "web" },
      async (tx) => {
        await tx
          .updateTable("views")
          .set({
            config: {
              ...viewConfigWithin(config, kept),
              fieldOrder,
              hiddenFields,
            } as Record<string, unknown>,
            name: firstView.name,
            viewType: firstView.viewType,
          })
          .where("id", "=", copyView.id)
          .execute();
        await queueSortIndexes(tx, created.id);
      },
    );
  }

  await copyRowTemplates(
    db,
    { userId, tableId: created.id, source: "web" },
    await rowTemplatesToCopy(db, source, engine.table.columns),
    engine.table.columns.filter((column) => kept.has(column.name)),
  );

  const {
    copied,
    signed: signaturesLeft,
    peopleDropped,
    textsCut,
    filesMissing,
    filesNoRoom,
  } = input.withData
    ? await copyRows(db, userId, {
        files: input.files,
        source,
        engine,
        copyId: created.id,
        circuit,
        links,
        named,
        people: elsewhere
          ? [...(await baseCollaboratorIds(db, baseId))]
          : undefined,
        total,
        onProgress: input.onProgress,
      })
    : NOTHING_COPIED;
  await endCircuitCopy(db, circuit);
  return {
    id: created.id,
    rows: copied,
    ...(signaturesLeft > 0 ? { signaturesLeft } : {}),
    ...(peopleDropped > 0 ? { peopleDropped } : {}),
    ...(textsCut > 0 ? { textsCut } : {}),
    ...(filesMissing > 0 ? { filesMissing } : {}),
    ...(filesNoRoom > 0 ? { filesNoRoom } : {}),
    left: elsewhere
      ? own
          .filter((column) => !shown.has(column.name))
          .map((column) => column.label)
      : [],
  };
}

/**
 * Hides a field's copy in every view that hides the field, those in the
 * trash too: a view, its public link, and a role limited to it keep to
 * themselves what its copy would otherwise show.
 */
async function hideCopy(
  db: Database,
  userId: string,
  tableId: string,
  name: string,
  copy: string,
): Promise<void> {
  await withAudit(db, { userId, tableId, source: "web" }, async (tx) => {
    const hidden = sql`config -> 'hiddenFields'`;
    await tx
      .updateTable("views")
      .set({
        config: sql`jsonb_set(config, '{hiddenFields}', ${hidden} || to_jsonb(${copy}::text))`,
      })
      .where("tableId", "=", tableId)
      .where(
        sql<boolean>`${hidden} @> to_jsonb(${name}::text) and jsonb_typeof(${hidden}) = 'array'`,
      )
      .execute();
  });
}

/**
 * Adds a copy of a stored or formula column right after it. Stored values
 * are copied with audited updates; rows in a state that does not take the
 * new field keep an empty cell and are counted in `skipped`.
 */
export async function duplicateColumn(
  db: Database,
  userId: string,
  table: TableRow,
  name: string,
  names: MadeNames = madeNames(),
): Promise<{ name: string; skipped: number }> {
  const { engine, rows } = await loadEngine(db, table.id, () => true);
  const own = rows.columns.filter((item) => item.tableId === table.id);
  const column = own.find((item) => item.name === name);
  if (
    !column ||
    (!isWritableType(column.fieldType) && column.fieldType !== "formula")
  ) {
    throw new AppError("invalid_column");
  }
  // Counted before the copy is made, which a table past the ceiling would
  // leave half filled; the read refuses past it still.
  if (isWritableType(column.fieldType)) {
    const counted = await readPage(
      db,
      engine,
      { limit: 1, fields: [] },
      { total: true, countUpTo: Infinity },
    );
    if ((counted.total ?? 0) > MAX_COPY_ROWS) {
      throw new AppError("too_many_rows");
    }
  }
  const labels = new Set(own.map((item) => item.label));
  const label = copyName(names, column.label, labels);
  const definition = definitionOf(column);
  const created = await addColumn(
    db,
    userId,
    table.id,
    {
      ...definition,
      name: deriveColumnName(
        label,
        new Set([
          ...own.map((item) => item.name),
          ...(await heldColumnNames(db, table.id)),
        ]),
      ),
      label,
      unique: false,
    },
    column.position + 1,
  );
  // Before it holds a value.
  await hideCopy(db, userId, table.id, column.name, created.name);
  if (!isWritableType(column.fieldType)) {
    return { name: created.name, skipped: 0 };
  }
  try {
    return {
      name: created.name,
      skipped: await fillCopy(db, userId, table, {
        engine,
        from: column.name,
        to: created.name,
      }),
    };
  } catch (error) {
    // Half filled, or empty, it would pass for a copy: it goes for good.
    await trashColumn(db, userId, table, created.name)
      .then(() => purgeColumn(db, userId, created.id))
      .catch(() => undefined);
    throw error;
  }
}

/**
 * Writes the values of a field in its copy, which takes them as they are.
 * How many rows are in a state that lets nothing in it is given back.
 */
async function fillCopy(
  db: Database,
  userId: string,
  table: TableRow,
  { engine, from, to }: { engine: EngineCatalog; from: string; to: string },
): Promise<number> {
  let skipped = 0;
  const { engine: loaded, rows: catalog } = await loadEngine(
    db,
    table.id,
    () => true,
  );
  const target = engineGivingBack(loaded);
  const closed = await closedStates(db, table.id, { fields: [to] });
  await readAll(db, engine, [from], async (page) => {
    const updates = page.flatMap((row) => {
      const cell = toCell(ownValue(row, from));
      if (cell === null || (Array.isArray(cell) && cell.length === 0)) {
        return [];
      }
      if (closed.has(String(row.tableurdb_status))) {
        skipped += 1;
        return [];
      }
      return [{ rowId: row.id, values: { [to]: cell } }];
    });
    for (let index = 0; index < updates.length; index += BATCH) {
      const slice = updates.slice(index, index + BATCH);
      // Rows that live in a client's database, in a table TableurDB
      // made there or in one the client already had, go by the client's
      // key and are written where they live: the copy is then one of
      // TableurDB's own fields beside them.
      if (table.storage === "external") {
        // The new column is empty, so that is what the comparison expects.
        await updateExternalRows(
          db,
          {
            userId,
            table,
            engine: target,
            catalog,
            reason: null,
            source: "duplicate",
            depth: 0,
          },
          slice.map((update) => ({
            ...update,
            expected: { [to]: null },
          })),
        );
      } else {
        await updateNativeBatch(
          db,
          target,
          writeContext(userId, table, "duplicate"),
          slice,
        );
      }
    }
  });
  return skipped;
}
