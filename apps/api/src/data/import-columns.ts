import {
  AppError,
  type CellValue,
  type EngineCatalog,
  type EngineColumn,
  type ImportCommitInput,
  keptOptionRenamed,
  type RenamesSince,
  resolveChangeReason,
  type WriteColumn,
  isListType,
  keySpelling,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { isDeepStrictEqual } from "node:util";
import { keysOutOfReach } from "../services/rows.js";
import { type CatalogRows, loadEngine } from "./engine.js";
import { addOptions } from "./field-options.js";
import {
  findOptions,
  isFirstOption,
  newTableColumns,
  OptionFinder,
} from "./import-options.js";
import type { ImportRequest } from "./import-request.js";
import { lastRename, renamesBetween } from "./option-renames.js";
import { bornValues, writeColumns } from "./rows.js";
import { addColumn, assertColumnsAddable, updateColumn } from "./schema-ops.js";

/** What a file's lines and a table's rows are matched by. */
export type ImportKey = {
  name: string;
  /** A value's one spelling, a row's as a line's. */
  spelled: (value: unknown) => string;
};

/**
 * A column as the file's lines are read. They say the names its options had
 * as the import was asked; `since`, what these were renamed until it was read.
 */
export type FileColumn = WriteColumn & { since?: RenamesSince };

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
  /** The importer's reading of the table, when one is given (`rowScope`). */
  scope: EngineCatalog | undefined;
  /** How each column a file may fill reads a cell. */
  importable: ReadonlyMap<string, FileColumn>;
  /** A client's foreign keys among the targets. */
  linked: readonly EngineColumn[];
  /** The column rows are found by, in an import by key. */
  key: ImportKey | undefined;
  /** How many the import made. */
  created: number;
  reason: string | null;
  /** What each row it adds takes where the file says nothing (ADR 0254). */
  born: Readonly<Record<string, CellValue>>;
  /**
   * What its fields' options were renamed since these columns were read, by
   * field: the lines read by them go in under today's names (`namedNow`).
   */
  renamed: ReadonlyMap<string, RenamesSince>;
  /** The last rename its fields show (`lastRename`). */
  asOf: string | null;
};

/** The table's fields, and the last rename of an option that they show. */
async function fieldsNow(db: Database, tableId: string) {
  for (;;) {
    const asOf = await lastRename(db, tableId);
    const loaded = await loadEngine(db, tableId, () => true);
    if ((await lastRename(db, tableId)) === asOf) return { ...loaded, asOf };
  }
}

/** `renamed`, then what was renamed between two readings of the fields. */
async function andSince(
  db: Database,
  tableId: string,
  renamed: ImportColumns["renamed"],
  from: string | null,
  to: string | null,
): Promise<ImportColumns["renamed"]> {
  const since = await renamesBetween(db, tableId, from, to);
  const fields = new Set([...renamed.keys(), ...since.keys()]);
  return new Map(
    [...fields].map((field) => [
      field,
      [...(renamed.get(field) ?? []), ...(since.get(field) ?? [])],
    ]),
  );
}

/** What a line says, under the names its options have now. */
export function namedNow(
  { renamed }: ImportColumns,
  values: Readonly<Record<string, CellValue>>,
): Record<string, CellValue> {
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      name,
      (renamed.get(name) ?? []).reduce(keptOptionRenamed, value),
    ]),
  );
}

/**
 * Reads the fields again after a write was refused because one changed
 * (`field_changed`), and says whether the import goes on with them: an
 * option was renamed, or taken off its list, whose lines are then refused
 * one by one. Not when a field it fills has another type, which the lines
 * were not read for.
 */
export async function followFields(
  db: Database,
  input: ImportRequest,
  columns: ImportColumns,
): Promise<boolean> {
  const now = await fieldsNow(db, input.table.id);
  // Of every field: the importer's row rule may name one the file does not.
  const lists = ({ table }: EngineCatalog) =>
    table.columns.map(({ name, config }) => [name, config.options] as const);
  const types = ({ table }: EngineCatalog) =>
    [...columns.targets.values()].map(
      (name) => table.columns.find((item) => item.name === name)?.fieldType,
    );
  if (
    isDeepStrictEqual(lists(columns.engine), lists(now.engine)) ||
    !isDeepStrictEqual(types(columns.engine), types(now.engine))
  ) {
    return false;
  }
  columns.renamed = await andSince(
    db,
    input.table.id,
    columns.renamed,
    columns.asOf,
    now.asOf,
  );
  columns.asOf = now.asOf;
  columns.engine = now.engine;
  columns.catalog = now.rows;
  Object.assign(columns, await writingAs(input, now.engine));
  return true;
}

