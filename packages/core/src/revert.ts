/**
 * What an earlier change can put back (ADR 0089). The trail already
 * holds the before and after. This only says which fields of that
 * before a person may write again, and how a stored value becomes the
 * cell the writers accept.
 */
import { ownValue } from "./own-value";
import { z } from "zod";
import { convertCell, restoredCell } from "./cell-conversion";
import { canonicalJson, sameDocument } from "./canonical-json";
import type { CellColumn, CellValue } from "./cell-values";
import { numberToDecimal, toDecimalString } from "./decimal";
import { isListType } from "./field-types";
import { formatFormula, formulaExprSchema } from "./formula";
import { columnNameSchema } from "./names";
import { REASON_CHARS, rowIdSchema } from "./schemas";
import { cutTo } from "./plain-text";

export const REVERT_KINDS = [
  "base",
  "table",
  "column",
  "view",
  "folder",
  "dashboard",
  "widget",
  "automation",
  "webhook",
] as const;

export type RevertKind = (typeof REVERT_KINDS)[number];

/** The catalog table the trail files each object under. */
export const REVERT_CATALOG_TABLE: Record<RevertKind, string> = {
  base: "bases",
  table: "data_tables",
  column: "data_columns",
  view: "views",
  folder: "table_folders",
  dashboard: "dashboards",
  widget: "dashboard_widgets",
  automation: "automations",
  webhook: "webhooks",
};

/** Fields a person may put back, in the names the API uses. */
export const REVERT_FIELDS: Record<RevertKind, readonly string[]> = {
  base: ["name", "description"],
  table: ["name", "description"],
  column: [
    "label",
    "description",
    "config",
    "requireReason",
    "required",
    "isUnique",
  ],
  view: ["name", "config"],
  folder: ["name"],
  dashboard: ["name", "description", "filters"],
  widget: ["title", "kind", "config"],
  automation: ["name", "description", "enabled", "trigger", "actions"],
  webhook: [
    "name",
    "active",
    "events",
    "filter",
    "watchColumns",
    "includeValues",
    "target",
  ],
};

/** Trail JSON keeps the database's own names. */
const AUDIT_KEY: Record<string, string> = {
  requireReason: "require_reason",
  isUnique: "is_unique",
  watchColumns: "watch_columns",
  includeValues: "include_values",
  fieldType: "field_type",
  viewType: "view_type",
};

export type AuditPayload = Record<string, unknown> | null;

export function asPayload(value: unknown): AuditPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function payloadId(value: unknown): string | null {
  const id = asPayload(value)?.id;
  return typeof id === "string" ? id : null;
}

function auditKey(field: string): string {
  return AUDIT_KEY[field] ?? field;
}

export function auditValue(payload: AuditPayload, field: string): unknown {
  if (!payload) return undefined;
  return ownValue(payload, auditKey(field));
}

const PREVIEW = 280;

/** Enough of a value to recognise it. The write uses the trail, not this. */
export function previewValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text =
    typeof value === "string"
      ? value
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : canonicalJson(value);
  return text.length > PREVIEW ? `${cutTo(text, PREVIEW)}…` : text;
}

/** What changed inside a document, such as a view's configuration. */
export type EarlierPart = {
  /** Where it is: its keys, and places counted from 1. */
  path: string[];
  before: string;
  after: string;
  /**
   * The table that what it stands in is about, when it names one: an action
   * that writes in another table names the fields of that one.
   */
  table?: string;
};

export type EarlierChange = {
  field: string;
  before: string;
  after: string;
  /** For a document, only what differs, instead of the whole of it. */
  parts?: EarlierPart[];
  /** How many more differences `parts` leaves out. */
  partsLeft?: number;
  canRevert: boolean;
};

/** How many differences of a document are named: enough to recognize it. */
const SHOWN_PARTS = 8;

type Leaf = { path: string[]; value: unknown; table: string | undefined };

/**
 * A document's values by where they are; what is empty is left out. A
 * formula is one value, the text it is typed as with its fields by name.
 */
function leavesOf(
  value: unknown,
  path: string[] = [],
  into = new Map<string, Leaf>(),
  table?: string,
): Map<string, Leaf> {
  if (value === null || value === undefined || value === "") return into;
  const formula =
    path.at(-1) === "expr" ? formulaExprSchema.safeParse(value) : undefined;
  const plain = formula?.success ? formatFormula(formula.data, []) : value;
  if (typeof plain !== "object") {
    into.set(JSON.stringify(path), { path, value: plain, table });
    return into;
  }
  const named = asPayload(value)?.tableId;
  const about = typeof named === "string" && named !== "" ? named : table;
  const entries = Array.isArray(value)
    ? value.map((item, index) => [String(index + 1), item] as const)
    : Object.entries(value);
  for (const [key, item] of entries) {
    leavesOf(item, [...path, key], into, about);
  }
  return into;
}

/**
 * What names an item of a list for the program alone, a section of a form or
 * a filter of a dashboard, and that no screen shows: told only when nothing
 * else of the item differs, as for a section just added.
 */
const OWN_NAMES = new Set(["id", "section", "ending"]);

function isOwnName({ path }: EarlierPart): boolean {
  return OWN_NAMES.has(path.at(-1) ?? "") && /^\d+$/.test(path.at(-2) ?? "");
}

