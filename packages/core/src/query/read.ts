import { fieldStampOf } from "../field-stamp";
import { z } from "zod";
import { selectOptionNames, type ColumnConfig } from "../field-config";
import {
  isComputedType,
  isRelationType,
  storedValueKind,
  type HeldKeys,
} from "../field-types";
import { FIELD_SQL, formulaExprOf } from "./field-sql";
import {
  filterNumber,
  isFilterGroup,
  type FilterGroup,
  type FilterKind,
} from "../filter";
import { isIsoDate } from "../iso-date";
import { columnNameSchema } from "../names";
import type { BinKept, GroupKept, RowsBehind } from "../rows-behind";
import {
  findColumn,
  type EngineAccess,
  type EngineCatalog,
  type EngineColumn,
  type EngineTable,
} from "./engine";
import {
  compileColumn,
  compileOwnColumn,
  computedDuration,
  computedNumberFormat,
  computedDateFormat,
  bringsHidden,
  heldIn,
  forgetLinkedSince,
  linkedRowsSql,
  linkedRowsOfSql,
  linkNearSql,
  linksJsonSql,
  linksMatchSql,
  ownLayersSql,
  ownShared,
  readsOwnComputed,
  type ExprContext,
  type LinkedRows,
  type OwnValues,
  type ScalarKind,
  columnError,
  givesLargeObject,
} from "./expressions";
import {
  compileFilter,
  compileSearch,
  dateParam,
  dayShown,
  emptySql,
  keptZone,
  refSql,
  type ColumnRef,
  type FilterCheck,
  type FilterContext,
} from "./filter-sql";
import {
  quoteIdent,
  SqlParams,
  withoutUnreadValues,
  type ParameterizedSql,
} from "./params";
import { ROW_FLOATS } from "./float-text";
import {
  dialectOf,
  firstSealDialect,
  secondSealDialect,
  type DateSpan,
  type JsonKind,
  type SortDirection,
  type SqlDialect,
} from "./dialect";
import {
  idSql,
  isLive,
  keyColumns,
  readTableSql,
  stableOrderSql,
  storedColumnSql,
  systemSql,
} from "./storage";
import { AppError, type ErrorCode } from "../errors";
import { numberToDecimal } from "../decimal";
import { keyAfter } from "./external-write";
import { groupKeyNames, rankedGroups } from "./group-rows";
import { rowsNamedSql } from "./row-names";
import type { SourceLimit } from "./limits";
import { ceilingOf } from "../limits";
import { weekShift } from "../week";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_READ_LIMIT = ceilingOf("read.rows_per_page");
const MAX_READ_OFFSET = ceilingOf("read.offset");
export const MAX_GROUPS = ceilingOf("read.groups");
/** The fields a view groups its rows by, one inside the other. */
const MAX_LEVELS = ceilingOf("view.groups");
/** The fields a chart and a pivot table group by: a group and a series. */
const CHART_GROUPS = 2;

export const rowSortSchema = z.object({
  column: columnNameSchema,
  direction: z.enum(["asc", "desc"]),
  /** Rows whose cell is empty come before the others, whichever way these go. */
  emptyFirst: z.boolean().optional(),
});

export type RowSort = z.infer<typeof rowSortSchema>;

export const groupSpecSchema = rowSortSchema;

/** With a `span`, a date's rows are grouped by its week, month, quarter or year. */
type GroupSpec = RowSort & { span?: DateSpan | undefined };

/** System columns every read returns alongside the user columns. */
const SYSTEM_FIELDS = [
  "tableurdb_seq",
  "tableurdb_created_at",
  "tableurdb_updated_at",
  "tableurdb_created_by",
  "tableurdb_updated_by",
] as const;

/**
 * The columns a page of a table reads at the least: its own, the row's id and
 * state, those above, and the key its rows are in the order of. A date, a
 * number the engine rounds and a link each take more.
 */
export const leastPageColumns = (columns: number, key: number): number =>
  columns + 2 + SYSTEM_FIELDS.length + key;

export type ReadSpec = {
  filter?: FilterGroup;
  /** What `filter` may hold that its fields cannot use (`FilterCheck`). */
  filterCheck?: FilterCheck;
  /**
   * A rule of the table's owner the read is held to besides the reader's
   * own, on the values as they are: the filter of a shared view they are
   * limited to (ADR 0215), whose field they may not see. Never a filter the
   * request sent, which would answer a guess about a hidden value.
   */
  within?: FilterGroup;
  search?: string;
  sort?: readonly RowSort[];
  groupBy?: readonly GroupSpec[];
  /**
   * Of each group of `groupBy`, its first rows in the read's order, this many
   * at most, and no others: a client's last three orders. Every row the read
   * would keep is numbered for it (ADR 0279).
   */
  firstOfGroups?: number;
  /** Columns to return. Defaults to every column. */
  fields?: readonly string[];
  /** Columns a search looks in. Defaults to those returned. */
  searched?: readonly string[];
  rowIds?: readonly string[];
  /**
   * Only the rows a link names on one row of another table, or of this one:
   * `from` is that table as the same reader reads it, whose rules hold too.
   */
  linkedFrom?: { from: EngineCatalog; column: string; rowId: string };
  /**
   * Only the rows of the groups, or of the bin, a figure is made of, among
   * those its view's own search finds, in any field.
   */
  behind?: Pick<RowsBehind, "groups" | "bin"> & { search?: string };
  /**
   * Ids to skip (ADR 0046 control-plane blank / is_not): rows without a bag
   * still match emptiness; exclusion lists those that fail the condition.
   */
  excludeRowIds?: readonly string[];
  limit: number;
  offset?: number;
  /**
   * The rows after one, in the order a read without sorts gives: a
   * client's after the one this id names, in its key's order (its
   * content's, for a table without a key); TableurDB's after the place
   * and number `rowAfter` writes, or before them where `newestFirst`
   * reverses that order. A table read whole a page at a time
   * misses none of the rows it keeps, whatever rows go meanwhile, where an
   * offset would skip one, and each page is found by the index, where an
   * offset walks every row before it. Not with sorts or groups, which
   * order rows otherwise, nor on a client's copy.
   */
  after?: string;
  /**
   * Each of TableurDB's rows says its place, `tableurdb_place`, which `rowAfter`
   * reads to start the next page: for a whole read, never in an answer.
   */
  place?: boolean;
  timeZone?: string;
  me?: string;
  /**
   * Among the rows the sorts leave together, the one made last comes
   * first, where it comes last: a read sorted downward by a field then
   * starts with the last row of that field's order.
   */
  newestFirst?: boolean;
};

type ProjectedColumn = ColumnRef & {
  column: EngineColumn;
  sql: string;
  /** Why the column could not compile (`error`), as AppError tells it. */
  cause?: { code: ErrorCode; detail?: string };
  /** What the engine computes differently for this column (ADR 0005). */
  limits?: SourceLimit[];
  /** The message of the error a formula's value may carry (ADR 0036). */
  errorSql?: string;
  /** A lookup's or a rollup's values are durations, shown in this format. */
  duration?: string;
  /** A lookup's or a rollup's numbers are shown in its target's format. */
  numberFormat?: ColumnConfig["number"];
  /** A lookup's or a rollup's dates are shown in its target's format. */
  dateFormat?: ColumnConfig["date"];
  /**
   * The column of `q` that is 1 on the rows where the reader does not see
   * this field, which another of their attributions shows (ADR 0144).
   */
  hiddenOn?: string;
  /** Reads the rows the page links to, computed once (`LinkedRows`). */
  linked?: true;
  /** Blank on every row: a formula that is only a blank or an error. */
  blank?: true;
  /** What a sort reads in place of the value: the client's column itself. */
  ordered?: string;
  /** Holds a value on every row: a sort has no empty cells to put last. */
  neverEmpty?: true;
  /** The one of `orderKeys` that is this column of the client's. */
  orderKey?: string;
};

type Prepared = {
  params: SqlParams;
  d: SqlDialect;
  /** Columns of `q` that put rows in a stable order, last in every sort. */
  orderKeys: readonly string[];
  /** The rows read, `q`, written out by `finish` (`ROWS`). */
  derived: string;
  /** Every column `q` can give: its quoted name, then its SQL on `r`. */
  items: ReadonlyArray<readonly [string, string]>;
  /** `from <table> r`, and the rows the reader may see. */
  source: string;
  columns: Map<string, ProjectedColumn>;
  filterContext: FilterContext;
  where: string;
  /** Read each date field's time of day beside it (`EngineCatalog.timeOfDay`). */
  timeOfDay: boolean;
  ctx: ExprContext;
  /** The rows the page links to, where its fields read them computed once. */
  linked?: LinkedRows;
  /** ` where <the rows the reader may see>`, or empty: the end of `source`. */
  scope: string;
  /** Whether its fields can read what they share of a row from layers. */
  layered: boolean;
};

/**
 * The fields of `q` compiled again, each computed field reading the
 * others of its row from their layer (`OwnValues`), and by name of `q`
 * what those items read instead.
 */
type OwnItems = { values: OwnValues; items: ReadonlyMap<string, string> };

/** `sql as "name"`, or `sql` alone when it already reads that column. */
function aliased(sql: string, name: string): string {
  return sql === `r."${name}"` ? sql : `${sql} as "${name}"`;
}

/**
 * Where a statement reads its rows from, `q`, until `finish` writes the
 * derived table there. No SQL holds a NUL: PostgreSQL's text cannot.
 */
const ROWS = "\u0000rows\u0000";

