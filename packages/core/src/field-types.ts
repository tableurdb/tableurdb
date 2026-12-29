import { AppError } from "./errors";

/**
 * Field type registry: one definition per type owns its storage role, its
 * value kind, and what it may be (primary, required, kept beside a
 * client's table). The predicates below read it.
 */

export const FIELD_TYPES = [
  "text",
  "long_text",
  "number",
  "boolean",
  "date",
  "datetime",
  "single_select",
  "multi_select",
  "email",
  "url",
  "phone",
  "color",
  "place",
  "json",
  "rating",
  "duration",
  "user",
  "attachment",
  "relation_one_to_many",
  "relation_many_to_many",
  "formula",
  "lookup",
  "rollup",
  "created_time",
  "last_modified_time",
  "created_by",
  "last_modified_by",
  "autonumber",
  "row_id",
  "row_state",
  "button",
] as const;

export type FieldType = (typeof FIELD_TYPES)[number];

/** Whether a word names a field type. */
export function isFieldType(value: string): value is FieldType {
  return (FIELD_TYPES as readonly string[]).includes(value);
}

/** Types a user writes through row values. Links go through `setLinks`. */
export const WRITABLE_TYPES = [
  "text",
  "long_text",
  "number",
  "boolean",
  "date",
  "datetime",
  "single_select",
  "multi_select",
  "email",
  "url",
  "phone",
  "color",
  "place",
  "json",
  "rating",
  "duration",
  "user",
  "attachment",
] as const;

export type WritableType = (typeof WRITABLE_TYPES)[number];

/**
 * What an import makes a field of: a type a file of values can fill. Files
 * are not in it, and what the product numbers, dates or works out by itself
 * is never written.
 */
export const IMPORTED_TYPES = WRITABLE_TYPES.filter(
  (type): type is Exclude<WritableType, "attachment"> => type !== "attachment",
);

/**
 * The kind of value a column yields, which decides filter operators,
 * sorting, formula typing, and how a cell is rendered.
 */
export type ValueKind =
  | "text"
  | "number"
  | "boolean"
  | "date"
  | "datetime"
  | "options"
  | "users"
  | "user"
  | "files"
  | "links";

/**
 * How two values of a field are told apart, when a write is compared with
 * what its writer saw (ADR 0103): a text to the character, a document
 * whatever the order of its keys, an instant to the tenth of a microsecond,
 * a checkbox ticked or not, files by their keys, links by the rows they lead
 * to whatever their order, anything else as the value it is.
 */
export type ComparedAs =
  "text" | "document" | "instant" | "checkbox" | "files" | "links" | "value";

type PhysicalRole =
  | { role: "writable"; sqlType: string }
  | { role: "relation_fk"; sqlType: "uuid" }
  | { role: "system"; column: string }
  | { role: "computed" }
  | { role: "virtual" }
  | { role: "relation_virtual" };

export type FieldTypeDefinition = {
  physical: PhysicalRole;
  /**
   * Filter/sort/rollup typing for stored columns. Computed types resolve
   * their kind when the expression is compiled.
   */
  storedValueKind: ValueKind | null;
  primaryEligible: boolean;
  requiredAllowed: boolean;
  /** Its field may keep each value once: one short value a cell. */
  uniqueAllowed: boolean;
  comparedAs: ComparedAs;
};

function writable(
  sqlType: string,
  kind: ValueKind,
  comparedAs: ComparedAs,
  extras: Partial<
    Pick<
      FieldTypeDefinition,
      "primaryEligible" | "requiredAllowed" | "uniqueAllowed"
    >
  > = {},
): FieldTypeDefinition {
  return {
    physical: { role: "writable", sqlType },
    storedValueKind: kind,
    primaryEligible: extras.primaryEligible ?? false,
    requiredAllowed: extras.requiredAllowed ?? true,
    uniqueAllowed: extras.uniqueAllowed ?? false,
    comparedAs,
  };
}

function system(column: string, kind: ValueKind): FieldTypeDefinition {
  return {
    physical: { role: "system", column },
    storedValueKind: kind,
    primaryEligible: column === "tableurdb_seq" || column === "id",
    requiredAllowed: false,
    uniqueAllowed: false,
    comparedAs: "value",
  };
}

/**
 * One definition per FieldType. `satisfies Record<FieldType, …>` refuses a
 * missing type; a new property on `FieldTypeDefinition` forces every type
 * to fill it in.
 */