/**
 * What an import writes by, once the table's fields are read: the row rule
 * names their options as they do, or a write of that reading is refused.
 */
async function writingAs(
  input: ImportRequest,
  engine: EngineCatalog,
): Promise<Pick<ImportColumns, "scope" | "writer">> {
  const scope = await input.rowScope?.();
  return {
    scope,
    writer: scope?.access ? { ...engine, access: scope.access } : engine,
  };
}

type Targets = {
  /** The column of each source, those still to make left out. */
  targets: Map<number, string>;
  toCreate: Array<ImportCommitInput["mapping"][number]>;
  /** Sources whose column was made for it: with the table, or by an earlier run. */
  made: ReadonlySet<number>;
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

/** The columns a file may fill, its cells said by names they had before. */
function fileColumns(
  engine: EngineCatalog,
  external: boolean,
  renamed: ImportColumns["renamed"],
): Map<string, FileColumn> {
  return new Map(
    [...importableColumns(engine, external)].map(([name, column]) => {
      const since = renamed.get(name);
      if (!since) return [name, column];
      const options = [
        ...since.flat().map(({ from }) => ({
          name: from,
          color: "gray" as const,
        })),
        ...(column.config.options ?? []),
      ];
      return [
        name,
        { ...column, config: { ...column.config, options }, since },
      ];
    }),
  );
}

function chooseTargets(input: ImportRequest): Targets {
  const targets = new Map<number, string>();
  const toCreate: Targets["toCreate"] = [];
  const made = new Set<number>();
  const created = input.created?.values();
  for (const entry of input.mapping) {
    if (entry.column) {
      targets.set(entry.source, entry.column);
    } else if (entry.create && created) {
      const name = created.next().value;
      if (!name) throw new AppError("invalid_mapping");
      targets.set(entry.source, name);
      made.add(entry.source);
    } else if (entry.create) {
      if (!input.canManage) throw new AppError("access_denied");
      toCreate.push(entry);
    }
  }
  return { targets, toCreate, made };
}

/** The selects whose options the file must give, each with its finder. */
function optionFinders(
  input: ImportRequest,
  { targets, toCreate, made }: Targets,
  importable: ReadonlyMap<string, FileColumn>,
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
    const { options = [], preventNewOptions } = column.config;
    if (!(mayAdd || made.has(source)) || preventNewOptions) continue;
    finders.set(
      source,
      new OptionFinder(
        made.has(source) && isFirstOption(options) ? [] : options,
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

/**
 * Adds to the columns there were the options found; whether any was. Only
 * the names they lack are sent: what someone else makes of a list meanwhile
 * stays theirs.
 */
async function addFoundOptions(
  db: Database,
  input: ImportRequest,
  { targets, made }: Targets,
  finders: ReadonlyMap<number, OptionFinder>,
  before: ReadonlyMap<string, FileColumn>,
): Promise<boolean> {
  let added = false;
  for (const [source, finder] of finders) {
    const name = targets.get(source);
    const column = name ? before.get(name) : undefined;
    if (!name || !column || finder.added.length === 0) continue;
    // A list its people have changed since it was made keeps what they made
    // of it, as any other.
    if (made.has(source) && isFirstOption(column.config.options ?? [])) {
      await updateColumn(db, input.userId, input.table, {
        name,
        config: { ...column.config, options: finder.added },
      });
    } else {
      await addOptions(db, input.userId, input.table, {
        name,
        options: finder.added.map((option) => option.name),
      });
    }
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
  let { engine, rows: catalog, asOf } = await fieldsNow(db, table.id);
  const asked = input.asOf === undefined ? asOf : input.asOf;
  const sinceAsked = () => renamesBetween(db, table.id, asked, asOf);
  const before = fileColumns(engine, external, await sinceAsked());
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
    ({ engine, rows: catalog, asOf } = await fieldsNow(db, table.id));
  }

  // Keys are looked up in the whole table, so that one outside the rule is
  // refused rather than added again; what is written answers to the rule.
  const { scope, writer } = await writingAs(input, engine);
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
    scope,
    importable: fileColumns(engine, external, await sinceAsked()),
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
    renamed: new Map(),
    asOf,
  };
}