/** A column of `q` a statement names: `q."name"`. */
const NAMED_COLUMN = /(?<![\w"])q\.("[a-z_][a-z0-9_]*")/g;

/**
 * The statement, with `q` written out at each `ROWS` with only the columns
 * the statement names, and its id. A count, a footer or a chart reads a
 * few columns of the page, and an engine may compile every column of a
 * derived table it materializes, read or not: on MariaDB, a footer of six
 * figures over a table of 160 formulas took 2.1 GB, and 7 MB once it
 * carried only the two columns it reads.
 */
function finish(prepared: Prepared, text: string): ParameterizedSql {
  // What its fields share of a row is computed once (`OwnValues`). A page
  // whose fields share anything was read on its ids (`pageOnItsIds`).
  const own = ownItems(prepared, text, undefined);
  const items = namedItems(
    withOwn(itemsReadingThemselves(prepared, text), own),
    text,
  );
  const derived = derivedOf(items, layeredSource(prepared, own, items));
  return withoutUnreadValues({
    // A function, which `$'` or `$&` in the SQL does not rewrite.
    text: text.replaceAll(ROWS, () => derived),
    values: prepared.params.values,
  });
}

/** The items of `q` that `text` names, its id always. */
function namedItems(items: Prepared["items"], text: string): Prepared["items"] {
  const named = new Set(['"id"']);
  for (const [, name] of text.matchAll(NAMED_COLUMN)) {
    if (name) named.add(name);
  }
  return items.filter(([name]) => named.has(name));
}

/** `q`, from `source`, with the columns of `items`. */
function derivedOf(items: Prepared["items"], source: string): string {
  const select = items.map(([name, sql]) =>
    sql === `r.${name}` ? sql : `${sql} as ${name}`,
  );
  return `(select ${select.join(", ")} ${source}) q`;
}

/** The CTE of a page's ids, which the rows it links to are read for. */
const PAGE_IDS = "tableurdb_page";

/** Where that CTE reads its rows from, until `linkedPage` writes them. */
const PAGE_ROWS = "\u0000page\u0000";

/**
 * The items of `q` with each field that reads the rows the page links to
 * (`LinkedRows`) compiled as before, reading them itself, where `text`
 * names it: the page's ids are found before those rows are, so its
 * filters, search and sorts cannot wait for them.
 */
function itemsReadingThemselves(
  prepared: Prepared,
  text: string,
): Prepared["items"] {
  const named = new Set<string>();
  for (const [, name] of text.matchAll(NAMED_COLUMN)) {
    if (name) named.add(name);
  }
  const replaced = new Map<string, string>();
  const ctx = prepared.ctx;
  [...prepared.columns.values()].forEach((projected, index) => {
    const name = quoteIdent(projected.name);
    const error = errorColumn(index);
    if (!projected.linked || (!named.has(name) && !named.has(error))) return;
    const own = projectColumn(ctx, projected.column);
    replaced.set(name, own.sql);
    if (projected.errorSql) replaced.set(error, own.errorSql ?? "null");
  });
  if (replaced.size === 0) return prepared.items;
  return prepared.items.map(
    ([name, sql]) => [name, replaced.get(name) ?? sql] as const,
  );
}

/**
 * The page, where the fields it shows read the rows it links to computed
 * once (`LinkedRows`), or where its computed fields read others of their
 * row (`OwnValues`): its ids found first, as the page would find them,
 * then the CTE of each link's rows, then the fields, read on those ids
 * alone and put in the same order. Each finds the computed fields it
 * reads of a row computed once in their layer. Undefined where none of
 * that applies: the page reads as one statement.
 */
function pageOnItsIds(
  prepared: Prepared,
  linked: LinkedRows,
  shown: string,
  rows: { where: string; order: string; page: string; numbered: boolean },
): ParameterizedSql | undefined {
  const table = readTableSql(prepared.ctx.catalog.table);
  const outer = `select ${shown} from ${ROWS}${rows.order}`;
  const own = ownItems(prepared, outer, linked);
  const items = namedItems(withOwn(prepared.items, own), outer);
  const layers = own
    ? ownLayersSql(own.values, items.map(([, sql]) => sql).join(" "))
    : "";
  const ids = `r."id" in (select "id" from ${quoteIdent(PAGE_IDS)})`;
  // The layers computed for the page's rows alone: its ids are kept
  // before the rows are joined to them.
  const derived = derivedOf(
    items,
    layers
      ? `from (select r.* from ${table} r where ${ids} offset 0) r${layers}`
      : `from ${table} r where ${ids}`,
  );
  const page = `select q."id" from ${pageSourceSql(prepared)}${rows.where}${rows.order}${rows.page}`;
  // Its filters, search and sorts read the fields with none of the rows
  // it links to, which are found after its ids.
  const pageOwn = ownItems(prepared, page, undefined);
  const pageItems = namedItems(
    withOwn(itemsReadingThemselves(prepared, page), pageOwn),
    page,
  );
  const pageSource = layeredSource(prepared, pageOwn, pageItems);
  const reading = new Set(
    [...derived.matchAll(/"(tableurdb_linked_\d+)"/g)].map(([, name]) => name),
  );
  if (
    !rows.numbered &&
    reading.size === 0 &&
    !layers &&
    pageSource === prepared.source
  ) {
    return undefined;
  }
  const pageRows = derivedOf(pageItems, pageSource);
  // Only what the fields shown read: the others are computed for none.
  linked.sets = linked.sets.filter((set) => reading.has(set.name));
  for (const set of linked.sets) {
    for (const map of [set.values, set.keeps]) {
      for (const [key, value] of map) {
        if (!derived.includes(`.${quoteIdent(value.name)}`)) map.delete(key);
      }
    }
  }
  const text = `with ${[
    `${quoteIdent(PAGE_IDS)} as materialized (${page.replaceAll(PAGE_ROWS, () => pageRows)})`,
    ...linkedRowsSql(prepared.ctx, linked),
  ].join(", ")} ${outer.replaceAll(ROWS, () => derived)}`;
  return withoutUnreadValues({ text, values: prepared.params.values });
}

/** The rows a page's ids are found in: `q` as `prepare` left it. */
function pageSourceSql(prepared: Prepared): string {
  return prepared.derived.replaceAll(ROWS, () => PAGE_ROWS);
}

/**
 * A page of a client's table found by its rows' keys first, then its
 * fields, read on those rows alone and put in the same order: for an engine
 * that would work out the links of the whole table to show a hundred rows
 * (`readsWholeBeforePaging`), and on every engine for a page whose rows were
 * numbered, which would carry every field of every row through the sort.
 * Undefined where the page has no such field to put off, or its rows no key.
 */
function pageOnItsKeys(
  prepared: Prepared,
  shown: string,
  rows: { where: string; order: string; page: string; numbered: boolean },
): ParameterizedSql | undefined {
  const { table } = prepared.ctx.catalog;
  if (!prepared.d.readsWholeBeforePaging && !rows.numbered) return undefined;
  const keys = keyColumns(table, "r").map(
    ({ sql }, index) => [`"tableurdb_order_${String(index)}"`, sql] as const,
  );
  if (keys.length === 0) return undefined;
  const outer = `select ${shown} from ${ROWS}${rows.order}`;
  const page = `select ${keys.map(([name]) => `q.${name}`).join(", ")} from ${pageSourceSql(prepared)}${rows.where}${rows.order}${rows.page}`;
  const items = namedItems(prepared.items, outer);
  const pageItems = namedItems(prepared.items, page);
  const read = new Set(pageItems.map(([name]) => name));
  if (
    !items.some(
      ([name, sql]) =>
        !read.has(name) && sql.includes(rows.numbered ? 'r."' : "(select "),
    )
  ) {
    return undefined;
  }
  const pageRows = derivedOf(pageItems, prepared.source);
  const derived = derivedOf(
    items,
    `from ${quoteIdent(PAGE_IDS)} p join ${readTableSql(table)} r on ${keys.map(([name, sql]) => `${sql} = p.${name}`).join(" and ")}`,
  );
  return withoutUnreadValues({
    text: `with ${quoteIdent(PAGE_IDS)} as (${page.replaceAll(PAGE_ROWS, () => pageRows)}) ${outer.replaceAll(ROWS, () => derived)}`,
    values: prepared.params.values,
  });
}

function kindOf(typed: { kind: string; elem?: ScalarKind }): FilterKind {
  if (typed.kind === "array") return "array";
  if (typed.kind === "null") return "text";
  return typed.kind as FilterKind;
}

/** The field is, or a formula gives, what its engine cannot compare. */
function holdsLargeObject(
  ctx: ExprContext,
  column: EngineColumn,
  kind: string,
): boolean {
  const { physical } = column;
  if (physical) {
    return (
      !physical.side &&
      !physical.controlPlane &&
      ctx.d.holdsLargeObject?.(physical) === true
    );
  }
  const expr = formulaExprOf(column);
  const { table } = ctx.catalog;
  // Most tables hold none: their formulas are not walked for one.
  const holdsOne = table.columns.some(
    (item) => item.physical && ctx.d.holdsLargeObject?.(item.physical),
  );
  return (
    kind === "text" &&
    holdsOne &&
    expr !== undefined &&
    givesLargeObject(ctx, table, expr, [`${table.id}:${column.name}`])
  );
}

function projectColumn(
  ctx: ExprContext,
  column: EngineColumn,
): ProjectedColumn {
  const table = ctx.catalog.table;
  const choices = FIELD_SQL[column.fieldType].choices;
  const options =
    choices === "options"
      ? selectOptionNames(column.config)
      : choices === "states"
        ? table.states?.map(({ key }) => key)
        : undefined;
  const mark = ctx.params.values.length;
  const linked = ctx.linked;
  const stamp = linked?.stamp ?? 0;
  const reads = linked?.reads ?? 0;
  // The limits this column meets, those of the fields it reads included.
  const outer = ctx.limits;
  const limits = new Map<string, SourceLimit>();
  ctx.limits = limits;
  try {
    if (isRelationType(column.fieldType)) {
      return {
        name: column.name,
        kind: "links",
        column,
        sql: linksJsonSql(ctx, table, "r", column, []),
        // On a client's table what `q` holds of the link says it (`prepare`):
        // its row is not found again by its id for each candidate.
        ...(isLive(table)
          ? {}
          : { links: linksMatchSql(ctx, table, "r", column, [], "q") }),
      };
    }
    const typed = compileColumn(ctx, table, "r", column, []);
    const errorSql = columnError(ctx, table, "r", column);
    // An error's value is blank (ADR 0036): what else the formula wrote,
    // around the error, is no value of its cell. A formula that is only
    // an error is blank already, and SQL Server refuses a CASE of nulls.
    const sql =
      FIELD_SQL[column.fieldType].read === "formula" &&
      errorSql &&
      typed.kind !== "null"
        ? `(case when ${errorSql} is null then ${typed.sql} end)`
        : typed.kind === "null"
          ? // Of a type, as SQL Server folds no bare null into a group.
            ctx.d.nullOf("text")
          : typed.sql;
    const duration = computedDuration(ctx, table, column);
    const numberFormat = computedNumberFormat(ctx, table, column);
    const dateFormat = computedDateFormat(ctx, table, column);
    const base: ProjectedColumn = {
      name: column.name,
      kind: isComputedType(column.fieldType)
        ? kindOf(typed)
        : storedValueKind(column.fieldType),
      column,
      sql,
      options,
      ...(column.physical?.controlPlane ? { apart: true } : {}),
      ...(table.external && holdsLargeObject(ctx, column, typed.kind)
        ? { noCompare: true }
        : {}),
      ...(limits.size > 0 ? { limits: [...limits.values()] } : {}),
      ...(errorSql ? { errorSql } : {}),
      ...(duration ? { duration } : {}),
      ...(numberFormat ? { numberFormat } : {}),
      ...(dateFormat ? { dateFormat } : {}),
      ...keptZone(column.config.date ?? dateFormat),
      ...(linked && linked.reads > reads ? { linked: true as const } : {}),
      ...(typed.kind === "null" ? { blank: true as const } : {}),
      ...(isComputedType(column.fieldType) &&
      heldIn(ctx.catalog, column)?.keys === "people"
        ? { people: true as const }
        : {}),
    };
    return typed.kind === "array" ? { ...base, elem: typed.elem } : base;
  } catch (error) {
    ctx.params.forgetSince(mark);
    if (linked) forgetLinkedSince(linked, stamp);
    return {
      name: column.name,
      kind: "text",
      column,
      sql: ctx.d.nullOf("text"),
      error: error instanceof Error ? error.message : "Invalid formula",
      ...(error instanceof AppError
        ? {
            cause: {
              code: error.code,
              ...(error.detail === undefined ? {} : { detail: error.detail }),
            },
          }
        : {}),
    };
  } finally {
    ctx.limits = outer;
    for (const [key, limit] of limits) outer?.set(key, limit);
  }
}

function assertBounds(spec: ReadSpec): void {
  if (
    !Number.isInteger(spec.limit) ||
    spec.limit < 1 ||
    spec.limit > MAX_READ_LIMIT
  ) {
    throw new AppError("invalid_limit");
  }
  const offset = spec.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_READ_OFFSET) {
    throw new AppError("invalid_offset");
  }
}

/**
 * Where TableurDB's rows are read from after one, for `ReadSpec.after`:
 * its place, then its number, which order a read without sorts.
 */
export function rowAfter(row: Record<string, unknown>): string {
  return `${String(row.tableurdb_place)}:${String(row.tableurdb_seq)}`;
}

/** A place and a number as `rowAfter` writes them, or none. */
const ROW_AFTER = /^(-?\d+(?:\.\d+)?):(\d{1,18})$/;

/** Where a page that starts after a row starts (`ReadSpec.after`). */
function afterClause(
  table: EngineTable,
  spec: ReadSpec,
  params: SqlParams,
): string {
  const after = spec.after ?? "";
  // A client's copy is read in TableurDB's database, not in the client's
  // dialect its key is compared in.
  if (
    table.external?.synced ||
    (spec.sort?.length ?? 0) > 0 ||
    (spec.groupBy?.length ?? 0) > 0 ||
    (table.external && spec.newestFirst)
  ) {
    throw new AppError("invalid_offset");
  }
  const at = (index: number) => `q."tableurdb_order_${String(index)}"`;
  if (!table.external) {
    const [, place, seq] = ROW_AFTER.exec(after) ?? [];
    if (place === undefined || seq === undefined) {
      throw new AppError("invalid_offset");
    }
    const past = spec.newestFirst ? "<" : ">";
    return `(${at(0)}, q."tableurdb_seq") ${past} (${params.bind(place)}::numeric, ${params.bind(seq)}::bigint)`;
  }
  return table.external.key.length > 0
    ? keyAfter(table, after, params, at)
    : `${at(0)} > ${params.bind(after)}`;
}

/** Every column a filter tree reads. */
function filterColumns(
  group: FilterGroup,
  into = new Set<string>(),
): Set<string> {
  for (const node of group.conditions) {
    if (isFilterGroup(node)) {
      filterColumns(node, into);
    } else {
      into.add(node.column);
    }
  }
  return into;
}

/**
 * Predicate on `alias` keeping the rows of `table` the reader may see. The
 * rule is the owner's, so it reads the real values (no field is hidden from
 * it) and only the columns it names. A condition that no longer compiles
 * keeps no row: one over a deleted field, and one that holds no value its
 * field takes, kept before such a rule was refused. Dropping it would show
 * the rows it was set to hide. Beside it, by OR, the others keep theirs: a
 * rule joins every attribution that reaches the table, and one that broke
 * takes nothing from the rest.
 */
function rowScope(
  ctx: ExprContext,
  access: EngineAccess,
  table: EngineTable,
  alias: string,
): string | null {
  const rule = access.rowFilter(table.id);
  return rule ? rulePredicate(ctx, access, table, alias, rule) : null;
}

/**
 * Predicate on `alias` keeping the rows of `table` on which the reader
 * sees `column` (ADR 0144): those of the attributions that show it, when
 * other attributions reach other rows. Null where it is shown on every
 * row read.
 */
function fieldScope(
  ctx: ExprContext,
  access: EngineAccess,
  table: EngineTable,
  column: EngineColumn,
  alias: string,
): string | null {
  const rule = access.shownOn?.(table.id, column.name);
  return rule ? rulePredicate(ctx, access, table, alias, rule) : null;
}

/** A condition no row meets, on every engine: SQL Server has no `false`. */
const NO_ROW_SQL = "(1 = 0)";

/**
 * A rule of the table's owner as a predicate on `alias`, read on real values,
 * its days where the instance's are: a reader who names a zone of their own
 * would choose the rows it leaves them, and a write is held to the same ones.
 */
function rulePredicate(
  ctx: ExprContext,
  { me, timeZone: zone = "UTC" }: Pick<EngineAccess, "me" | "timeZone">,
  table: EngineTable,
  alias: string,
  rule: FilterGroup,
): string {
  const compile = (
    asked: FilterGroup,
    params: SqlParams,
    tz: () => string,
  ): string => {
    const privileged: ExprContext = {
      catalog: {
        table,
        tables: ctx.catalog.tables,
        readable: () => true,
        weekStart: ctx.catalog.weekStart,
      },
      d: ctx.d,
      params,
      aliases: ctx.aliases,
      get tz() {
        return tz();
      },
      zone,
    };
    const columns = new Map<string, ProjectedColumn>();
    for (const name of filterColumns(asked)) {
      const column = findColumn(table, name);
      if (!column) {
        throw new AppError("unknown_column", name);
      }
      const projected = projectColumn(privileged, column);
      if (projected.error) throw new AppError("invalid_filter", name);
      columns.set(name, projected);
    }
    const where = compileFilter(
      {
        params,
        check: "rule",
        d: ctx.d,
        me,
        weekStart: ctx.catalog.weekStart,
        columns,
        get tz() {
          return tz();
        },
        zone,
      },
      asked,
    );
    if (!where) throw new AppError("invalid_filter");
    const select = [
      aliased(idSql(table, "r", params), "id"),
      ...[...columns.values()].map(
        (projected) => `${projected.sql} as ${quoteIdent(projected.name)}`,
      ),
    ];
    const fields = select.join(", ");
    const id = idSql(table, alias, params);
    const rows = `(select ${fields} from ${readTableSql(table, { alias: "r", sql: fields })} r) q`;
    // Oracle answers yes on every row to this IN where a formula reads the
    // value in a row made of it.
    return ctx.d.name === "oracle"
      ? `exists (select 1 from ${rows} where q."id" = ${id} and ${where})`
      : `${id} in (select q."id" from ${rows} where ${where})`;
  };
  // A dry run on throwaway parameters: a rule that fails must not leave
  // half its bound values (or the time zone) in the statement.
  const reads = (asked: FilterGroup): boolean => {
    try {
      compile(asked, new SqlParams(), () => "null::text");
      return true;
    } catch {
      return false;
    }
  };
  const standing = reads(rule) ? rule : standingRule(rule, reads);
  const { d, params } = ctx;
  const own = () => d.textParam(params.bindRepeated(d.zone(zone)));
  return standing ? compile(standing, params, own) : NO_ROW_SQL;
}

/**
 * What is left of a rule once each condition that does not read counts for
 * false: an OR keeps the branches that read, an AND that lost one keeps no
 * row, nor does a group without a condition. Null when nothing is left. A
 * rule has no negation, so it never keeps a row the whole would not.
 */
function standingRule(
  rule: FilterGroup,
  reads: (asked: FilterGroup) => boolean,
): FilterGroup | null {
  const left = rule.conditions.flatMap((node) => {
    const stands = isFilterGroup(node)
      ? standingRule(node, reads)
      : reads({ conjunction: "and", conditions: [node] })
        ? node
        : null;
    return stands ? [stands] : [];
  });
  if (left.length === 0) return null;
  if (rule.conjunction === "and" && left.length < rule.conditions.length) {
    return null;
  }
  return { ...rule, conditions: left };
}

function prepare(
  catalog: EngineCatalog,
  spec: ReadSpec,
  options: { linked?: boolean } = {},
): Prepared {
  const params = new SqlParams();
  let zone: string | undefined;
  const d = catalog.firstSealReading
    ? firstSealDialect(dialectOf(catalog.table))
    : catalog.secondSealReading
      ? secondSealDialect(dialectOf(catalog.table))
      : dialectOf(catalog.table);
  /** The time zone is bound on first use: Postgres rejects an unreferenced parameter. */
  const tz = (): string =>
    (zone ??= d.textParam(params.bind(d.zone(spec.timeZone ?? "UTC"))));
  /** What compiles the fields of a table as its reader reads it. */
  const contextOf = (of: EngineCatalog): ExprContext => {
    const rules = of.access;
    const made: ExprContext = {
      catalog: of,
      d,
      params,
      aliases: { next: 0 },
      get tz() {
        return tz();
      },
      zone: spec.timeZone ?? "UTC",
      ...(rules
        ? {
            scope: (table: EngineTable, alias: string) =>
              rowScope(made, rules, table, alias),
            shown: (table: EngineTable, column: EngineColumn, alias: string) =>
              fieldScope(made, rules, table, column, alias),
          }
        : {}),
    };
    return made;
  };
  const access = catalog.access;
  const ctx = contextOf(catalog);
  // What a row's fields share, and the rows a page links to, are
  // computed once on TableurDB's own tables (`OwnValues`, `LinkedRows`).
  const layered =
    d.name === "postgres" &&
    !catalog.table.external &&
    !catalog.firstSealReading &&
    !catalog.secondSealReading;
  // A page's fields read the rows it links to computed once; anything
  // else (a count, a footer, a filter's own fields) reads them as before.
  const linked: LinkedRows | undefined =
    options.linked === true && layered
      ? {
          table: catalog.table,
          alias: "r",
          page: PAGE_IDS,
          sets: [],
          reads: 0,
          busy: false,
          stamp: 0,
        }
      : undefined;
  const columns = new Map<string, ProjectedColumn>();
  ctx.linked = linked;
  try {
    for (const column of catalog.table.columns) {
      columns.set(column.name, projectColumn(ctx, column));
    }
  } finally {
    delete ctx.linked;
  }
  const table = catalog.table;
  // A client's rows keep their order by their key; TableurDB's, by the
  // place people gave them, then by when they came (`row-order.ts`).
  const stable = table.external
    ? stableOrderSql(table, "r", params)
    : [`r."tableurdb_position"`];
  // On a client's table with a key, the key itself, column by column.
  const orderRefs = stable.map(
    (_, index) => `q."tableurdb_order_${String(index)}"`,
  );
  const items: Array<readonly [string, string]> = [
    ['"id"', idSql(table, "r", params)],
    ['"tableurdb_status"', systemSql(table, "r", "tableurdb_status")],
    ...SYSTEM_FIELDS.map(
      (field) => [`"${field}"`, systemSql(table, "r", field)] as const,
    ),
    ...stable.map(
      (sql, index) => [`"tableurdb_order_${String(index)}"`, sql] as const,
    ),
    ...[...columns.values()].map(
      (projected) => [quoteIdent(projected.name), projected.sql] as const,
    ),
    ...[...columns.values()].flatMap((projected, index) =>
      projected.errorSql
        ? [[errorColumn(index), projected.errorSql] as const]
        : [],
    ),
  ];
  /**
   * A value read past the field's own read, as the reader may see it: not
   * at all where the field is hidden from them, and only on the rows that
   * show it (ADR 0144). The filters, the sorts and the page read it.
   */
  const asShown = (column: EngineColumn, sql: string): string | undefined => {
    if (access?.hidden(table.id, column.name)) return undefined;
    const shown = ctx.shown?.(table, column, "r");
    return shown ? `(case when ${shown} then ${sql} end)` : sql;
  };
  // A date field whose day the dialect reads out of the stored value: its
  // filters compare that value, which the engine finds by its index.
  [...columns.values()].forEach((projected, index) => {
    const physical = projected.column.physical;
    if (
      !table.external ||
      projected.error !== undefined ||
      projected.kind !== "date" ||
      physical === undefined ||
      physical.missing ||
      physical.controlPlane ||
      !d.comparesStoredDay?.(projected.column.fieldType, physical)
    ) {
      return;
    }
    const stored = asShown(
      projected.column,
      storedColumnSql(table, "r", physical.name),
    );
    if (stored === undefined) return;
    items.push([storedDayColumn(index), stored]);
    projected.stored = `q.${storedDayColumn(index)}`;
  });
  [...columns.values()].forEach((projected, index) => {
    const physical = projected.column.physical;
    if (!projected.errorSql || !physical) return;
    projected.unread = `q.${errorColumn(index)}`;
    const stored = d.storedNumber?.(
      storedColumnSql(table, "r", physical.name),
      physical,
    );
    const number =
      stored === undefined ? undefined : asShown(projected.column, stored);
    if (number) {
      items.push([storedNumberColumn(index), number]);
      projected.storedNumber = `q.${storedNumberColumn(index)}`;
    }
  });
  // A client's column its sorts can read as it is stored, where the read
  // writes it otherwise, so that its index serves them. One declared never
  // empty has no empty cells to put last, which no index is laid out for.
  [...columns.values()].forEach((projected, index) => {
    const { physical, fieldType } = projected.column;
    // A text sorts by a form of it, which no plain index holds.
    const direct = ["number", "date", "datetime"].includes(projected.kind);
    if (!isLive(table) || !direct || !physical || physical.missing) return;
    const stored = storedColumnSql(table, "r", physical.name);
    const asIs = projected.sql === stored;
    if (!asIs) {
      // On the rows that hide it, the field reads empty.
      if (
        asShown(projected.column, stored) !== stored ||
        !d.ordersAsStored?.(fieldType, physical)
      ) {
        return;
      }
      items.push([orderedColumn(index), stored]);
      projected.ordered = `q.${orderedColumn(index)}`;
    }
    if (physical.neverEmpty) projected.neverEmpty = true;
    const key = stable.indexOf(stored);
    if (key >= 0) projected.orderKey = orderKeyName(key);
  });
  // A client's link is matched on the rows it leads to, from the key the
  // row holds: its filters no longer make every row's list of links first.
  [...columns.values()].forEach((projected, index) => {
    const { column } = projected;
    if (
      !isLive(table) ||
      !column.relation?.fkColumn ||
      projected.error !== undefined
    ) {
      return;
    }
    const held = asShown(column, linkNearSql(table, "r", column.relation));
    if (held === undefined) return;
    items.push([linkColumn(index), held]);
    projected.links = linksMatchSql(ctx, table, "r", column, [], {
      near: `q.${linkColumn(index)}`,
    });
  });
  // Which rows hide each field the reader sees on others: the page says
  // so, rather than drawing what reads empty as empty (ADR 0144).
  [...columns.values()].forEach((projected, index) => {
    // A field hidden on every row is not drawn at all.
    if (catalog.access?.hidden(table.id, projected.column.name)) return;
    const shown = ctx.shown?.(table, projected.column, "r");
    if (!shown) return;
    items.push([
      hiddenColumn(index),
      `(case when ${shown} then null else 1 end)`,
    ]);
    projected.hiddenOn = `q.${hiddenColumn(index)}`;
  });
  const scopes = [
    ctx.scope?.(table, "r"),
    spec.within
      ? rulePredicate(
          ctx,
          { ...access, me: access?.me ?? spec.me },
          table,
          "r",
          spec.within,
        )
      : null,
  ].filter(Boolean);
  const own = scopes.join(" and ");
  const source = `from ${readTableSql(table)} r${own ? ` where ${own}` : ""}`;
  const filterContext: FilterContext = {
    params,
    check: spec.filterCheck,
    d,
    me: spec.me,
    weekStart: catalog.weekStart,
    columns,
    get tz() {
      return tz();
    },
    zone: ctx.zone,
  };
  // Do not object-spread `filterContext`: its `tz` getter would run now and
  // bind a time zone Postgres never sees in the SQL (42P18).
  const visible = spec.searched ?? spec.fields;
  const searchContext: FilterContext = visible
    ? {
        params: filterContext.params,
        d: filterContext.d,
        me: filterContext.me,
        weekStart: filterContext.weekStart,
        columns: new Map(
          [...columns].filter(([name]) => visible.includes(name)),
        ),
        get tz() {
          return filterContext.tz;
        },
        zone: filterContext.zone,
      }
    : filterContext;
  const clauses = [
    compileFilter(filterContext, spec.filter),
    compileSearch(searchContext, spec.search),
  ];
  if (spec.rowIds) {
    if (spec.rowIds.length === 0 || spec.rowIds.length > MAX_READ_LIMIT) {
      throw new AppError("invalid_limit");
    }
    // A client table's ids are text, TableurDB's are uuids: a text that
    // is not one names none of its rows.
    const wanted = table.external
      ? spec.rowIds
      : spec.rowIds.filter((id) => UUID.test(id));
    clauses.push(
      table.external
        ? rowsNamedSql(
            table,
            { id: `q."id"`, key: isLive(table) ? orderRefs : [] },
            wanted,
            params,
          )
        : `q."id" = any(${d.textList(wanted, (value) => params.bind(value))}::uuid[])`,
    );
  }
  if (spec.linkedFrom) {
    const { from, column: name, rowId } = spec.linkedFrom;
    const link = from.table.columns.find((column) => column.name === name);
    if (link?.relation?.targetTableId !== table.id) {
      throw new AppError("unknown_column", name);
    }
    const named =
      from.table.external || UUID.test(rowId)
        ? linkedRowsOfSql(contextOf(from), from.table, link, rowId)
        : null;
    const ref = named?.by === "key" ? orderRefs[0] : `q."id"`;
    clauses.push(named && ref ? `${ref} in (${named.sql})` : NO_ROW_SQL);
  }
  const read = { d, columns, filterContext };
  clauses.push(compileSearch(filterContext, spec.behind?.search));
  for (const group of spec.behind?.groups ?? []) {
    clauses.push(groupKeptSql(read, group));
  }
  if (spec.behind?.bin) clauses.push(binKeptSql(read, spec.behind.bin));
  if (spec.excludeRowIds && spec.excludeRowIds.length > 0) {
    if (spec.excludeRowIds.length > MAX_READ_LIMIT) {
      throw new AppError("invalid_limit");
    }
    const skipped = table.external
      ? spec.excludeRowIds
      : spec.excludeRowIds.filter((id) => UUID.test(id));
    if (skipped.length > 0) {
      const list = d.textList(skipped, (value) => params.bind(value));
      clauses.push(
        table.external
          ? `not (${d.inTexts(`q."id"`, list)})`
          : `not (q."id" = any(${list}::uuid[]))`,
      );
    }
  }
  if (spec.after !== undefined) {
    clauses.push(afterClause(table, spec, params));
  }
  const present = clauses.filter((clause): clause is string => clause !== null);
  const where = present.length > 0 ? ` where ${present.join(" and ")}` : "";
  const prepared: Prepared = {
    params,
    d,
    orderKeys: [
      ...stable.map((_, index) => orderKeyName(index)),
      ...(table.external ? [] : ["tableurdb_seq"]),
    ],
    derived: ROWS,
    items,
    source,
    columns,
    filterContext,
    where,
    timeOfDay: catalog.timeOfDay === true,
    ctx,
    ...(linked ? { linked } : {}),
    scope: own ? ` where ${own}` : "",
    layered,
  };
  return spec.firstOfGroups === undefined
    ? prepared
    : {
        ...prepared,
        derived: firstOfGroups(prepared, spec, spec.firstOfGroups),
        where: "",
      };
}

/**
 * `q` with the first rows of each group alone, `count` of them at most: each
 * row the read keeps is numbered in its group, in the read's order. The groups
 * are those a summary counts (`groupMark`).
 */
function firstOfGroups(
  prepared: Prepared,
  spec: ReadSpec,
  count: number,
): string {
  const { groupBy = [], sort, newestFirst } = spec;
  if (groupBy.length === 0 || groupBy.length > MAX_LEVELS) {
    throw new AppError("invalid_group");
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_READ_LIMIT) {
    throw new AppError("invalid_limit");
  }
  const keys = groupBy.map(({ column, span }) =>
    groupMark(
      prepared,
      groupKeySql(prepared, lookupRef(prepared, column, "group"), span),
    ),
  );
  const order = orderClause(prepared, { sort, newestFirst });
  const numbered = `select q.*, row_number() over (partition by ${keys.join(", ")}${order}) as "tableurdb_nth" from ${prepared.derived}${prepared.where}`;
  return `(select w.* from (${numbered}) w where w."tableurdb_nth" <= ${String(count)}) q`;
}

/**
 * The computed fields of `q` that `text` names compiled again, each
 * reading the others of its row from their layer (`OwnValues`): their
 * values, and their errors where the page reads them apart. A field that
 * failed reads as it did. With `linked`, they read the rows the page
 * links to as its fields do. Undefined where the layers would share
 * nothing.
 */
function ownItems(
  prepared: Prepared,
  text: string,
  linked: LinkedRows | undefined,
): OwnItems | undefined {
  const { ctx } = prepared;
  if (!prepared.layered || !readsOwnComputed(ctx.catalog.table)) {
    return undefined;
  }
  const named = new Set(namedItems(prepared.items, text).map(([name]) => name));
  const values: OwnValues = {
    table: ctx.catalog.table,
    alias: "r",
    values: new Map(),
    errors: new Map(),
    frames: [],
    made: 0,
  };
  const items = new Map<string, string>();
  ctx.own = values;
  if (linked) ctx.linked = linked;
  try {
    [...prepared.columns.values()].forEach((projected, index) => {
      const { column } = projected;
      const name = quoteIdent(column.name);
      const error = errorColumn(index);
      if (
        projected.error !== undefined ||
        !isComputedType(column.fieldType) ||
        (!named.has(name) && !named.has(error))
      ) {
        return;
      }
      const own = compileOwnColumn(ctx, values, column);
      items.set(
        name,
        FIELD_SQL[column.fieldType].read === "formula" &&
          own.error &&
          own.typed.kind !== "null"
          ? `(case when ${own.error} is null then ${own.typed.sql} end)`
          : own.typed.sql,
      );
      if (own.error && projected.errorSql) items.set(error, own.error);
    });
  } catch {
    // Each field compiled once already: a failure here is not its own.
    // The page reads as it did, and what this bound is read by nothing.
    return undefined;
  } finally {
    delete ctx.own;
    delete ctx.linked;
  }
  return ownShared(values) ? { values, items } : undefined;
}

/**
 * Where `q` reads `items` from: `source`, with the layers they read
 * (`OwnValues`) joined to each row the reader may see.
 */
function layeredSource(
  prepared: Prepared,
  own: OwnItems | undefined,
  items: Prepared["items"],
): string {
  const layers = own
    ? ownLayersSql(own.values, items.map(([, sql]) => sql).join(" "))
    : "";
  return layers
    ? `from ${readTableSql(prepared.ctx.catalog.table)} r${layers}${prepared.scope}`
    : prepared.source;
}

/** `items` with what `own` reads in their place, where it reads any. */
function withOwn(
  items: Prepared["items"],
  own: OwnItems | undefined,
): Prepared["items"] {
  return own
    ? items.map(([name, sql]) => [name, own.items.get(name) ?? sql] as const)
    : items;
}

/** What a cell of TableurDB's own holds as a list of texts. */
const HELD_LISTS: ReadonlySet<FilterKind> = new Set(["options", "users"]);

/** What a cell holds as a list, its links or the values they bring. */
const LISTS: ReadonlySet<FilterKind> = new Set(["links", "array"]);

/**
 * Files make no group. Nor do links on Oracle, nor the values they bring:
 * a cell holds them as a CLOB, which that engine neither compares nor
 * groups.
 */
function groupable(ref: ProjectedColumn, d: SqlDialect): boolean {
  return ref.kind !== "files" && !(LISTS.has(ref.kind) && d.name === "oracle");
}

function lookupRef(
  prepared: Pick<Prepared, "columns" | "d">,
  name: string,
  purpose: "sort" | "group",
): ProjectedColumn {
  const ref = prepared.columns.get(name);
  if (!ref) {
    throw new AppError("unknown_column", name);
  }
  if (ref.noCompare) throw new AppError("not_comparable", ref.column.label);
  if (purpose === "group" && !groupable(ref, prepared.d)) {
    throw new AppError("invalid_group");
  }
  if (ref.column.physical?.controlPlane) {
    throw new AppError("control_plane_sort", ref.column.label);
  }
  return ref;
}

/**
 * Characters of a text that order TableurDB's own rows (ADR 0224). An index
 * holds some 2,700 bytes a row and refuses the row past them: at four bytes a
 * character at most, these always fit. `tableurdb_sort_index_target` says the
 * same number.
 */
const SORTED_CHARACTERS = 500;

/** What orders a text of PostgreSQL: its first characters, empty as no value. */
function sortedText(x: string): string {
  return `lower(left(nullif(${x}, ''), ${String(SORTED_CHARACTERS)}))`;
}

/** Scalar expression that orders rows by a column. */
function orderSql(prepared: Prepared, ref: ProjectedColumn): string {
  const x = refSql(ref.name);
  const d = prepared.d;
  const list = (items: readonly string[]) =>
    d.textList(items, (value) => prepared.params.bind(value));
  switch (ref.kind) {
    case "text":
      // An empty text sorts with the cell never filled, as it groups.
      // Oracle already holds one for the other.
      if (ref.options) return d.optionPosition(x, list(ref.options));
      if (d.name === "postgres") return sortedText(x);
      return d.sortText(d.name === "oracle" ? x : `nullif(${x}, '')`);
    case "boolean":
      return `(case when ${d.cond(x)} then 1 else 0 end)`;
    case "datetime":
    case "date":
      return x;
    case "number":
      return ref.storedNumber ?? x;
    case "user":
      return `${x}::text`;
    case "links":
      return d.sortText(d.firstLinkLabel(x));
    case "files":
      return d.name === "postgres"
        ? `nullif(cardinality(${x}), 0)`
        : d.unavailable("array");
    case "options":
      if (d.name !== "postgres") return d.unavailable("array");
      return ref.options
        ? `array_position(${prepared.params.bindTextArray(ref.options)}, ${x}[1])`
        : `nullif(array_to_string(${x}, ','), '')`;
    case "array":
    case "users":
      // A list of nothing, or of blanks, sorts with the cell never filled, as
      // it groups. PostgreSQL's text of one is already empty.
      return d.name === "postgres"
        ? d.listSortText(x)
        : `(case when ${emptySql(ref, d)} then null else ${d.listSortText(x)} end)`;
  }
}

/** The kinds that can hold an empty value, which is no value. */
const EMPTIABLE: ReadonlySet<string> = new Set([
  "text",
  "options",
  "users",
  "files",
  "array",
]);

/**
 * The day that stands for a group of dates, where it is not the value itself:
 * an instant's, as its cell shows it (`dayShown`), and with a `span` the first
 * of its week, month, quarter, or year. A span means nothing to another field.
 */
function groupDaySql(
  prepared: GroupContext,
  ref: ProjectedColumn,
  span?: DateSpan,
): string | undefined {
  if (ref.kind !== "datetime" && !(ref.kind === "date" && span)) {
    return undefined;
  }
  const { d, filterContext } = prepared;
  const x = refSql(ref.name);
  const day = ref.kind === "datetime" ? dayShown(filterContext, ref, x) : x;
  return span ? d.startOf(day, span, weekShift(filterContext.weekStart)) : day;
}

/** What reads a group of a row: the engine, its columns, and the reader. */
type GroupContext = Pick<Prepared, "d" | "columns" | "filterContext">;

/** A group's key: what its rows share, as `groupDaySql` says it for a date. */
function groupKeySql(
  prepared: GroupContext,
  ref: ProjectedColumn,
  span?: DateSpan,
): string {
  const { sql, kind } = groupShared(prepared, ref, span);
  return prepared.d.groupKey(sql, kind);
}

/** The same before it is written as a key: its value, and what it is. */
function groupShared(
  prepared: GroupContext,
  ref: ProjectedColumn,
  span?: DateSpan,
): { sql: string; kind: JsonKind } {
  const x = refSql(ref.name);
  const d = prepared.d;
  const day = groupDaySql(prepared, ref, span);
  if (day !== undefined) return { sql: day, kind: "date" };
  // An exact number's key is its canonical text: as a JSON number, two
  // large values would round to one label (ADR 0023). A count or a
  // duration stays a JSON number.
  if (isExactNumber(ref)) return { sql: d.numberText(x), kind: "text" };
  // A box never checked is unchecked, as the filter finds it.
  if (ref.kind === "boolean") {
    return {
      sql: `coalesce(${x}, ${d.boolLiteral(false)})`,
      kind: "boolean",
    };
  }
  // What holds nothing has one key: an empty text and an empty list group
  // with the cell never filled, as the "is empty" filter finds them.
  // A choice among options is one of them or nothing.
  const value =
    EMPTIABLE.has(ref.kind) && !(ref.kind === "text" && ref.options)
      ? `(case when ${emptySql(ref, d)} then null else ${x} end)`
      : x;
  return { sql: value, kind: ref.kind === "number" ? "number" : jsonKind(ref) };
}

/** What two rows of one group share, and no two groups. */
function groupMark({ d }: Pick<Prepared, "d">, key: string): string {
  return d.groupIdentity?.(key) ?? d.groupKeyOrder(key);
}

/**
 * The rows of the groups a figure stands for, found by the keys it gave: each
 * row's own key is compared with them as the engine groups by it, so that as
 * many rows are read as the figure counted.
 */
function groupKeptSql(
  read: GroupContext,
  { column, span, keys }: GroupKept,
): string {
  const { d, filterContext } = read;
  const { params } = filterContext;
  const ref = lookupRef(read, column, "group");
  const { sql, kind } = groupShared(read, ref, span);
  const held = keys.filter((key) => key !== null);
  const refuse = () => new AppError("invalid_arguments", column);
  const oneOf = (value: string, written: (key: string) => string) =>
    `${value} in (${held.map(written).join(", ")})`;
  const found = () => {
    // The engine of a client's table keeps no list as one value to compare.
    if (kind === "json" || HELD_LISTS.has(ref.kind)) {
      if (!d.groupLabel) throw new AppError("invalid_group");
      return d.inTexts(
        d.groupLabel(d.groupKey(sql, kind)),
        d.textList(held, (key) => params.bind(key)),
      );
    }
    switch (kind) {
      case "boolean":
        return oneOf(sql, (key) => {
          if (key !== "true" && key !== "false") throw refuse();
          return d.boolLiteral(key === "true");
        });
      case "date":
        return oneOf(sql, (key) => {
          if (!isIsoDate(key)) throw refuse();
          return dateParam(filterContext, key);
        });
      case "number":
        return oneOf(d.groupNumber?.(sql) ?? sql, (key) => {
          const number = filterNumber(key);
          if (number === undefined) throw refuse();
          return d.numberParam(params.bind(number));
        });
      default: {
        // Compared as the field first, which an index may answer: an engine
        // that ignores case there may still group apart by the key.
        const text = ref.kind === "user" ? `(${sql})::text` : sql;
        const mark = (value: string) =>
          groupMark(read, d.groupKey(value, "text"));
        return `${d.inTexts(
          text,
          d.textList(held, (key) => params.bind(key)),
        )} and ${oneOf(mark(text), (key) =>
          mark(d.textParam(params.bind(key))),
        )}`;
      }
    }
  };
  const none = () => {
    // An empty list of links is a list all the same: its key reads as none.
    const bare = ref.kind === "links" ? emptySql(ref, d) : `(${sql} is null)`;
    // So does a list of what has no name: a client not named yet.
    return (kind === "json" || HELD_LISTS.has(ref.kind)) && d.groupLabel
      ? `(${bare} or coalesce(${d.groupLabel(d.groupKey(sql, kind))}, '') = '')`
      : bare;
  };
  const parts = [
    ...(held.length > 0 ? [`(${found()})`] : []),
    ...(held.length < keys.length ? [none()] : []),
  ];
  return `(${parts.join(" or ")})`;
}

/** The rows a histogram counts in one of its bins. */
function binKeptSql(
  { d, columns, filterContext }: GroupContext,
  { at, ...bins }: BinKept,
): string {
  const { place, held } = binSql(d, columns, filterContext.params, bins);
  return `(${held} and ${place} = ${String(at)})`;
}

/**
 * The place, from 0, of a number field's value in equal bins between `lo` and
 * `hi`, and what says the row holds one: a value no read can hold is in none.
 */
function binSql(
  d: SqlDialect,
  columns: Prepared["columns"],
  params: SqlParams,
  input: { column: string; lo: number; hi: number; bins: number },
): { place: string; held: string } {
  const ref = columns.get(input.column);
  if (!ref) throw new AppError("unknown_column", input.column);
  if (ref.kind !== "number") throw new AppError("invalid_column");
  // The least value and a bin's width go as decimals, each engine told
  // they are numbers: a client engine is given text, and none can tell
  // the type of two bound values it is asked to subtract.
  const bound = (value: number): string => {
    const decimal = numberToDecimal(value);
    if (decimal === undefined) throw new AppError("invalid_arguments");
    return d.numberParam(params.bind(decimal));
  };
  const x = refSql(ref.name);
  return {
    held: `${x} is not null`,
    place:
      input.lo === input.hi
        ? "0"
        : d.histogramBucket(
            x,
            bound(input.lo),
            bound((input.hi - input.lo) / input.bins),
            input.bins,
          ),
  };
}

/**
 * What places a group among the others, alike on every row of it, where a
 * value's own order (`orderSql`) tells apart two that make one group.
 */
function groupOrderSql(
  { d }: Prepared,
  ref: ProjectedColumn,
): string | undefined {
  const x = refSql(ref.name);
  if (ref.kind === "number") {
    return d.groupNumber?.(x) ?? (ref.storedNumber ? x : undefined);
  }
  return ref.kind === "array" && ref.elem === "number" && d.groupNumbers
    ? d.listSortText(d.groupNumbers(x))
    : undefined;
}

/** How a column's value travels as JSON. */
function jsonKind(ref: ProjectedColumn): JsonKind {
  switch (ref.kind) {
    case "number":
      return isExactNumber(ref) ? "text" : "number";
    case "boolean":
    case "date":
    case "datetime":
      return ref.kind;
    case "links":
    case "array":
      return "json";
    default:
      return "text";
  }
}

/**
 * Groups first, then sorts, then insertion order, which `newestFirst`
 * turns round. Rows whose group values order alike but group apart (two
 * texts a collation calls equal, lists that start alike) are told apart
 * by their key, so each group's rows follow each other and a group
 * starts at one place only. The first rows of each group come in the order
 * they were chosen by: a group is then placed by what its rows share, a day
 * and not their instants, a number as it is shown and not as it is stored.
 *
 * On a client's table sorted by a column that is never empty, the rows that
 * hold the same value follow their key in the direction of the sort: the
 * column's index, which holds the key too on some engines, is then read
 * backwards for the greatest first as it is forwards for the least.
 */
function orderClause(
  prepared: Prepared,
  spec: Pick<ReadSpec, "groupBy" | "firstOfGroups" | "sort" | "newestFirst">,
): string {
  const parts: string[] = [];
  // A field orders the rows once, by the first level that names it: a
  // second one orders nothing more, and SQL Server refuses a term twice.
  // One that is blank on every row orders nothing either, and SQL Server
  // refuses a term it reads as a constant.
  const seen = new Set<string>();
  for (const group of spec.groupBy ?? []) {
    if (seen.has(group.column)) continue;
    const ref = lookupRef(prepared, group.column, "group");
    if (ref.blank) continue;
    const firsts = spec.firstOfGroups !== undefined;
    const day = firsts ? groupDaySql(prepared, ref, group.span) : undefined;
    if (day !== undefined) {
      parts.push(prepared.d.orderTerm(day, group.direction, group.emptyFirst));
      continue;
    }
    const shared = firsts ? groupOrderSql(prepared, ref) : undefined;
    const order = shared ?? orderSql(prepared, ref);
    const key = groupKeySql(prepared, ref);
    parts.push(prepared.d.orderTerm(order, group.direction, group.emptyFirst));
    // Where the key is the value itself, it already orders the rows (and
    // SQL Server refuses a term twice).
    if (key !== order) {
      parts.push(
        firsts ? groupMark(prepared, key) : prepared.d.groupKeyOrder(key),
      );
    }
    // A sort by the field itself still orders what its group holds as one.
    if (shared === undefined) seen.add(group.column);
  }
  const placed: SortDirection = spec.newestFirst ? "desc" : "asc";
  let made = placed;
  const keys = new Set(prepared.orderKeys);
  for (const sort of spec.sort ?? []) {
    if (seen.has(sort.column)) continue;
    const ref = lookupRef(prepared, sort.column, "sort");
    if (ref.blank) continue;
    const order = ref.ordered ?? orderSql(prepared, ref);
    parts.push(
      ref.neverEmpty
        ? `${order} ${sort.direction}`
        : prepared.d.orderTerm(order, sort.direction, sort.emptyFirst),
    );
    made = ref.neverEmpty ? sort.direction : placed;
    // Named twice, a key's column keeps MariaDB from its index.
    if (ref.orderKey) keys.delete(ref.orderKey);
    seen.add(sort.column);
  }
  for (const key of keys) parts.push(`q."${key}" ${made}`);
  return ` order by ${parts.join(", ")}`;
}

/**
 * An index that orders TableurDB's own rows as a read sorted first by one
 * field does (ADR 0195): that field's value as the read orders by it, in
 * its direction with empty cells last, then the place and the number.
 */
export type SortIndex = { column: string; direction: SortDirection };

/** The terms a view's rows are ordered by first: its first group, else its first sort. */
export function firstOrderTerm(order: {
  groupBy?: readonly GroupSpec[];
  sort?: readonly RowSort[];
}): RowSort | undefined {
  return order.groupBy?.[0] ?? order.sort?.[0];
}

/**
 * The index a read ordered first by `term` can walk in place of sorting
 * the table, or `undefined`: only on TableurDB's own tables, and only for
 * a field the read orders by its stored value, as the owner's
 * `tableurdb_create_sort_index` indexes it (a text by its first characters in
 * lowercase, empty as no value; a number, a date, an instant as they are; a
 * checkbox as 1 or 0). A choice orders by its options' order, a link by its first label, a
 * computed field by what it computes: those sort as before. It is read as
 * the table's owner sees it: a reader whose rules show a field on some
 * rows only orders by another expression, and sorts.
 *
 * So does a sort with empty cells first. The other direction's index, read
 * from its end, would give them so, and then sort every empty cell by its
 * place: where half the cells are empty, slower than sorting the table.
 */
export function sortIndexOf(
  catalog: EngineCatalog,
  term: RowSort,
): SortIndex | undefined {
  if (catalog.table.external || term.emptyFirst) return undefined;
  const prepared = prepare(
    {
      table: catalog.table,
      tables: catalog.tables,
      readable: catalog.readable,
    },
    { limit: 1 },
  );
  const ref = prepared.columns.get(term.column);
  if (!ref || ref.error !== undefined || ref.noCompare) return undefined;
  // The last change of chosen fields is under a name of its own (ADR 0274).
  const column = fieldStampOf(ref.column)?.column ?? ref.name;
  if (ref.sql !== `r.${quoteIdent(column)}`) return undefined;
  const x = refSql(ref.name);
  const order = orderSql(prepared, ref);
  const indexed =
    (ref.kind === "text" && order === sortedText(x)) ||
    (ref.kind === "boolean" &&
      order === `(case when ${x} then 1 else 0 end)`) ||
    ((ref.kind === "number" ||
      ref.kind === "date" ||
      ref.kind === "datetime") &&
      order === x);
  return indexed ? { column, direction: term.direction } : undefined;
}

/**
 * The client's columns whose index would give a view's rows in its order, in
 * place of a sort of the whole table at each page (ADR 0258), or `undefined`
 * where none would: a group, an empty cell to put last, a text, two
 * directions, a copy. Oracle sorts by its key whatever the index.
 */
export function clientSortIndexOf(
  catalog: EngineCatalog,
  order: { groupBy?: readonly GroupSpec[]; sort?: readonly RowSort[] },
): string[] | undefined {
  const { external } = catalog.table;
  if (!external || external.dialect === "oracle") return undefined;
  if (order.groupBy?.length || !order.sort?.length) return undefined;
  const prepared = prepare(catalog, { limit: 1 });
  const columns: string[] = [];
  for (const term of order.sort) {
    const ref = prepared.columns.get(term.column);
    const name = ref?.column.physical?.name;
    if (!ref?.neverEmpty || name === undefined) return undefined;
    if (term.direction !== order.sort[0]?.direction) return undefined;
    if (!columns.includes(name)) columns.push(name);
    // Nothing is left to order past a key: no two rows hold the same.
    if (external.key.length === 1 && external.key[0] === name) break;
  }
  return columns;
}

/** Aggregates whose result has the column's own precision. */
const EXACT_AGGREGATES = new Set([
  "sum",
  "avg",
  "median",
  "min",
  "max",
  "std_dev",
]);

/** Small bounded numbers stay JSON numbers; every other number is exact. */
const FLOAT_SAFE_TYPES = new Set(["rating", "duration", "autonumber"]);

function isComputed(ref: ProjectedColumn): boolean {
  const type = ref.column.fieldType;
  return type === "formula" || type === "lookup" || type === "rollup";
}

/**
 * The longest text a computed cell gives: five times the longest stored
 * cell. Past it the cell is empty and carries an error, so that one formula
 * cannot make a page too large to hold.
 */
export const MAX_COMPUTED_TEXT = ceilingOf("formula.computed_chars");

function boundsText(ref: ProjectedColumn): boolean {
  return isComputed(ref) && ref.kind === "text";
}

/** Whether a read holds a text a formula computes, which may be long. */
export function readsComputedText(page: {
  columns: readonly ProjectedColumn[];
}): boolean {
  return page.columns.some(boundsText);
}

function isExactNumber(ref: ProjectedColumn): boolean {
  return ref.kind === "number" && !FLOAT_SAFE_TYPES.has(ref.column.fieldType);
}

/**
 * An aggregate of exact numbers as its field reads: canonical for a
 * computed one, whose scale is the engine's; a stored one keeps its scale.
 */
function exactAggregateText(
  d: Prepared["d"],
  ref: ProjectedColumn,
  value: string,
  fn: AggregateItem["fn"],
): string {
  // A deviation is no number of the column's: it comes from a square root.
  if (fn === "std_dev" && d.floatFigure) return d.floatFigure(value);
  // Nor is the scale its engine sums it with.
  const widened =
    (fn === "sum" || fn === "avg") && summedSql(d, ref, value) !== value;
  return widened || readsCanonically(d, ref)
    ? d.computedText(value)
    : d.exactText(value);
}

/** What a column's sum and mean add up: on SQL Server, a wider decimal. */
function summedSql(d: SqlDialect, ref: ProjectedColumn, x: string): string {
  const physical = ref.column.physical;
  return physical && !isComputed(ref) ? (d.summed?.(x, physical) ?? x) : x;
}

/**
 * A computed number, one kept in a side table, or one whose type pads it:
 * written without the zeros, the same on every engine.
 */
function readsCanonically(d: Prepared["d"], ref: ProjectedColumn): boolean {
  const physical = ref.column.physical;
  return (
    isComputed(ref) ||
    physical?.side === true ||
    (physical !== undefined && d.readsCanonical?.(physical) === true)
  );
}

/** The key of a row's formula errors: field name to message (ADR 0036). */
export const ROW_ERRORS = "tableurdb_errors";

/** The key of a row's times of day: date field name to its time (ADR 0184). */
const ROW_TIMES = "tableurdb_times";

/** The time of day a row's date field holds as stored, when it was asked. */
export function rowTime(
  row: Readonly<Record<string, unknown>>,
  name: string,
): string | null {
  const times = row[ROW_TIMES];
  if (!times || typeof times !== "object") return null;
  const time = (times as Record<string, unknown>)[name];
  return typeof time === "string" ? time : null;
}

/** The key of a row's fields hidden on it: field name to "hidden" (ADR 0144). */
export const ROW_HIDDEN = "tableurdb_hidden";

/** Whether the reader sees a field on other rows but not on this one. */
export function rowHidden(
  row: Readonly<Record<string, unknown>>,
  name: string,
): boolean {
  const hidden = row[ROW_HIDDEN];
  return (
    !!hidden &&
    typeof hidden === "object" &&
    (hidden as Record<string, unknown>)[name] === "hidden"
  );
}

/** The message of the error a field's value is in a row, or null. */
export function rowError(
  row: Readonly<Record<string, unknown>>,
  name: string,
): string | null {
  const errors = row[ROW_ERRORS];
  if (!errors || typeof errors !== "object") return null;
  const message = (errors as Record<string, unknown>)[name];
  return typeof message === "string" ? message : null;
}

/** The column of `q` that holds the error of the `index`th column. */
function errorColumn(index: number): string {
  return `"tableurdb_e${String(index)}"`;
}

/** The column of `q` that says the `index`th column is hidden on a row. */
function hiddenColumn(index: number): string {
  return `"tableurdb_h${String(index)}"`;
}

function storedNumberColumn(index: number): string {
  return `"tableurdb_n${String(index)}"`;
}

/** The column of `q` that holds what the `index`th column's link compares. */
function linkColumn(index: number): string {
  return `"tableurdb_l${String(index)}"`;
}

/** The column of `q` that holds the `index`th part of the stable order. */
function orderKeyName(index: number): string {
  return `tableurdb_order_${String(index)}`;
}

/** The column of `q` that a sort by the `index`th column reads. */
function orderedColumn(index: number): string {
  return `"tableurdb_o${String(index)}"`;
}

function storedDayColumn(index: number): string {
  return `"tableurdb_d${String(index)}"`;
}

/**
 * The errors of a page's formulas, one object per row (ADR 0036): each
 * field whose value is an error, with its message. Absent when none of
 * the fields read can carry one.
 */
function errorsEntry(
  prepared: Prepared,
  names: readonly string[],
): readonly [string, string] | undefined {
  const order = [...prepared.columns.keys()];
  const d = prepared.d;
  const entries = names.flatMap((name) => {
    const ref = prepared.columns.get(name);
    if (!ref) return [];
    const own = ref.errorSql
      ? `q.${errorColumn(order.indexOf(name))}`
      : undefined;
    const tooLong = boundsText(ref)
      ? `(case when ${d.textLength(refSql(name))} > ${String(MAX_COMPUTED_TEXT)} then ${d.errorMessage("'Text too long'")} end)`
      : undefined;
    const message =
      own && tooLong ? `coalesce(${own}, ${tooLong})` : (own ?? tooLong);
    return message ? [[name, d.errorJson(message)] as const] : [];
  });
  if (entries.length === 0) return undefined;
  return [ROW_ERRORS, prepared.d.json(prepared.d.jsonObject(entries), "json")];
}

/**
 * The fields of a page hidden on each row, one object per row (ADR 0144):
 * each with "hidden". Absent when the reader sees every field on every
 * row they read.
 */
function hiddenEntry(
  prepared: Prepared,
  names: readonly string[],
): readonly [string, string] | undefined {
  const d = prepared.d;
  const entries = names.flatMap((name) => {
    const flag = prepared.columns.get(name)?.hiddenOn;
    return flag
      ? [
          [
            name,
            d.errorJson(
              `(case when ${flag} = 1 then ${d.errorMessage("'hidden'")} end)`,
            ),
          ] as const,
        ]
      : [];
  });
  if (entries.length === 0) return undefined;
  return [ROW_HIDDEN, d.json(d.jsonObject(entries), "json")];
}

/**
 * The stored floats of a page, coded for `withExactFloats`, which puts each
 * in its field: their engine has no decimal text that keeps them whole.
 */
function floatsEntry(
  prepared: Prepared,
  names: readonly string[],
): readonly [string, string] | undefined {
  const d = prepared.d;
  const entries = names.flatMap((name) => {
    const ref = prepared.columns.get(name);
    const physical = ref?.column.physical;
    if (!ref?.storedNumber || !physical || ref.kind !== "number") return [];
    const output = d.floatOutput?.(ref.storedNumber, physical);
    return output ? [[name, output] as const] : [];
  });
  if (entries.length === 0) return undefined;
  return [ROW_FLOATS, d.json(d.jsonObject(entries), "json")];
}

/**
 * The time of day each date field's stored value holds, one object per
 * row, for a seal (ADR 0184). Absent unless asked, or where no date field
 * reads its day out of a stored value.
 */
function timesEntry(
  prepared: Prepared,
  names: readonly string[],
): readonly [string, string] | undefined {
  if (!prepared.timeOfDay) return undefined;
  const d = prepared.d;
  const entries = names.flatMap((name) => {
    const ref = prepared.columns.get(name);
    const physical = ref?.column.physical;
    if (ref?.kind !== "date" || !ref.stored || !physical) return [];
    const text = d.storedTimeText?.(ref.stored, physical);
    return text ? [[name, text] as const] : [];
  });
  if (entries.length === 0) return undefined;
  return [ROW_TIMES, d.json(d.jsonObject(entries), "json")];
}

function projection(
  prepared: Prepared,
  fields: readonly string[] | undefined,
  place = false,
): string {
  const names = fields ?? [...prepared.columns.keys()];
  const d = prepared.d;
  const entries: Array<readonly [string, string]> = [
    ["id", `q."id"`],
    ["tableurdb_status", `q."tableurdb_status"`],
    // An exact decimal, as text (a JSON number would round a long one):
    // `rowAfter` hands it back as it came. TableurDB's tables are
    // PostgreSQL's.
    ...(place
      ? [
          [
            "tableurdb_place",
            d.json(`q."tableurdb_order_0"::text`, "text"),
          ] as const,
        ]
      : []),
  ];
  for (const field of SYSTEM_FIELDS) {
    const kind: JsonKind =
      field === "tableurdb_seq"
        ? "number"
        : field.endsWith("_at")
          ? "datetime"
          : "text";
    entries.push([field, d.json(`q."${field}"`, kind)]);
  }
  for (const name of names) {
    const ref = prepared.columns.get(name);
    if (!ref) {
      throw new AppError("unknown_column", name);
    }
    quoteIdent(name);
    // A JSON number would round through a float in the client: exact
    // numbers travel as decimal text (ADR 0023). A stored one keeps its
    // scale; a computed one reads canonical (14.5), the same everywhere,
    // as does one TableurDB keeps in a side table, whose scale is its own.
    const value = isExactNumber(ref)
      ? readsCanonically(d, ref)
        ? d.computedText(refSql(name))
        : d.exactText(refSql(name))
      : ref.kind === "array" && ref.elem === "number" && d.name === "postgres"
        ? // A list's numbers are computed: canonical, as on every engine.
          `array(select trim_scale(v)::text from unnest(${refSql(name)}) v)`
        : boundsText(ref)
          ? `(case when ${d.textLength(refSql(name))} <= ${String(MAX_COMPUTED_TEXT)} then ${refSql(name)} end)`
          : refSql(name);
    entries.push([name, d.json(value, jsonKind(ref))]);
  }
  const errors = errorsEntry(prepared, names);
  if (errors) entries.push(errors);
  const hidden = hiddenEntry(prepared, names);
  if (hidden) entries.push(hidden);
  const floats = floatsEntry(prepared, names);
  if (floats) entries.push(floats);
  const times = timesEntry(prepared, names);
  if (times) entries.push(times);
  return d.row(entries);
}

/** Page of rows, ordered by groups, then sorts, then insertion order. */
export function buildReadRows(
  catalog: EngineCatalog,
  spec: ReadSpec,
): ParameterizedSql & { columns: ProjectedColumn[] } {
  assertBounds(spec);
  const prepared = prepare(catalog, spec, { linked: true });
  const order = orderClause(prepared, spec);
  const page = prepared.d.limitOffset(spec.limit, spec.offset ?? 0, (value) =>
    prepared.params.bind(value),
  );
  const shown = projection(
    prepared,
    spec.fields,
    spec.place === true && !catalog.table.external,
  );
  const columns = [...prepared.columns.values()];
  const parts = {
    where: prepared.where,
    order,
    page,
    numbered: spec.firstOfGroups !== undefined,
  };
  const found = prepared.linked
    ? pageOnItsIds(prepared, prepared.linked, shown, parts)
    : pageOnItsKeys(prepared, shown, parts);
  if (found) return { ...found, columns };
  const rows = `${prepared.derived}${prepared.where}${order}${page}`;
  return {
    ...finish(
      prepared,
      `select ${shown} from ${
        prepared.d.name === "postgres" ? pageFirst(rows, order) : rows
      }`,
    ),
    columns,
  };
}

/**
 * The page's rows found first, as they are stored, then written out.
 * PostgreSQL writes a row out as it reads it, the rows a page skips
 * included: at the 500,000th row of a million, that was nine tenths of
 * the read. The page keeps its order, which a subquery does not promise.
 */
function pageFirst(rows: string, order: string): string {
  return `(select q.* from ${rows}) q${order}`;
}

/**
 * Throws what a read would refuse in `filter`, read alone under `check`,
 * and runs nothing: a row rule before it is kept, a request's own filter
 * before a view's joins it.
 */
export function checkFilter(
  catalog: EngineCatalog,
  filter: FilterGroup,
  check: FilterCheck,
  me?: string,
): void {
  prepare(catalog, { filter, filterCheck: check, me, limit: 1 });
}

export function buildCountRows(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit">,
): ParameterizedSql {
  const prepared = prepare(catalog, { ...spec, limit: 1 });
  return finish(
    prepared,
    `select ${prepared.d.count("count(*)")} as "total" from ${prepared.derived}${prepared.where}`,
  );
}

/**
 * The ids of every row a read keeps, in its order: what a table read whole in
 * the order of its groups and sorts goes by, a page of ids at a time, from a
 * cursor (`rowCursor`). Its rows are sorted once; pages counted by an offset
 * sort them again for each.
 */
export function buildRowOrder(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit" | "offset" | "after" | "place">,
): ParameterizedSql {
  const prepared = prepare(catalog, { ...spec, limit: 1 });
  return finish(
    prepared,
    `select q."id" from ${prepared.derived}${prepared.where}${orderClause(prepared, spec)}`,
  );
}

/**
 * How many rows a read gives before one of them, in its order: where a view
 * is scrolled to for the row to be in sight. Null for a row the read does
 * not keep. It numbers every row the read keeps.
 */
export function buildRowPlace(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit" | "offset" | "after" | "place">,
  rowId: string,
): ParameterizedSql {
  const prepared = prepare(catalog, { ...spec, limit: 1 });
  const numbered = `select q."id" as "id", row_number() over (${orderClause(prepared, spec).trim()}) as "rn" from ${prepared.derived}${prepared.where}`;
  const wanted = prepared.params.bind(rowId);
  return finish(
    prepared,
    `select ${prepared.d.count(`(min(p."rn") - 1)`)} as "before" from (${numbered}) p where p."id" = ${wanted}${catalog.table.external ? "" : "::uuid"}`,
  );
}

/** The statements of a cursor over TableurDB's rows, in one transaction. */
export function rowCursor(name: string): {
  open: (rows: ParameterizedSql) => ParameterizedSql;
  next: ParameterizedSql;
  close: ParameterizedSql;
} {
  const cursor = quoteIdent(name);
  return {
    open: (rows) => ({
      text: `declare ${cursor} no scroll cursor for ${rows.text}`,
      values: rows.values,
    }),
    next: {
      text: `fetch forward ${String(MAX_READ_LIMIT)} from ${cursor}`,
      values: [],
    },
    close: { text: `close ${cursor}`, values: [] },
  };
}

/**
 * Row counts for every level of the grouping, as one grouping-sets query.
 * Each output row carries `k0…kN` (JSON keys), `depth`, and `count`. With
 * `starts`, also where the group's rows begin in the read's order
 * (`start`, from 0) and how far they reach (`span`, equal to `count` when
 * they follow each other), ordered by `start`: a grid lays its group
 * headers out from them before it reads the rows. That numbers every row
 * of the view, so only the grid's first page asks for it.
 */
export function buildGroupCounts(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit">,
  options: { starts?: boolean } = {},
): ParameterizedSql | null {
  const groups = spec.groupBy ?? [];
  if (groups.length === 0) {
    return null;
  }
  if (groups.length > MAX_LEVELS) {
    throw new AppError("invalid_group");
  }
  const prepared = prepare(catalog, { ...spec, limit: 1 });
  const keys: string[] = [];
  for (const [index, group] of groups.entries()) {
    const ref = lookupRef(prepared, group.column, "group");
    keys.push(`${groupKeySql(prepared, ref)} as "k${index}"`);
  }
  const starts = options.starts === true;
  if (starts) {
    keys.push(
      `row_number() over (${orderClause(prepared, spec).trim()}) as "rn"`,
    );
  }
  return finish(
    prepared,
    prepared.d.groupCounts({
      keys: groups.length,
      source: `select ${keys.join(", ")} from ${prepared.derived}${prepared.where}`,
      limit: MAX_GROUPS,
      starts,
      bind: (value) => prepared.params.bind(value),
    }),
  );
}

/** The groups a chart or a pivot table is made of, and their figure. */
type GroupedRead = {
  groups: readonly string[];
  item: AggregateItem;
  /**
   * For the group at the same place, the span its dates are grouped by: a
   * month's rows together, named by the month's first day.
   */
  spans?: ReadonlyArray<DateSpan | undefined>;
};

/** A figure of each group: how it is computed, and written in a result. */
type GroupFigure = {
  sql: string;
  kind: JsonKind;
  /** The figure as it is written: a number, exact ones as text. */
  written: (sql: string) => string;
};

/** What every read of groups starts from: their keys, and their figures. */
function groupedRead(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit" | "groupBy">,
  input: Omit<GroupedRead, "item"> & { items: readonly AggregateItem[] },
  most: number,
) {
  if (input.groups.length === 0 || input.groups.length > most) {
    throw new AppError("invalid_group");
  }
  if (input.items.some((item) => item.fn === "median")) {
    throw new AppError("invalid_aggregate");
  }
  const prepared = prepare(catalog, { ...spec, limit: 1 });
  const d = prepared.d;
  const groups = input.groups.map((name) => lookupRef(prepared, name, "group"));
  const read = new Set(
    groups.map(
      (group, index) =>
        `${groupKeySql(prepared, group, input.spans?.[index])} as "k${String(index)}"`,
    ),
  );
  const names = [...new Set(input.items.map((item) => item.column))];
  const figures = input.items.map((item): GroupFigure => {
    const measured = prepared.columns.get(item.column);
    if (!measured) throw new AppError("unknown_column", item.column);
    const at = String(names.indexOf(item.column));
    // Beside the groups' keys a field measured takes a name no field has:
    // under its own, one called `k0` would be read as a key.
    const ref = { ...measured, name: `tableurdb_measured${at}` };
    read.add(`${refSql(measured.name)} as ${quoteIdent(ref.name)}`);
    if (ref.unread) read.add(ref.unread);
    const emptiness = emptinessFirst(d, measured, item.fn);
    const empty = `"tableurdb_empty${at}"`;
    if (emptiness) read.add(`${emptiness} as ${empty}`);
    // A sum, mean, or extreme of exact numbers is exact too (ADR 0023).
    const exact = EXACT_AGGREGATES.has(item.fn) && isExactNumber(ref);
    const kind: JsonKind = exact
      ? "text"
      : (item.fn === "earliest" || item.fn === "latest") &&
          (ref.kind === "date" || ref.kind === "datetime")
        ? ref.kind
        : "number";
    return {
      sql: emptiness
        ? aggregateSql(d, ref, item.fn, "", `(${empty} = 1)`)
        : aggregateSql(d, ref, item.fn, ""),
      kind,
      written: (sql) =>
        d.json(exact ? exactAggregateText(d, ref, sql, item.fn) : sql, kind),
    };
  });
  return {
    prepared,
    d,
    groups,
    figures,
    source: (...more: string[]) =>
      `select ${[...read, ...more].join(", ")} from ${prepared.derived}${prepared.where}`,
  };
}

/** The same, of the one figure a chart or a pivot table reads. */
function oneFigure(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit" | "groupBy">,
  { item, ...input }: GroupedRead,
  /** A second one, of the same groups. */
  more?: AggregateItem,
) {
  const { figures, groups, ...read } = groupedRead(
    catalog,
    spec,
    { ...input, items: more ? [item, more] : [item] },
    CHART_GROUPS,
  );
  const [first] = groups;
  const [figure, second] = figures;
  if (!first || !figure) throw new AppError("invalid_group");
  return { ...read, first, figure, second };
}

/** Whether a field's groups are dates: past a limit, the latest are kept. */
function groupsByDate(ref: ProjectedColumn): boolean {
  return ref.kind === "date" || ref.kind === "datetime";
}

/** `k0…` of `alias`, as a result gives them. */
function groupKeyEntries(
  d: SqlDialect,
  keys: number,
  alias: string,
): Array<readonly [string, string]> {
  return groupKeyNames(keys).map((key, index) => [
    `k${String(index)}`,
    d.groupKeyValue(`${alias}.${key}`),
  ]);
}

/**
 * One aggregate per group of up to two fields, computed where the rows
 * live (a pivot table's cells and totals): `k0`, `k1`, and `a0` per group.
 * The median, which reads each group's rows again, is not one of them.
 * They come in the order of their keys, the latest dates first: past the
 * limit, a table by month lacks its oldest months. One more than `MAX_GROUPS`
 * may be asked for, which says whether there are others.
 */
export function buildGroupAggregates(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit" | "groupBy">,
  input: GroupedRead & { limit?: number },
): ParameterizedSql {
  const { prepared, d, first, figure, source } = oneFigure(
    catalog,
    spec,
    input,
  );
  const keys = input.groups.length;
  const grouped = d.groupedRows({
    keys,
    source: source(),
    figures: `${figure.sql} as "a0"`,
  });
  const order = groupKeyNames(keys).map((key, index) => {
    const by = d.groupKeyOrder(`g2.${key}`);
    return index === 0 && groupsByDate(first)
      ? `(case when ${by} is null then 0 else 1 end), ${by} desc`
      : by;
  });
  const limit = Math.min(input.limit ?? MAX_GROUPS, MAX_GROUPS + 1);
  return finish(
    prepared,
    `select ${d.row([
      ...groupKeyEntries(d, keys, "g2"),
      ["a0", figure.written(`g2."a0"`)],
    ])} from (${grouped}) g2 order by ${order.join(", ")}${d.limitOffset(limit, 0, (value) => prepared.params.bind(value))}`,
  );
}

/** A figure whose groups add up to the whole's. */
const ADDS_UP: ReadonlySet<string> = new Set<AggregateFn>([
  "count_all",
  "count_empty",
  "count_filled",
  "sum",
  "checked",
  "unchecked",
]);

/** Whether a figure of several groups is the sum of theirs. */
export function aggregateAddsUp(fn: string): boolean {
  return ADDS_UP.has(fn);
}

/** The series a chart draws, at most: past them, the smallest are one. */
export const MAX_CHART_SERIES = ceilingOf("chart.series");

/**
 * The groups a chart draws, chosen where the rows live among all of them
 * (`rankedGroups`): by their value, greatest first, or in the field's own
 * order, of which a chart of dates keeps the latest. A row per group:
 *
 * - `k0` and `k1`, its keys, and `a0`, its figure;
 * - `p0`, its category's place, and `p1`, its series': past
 *   `MAX_CHART_SERIES`, all the others together;
 * - `n0` and `n1`, how many categories and series there are, and `t0`,
 *   the figure of them all when it adds up;
 * - `a1`, the figure of `second`, when there is one: it follows the groups
 *   the first one chose, and is for a chart without series, whose smallest
 *   it could not be added up with.
 *
 * In the field's own order more categories are read than `limit`: a
 * reader sorts names as they read them (people's, digits by their value),
 * which no engine does.
 */
export function buildChartGroups(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit" | "groupBy">,
  input: GroupedRead & {
    byValue: boolean;
    limit: number;
    second?: AggregateItem | undefined;
  },
): ParameterizedSql {
  const keys = input.groups.length;
  if (input.second && keys !== 1) throw new AppError("invalid_group");
  const { prepared, d, first, figure, second, source } = oneFigure(
    catalog,
    spec,
    input,
    input.second,
  );
  const order = input.byValue
    ? "value"
    : groupsByDate(first)
      ? "latest"
      : "own";
  // A date weighs nothing: its groups are told apart by their rows.
  const weight =
    figure.kind === "number" || figure.kind === "text"
      ? figure.sql
      : "count(*)";
  const ranked = rankedGroups(d, {
    grouped: d.groupedRows({
      keys,
      source: source(`${orderSql(prepared, first)} as "s0"`),
      figures: [
        `${figure.sql} as "r0"`,
        `${weight} as "v0"`,
        `min("s0") as "b0"`,
        ...(second ? [`${second.sql} as "r1"`] : []),
      ].join(", "),
    }),
    two: keys === 2,
    addsUp: aggregateAddsUp(input.item.fn),
    order,
    categories:
      order === "own"
        ? Math.floor(MAX_GROUPS / (keys === 2 ? MAX_CHART_SERIES + 1 : 1))
        : Math.min(input.limit, MAX_GROUPS),
    series: MAX_CHART_SERIES,
  });
  const number = (name: string): readonly [string, string] => [
    name,
    d.json(`g5."${name}"`, "number"),
  ];
  return finish(
    prepared,
    `select ${d.row([
      ...groupKeyEntries(d, keys, "g5"),
      ["a0", figure.written(`g5."a0"`)],
      ...(second ? [["a1", second.written(`g5."r1"`)] as const] : []),
      number("p0"),
      number("p1"),
      number("n0"),
      number("n1"),
      number("t0"),
    ])} from (${ranked}) g5 order by g5."p0", g5."p1"`,
  );
}

/** What orders a summary: one of its groups' keys, or one of its figures. */
export type SummaryOrder = {
  of: "group" | "figure";
  /** Its place among the groups, or among the figures. */
  index: number;
  direction: "asc" | "desc";
  /** The empty one before the others: last when absent. */
  emptyFirst?: boolean | undefined;
};

/** The figures a summary gives of each group, at most. */
export const MAX_SUMMARY_FIGURES = ceilingOf("summary.figures");

/**
 * Several figures of each group, in one statement: what a program asks of a
 * table in place of its rows, and what a grouped grid says of a level of its
 * groups. A row per group: `k0…kN`, its keys, `a0…aN`, its figures, and `n`,
 * how many groups there are, those past the page included.
 *
 * The groups come in the order asked, then in their fields' own: a page
 * that starts where the one before ended skips none and repeats none. What
 * has no value comes last, whichever way it is ordered.
 */
export function buildSummary(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit" | "groupBy">,
  input: Omit<GroupedRead, "item"> & {
    items: readonly AggregateItem[];
    order: readonly SummaryOrder[];
    limit: number;
    offset: number;
  },
): ParameterizedSql {
  if (input.items.length === 0 || input.items.length > MAX_SUMMARY_FIGURES) {
    throw new AppError("invalid_aggregate");
  }
  assertBounds({ limit: input.limit, offset: input.offset });
  const { prepared, d, groups, figures, source } = groupedRead(
    catalog,
    spec,
    input,
    MAX_LEVELS,
  );
  const keys = groupKeyNames(groups.length);
  // Rows of one group are alike to their field's order, but those of a
  // period: a date's key, the period's first day, orders its group itself.
  const ownOrder = groups.map((group, index) =>
    groupsByDate(group) ? undefined : `"s${String(index)}"`,
  );
  const grouped = d.groupedRows({
    keys: groups.length,
    source: source(
      ...groups.flatMap((group, index) => {
        const name = ownOrder[index];
        return name ? [`${orderSql(prepared, group)} as ${name}`] : [];
      }),
    ),
    figures: [
      ...figures.map((figure, index) => `${figure.sql} as "a${String(index)}"`),
      ...ownOrder.flatMap((name, index) =>
        name ? [`min(${name}) as "b${String(index)}"`] : [],
      ),
    ].join(", "),
  });
  const order = new Map<string, readonly string[]>();
  for (const { of, index, direction, emptyFirst } of [
    ...input.order,
    ...groups.map((_, at): SummaryOrder => ({
      of: "group",
      index: at,
      direction: "asc",
    })),
  ]) {
    const key = keys[index];
    const values =
      of === "figure"
        ? index < figures.length && [`g3."a${String(index)}"`]
        : key !== undefined && [
            ...(ownOrder[index] ? [`g3."b${String(index)}"`] : []),
            // Two keys their field orders alike are told apart by themselves.
            d.groupKeyOrder(`g3.${key}`),
          ];
    if (!values) throw new AppError("invalid_arguments");
    const [value = ""] = values;
    // An engine refuses an order that names a term twice.
    if (order.has(value)) continue;
    order.set(value, [
      `(case when ${value} is null then ${emptyFirst ? "0 else 1" : "1 else 0"} end)`,
      ...values.map((term) => `${term} ${direction}`),
    ]);
  }
  return finish(
    prepared,
    `select ${d.row([
      ...groupKeyEntries(d, keys.length, "g3"),
      ...figures.map((figure, index): readonly [string, string] => {
        const name = `a${String(index)}`;
        return [name, figure.written(`g3."${name}"`)];
      }),
      ["n", d.json(`g3."n"`, "number")],
    ])} from (select g2.*, count(*) over () as "n" from (${grouped}) g2) g3 order by ${[...order.values()].flat().join(", ")}${d.limitOffset(input.limit, input.offset, (value) => prepared.params.bind(value))}`,
  );
}

/** The most bins a histogram has: as many as a chart shows categories. */
export const MAX_HISTOGRAM_BINS = ceilingOf("chart.histogram_bins");

/**
 * The rows counted in equal bins of a number field, where the rows live:
 * `k0`, a bin's place from 0, and `a0`, its rows. `lo` and `hi` are the
 * least and the greatest value of the same rows, read before. A value on
 * the line between two bins goes to the upper one, and the greatest to
 * the last; rows without a value are left out. When every value is the
 * same, they all count in the first bin.
 */
export function buildHistogram(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit" | "groupBy">,
  input: { column: string; lo: number; hi: number; bins: number },
): ParameterizedSql {
  if (
    !Number.isFinite(input.lo) ||
    !Number.isFinite(input.hi) ||
    input.lo > input.hi ||
    !Number.isInteger(input.bins) ||
    input.bins < 2 ||
    input.bins > MAX_HISTOGRAM_BINS
  ) {
    throw new AppError("invalid_arguments");
  }
  const prepared = prepare(catalog, { ...spec, limit: 1 });
  const d = prepared.d;
  const { place, held } = binSql(d, prepared.columns, prepared.params, input);
  // The key has the shape of any other group's: each engine reads it so.
  const bucket = d.groupKey(place, "number");
  const where =
    prepared.where.length > 0
      ? `${prepared.where} and ${held}`
      : ` where ${held}`;
  return finish(
    prepared,
    `select ${d.row([
      ...groupKeyEntries(d, 1, "g2"),
      ["a0", d.json(`g2."a0"`, "number")],
    ])} from (${d.groupedRows({
      keys: 1,
      source: `select ${bucket} as "k0" from ${prepared.derived}${where}`,
      figures: `count(*) as "a0"`,
    })}) g2`,
  );
}

export const AGGREGATE_FNS = [
  "count_all",
  "count_empty",
  "count_filled",
  "count_unique",
  "percent_empty",
  "percent_filled",
  "percent_unique",
  "sum",
  "avg",
  "median",
  "min",
  "max",
  "std_dev",
  "earliest",
  "latest",
  "date_range_days",
  "checked",
  "unchecked",
  "percent_checked",
  "percent_unchecked",
] as const;

export type AggregateFn = (typeof AGGREGATE_FNS)[number];

const COMMON_AGGREGATES: AggregateFn[] = [
  "count_all",
  "count_empty",
  "count_filled",
  "count_unique",
  "percent_empty",
  "percent_filled",
  "percent_unique",
];

export function aggregateFunctionsFor(
  kind: FilterKind,
): readonly AggregateFn[] {
  switch (kind) {
    case "number":
      return [
        ...COMMON_AGGREGATES,
        "sum",
        "avg",
        "median",
        "min",
        "max",
        "std_dev",
      ];
    case "date":
    case "datetime":
      return [...COMMON_AGGREGATES, "earliest", "latest", "date_range_days"];
    case "boolean":
      return [
        "count_all",
        "checked",
        "unchecked",
        "percent_checked",
        "percent_unchecked",
      ];
    default:
      return COMMON_AGGREGATES;
  }
}

/** The figures that tell values apart, which a large object cannot do. */
const COUNTS_DISTINCT: ReadonlySet<AggregateFn> = new Set([
  "count_unique",
  "percent_unique",
]);

/**
 * The figures a field offers, as its engine holds it. Lists that make no
 * group (Oracle's) are told apart by no figure either.
 */
export function aggregatesOfField(field: {
  kind: FilterKind;
  noCompare?: boolean;
  noGroup?: boolean;
}): readonly AggregateFn[] {
  const all = aggregateFunctionsFor(field.kind);
  return field.noCompare || (LISTS.has(field.kind) && field.noGroup)
    ? all.filter((fn) => !COUNTS_DISTINCT.has(fn))
    : all;
}

/** The figures that count, which read zero where there is no row. */
const COUNTS: ReadonlySet<string> = new Set<AggregateFn>([
  "count_all",
  "count_empty",
  "count_filled",
  "count_unique",
  "checked",
  "unchecked",
]);

/** What a figure reads where there is no row: none counted, or nothing. */
export function aggregateOfNothing(fn: string): 0 | null {
  return COUNTS.has(fn) ? 0 : null;
}

/**
 * The figures a field offers group by group: the median reads each group's
 * rows again, and is not one of them.
 */
export function aggregatesByGroup(
  field: Parameters<typeof aggregatesOfField>[0],
): readonly AggregateFn[] {
  return aggregatesOfField(field).filter((fn) => fn !== "median");
}

export const aggregateItemSchema = z.object({
  column: columnNameSchema,
  fn: z.enum(AGGREGATE_FNS),
});

export type AggregateItem = z.infer<typeof aggregateItemSchema>;

/** Figures that count rows, which a value no read can hold still fills. */
const COUNTS_ROWS: ReadonlySet<AggregateFn> = new Set([
  "count_all",
  "count_empty",
  "count_filled",
  "percent_empty",
  "percent_filled",
]);

/**
 * Whether a list is empty is told by a subquery over it, which is read as a
 * column of the rows, before they are aggregated: T-SQL aggregates no
 * expression that holds one (error 130), MySQL finds no column of the rows
 * from inside it once they are grouped (error 1054), and the figures of one
 * field would each work it out again.
 */
function emptinessFirst(
  d: SqlDialect,
  ref: ProjectedColumn,
  fn: AggregateFn,
): string | null {
  if (fn === "count_all") return null;
  const empty = emptySql(ref, d);
  return empty.includes("(select ")
    ? `(case when ${empty} then 1 else 0 end)`
    : null;
}

/**
 * A figure over the rows. One that needs a value a read cannot hold is
 * left empty, as one too large for the database is: leaving that value
 * out would show a wrong total with nothing to say so.
 */
function aggregateSql(
  d: SqlDialect,
  ref: ProjectedColumn,
  fn: AggregateFn,
  source: string,
  empty = emptySql(ref, d),
): string {
  const figure = figureSql(d, ref, fn, source, empty);
  return ref.unread && !COUNTS_ROWS.has(fn)
    ? `(case when count(${ref.unread}) = 0 then ${figure} end)`
    : figure;
}

function figureSql(
  d: SqlDialect,
  ref: ProjectedColumn,
  fn: AggregateFn,
  /** The rows aggregated, for what needs them again (the median). */
  source: string,
  empty: string,
): string {
  if (!aggregateFunctionsFor(ref.kind).includes(fn)) {
    throw new AppError("invalid_aggregate");
  }
  if (
    COUNTS_DISTINCT.has(fn) &&
    (ref.noCompare || (LISTS.has(ref.kind) && !groupable(ref, d)))
  ) {
    throw new AppError("not_comparable", ref.column.label);
  }
  const x = refSql(ref.name);
  const summed = summedSql(d, ref, x);
  const unchecked = d.cond(`coalesce(${x}, ${d.boolLiteral(false)})`);
  const percent = (count: string): string =>
    `round(100.0 * (${count}) / nullif(count(*), 0), 2)`;
  // A distinct count over the filled values: PostgreSQL filters the
  // aggregate, others leave the empty ones out with a case, and tell two
  // texts apart as a group does, whatever the column's collation folds.
  const distinctFilled =
    d.name === "postgres"
      ? `count(distinct ${x}) filter (where not ${empty})`
      : `count(distinct case when not ${empty} then ${ref.kind === "text" ? d.exactTextKey(x, ref.column.physical) : x} end)`;
  switch (fn) {
    case "count_all":
      return "count(*)";
    case "count_empty":
      return d.countWhere(empty);
    case "count_filled":
      return d.countWhere(`not ${empty}`);
    case "count_unique":
      return distinctFilled;
    case "percent_empty":
      return percent(d.countWhere(empty));
    case "percent_filled":
      return percent(d.countWhere(`not ${empty}`));
    case "percent_unique":
      return percent(distinctFilled);
    case "sum":
      return `sum(${summed})`;
    case "avg":
      return `avg(${summed})`;
    case "median":
      return d.median(x, source);
    case "min":
    case "earliest":
      return `min(${x})`;
    case "max":
    case "latest":
      return `max(${x})`;
    case "std_dev":
      return d.stddev(x);
    case "date_range_days":
      return ref.kind === "date"
        ? d.daysBetween(`max(${x})`, `min(${x})`)
        : `round(${d.secondsBetween(`max(${x})`, `min(${x})`)} / 86400, 2)`;
    case "checked":
      return d.countWhere(d.cond(x));
    case "unchecked":
      return d.countWhere(`not ${unchecked}`);
    case "percent_checked":
      return percent(d.countWhere(d.cond(x)));
    case "percent_unchecked":
      return percent(d.countWhere(`not ${unchecked}`));
  }
}

/** One row with `a0…aN`, the requested aggregates over the filtered rows. */
export function buildAggregates(
  catalog: EngineCatalog,
  spec: Omit<ReadSpec, "limit">,
  items: readonly AggregateItem[],
): ParameterizedSql {
  if (items.length === 0 || items.length > 60) {
    throw new AppError("invalid_aggregate");
  }
  const prepared = prepare(catalog, { ...spec, limit: 1 });
  const d = prepared.d;
  // Each aggregate is computed in a derived table, and only its result is
  // made JSON: T-SQL evaluates `count(*)` inside FOR JSON's subquery once
  // per outer row, over that subquery's single row (always 1).
  const applied = new Map<string, string>();
  const emptyOf = (
    ref: ProjectedColumn,
    fn: AggregateFn,
  ): string | undefined => {
    // Of every row together, the others take the subquery where it stands.
    const first = d.name === "sqlserver" && emptinessFirst(d, ref, fn);
    if (!first) return undefined;
    const alias = `e_${ref.name}`;
    applied.set(
      ref.name,
      ` cross apply (select ${first} as v) ${quoteIdent(alias)}`,
    );
    return `(${quoteIdent(alias)}.v = 1)`;
  };
  const values = items.map(
    (item, index): { name: string; sql: string; kind: JsonKind } => {
      const ref = prepared.columns.get(item.column);
      if (!ref) {
        throw new AppError("unknown_column", item.column);
      }
      const value = aggregateSql(
        d,
        ref,
        item.fn,
        `${prepared.derived}${prepared.where}`,
        emptyOf(ref, item.fn),
      );
      const name = `a${String(index)}`;
      // A sum, mean, or extreme of exact numbers is exact too (ADR 0023).
      if (EXACT_AGGREGATES.has(item.fn) && isExactNumber(ref)) {
        return {
          name,
          sql: exactAggregateText(d, ref, value, item.fn),
          kind: "text",
        };
      }
      const kind: JsonKind =
        (item.fn === "earliest" || item.fn === "latest") &&
        (ref.kind === "date" || ref.kind === "datetime")
          ? ref.kind
          : "number";
      return { name, sql: value, kind };
    },
  );
  const inner = values
    .map((value) => `${value.sql} as "${value.name}"`)
    .join(", ");
  const entries = values.map((value): readonly [string, string] => [
    value.name,
    d.json(`a."${value.name}"`, value.kind),
  ]);
  return finish(
    prepared,
    `select ${d.row(entries)} from (select ${inner} from ${prepared.derived}${[...applied.values()].join("")}${prepared.where}) a`,
  );
}

/**
 * The table's fields whose values are keys, people's or files', each with
 * the table that keeps them: its own, or the one a lookup or a rollup
 * brings them from. One that brings a field hidden from the reader holds
 * none for them.
 */
export function fieldsHolding(
  catalog: EngineCatalog,
  keys: HeldKeys,
): ReadonlyMap<string, string> {
  return new Map(
    catalog.table.columns.flatMap((column) => {
      const held = heldIn(catalog, column);
      return held?.keys === keys && !bringsHidden(catalog, column)
        ? [[column.name, held.table] as const]
        : [];
    }),
  );
}

/** Kind of each column as reads see it, for clients choosing operators and renderers. */
export function describeColumns(catalog: EngineCatalog): Array<{
  name: string;
  kind: FilterKind;
  elem?: ScalarKind;
  error?: string;
  cause?: { code: ErrorCode; detail?: string };
  limits?: SourceLimit[];
  duration?: string;
  /** The format of the numbers a lookup or a rollup brings: its target's. */
  numberFormat?: ColumnConfig["number"];
  /** The format of the dates a lookup or a rollup brings: its target's. */
  dateFormat?: ColumnConfig["date"];
  /** The zone its dates and times are read in, when it keeps its own. */
  ownZone?: string;
  /** Set when rows cannot be grouped by the field. */
  noGroup?: true;
  /** Set when its engine cannot sort it or compare its whole value. */
  noCompare?: true;
}> {
  const prepared = prepare(catalog, { limit: 1 });
  return [...prepared.columns.values()].map((ref) => ({
    name: ref.name,
    kind: ref.kind,
    ...(ref.elem ? { elem: ref.elem } : {}),
    ...(ref.error ? { error: ref.error } : {}),
    ...(ref.cause ? { cause: ref.cause } : {}),
    ...(ref.limits ? { limits: ref.limits } : {}),
    ...(ref.duration ? { duration: ref.duration } : {}),
    ...(ref.numberFormat ? { numberFormat: ref.numberFormat } : {}),
    ...(ref.dateFormat ? { dateFormat: ref.dateFormat } : {}),
    ...(ref.ownZone === undefined ? {} : { ownZone: ref.ownZone }),
    ...(groupable(ref, prepared.d) && !ref.noCompare
      ? {}
      : { noGroup: true as const }),
    ...(ref.noCompare ? { noCompare: true as const } : {}),
  }));
}