export const FIELD_DEFINITIONS = {
  text: writable("text", "text", "text", {
    primaryEligible: true,
    uniqueAllowed: true,
  }),
  long_text: writable("text", "text", "text", {
    primaryEligible: true,
  }),
  number: writable("numeric", "number", "value", {
    primaryEligible: true,
    uniqueAllowed: true,
  }),
  boolean: writable("boolean", "boolean", "checkbox", {
    requiredAllowed: false,
  }),
  date: writable("date", "date", "instant", {
    primaryEligible: true,
    uniqueAllowed: true,
  }),
  datetime: writable("timestamptz", "datetime", "instant", {
    primaryEligible: true,
    uniqueAllowed: true,
  }),
  single_select: writable("text", "text", "text", {
    primaryEligible: true,
    uniqueAllowed: true,
  }),
  multi_select: writable("text[]", "options", "value"),
  email: writable("text", "text", "text", {
    primaryEligible: true,
    uniqueAllowed: true,
  }),
  url: writable("text", "text", "text", {
    primaryEligible: true,
    uniqueAllowed: true,
  }),
  phone: writable("text", "text", "text", {
    primaryEligible: true,
    uniqueAllowed: true,
  }),
  color: writable("text", "text", "text"),
  place: writable("text", "text", "text"),
  // Read as its text: a filter, a sort and a formula take it as one.
  json: writable("jsonb", "text", "document"),
  rating: writable("numeric", "number", "value"),
  duration: writable("numeric", "number", "value"),
  user: writable("uuid[]", "users", "value"),
  attachment: writable("text[]", "files", "files"),
  relation_one_to_many: {
    physical: { role: "relation_fk", sqlType: "uuid" },
    storedValueKind: "links",
    primaryEligible: false,
    requiredAllowed: false,
    uniqueAllowed: false,
    comparedAs: "links",
  },
  relation_many_to_many: {
    physical: { role: "relation_virtual" },
    storedValueKind: "links",
    primaryEligible: false,
    requiredAllowed: false,
    uniqueAllowed: false,
    comparedAs: "links",
  },
  formula: {
    physical: { role: "computed" },
    storedValueKind: null,
    primaryEligible: true,
    requiredAllowed: false,
    uniqueAllowed: false,
    comparedAs: "value",
  },
  lookup: {
    physical: { role: "computed" },
    storedValueKind: null,
    primaryEligible: false,
    requiredAllowed: false,
    uniqueAllowed: false,
    comparedAs: "value",
  },
  rollup: {
    physical: { role: "computed" },
    storedValueKind: null,
    primaryEligible: false,
    requiredAllowed: false,
    uniqueAllowed: false,
    comparedAs: "value",
  },
  created_time: system("tableurdb_created_at", "datetime"),
  last_modified_time: system("tableurdb_updated_at", "datetime"),
  created_by: system("tableurdb_created_by", "user"),
  last_modified_by: system("tableurdb_updated_by", "user"),
  autonumber: system("tableurdb_seq", "number"),
  // On a client's table, the row's key: `compileColumn` reads it from there.
  row_id: system("id", "text"),
  // The row's state in its table's circuit (ADR 0133): its key, which the
  // database guards; sorted in the circuit's order, shown by its label.
  row_state: system("tableurdb_status", "text"),
  button: {
    physical: { role: "virtual" },
    storedValueKind: "text",
    primaryEligible: false,
    requiredAllowed: false,
    uniqueAllowed: false,
    comparedAs: "value",
  },
} satisfies Record<FieldType, FieldTypeDefinition>;

type SystemType =
  | "created_time"
  | "last_modified_time"
  | "created_by"
  | "last_modified_by"
  | "autonumber"
  | "row_id"
  | "row_state";

/** The system types that may follow chosen fields (`field-stamp.ts`). */
export type StampedType = Extract<
  SystemType,
  "last_modified_time" | "last_modified_by"
>;

type ComputedType = "formula" | "lookup" | "rollup";

export const SYSTEM_COLUMN: Record<SystemType, string> = {
  created_time: "tableurdb_created_at",
  last_modified_time: "tableurdb_updated_at",
  created_by: "tableurdb_created_by",
  last_modified_by: "tableurdb_updated_by",
  autonumber: "tableurdb_seq",
  row_id: "id",
  row_state: "tableurdb_status",
};

