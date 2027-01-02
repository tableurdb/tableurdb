import type { ColumnConfig } from "../field-config";
import type { FieldType } from "../field-types";
import type { FilterGroup } from "../filter";
import type { Permission } from "../rbac";
import type { RowState } from "../state-words";
import type { WeekStart } from "../week";

/**
 * How a link column reaches its rows. `forward` columns own the foreign
 * key (one-to-many) or the left side of the junction; `inverse` columns are
 * the other end of a two-way link.
 */
export type EngineRelation = {
  kind: "one_to_many" | "many_to_many";
  direction: "forward" | "inverse";
  /** Table whose rows this column lists. */
  targetTableId: string;
  /**
   * One-to-many: the foreign-key column as stored, on the table that holds
   * it: the forward side's own, or the target's for an inverse link.
   */
  fkColumn?: string;
  /** Many-to-many: the physical junction table. */
  junction?: string;
};

export type EngineColumn = {
  id: string;
  name: string;
  label: string;
  fieldType: FieldType;
  config: ColumnConfig;
  relation?: EngineRelation;
  /**
   * A client's column (ADR 0006): its name and type where it is stored. It
   * reads in the field's own SQL type, so every operator works on it.
   */
  physical?: PhysicalColumn;
  /** What is written in it was already there (`givingBack`). */
  givesBack?: true;
};

export type PhysicalColumn = {
  name: string;
  /** The engine's own name of the type, such as `numeric(12,2)`. */
  type: string;
  /** The source's time zone: a date and time without one is read in it. */
  zone: string;
  /**
   * A field TableurDB added (ADR 0032): stored in the table's side table,
   * in the side schema of the client's database, not in the client's.
   */
  side?: boolean;
  /**
   * A field TableurDB added with no side schema (ADR 0046): values live
   * in the control plane and are merged after the client read.
   */
  controlPlane?: boolean;
  /**
   * Not in the copy a synced table reads (ADR 0034): a field added since
   * the last refresh. It reads empty until the next one.
   */
  missing?: boolean;
  /** Declared never empty: a sort by it has no empty cells to put last. */
  neverEmpty?: boolean;
};

/**
 * Where a table's rows live (ADR 0002): a physical table in TableurDB's
 * database, or a table or view in a client's database.
 */
type TableStorage = "native" | "external";

/** A table or view of a client's database (ADR 0006). */
export type ExternalRelation = {
  sourceId: string;
  /** The engine the source runs, whose SQL reads compile to. */
  dialect: "postgres" | "mysql" | "mariadb" | "sqlserver" | "oracle";
  schema: string;
  name: string;
  /** The primary key's columns, as stored; empty for a view without one. */
  key: readonly string[];
  /**
   * Without a key for now, until what is kept for its rows is found under the
   * one they have (ADR 0314): nothing more is kept for them meanwhile.
   */
  held?: true;
  /**
   * Its source's secret, 32 hexadecimal digits, which keys the digest that
   * names a row without a key: never shown.
   */
  contentSecret?: string;
  /** The side table of the fields TableurDB added, keyed like this one. */
  side?: { schema: string; name: string };
  /**
   * Read from its copy in TableurDB's database (ADR 0034): `schema` and
   * `name` are the copy's, `dialect` PostgreSQL, and a row's id is the one
   * the client's table gave it, kept in `tableurdb_id`.
   */
  synced?: boolean;
  /**
   * SQL Server's Change Tracking watches it (ADR 0031): TableurDB's own
   * writes leave their mark there, so a check tells only the others'.
   */
  tracked?: boolean;
};

export type EngineTable = {
  id: string;
  storage: TableStorage;
  physicalName: string;
  /** Set for an external table: where its rows are, and their key. */
  external?: ExternalRelation;
  columns: readonly EngineColumn[];
  /** Column whose value labels this table's rows in links. */
  primaryColumn?: string;
  /**
   * The rows' states in the table's circuit, in its order: a field of the
   * row's state sorts by them (ADR 0133), and is written by their words.
   */
  states?: readonly RowState[];
  /**
   * The version of the server that reads the rows (`16.4` is `[16, 4]`):
   * the client's for a table read live, TableurDB's otherwise. Unknown
   * when absent, and then taken as recent enough.
   */
  serverVersion?: readonly number[];
};

/**
 * Field and row rules of one reader. Absent for a privileged read (an owner,
 * or a reader without rules). The read engine enforces it everywhere a table
 * is read: the page, formulas, links, lookups, rollups, filters, sorts,
 * search, groups, and aggregates.
 */
export type EngineAccess = {
  /** True when the reader may not see the field: its value compiles to empty. */
  hidden: (tableId: string, columnName: string) => boolean;
  /** True when the reader may see the field but not change it. */
  readOnly: (tableId: string, columnName: string) => boolean;
  /**
   * Rows of the table the reader may see, or, given an act, may act on
   * (ADR 0131); undefined for every row.
   */
  rowFilter: (tableId: string, act?: Permission) => FilterGroup | undefined;
  /**
   * The rows on which a field the reader sees somewhere is shown, when
   * not every row they read (ADR 0144): its value compiles to empty on
   * the others. Undefined, or absent, for every row read.
   */
  shownOn?: (tableId: string, columnName: string) => FilterGroup | undefined;
  /**
   * True when a rule keeps some of the table's fields from the reader, on
   * every row or on some. Absent, for no rule on fields.
   */
  narrowsFields?: (tableId: string) => boolean;
  /** The rows on which a field may be written, when not every row written. */
  writableOn?: (tableId: string, columnName: string) => FilterGroup | undefined;
  /**
   * The shared views of a table the reader is limited to, whose filters
   * are their rule (ADR 0211); null, or absent, when none limits them.
   */
  limitedTo?: (tableId: string) => readonly string[] | null;
  /** The reader, substituted for `me` in row filters. */
  me?: string;
  /** Where a rule reads the day, UTC if absent: never where its reader says. */
  timeZone?: string;
};

export type EngineCatalog = {
  table: EngineTable;
  /** Every table reachable through this table's links, keyed by id. */
  tables: ReadonlyMap<string, EngineTable>;
  /** False for a table the caller cannot read: its values compile to empty. */
  readable: (tableId: string) => boolean;
  access?: EngineAccess;
  /** Read as the first seal format read a client's row (ADR 0118). */
  firstSealReading?: boolean;
  /** Read as the second seal format read a client's row (ADR 0187). */
  secondSealReading?: boolean;
  /**
   * Read too the time of day each date field's stored value holds, as a
   * seal from format 3 keeps it (ADR 0184): `rowTime` gives it.
   */
  timeOfDay?: boolean;
  /**
   * Test each join of texts before making it, where the engine raises on
   * one too long for its text (`SqlDialect.joinTooLong`), and each text a
   * choice brings to the engine's second character set
   * (`nationalTooLong`). The test writes every such text again: it is
   * asked for a read done again after the engine raised, never for a
   * first read.
   */
  guardedJoins?: boolean;
  /**
   * Read a client's table from its primary, never from its replica: a read
   * that decides a write, a seal or a write's outcome must see what the
   * primary holds now, which a replica may not hold yet.
   */
  primary?: boolean;
  /** The day a week starts on, where the instance says (ADR 0275): Monday. */
  weekStart?: WeekStart | undefined;
};

export function findColumn(
  table: EngineTable,
  name: string,
): EngineColumn | undefined {
  return table.columns.find((column) => column.name === name);
}