/** Whether `other` is of the same item as what names that item. */
function inItemOf(name: EarlierPart, other: EarlierPart): boolean {
  return name.path.slice(0, -1).every((part, at) => other.path[at] === part);
}

/** What differs between two versions of a document; null for plain values. */
function documentParts(
  before: unknown,
  after: unknown,
): { parts: EarlierPart[]; partsLeft?: number } | null {
  const isDocument = (value: unknown) =>
    typeof value === "object" && value !== null;
  if (!isDocument(before) && !isDocument(after)) return null;
  const old = leavesOf(before);
  const next = leavesOf(after);
  const parts: EarlierPart[] = [];
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const was = old.get(key);
    const is = next.get(key);
    if (was?.value === is?.value) continue;
    const table = (is ?? was)?.table;
    parts.push({
      path: (was ?? is)?.path ?? [],
      before: previewValue(was?.value),
      after: previewValue(is?.value),
      ...(table === undefined ? {} : { table }),
    });
  }
  const said = parts.filter(
    (part) =>
      !isOwnName(part) ||
      !parts.some((other) => other !== part && inItemOf(part, other)),
  );
  const left = said.length - SHOWN_PARTS;
  return {
    parts: said.slice(0, SHOWN_PARTS),
    ...(left > 0 ? { partsLeft: left } : {}),
  };
}

/**
 * The fields an update changed, and which of them can be put back now.
 * `blocked` names fields the current object no longer accepts alone: a
 * widget's configuration after its kind changed. When `closed` is set,
 * nothing of the event comes back: the field's type, the view's type, or
 * the webhook's kind is no longer the one in the event.
 */
export function earlierChanges(input: {
  kind: RevertKind;
  oldValue: unknown;
  newValue: unknown;
  blocked?: ReadonlySet<string>;
  closed?: boolean;
}): { changes: EarlierChange[]; canRevertAll: boolean } {
  const oldPayload = asPayload(input.oldValue);
  const nextPayload = asPayload(input.newValue);
  const changes: EarlierChange[] = [];
  for (const field of REVERT_FIELDS[input.kind]) {
    const before = auditValue(oldPayload, field);
    const after = auditValue(nextPayload, field);
    if (sameDocument(before, after)) continue;
    const document = documentParts(before, after);
    // Settings left empty, as a new field's: there is nothing to read.
    if (document?.parts.length === 0) continue;
    const coupled = input.kind === "widget" && field === "kind";
    changes.push({
      field,
      before: previewValue(before),
      after: previewValue(after),
      ...document,
      canRevert:
        !input.closed &&
        !coupled &&
        !input.blocked?.has(field) &&
        oldPayload !== null,
    });
  }
  const canRevertAll =
    !input.closed &&
    oldPayload !== null &&
    changes.some((change) => change.canRevert || change.field === "kind");
  return { changes, canRevertAll };
}

/**
 * A payload of the trail with its numbers exact. The trail keeps every
 * digit, and its JSON is read through a float: `texts` holds each number
 * as the database writes it, and takes the place of one the float changed.
 */
export function withExactNumbers(payload: unknown, texts: unknown): unknown {
  const fields = asPayload(payload);
  const numbers = asPayload(texts);
  if (!fields || !numbers) return payload;
  const exact = { ...fields };
  for (const [name, text] of Object.entries(numbers)) {
    const read = ownValue(exact, name);
    if (typeof text !== "string" || typeof read !== "number") continue;
    const decimal = toDecimalString(text);
    if (decimal === undefined || numberToDecimal(read) !== decimal) {
      exact[name] = text;
    }
  }
  return exact;
}

/**
 * A cell as the trail's JSON kept it, in the field as it is now: null when it
 * was empty, undefined when the field, converted since, does not hold it
 * (`restoredCell`). A JSON document travels as its text.
 */
export function cellFromAudit(
  column: CellColumn,
  value: unknown,
): CellValue | undefined {
  if (value === null || value === undefined) return null;
  // A document's text is put back to the letter.
  if (column.fieldType === "json") {
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  if (typeof value === "boolean" || typeof value === "string") {
    // A text names options as the conversion reads them; one that names none
    // is left to the write, which says so.
    const options =
      typeof value === "string" && isListType(column.fieldType)
        ? convertCell("text", column, value)
        : undefined;
    return options ?? restoredCell(column, value);
  }
  if (typeof value === "number") {
    return restoredCell(column, numberToDecimal(value) ?? String(value));
  }
  return restoredCell(
    column,
    Array.isArray(value) && value.every((item) => typeof item === "string")
      ? value
      : JSON.stringify(value),
  );
}

const seenSchema = z
  .record(z.string().max(80), z.unknown())
  .refine((value) => Object.keys(value).length <= 300, {
    error: "Invalid body",
  });

export const earlierInputSchema = z
  .object({
    kind: z.enum(REVERT_KINDS),
    id: z.uuid(),
  })
  .strict();

export const revertCatalogInputSchema = z
  .object({
    kind: z.enum(REVERT_KINDS),
    id: z.uuid(),
    eventId: z.uuid(),
    field: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9]*$/)
      .max(40)
      .optional(),
    seen: seenSchema,
  })
  .strict();

export const revertRowInputSchema = z
  .object({
    tableId: z.uuid(),
    recordId: rowIdSchema,
    eventId: z.uuid(),
    field: columnNameSchema.optional(),
    seen: seenSchema,
    reason: z.string().trim().max(REASON_CHARS).optional(),
  })
  .strict();