/** Names a user column can never take: row identity and system columns. */
export const RESERVED_COLUMN_NAMES: ReadonlySet<string> = new Set([
  "id",
  "tableurdb_status",
  "tableurdb_seq",
  "tableurdb_position",
  "tableurdb_created_at",
  "tableurdb_updated_at",
  "tableurdb_created_by",
  "tableurdb_updated_by",
]);

/**
 * Types that may be a table's primary field (row label for links, panels,
 * and card titles). Must coerce cleanly through `asText` / `labelSql`.
 */
export const PRIMARY_TYPES: ReadonlySet<FieldType> = new Set(
  FIELD_TYPES.filter((type) => FIELD_DEFINITIONS[type].primaryEligible),
);

function definitionOf(fieldType: string): FieldTypeDefinition | undefined {
  return Object.hasOwn(FIELD_DEFINITIONS, fieldType)
    ? FIELD_DEFINITIONS[fieldType as FieldType]
    : undefined;
}

/** How values of a field are compared as seen; any unknown type as values. */
export function comparedAs(fieldType: string | undefined): ComparedAs {
  return fieldType === undefined
    ? "value"
    : (definitionOf(fieldType)?.comparedAs ?? "value");
}

export function isPrimaryType(fieldType: FieldType): boolean {
  return definitionOf(fieldType)?.primaryEligible === true;
}

/**
 * The field that names a table's rows once the one called `leaving` no
 * longer does: the first of the others, in the table's order, that can.
 */
export function nextMainField<T extends { name: string; fieldType: string }>(
  fields: readonly T[],
  leaving: string,
): T | undefined {
  return fields.find(
    (field) =>
      field.name !== leaving &&
      definitionOf(field.fieldType)?.primaryEligible === true,
  );
}

export function isWritableType(
  fieldType: FieldType,
): fieldType is WritableType {
  return definitionOf(fieldType)?.physical.role === "writable";
}

/**
 * Types a field may require a value in: a value typed or chosen, a person,
 * or a file, all kept in the row itself. A checkbox is never empty: it
 * holds true or false. A link is not: its list also changes from the rows
 * it names (a removal there, a row trashed), which the row cannot refuse.
 */
export function canBeRequired(fieldType: FieldType): boolean {
  return definitionOf(fieldType)?.requiredAllowed === true;
}

/** Whether a field of this type may keep each value once. */
export function canBeUnique(fieldType: FieldType): boolean {
  return definitionOf(fieldType)?.uniqueAllowed === true;
}

/** The fields that hold options of their own: one chosen, or several. */
export type ListType = "single_select" | "multi_select";

/** Whether a field of this type holds options; any text may be asked. */
export function isListType(
  fieldType: string | null | undefined,
): fieldType is ListType {
  return fieldType === "single_select" || fieldType === "multi_select";
}

export function isSystemType(fieldType: FieldType): fieldType is SystemType {
  return definitionOf(fieldType)?.physical.role === "system";
}

export function isComputedType(
  fieldType: FieldType,
): fieldType is ComputedType {
  return definitionOf(fieldType)?.physical.role === "computed";
}

export function isRelationType(
  fieldType: FieldType,
): fieldType is "relation_one_to_many" | "relation_many_to_many" {
  const role = definitionOf(fieldType)?.physical.role;
  return role === "relation_fk" || role === "relation_virtual";
}

/**
 * What a value stands for when it is the key of something else, which its
 * reader is shown by name: an account's id, a stored file's key.
 */
export type HeldKeys = "people" | "files";

/** What the values of a type stand for, when they are keys. */
export function heldBy(fieldType: FieldType): HeldKeys | undefined {
  const kind = definitionOf(fieldType)?.storedValueKind;
  if (kind === "users" || kind === "user") return "people";
  return fieldType === "attachment" ? "files" : undefined;
}

/** True when the column owns a physical column of its own name. */
export function hasPhysicalColumn(fieldType: FieldType): boolean {
  const role = definitionOf(fieldType)?.physical.role;
  return role === "writable" || role === "relation_fk";
}

export function physicalSqlType(fieldType: FieldType): string {
  const physical = definitionOf(fieldType)?.physical;
  if (physical?.role === "writable" || physical?.role === "relation_fk") {
    return physical.sqlType;
  }
  throw new AppError("invalid_column");
}

/** Value kind for every type except computed ones, which are typed later. */
export function storedValueKind(
  fieldType: Exclude<FieldType, ComputedType>,
): ValueKind {
  const kind = definitionOf(fieldType)?.storedValueKind;
  if (kind === null || kind === undefined) {
    throw new AppError("invalid_column");
  }
  return kind;
}
