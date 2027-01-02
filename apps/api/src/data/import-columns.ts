import {
  AppError,
  type CellValue,
  type EngineCatalog,
  type EngineColumn,
  type ImportCommitInput,
  resolveChangeReason,
  type WriteColumn,
  isListType,
  keySpelling,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { keysOutOfReach } from "../services/rows.js";
import { type CatalogRows, loadEngine } from "./engine.js";
import {
  findOptions,
  newTableColumns,
  OptionFinder,
} from "./import-options.js";
import type { ImportRequest } from "./import-request.js";
import { bornValues, writeColumns } from "./rows.js";
import { addColumn, assertColumnsAddable, updateColumn } from "./schema-ops.js";

/** What a file's lines and a table's rows are matched by. */
export type ImportKey = {
  name: string;
  /** A value's one spelling, a row's as a line's. */
  spelled: (value: unknown) => string;
};

/** The columns an import writes to, once those it makes are made. */
export type ImportColumns = {
  /** The whole table, where keys are looked up. */
  engine: EngineCatalog;
  /** The table under the importer's row rule: what is written answers to it. */
  writer: EngineCatalog;
  catalog: CatalogRows;
  /** The table's own columns, as the catalog holds them. */
  own: CatalogRows["columns"];
  /** The column each source of the file goes to. */
  targets: ReadonlyMap<number, string>;
  /** How each column a file may fill reads a cell. */
  importable: ReadonlyMap<string, WriteColumn>;
  /** A client's foreign keys among the targets. */
  linked: readonly EngineColumn[];
  /** The column rows are found by, in an import by key. */
  key: ImportKey | undefined;
  /** How many the import made. */
  created: number;
  reason: string | null;
  /** What each row it adds takes where the file says nothing (ADR 0254). */
  born: Readonly<Record<string, CellValue>>;
};

type Targets = {
  /** The column of each source, those still to make left out. */
  targets: Map<number, string>;
  toCreate: Array<ImportCommitInput["mapping"][number]>;
  /** Sources whose column was made with the table. */
  precreated: ReadonlySet<number>;
};

/** A client's foreign keys: each is imported as the key it holds (ADR 0006). */
function foreignKeys(engine: EngineCatalog): EngineColumn[] {
  return engine.table.columns.filter(
    (column) =>
      column.physical !== undefined &&
      column.relation?.kind === "one_to_many" &&
      column.relation.direction === "forward",
  );
}

/** The columns a file may fill, by name. */
export function importableColumns(
  engine: EngineCatalog,
  external: boolean,
): Map<string, WriteColumn> {
  const keys = external ? foreignKeys(engine) : [];
  return new Map(
    [
      ...writeColumns(engine),
      ...keys.map(({ name }): WriteColumn => ({
        name,
        fieldType: "text",
        config: {},
      })),
    ].map((column) => [column.name, column]),
  );
}

function chooseTargets(input: ImportRequest): Targets {
  const targets = new Map<number, string>();
  const toCreate: Targets["toCreate"] = [];
  const precreated = new Set<number>();
  const made = input.created?.values();
  for (const entry of input.mapping) {
    if (entry.column) {
      targets.set(entry.source, entry.column);
    } else if (entry.create && made) {
      const name = made.next().value;
      if (!name) throw new AppError("invalid_mapping");
      targets.set(entry.source, name);
      precreated.add(entry.source);
    } else if (entry.create) {
      if (!input.canManage) throw new AppError("access_denied");
      toCreate.push(entry);
    }
  }
  return { targets, toCreate, precreated };
}

/** The selects whose options the file must give, each with its finder. */
function optionFinders(
  input: ImportRequest,
  { targets, toCreate, precreated }: Targets,
  importable: ReadonlyMap<string, WriteColumn>,
): Map<number, OptionFinder> {
  const finders = new Map<number, OptionFinder>();
  for (const { source, create } of toCreate) {
    if (create && isListType(create.fieldType)) {
      finders.set(
        source,
        new OptionFinder([], create.fieldType === "multi_select"),
      );
    }
  }
  const mayAdd = input.addOptions && input.canManage;
  for (const [source, name] of targets) {
    const column = importable.get(name);
    if (!column || !isListType(column.fieldType)) continue;
    // One made with the table holds a first option only until its values
    // are known.
    const made = precreated.has(source);
    const { preventNewOptions } = column.config as {
      preventNewOptions?: boolean;
    };
    if (!made && (!mayAdd || preventNewOptions)) continue;
    finders.set(
      source,
      new OptionFinder(
        made ? [] : (column.config.options ?? []),
        column.fieldType === "multi_select",
      ),
    );
  }
  return finders;
}

/** Makes the mapped columns that do not exist yet; returns every one made. */
async function makeColumns(
  db: Database,
  input: ImportRequest,
  { targets, toCreate }: Targets,
  finders: ReadonlyMap<number, OptionFinder>,
): Promise<string[]> {
  const created = [...(input.created ?? [])];
  if (toCreate.length === 0) return created;
  // All of them or none: the table may have changed since it was asked.
  await assertColumnsAddable(db, input.table.id, newTableColumns(toCreate));
  await input.onColumns?.(created, false);
  for (const entry of toCreate) {
    const [definition] = newTableColumns(
      [entry],
      new Map([[entry.source, finders.get(entry.source)?.added ?? []]]),
    );
    if (!definition) throw new AppError("invalid_mapping");
    const column = await addColumn(
      db,
      input.userId,
      input.table.id,
      definition,
    );
    created.push(column.name);
    targets.set(entry.source, column.name);
    await input.onColumns?.(created, false);
  }
  await input.onColumns?.(created, true);
  return created;
}

/** Adds to the columns there were the options found; whether any was. */
async function addFoundOptions(
  db: Database,
  input: ImportRequest,
  { targets, precreated }: Targets,
  finders: ReadonlyMap<number, OptionFinder>,
  before: ReadonlyMap<string, WriteColumn>,
): Promise<boolean> {
  let added = false;
  for (const [source, finder] of finders) {
    const name = targets.get(source);
    const column = name ? before.get(name) : undefined;
    if (!name || !column || finder.added.length === 0) continue;
    const kept = precreated.has(source) ? [] : (column.config.options ?? []);
    await updateColumn(db, input.userId, input.table, {
      name,
      config: { ...column.config, options: [...kept, ...finder.added] },
    });
    added = true;
  }
  return added;
}

/**
 * Settles where each source of the file goes, makes the columns and the
 * options it needs, and asks what may be asked before a line is read: the
 * reason a field requires, and the tables a client's keys lead to.
 */
export async function prepareColumns(
  db: Database,
  input: ImportRequest,
): Promise<ImportColumns> {
  const { source, table } = input;
  if (input.mapping.some((entry) => entry.source >= source.headers.length)) {
    throw new AppError("invalid_mapping");
  }
  const external = table.storage === "external";
  let { engine, rows: catalog } = await loadEngine(db, table.id, () => true);
  const before = importableColumns(engine, external);
  const chosen = chooseTargets(input);
  const { targets } = chosen;
  for (const name of targets.values()) {
    if (!before.has(name)) throw new AppError("unknown_column", name);
  }
  const finders = optionFinders(input, chosen, before);
  await findOptions(source, finders);
  const created = await makeColumns(db, input, chosen, finders);
  const added = await addFoundOptions(db, input, chosen, finders, before);
  if (added || chosen.toCreate.length > 0) {
    ({ engine, rows: catalog } = await loadEngine(db, table.id, () => true));
  }

  // Keys are looked up in the whole table, so that one outside the rule is
  // refused rather than added again; what is written answers to the rule.
  const writer: EngineCatalog = input.rowScope?.access
    ? { ...engine, access: input.rowScope.access }
    : engine;
  // A client's foreign key is a link: each one mapped asks what a link
  // written in a cell asks, of its table now and of each line's key later.
  const mapped = new Set(targets.values());
  const linked = external
    ? foreignKeys(engine).filter((column) => mapped.has(column.name))
    : [];
  if (linked.length > 0 && !input.bindings) {
    throw new AppError("access_denied");
  }
  for (const column of linked) {
    await keysOutOfReach(db, writer, input.bindings ?? [], column, []);
  }
  const own = catalog.columns.filter((column) => column.tableId === table.id);
  const keyed = engine.table.columns.find(
    (column) =>
      input.upsertSource !== undefined &&
      column.name === targets.get(input.upsertSource),
  );
  return {
    engine,
    writer,
    catalog,
    own,
    targets,
    importable: importableColumns(engine, external),
    linked,
    key: keyed && {
      name: keyed.name,
      spelled: (value) => keySpelling(keyed.fieldType, value),
    },
    created: created.length,
    reason: resolveChangeReason(own, [...mapped], input.reason),
    born: external
      ? {}
      : await bornValues(db, engine, table.baseId, {
          me: input.userId,
          timeZone: input.bornIn ?? input.timeZone,
        }),
  };
}
