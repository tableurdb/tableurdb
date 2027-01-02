import {
  CHANGE_ID,
  apiReadSchema,
  apiValueNote,
  apiWriteSchema,
  boundsText,
  type ColumnConfig,
  ERROR_CODES,
  isRelationType,
  maskPattern,
  takesApiWrites,
  REASON_CHARS,
} from "@tableurdb/core";
import { publicColumns } from "../trpc/catalog-shared.js";
import { z } from "zod";
import { commentBodySchema, resolveBodySchema } from "./comment-bodies.js";
import { tableIdentifiers } from "./openapi-names.js";
import {
  changesQuerySchema,
  deleteMatchingBodySchema,
  listBodySchema,
  listQuerySchema,
  MAX_RECORDS,
  recordQuerySchema,
  summaryBodySchema,
  summaryQuerySchema,
} from "./types.js";

/**
 * The parameters of a query, as the schema it is read with describes them:
 * the document cannot say otherwise than the server does. Every table takes
 * the same ones, and how a filter is written is long to say: they are told
 * once, among the document's components, and named from each table.
 */
function queryParameters(schema: z.ZodType): Record<string, unknown> {
  const described = z.toJSONSchema(schema, { io: "input" }) as {
    properties?: Record<string, { description?: string }>;
  };
  return Object.fromEntries(
    Object.entries(described.properties ?? {}).map(
      ([name, { description, ...rest }]) => [
        name,
        {
          name,
          in: "query",
          ...(description === undefined ? {} : { description }),
          schema: rest,
        },
      ],
    ),
  );
}

/** The same read asked in a body, as the schema it is read with has it. */
function queryBody(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...described } = z.toJSONSchema(schema, {
    io: "input",
  });
  return described;
}

/** What such a body holds, for a table's own that adds to it. */
function queryProperties(schema: z.ZodObject): Record<string, Schema> {
  return queryBody(schema).properties as Record<string, Schema>;
}

/** A query's parameters, each by its name among the components. */
function namedParameters(
  schema: z.ZodObject,
  nameOf: (name: string) => string = (name) => name,
): unknown[] {
  return Object.keys(schema.shape).map((name) => ({
    $ref: `#/components/parameters/${nameOf(name)}`,
  }));
}

/**
 * A summary's parameter among the components: the list's own where they say
 * the same, one of its name where its words differ.
 */
function summaryParameter(name: string): string {
  return name === "filter" || name === "search"
    ? name
    : `summary${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

type Schema = Record<string, unknown>;
type Column = ReturnType<typeof publicColumns>[number];

/** Which writes a table takes, whoever asks. */
export type TableWrites = {
  adds: boolean;
  changes: boolean;
  removes: boolean;
  /** A client's table: a link is written where its key is held. */
  external?: boolean;
};
/** A table of TableurDB's own takes them all. */
export const EVERY_WRITE: TableWrites = {
  adds: true,
  changes: true,
  removes: true,
};

export type DescribedTable = {
  id: string;
  name: string;
  /** A client's table: ids are its key, and writes compare what was read. */
  external?: boolean;
  /** What its administrator opened, for a client's table. */
  writes?: TableWrites;
  columns: Column[];
  /** The keys of its circuit's states and steps; compliance's otherwise. */
  circuit?: { states: string[]; steps: string[] };
};

const TEXT: Schema = { type: "string" };
const FLAG: Schema = { type: "boolean" };
const UUID: Schema = { type: "string", format: "uuid" };
const INSTANT: Schema = { type: "string", format: "date-time" };

const ref = (schema: string): Schema => ({
  $ref: `#/components/schemas/${schema}`,
});
const response = (name: string): Schema => ({
  $ref: `#/components/responses/${name}`,
});
const json = (schema: Schema): Schema => ({
  content: { "application/json": { schema } },
});
const list = (items: Schema, more: Schema = {}): Schema => ({
  type: "array",
  items,
  ...more,
});

/**
 * What an answer holds. Every part is named as always there, and none is
 * said to be the only ones: a later version may add some (ADR 0200).
 */
function answer(properties: Record<string, Schema>, more: Schema = {}): Schema {
  return {
    type: "object",
    required: Object.keys(properties),
    ...more,
    properties,
  };
}

/** What a request holds: a key it does not name is refused. */
function request(
  required: readonly string[],
  properties: Record<string, Schema>,
): Schema {
  return { type: "object", required, additionalProperties: false, properties };
}

/**
 * What any request may meet before the server reads it: Node answers 431
 * to an address and headers longer than 16 KB together, a long filter or
 * list of ids included.
 */
export const TOO_LONG = {
  "431": {
    description:
      "The address and headers are longer than the server reads (16 KB together)",
  },
};

/** What any request may meet while the instance cannot answer it. */
export const NOT_NOW = {
  "503": {
    description:
      "The instance cannot answer now: it is under maintenance, asked too much at once, held up by another change, past the time a read may take, or without its database or its files' store; `code` says which. Send the request again after the seconds `Retry-After` says",
    headers: {
      "Retry-After": {
        description: "Seconds before sending the request again",
        schema: { type: "integer" },
      },
    },
    content: {
      "application/json": { schema: { $ref: "#/components/schemas/ApiError" } },
    },
  },
};

/**
 * A refusal, as every route answers one. The codes are examples, not an
 * `enum`: a later version adds some (ADR 0200), and a program written from a
 * closed list would fail on the refusal rather than read it.
 */
export const API_ERROR = {
  type: "object",
  required: ["error", "code"],
  properties: {
    error: { type: "string", description: "English message, for people" },
    code: {
      type: "string",
      examples: [...ERROR_CODES],
      description:
        "Stable code, for programs. `examples` holds those of this version; a later one may add some",
    },
    detail: {
      type: "string",
      description: "What the error is about, such as a field name",
    },
    record: {
      type: "integer",
      minimum: 0,
      description:
        "The record of `records` the error is about, by its place from 0, where it is about one",
    },
    field: {
      type: "string",
      description:
        "The name of the field whose value is refused, where one is; `detail` then says the rule it breaks",
    },
  },
};

/** A file, as its sending answers it and as a read of its row gives it. */
const FILE_KEY: Schema = {
  ...TEXT,
  description: "What a write names the file by",
};
const FILE_SIZE: Schema = { type: "integer", description: "Bytes" };
const FILE: Record<string, Schema> = {
  filename: TEXT,
  mime: TEXT,
  size: FILE_SIZE,
  width: { type: ["integer", "null"], description: "An image's, in pixels" },
  height: { type: ["integer", "null"] },
  thumb: { ...FLAG, description: "Whether it has a thumbnail" },
};

/** The refusals the operations share, each told once. */
const RESPONSES: Record<string, Schema> = {
  InvalidRequest: { description: "Invalid request", ...json(ref("ApiError")) },
  Unauthenticated: {
    description: "Missing or invalid token",
    ...json(ref("ApiError")),
  },
  Forbidden: {
    description: "Role or token scope refuses the action",
    ...json(ref("ApiError")),
  },
  UnknownBase: {
    description: "Unknown or unreadable base",
    ...json(ref("ApiError")),
  },
  UnknownTable: {
    description: "Unknown or unreadable table, or record",
    ...json(ref("ApiError")),
  },
  KeyReused: {
    description:
      "The `Idempotency-Key` was already sent with another request (`idempotency_key_reused`): name this one otherwise",
    ...json(ref("ApiError")),
  },
  Conflict: {
    description:
      "Record locked or signed, changed since it was read, or a value already used",
    ...json(ref("ApiError")),
  },
  ClientConflict: {
    description:
      "Row changed since it was read, gone, held by another write, or a value already used; or a creation of the same `Idempotency-Key` is being written, or its database has not said whether it was (`creation_unsettled`): send it again, or look in the table",
    ...json(ref("ApiError")),
  },
  RateLimited: {
    description: "Too many requests this minute",
    headers: {
      "Retry-After": {
        description: "Seconds until the next request is taken",
        schema: { type: "integer" },
      },
    },
    ...json(ref("ApiError")),
  },
  ChangesLost: {
    description:
      "The place no longer tells what changed (`changes_lost`): the fields the caller reads changed, the database was restored, or the place is a year old. Take a new place and read the table whole",
    ...json(ref("ApiError")),
  },
  TooLong: TOO_LONG["431"],
  NotNow: NOT_NOW["503"],
};

/** Why a write is made, where a field asks for it. */
const REASON: Schema = {
  name: "X-Reason",
  in: "header",
  schema: TEXT,
  description:
    "Why the change is made. A field that requires a reason refuses a write without one (400 `reason_required`). Percent-encode it to carry what a header cannot; its first 500 characters are kept.",
};

/** What a creation is named, so that it may be sent again (ADR 0247). */
const IDEMPOTENCY_KEY: Schema = {
  name: "Idempotency-Key",
  in: "header",
  schema: { type: "string", minLength: 1, maxLength: 255 },
  description:
    "A name you choose for this request, such as a UUID. Sent again under it by the same account within 7 days, as when no answer came back, the same request creates nothing and is answered what the first created, with `Idempotency-Replayed: true`. A refused creation wrote nothing: correct it, and keep the key.",
};

/** What describes the bases and their tables, and what records share. */
const SCHEMAS: Record<string, Schema> = {
  Comment: answer({
    id: UUID,
    replyTo: {
      type: ["string", "null"],
      format: "uuid",
      description: "The first comment of its thread; null for that one",
    },
    field: {
      type: ["string", "null"],
      description: "The field it is about; null for the record",
    },
    text: { ...TEXT, description: "What it says, its mentions as names" },
    files: {
      ...list(ref("CommentFile")),
      description: "The files it carries, read as a record's are",
    },
    author: { ...TEXT, description: "The name of who wrote it" },
    authorId: UUID,
    createdTime: INSTANT,
    lastModifiedTime: { ...INSTANT, type: ["string", "null"] },
    resolvedTime: {
      ...INSTANT,
      type: ["string", "null"],
      description: "When its thread was resolved: said of the first comment",
    },
    resolvedBy: { type: ["string", "null"] },
  }),
  CommentFile: answer({
    key: FILE_KEY,
    filename: TEXT,
    mime: TEXT,
    size: FILE_SIZE,
  }),
  CommentList: answer({ comments: list(ref("Comment")) }),
  NewComment: queryBody(commentBodySchema),
  CommentWritten: answer({ id: UUID }),
  ThreadChange: queryBody(resolveBodySchema),
  ThreadChanged: answer({ id: UUID, resolved: FLAG }),
  RecordQuery: queryBody(listBodySchema),
  SummaryQuery: queryBody(summaryBodySchema),
  MatchingDeletion: queryBody(deleteMatchingBodySchema),
  ApiError: API_ERROR,
  Attachment: answer({ key: FILE_KEY, label: TEXT, ...FILE }),
  Base: answer({
    id: UUID,
    name: TEXT,
    role: {
      type: ["string", "null"],
      description:
        "owner, editor, commenter or viewer, or the names of the roles an administrator made that apply, joined by +; null when the token reaches only some of its tables, which the base's list of tables gives",
    },
    permissions: list(TEXT, {
      description:
        "What the roles that apply give on the base; empty when only roles on some of its tables apply",
    }),
  }),
  BaseList: answer({ bases: list(ref("Base")) }),
  BaseTableList: answer({ tables: list(ref("BaseTable")) }),
  BaseTable: answer({
    id: UUID,
    name: TEXT,
    fields: list(ref("TableField")),
    views: list(ref("TableView"), {
      description: "The views the token's account opens, in their tabs' order",
    }),
  }),
  TableView: answer({
    id: { ...UUID, description: "What `view` takes on the table's records" },
    name: TEXT,
    type: { ...TEXT, description: "grid, kanban, calendar, form, and so on" },
    personal: {
      ...FLAG,
      description: "Whether the token's account alone opens it",
    },
    description: { type: ["string", "null"], description: "What it is for" },
  }),
  TableField: answer({
    name: { ...TEXT, description: "The key of its value in a record" },
    label: TEXT,
    type: TEXT,
    kind: { ...TEXT, description: "What it reads as, which a filter goes by" },
    primary: FLAG,
    required: {
      ...FLAG,
      description: "A new record fills it; a change never empties it",
    },
    unique: {
      ...FLAG,
      description:
        "It keeps each value once: records may be created or updated by it",
    },
    readOnly: {
      ...FLAG,
      description: "Whether a write that names it is refused",
    },
    config: { type: "object", description: "Its settings, by its type" },
  }),
  Summary: answer({
    groups: list(
      answer({
        by: {
          type: "object",
          description:
            "The values the group's records share, each under its field as `groupBy` names it, as a record gives it; an instant's is its day. Null for the records that hold nothing",
        },
        measures: {
          type: "object",
          description:
            "The figures, each under the text `measures` asked it by. A count is a number, a figure of exact numbers a decimal text; null when there is nothing to compute it from",
        },
      }),
    ),
    total: {
      type: "integer",
      description: "How many groups there are, every page together",
    },
  }),
  FieldKey: {
    type: "string",
    enum: ["name", "label"],
    description:
      "Whether `fields` keys a value by its field's name, as this document writes it, or by its label",
  },
  Typecast: {
    type: "boolean",
    description:
      'Read loose values as their field keeps them (text, numbers, dates, option names). Nothing is cut, rounded, or guessed: a value that cannot be read exactly, such as 1,234 whose comma could be a decimal or a thousands separator, is refused as invalid_cell; a date such as 03/04/2026 that reads two ways, on a field with no date format, is refused as ambiguous_date; a name two people share is refused as ambiguous_person: send the identifier. Several options or people may be one text, split at its commas, semicolons and lines: an item that holds one, starts with a double quote, or starts or ends with a space is written in double quotes, a quote in it doubled, as a CSV or Excel export writes it: "a, b", Plain. A JSON field takes an object or a list as it is; one that holds an integer past 9007199254740991 is sent as a text, which keeps every digit',
  },
};

/** Ids of TableurDB's records: a comma list of them, or a JSON array. */
const RECORD_ID =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const RECORD_IDS = `^(?:${RECORD_ID}(?:,${RECORD_ID}){0,${String(MAX_RECORDS - 1)}}|\\[.+\\])$`;

/**
 * Where TableurDB's own records and a client's differ: how one is named, in
 * an answer, a link and a list of ids, and what a write meets.
 */
const OWN = {
  id: UUID,
  time: { type: "string", format: "date-time" },
  prefix: "",
  conflict: "Conflict",
  changed: "row_conflict",
  ids: { type: "string", pattern: RECORD_IDS },
  // What each id is, as the table's records name them: an id that names no
  // record of this table is refused.
  idsNote:
    "Comma list of record ids (UUIDs), or a JSON array of them, 100 at most; any other id is refused as invalid_row_id",
} as const;
const CLIENT = {
  id: {
    type: "string",
    description:
      "The client table's key as text; a key of several columns as JSON",
  },
  time: {
    type: ["string", "null"],
    format: "date-time",
    description:
      "null: the client's table does not say when its rows were made or changed",
  },
  prefix: "Client",
  conflict: "ClientConflict",
  changed: "source_conflict",
  ids: { type: "string", minLength: 1 },
  idsNote:
    "Comma list of the client table's keys as text, or a JSON array of them (a key of several columns as JSON), 100 at most",
} as const;
type Naming = typeof OWN | typeof CLIENT;

/**
 * What a write answers: on a table of TableurDB's own, its change too. One for
 * every record a filter matches may have written none, and a creation asked
 * again may find its change gone from the trail.
 */
function written(
  prefix: Naming["prefix"],
  properties: Record<string, Schema>,
): Schema {
  if (prefix !== "") return answer(properties);
  const change = {
    ...TEXT,
    description:
      "What to give `POST …/changes/{change}/undo` to undo it. Absent when nothing was written, and when a request sent again finds it no longer kept.",
  };
  return answer(
    { ...properties, change },
    { required: Object.keys(properties) },
  );
}

/** A link, and what the writes answer, for records named that way. */
function sharedByRecords({ id, prefix }: Naming): Record<string, Schema> {
  return {
    [`${prefix}Link`]: answer({
      id,
      label: { ...TEXT, description: "What its primary field reads as" },
    }),
    [`${prefix}WrittenRecord`]: answer({ id }),
    [`${prefix}Written`]: written(prefix, {
      records: list(ref(`${prefix}WrittenRecord`)),
    }),
    ...(prefix === "Client"
      ? {}
      : {
          SavedRecord: answer({
            id,
            created: {
              ...FLAG,
              description: "Whether no record held the key's value before",
            },
          }),
          Saved: written(prefix, { records: list(ref("SavedRecord")) }),
          UndoneRecord: answer({
            id,
            result: {
              type: "string",
              enum: ["changed_back", "deleted", "restored"],
              description:
                "Its values are back, it is in the trash, or it came back from it",
            },
          }),
          Undone: answer({
            records: list(ref("UndoneRecord")),
            linksNotRestored: {
              type: "integer",
              description:
                "Links of records that came back whose other record is gone or closed",
            },
            valuesCleared: {
              type: "integer",
              description:
                "Values of records that came back which their field, converted since, no longer takes",
            },
          }),
        }),
    [`${prefix}DeletedRecord`]: answer({ id, deleted: FLAG }),
    [`${prefix}Deleted`]: written(prefix, {
      records: list(ref(`${prefix}DeletedRecord`)),
    }),
    [`${prefix}Step`]: answer({
      id,
      from: { ...TEXT, description: "The state the record left" },
      to: { ...TEXT, description: "The state it took" },
      transition: TEXT,
    }),
  };
}

function apiField(column: Column, external: boolean) {
  const options = (
    column.config as { options?: Array<{ name: string }> }
  ).options?.map((option) => option.name);
  return {
    fieldType: column.fieldType,
    kind: column.kind,
    external,
    ...(options ? { options } : {}),
  };
}

const said = (...parts: Array<string | undefined>) =>
  parts.filter((part) => part !== undefined).join(". ");

/** A field's value as a read gives it. */
function readField(column: Column, external: boolean): Schema {
  return {
    description: said(
      column.description ?? column.label,
      // A rule of the table's rows (ADR 0233): a program learns here what
      // `row_check_failed` will name.
      column.fieldType === "formula" && column.config.check
        ? "A rule of the records: a write that leaves it false is refused"
        : undefined,
    ),
    ...apiReadSchema(apiField(column, external)),
  };
}

type WrittenColumn = Pick<
  Column,
  "fieldType" | "access" | "insertable" | "relation"
>;

const isWritten = (column: WrittenColumn, writes: TableWrites) =>
  takesApiWrites({
    fieldType: column.fieldType,
    relation: column.relation,
    external: writes.external === true,
  });

/** Whether the caller may change the field of a record that exists. */
function takesChanges(column: WrittenColumn, writes: TableWrites): boolean {
  return (
    writes.changes && isWritten(column, writes) && column.access === "write"
  );
}

/** Whether the caller may write the field, on a new record or on any. */
export function takesWrites(
  column: WrittenColumn,
  writes: TableWrites,
): boolean {
  return (
    takesChanges(column, writes) ||
    (writes.adds && isWritten(column, writes) && column.insertable)
  );
}

/** Which writes a program may send the table, given the fields it may write. */
function writesOf(table: DescribedTable): TableWrites {
  const writes = table.writes ?? EVERY_WRITE;
  return {
    ...writes,
    changes: table.columns.some((column) => takesChanges(column, writes)),
  };
}

/**
 * The fields a program may match records on: those that keep each value
 * once, which a client's table has none of, that it may write.
 */
function keyFields(table: DescribedTable): string[] {
  const writes = table.writes ?? EVERY_WRITE;
  if (table.external || !writes.adds || !writes.changes) return [];
  return table.columns
    .filter((column) => column.isUnique && takesChanges(column, writes))
    .map((column) => column.name);
}

/** A schema that takes null too, which empties the field. */
function orNull(schema: Schema): Schema {
  const closed = schema.enum as unknown[] | undefined;
  return {
    ...schema,
    type: [schema.type, "null"],
    ...(closed === undefined ? {} : { enum: [...closed, null] }),
  };
}

/** A field's value as a write takes it, with the rules it is held to. */
function writtenField(column: Column, table: DescribedTable): Schema {
  const rules = column.config as Pick<
    ColumnConfig,
    "accepts" | "min" | "max" | "maxLength" | "mask"
  >;
  const bounded =
    (column.fieldType === "number" ||
      column.fieldType === "date" ||
      column.fieldType === "datetime") &&
    (rules.min !== undefined || rules.max !== undefined);
  const value = {
    ...apiWriteSchema(apiField(column, table.external === true)),
    ...(column.fieldType === "text" && rules.maxLength !== undefined
      ? { maxLength: rules.maxLength }
      : {}),
    ...(column.fieldType === "text" && rules.mask !== undefined
      ? { pattern: maskPattern(rules.mask) }
      : {}),
  };
  return {
    description: said(
      column.description ?? column.label,
      apiValueNote(column.fieldType),
      // Bounds are said, not typed: a decimal travels as text, and a
      // day's or an instant's bounds are the same spelling as its value
      // (ADR 0141, 0210).
      bounded ? `Takes ${boundsText(rules)}` : undefined,
      column.fieldType === "attachment" && rules.accepts
        ? `Takes files of these kinds only: ${rules.accepts.join(", ")}`
        : undefined,
      column.required ? "Required" : undefined,
      takesChanges(column, table.writes ?? EVERY_WRITE)
        ? undefined
        : "Written on a new record only",
    ),
    ...(column.required ? value : orNull(value)),
  };
}

/**
 * What was last read in a field, sent back beside a change: as the read gave
 * it, or as a write sends it, for a file and a link, which are written by
 * their keys and ids alone. No rule of the field holds what it kept before.
 */
function seenField(column: Column, table: DescribedTable): Schema {
  const field = apiField(column, table.external === true);
  const read = apiReadSchema(field);
  const sent = apiWriteSchema(field);
  const keyed =
    column.fieldType === "attachment" || isRelationType(column.fieldType);
  return orNull(
    keyed
      ? { type: "array", items: { anyOf: [read.items, sent.items] } }
      : read,
  );
}

/** One table's schemas, each named from the table's own name. */
function tableSchemas(
  table: DescribedTable,
  name: string,
  naming: Naming,
): Record<string, Schema> {
  const external = table.external === true;
  const states = table.circuit?.states ?? [
    "draft",
    "submitted",
    "locked",
    "signed",
  ];
  const writes = writesOf(table);
  const batch = (item: string, more: Record<string, Schema> = {}) =>
    request([...Object.keys(more), "records"], {
      ...more,
      records: list(ref(item), { minItems: 1, maxItems: MAX_RECORDS }),
      typecast: ref("Typecast"),
      fieldKey: ref("FieldKey"),
    });
  const keys = keyFields(table);
  // As `createBodySchema` and `updateBodySchema` read them: a key either
  // does not name is refused, and a new record's id is the instance's.
  const written = table.columns.filter((column) =>
    takesWrites(column, table.writes ?? EVERY_WRITE),
  );
  const input = {
    [`${name}Input`]: {
      type: "object",
      title: table.name,
      description: `What a write gives a record of ${table.name}. A field left out is left as it is, and null empties one`,
      properties: Object.fromEntries(
        written.map((column) => [column.name, writtenField(column, table)]),
      ),
    },
  };
  const creation = {
    [`${name}New`]: request(["fields"], { fields: ref(`${name}Input`) }),
    [`${name}Creation`]: batch(`${name}New`),
  };
  const update = {
    [`${name}Change`]: request(["id", "fields"], {
      id: naming.id,
      fields: ref(`${name}Input`),
      expected: {
        type: "object",
        description: `What you last read in the fields you change, as the read gave it: the update is refused (409, ${naming.changed}) if they changed since. Left out, the update is not compared`,
        properties: Object.fromEntries(
          written.map((column) => [column.name, seenField(column, table)]),
        ),
      },
    }),
    [`${name}Update`]: batch(`${name}Change`),
    [`${name}MatchingUpdate`]: request(["expected", "fields"], {
      ...queryProperties(deleteMatchingBodySchema),
      fields: ref(`${name}Input`),
      typecast: ref("Typecast"),
      fieldKey: ref("FieldKey"),
    }),
  };
  const save = {
    [`${name}Save`]: batch(`${name}New`, {
      key: {
        type: "string",
        description: `The field the records are matched on, one that keeps each value once: ${keys.join(", ")}. Each record gives it a value, none twice`,
        examples: keys,
      },
    }),
  };
  return {
    ...(writes.adds || writes.changes ? input : {}),
    ...(writes.adds ? creation : {}),
    ...(writes.changes ? update : {}),
    ...(keys.length > 0 ? save : {}),
    [`${name}Fields`]: {
      type: "object",
      title: table.name,
      description: `What a record of ${table.name} holds. A field that holds nothing is left out`,
      properties: Object.fromEntries(
        table.columns.map((column) => [
          column.name,
          readField(column, external),
        ]),
      ),
    },
    [`${name}Record`]: answer({
      id: naming.id,
      createdTime: naming.time,
      lastModifiedTime: naming.time,
      status: {
        type: "string",
        description: `The key of the record's state in its table's circuit, which may gain others: ${states.join(", ")}`,
      },
      fields: ref(`${name}Fields`),
    }),
    [`${name}Page`]: answer({
      records: list(ref(`${name}Record`)),
      total: {
        type: "integer",
        description:
          "The records the request matches, every page together. A page read from `after` keeps what the first counted, until it reaches that number and counts again; the last page says how many were given",
      },
      totalEstimated: {
        type: "boolean",
        description:
          "Whether `total` is an estimate: the table is read whole and holds more than a million records, or counting them took too long. Ask `exactTotal` for the count",
      },
      offset: {
        type: "integer",
        description: "The records before this page",
      },
      next: {
        type: ["string", "null"],
        description:
          "What to send as `after` for the next page; null once there is none. Without a sort, the list goes on after the last record given, and misses none of those the table keeps meanwhile. With one, it goes on at a count of records, as `offset` does",
      },
    }),
    [`${name}Changes`]: answer({
      records: list(ref(`${name}Record`), {
        description:
          "The records added or changed since the place, each once, as they are now: put each in the place of the one that has its id",
      }),
      gone: list(naming.id, {
        description:
          "The ids of records that are no longer there: deleted, or put in the trash",
      }),
      next: {
        type: "string",
        description:
          "The place after these changes: send it as `since` the next time. It stands for a year",
      },
      more: {
        type: "boolean",
        description:
          "Whether changes remain to be told now: ask again at once from `next`",
      },
    }),
    [`${name}Transition`]: request(["transition"], {
      transition: {
        type: "string",
        enum: table.circuit?.steps ?? ["submit", "lock", "sign", "unlock"],
      },
      reason: { type: "string", minLength: 1, maxLength: REASON_CHARS },
    }),
  };
}

/**
 * One table's operations, by their path: those the table takes. What the
 * caller's roles refuse is still there, and answers 403.
 */
function tablePaths(
  table: DescribedTable,
  name: string,
  naming: Naming,
): Record<string, Schema> {
  const tags = [name];
  const writes = writesOf(table);
  const refusals = {
    "400": response("InvalidRequest"),
    "401": response("Unauthenticated"),
    "403": response("Forbidden"),
    "404": response("UnknownTable"),
    "409": response(naming.conflict),
    "429": response("RateLimited"),
    "431": response("TooLong"),
    "503": response("NotNow"),
  };
  const answers = (description: string, schema: string) => ({
    "200": { description, ...json(ref(schema)) },
    ...refusals,
  });
  /** What a creation sent under a key answers besides. */
  const madeOnce = (
    said: ReturnType<typeof answers>,
    description: string,
  ): Schema => ({
    ...said,
    "200": {
      ...said["200"],
      headers: {
        "Idempotency-Replayed": {
          description,
          schema: { type: "string", enum: ["true"] },
        },
      },
    },
    "422": response("KeyReused"),
  });
  const body = (schema: Schema) => ({ required: true, ...json(schema) });
  const reason = { $ref: "#/components/parameters/reason" };
  const recordId = {
    name: "recordId",
    in: "path",
    required: true,
    schema: naming.id,
  };
  const records = `/tables/${table.id}/records`;
  return {
    [records]: {
      get: {
        operationId: `list${name}Records`,
        summary: `List ${table.name}`,
        tags,
        parameters: namedParameters(listQuerySchema),
        responses: answers("Records", `${name}Page`),
      },
      ...(writes.adds
        ? {
            post: {
              operationId: `create${name}Records`,
              summary: `Create ${table.name} records`,
              tags,
              parameters: [
                reason,
                { $ref: "#/components/parameters/idempotencyKey" },
              ],
              requestBody: body(ref(`${name}Creation`)),
              responses: madeOnce(
                answers(
                  "The new records' ids, in the order sent",
                  `${naming.prefix}Written`,
                ),
                "`true` when these are the records an earlier request of the same key created",
              ),
            },
          }
        : {}),
      ...(writes.changes
        ? {
            patch: {
              operationId: `update${name}Records`,
              summary: `Update ${table.name} records`,
              tags,
              parameters: [reason],
              requestBody: body(ref(`${name}Update`)),
              responses: answers("Updated ids", `${naming.prefix}Written`),
            },
          }
        : {}),
      ...(writes.removes
        ? {
            delete: {
              operationId: `delete${name}Records`,
              summary: `Delete ${table.name} records`,
              tags,
              parameters: [
                {
                  name: "records",
                  in: "query",
                  required: true,
                  schema: naming.ids,
                  description: naming.idsNote,
                },
                reason,
              ],
              responses: answers("Deleted ids", `${naming.prefix}Deleted`),
            },
          }
        : {}),
    },
    ...(writes.changes
      ? {
          [`${records}/matching/update`]: {
            post: {
              operationId: `updateMatching${name}Records`,
              summary: `Update the ${table.name} records a filter matches`,
              description: matchingNote("gives the same values to", table),
              tags,
              parameters: [reason],
              requestBody: body(ref(`${name}MatchingUpdate`)),
              responses: answers("Updated ids", `${naming.prefix}Written`),
            },
          },
        }
      : {}),
    ...(writes.removes
      ? {
          [`${records}/matching/delete`]: {
            post: {
              operationId: `deleteMatching${name}Records`,
              summary: `Delete the ${table.name} records a filter matches`,
              description: matchingNote("deletes", table),
              tags,
              parameters: [reason],
              requestBody: body(ref("MatchingDeletion")),
              responses: answers("Deleted ids", `${naming.prefix}Deleted`),
            },
          },
        }
      : {}),
    [`${records}/query`]: {
      post: {
        operationId: `query${name}Records`,
        summary: `List ${table.name}, asked in a body`,
        description:
          "Answers as the list does, and changes nothing: for a filter too long for an address.",
        tags,
        requestBody: body(ref("RecordQuery")),
        responses: answers("Records", `${name}Page`),
      },
    },
    [`/tables/${table.id}/summary`]: {
      get: {
        operationId: `summarize${name}Records`,
        summary: `Count, sum or average ${table.name} records, by group`,
        description:
          "Computed over every record that matches, where the records live: what a program needs when it would read them all to add them up.",
        tags,
        parameters: namedParameters(summaryQuerySchema, summaryParameter),
        responses: answers("The groups and their figures", "Summary"),
      },
    },
    [`/tables/${table.id}/summary/query`]: {
      post: {
        operationId: `query${name}Summary`,
        summary: `Count, sum or average ${table.name} records, asked in a body`,
        description: "Answers as the summary does, and changes nothing.",
        tags,
        requestBody: body(ref("SummaryQuery")),
        responses: answers("The groups and their figures", "Summary"),
      },
    },
    ...(keyFields(table).length > 0
      ? {
          [`${records}/by-key`]: {
            post: {
              operationId: `save${name}Records`,
              summary: `Create or update ${table.name} records by a key field`,
              description:
                "Each record changes the one that holds its value of the key field, whose other fields are kept, or is created when none does. Every record is written, or none is. Sent again, the same request finds the records it made.",
              tags,
              parameters: [reason],
              requestBody: body(ref(`${name}Save`)),
              responses: answers(
                "Each record's id, in the order sent, and whether it was created",
                "Saved",
              ),
            },
          },
        }
      : {}),
    ...(table.external
      ? {}
      : {
          [`/tables/${table.id}/changes`]: {
            get: {
              operationId: `list${name}Changes`,
              summary: `What changed in ${table.name} since a place`,
              description:
                "For a program that keeps a copy of the table. Ask once without `since` to take the place of now, read the table whole, then ask from that place: each answer tells the records added or changed, as they are now, the ids of those gone, and the place to ask from next. A change is told once every write begun before it has ended, and may be told again. A value a record takes from other records (a linked record's title, a lookup, a rollup) changes without its record being told. Refused (403 `changes_under_rules`) to a caller who reads some rows of the table only.",
              tags,
              parameters: Object.values(queryParameters(changesQuerySchema)),
              responses: {
                ...answers("Changes", `${name}Changes`),
                "410": response("ChangesLost"),
              },
            },
          },
          [`/tables/${table.id}/changes/{change}/undo`]: {
            post: {
              operationId: `undo${name}Change`,
              summary: `Undo a write to ${table.name}`,
              description:
                "Undoes one of the caller's own writes, whole or not at all: the records it changed take their values back, those it created go to the trash, those it deleted come back. Refused (409) once another write has touched what it wrote: `row_conflict` names the field, `revert_stale` says a record it created or deleted was written since, or that one it created has been linked from another. A step of a circuit is not undone.",
              tags,
              parameters: [
                {
                  name: "change",
                  in: "path",
                  required: true,
                  schema: { ...TEXT, pattern: CHANGE_ID.source },
                  description: "The `change` the write answered",
                },
                reason,
              ],
              responses: answers("What became of each record", "Undone"),
            },
          },
        }),
    [`${records}/{recordId}`]: {
      get: {
        operationId: `get${name}Record`,
        summary: `Get one ${table.name} record`,
        tags,
        parameters: [recordId, ...namedParameters(recordQuerySchema)],
        responses: answers("Record", `${name}Record`),
      },
    },
    [`${records}/{recordId}/comments`]: {
      get: {
        operationId: `list${name}Comments`,
        summary: `What was said of a ${table.name} record`,
        description:
          "Its latest comments, 500 at most, oldest first. A comment on a field the caller is not shown is left out, and so is a deleted one.",
        tags,
        parameters: [recordId],
        responses: answers("Comments", "CommentList"),
      },
      post: {
        operationId: `comment${name}Record`,
        summary: `Comment on a ${table.name} record`,
        description:
          "In the name of whom the token acts for. Those it names, those who spoke in the thread it answers and those who follow the record are told, as of a comment written in the application.",
        tags,
        parameters: [
          recordId,
          { $ref: "#/components/parameters/idempotencyKey" },
        ],
        requestBody: body(ref("NewComment")),
        responses: madeOnce(
          answers("The new comment's id", "CommentWritten"),
          "`true` when this is the comment an earlier request of the same key created",
        ),
      },
    },
    [`/tables/${table.id}/comments/{commentId}/resolve`]: {
      post: {
        operationId: `resolve${name}Comment`,
        summary: `Resolve a thread on a ${table.name} record`,
        description:
          "The thread is named by its first comment. A reply opens it again, and so does `resolved: false`.",
        tags,
        parameters: [
          { name: "commentId", in: "path", required: true, schema: UUID },
        ],
        requestBody: { ...body(ref("ThreadChange")), required: false },
        responses: answers("How the thread stands", "ThreadChanged"),
      },
    },
    [`${records}/{recordId}/transition`]: {
      post: {
        operationId: `transition${name}Record`,
        summary: `Take a step of a ${table.name} record's circuit`,
        description:
          "Moves the record by one step of its table's circuit, for the caller's roles. A step that asks a signature is taken in the application.",
        tags,
        parameters: [recordId],
        requestBody: body(ref(`${name}Transition`)),
        responses: answers(
          "The state the record left and took",
          `${naming.prefix}Step`,
        ),
      },
    },
  };
}

/** What a write by a filter does, and what it is held to. */
function matchingNote(does: string, table: DescribedTable): string {
  return `One call ${does} every record that matches, all of them or none: name them by \`filter\`, \`view\` or \`search\`, one at least, and send in \`expected\` how many you counted. When another number matches, nothing is written (409 \`matches_differ\`).${table.external === true ? "" : " The records are locked, then matched again before they are written."}`;
}

/** A table's tag is one word: this one, of two, is never a table's. */
const BASE_TAG = "Base catalog";

/** The routes that lead to the tables, and to this document. */
function basePaths(base: { id: string; name: string }): Record<string, Schema> {
  const tags = [BASE_TAG];
  const anyone = {
    "401": response("Unauthenticated"),
    "429": response("RateLimited"),
    "431": response("TooLong"),
    "503": response("NotNow"),
  };
  const refusals = { ...anyone, "404": response("UnknownBase") };
  return {
    "/bases": {
      get: {
        operationId: "listBases",
        summary: "List the bases the token reaches",
        tags,
        responses: {
          "200": {
            description:
              "Bases the token reaches through a role on the base or on one of its tables, each with the role the token has on the base itself",
            ...json(ref("BaseList")),
          },
          ...anyone,
        },
      },
    },
    [`/bases/${base.id}/tables`]: {
      get: {
        operationId: "listTables",
        summary: `List the tables of ${base.name}, with their fields and their views`,
        tags,
        responses: {
          "200": {
            description: "Tables the token reads, in the base's order",
            ...json(ref("BaseTableList")),
          },
          ...refusals,
        },
      },
    },
    [`/bases/${base.id}/openapi.json`]: {
      get: {
        operationId: "getOpenApi",
        summary: "This document",
        tags,
        responses: {
          "200": {
            description: "OpenAPI 3.1, written for the tables the token reads",
            ...json({ type: "object" }),
          },
          ...refusals,
        },
      },
    },
  };
}

const FILE_TAG = "Files of records";

/**
 * The routes of the files that records hold and comments carry, the
 * application's own, which a token calls too: they stand beside the API's
 * address, not under it.
 */
function filePaths(
  tables: readonly DescribedTable[],
  serverUrl: string,
): Record<string, Schema> {
  const holds = (table: DescribedTable, written: boolean) =>
    table.columns.some(
      (column) =>
        column.fieldType === "attachment" &&
        (!written || takesWrites(column, table.writes ?? EVERY_WRITE)),
    );
  if (tables.length === 0) return {};
  const filled = tables.filter((table) => holds(table, true));
  const servers = [{ url: serverUrl }];
  const tags = [FILE_TAG];
  const refusals = {
    "401": response("Unauthenticated"),
    "429": response("RateLimited"),
    "431": response("TooLong"),
    "503": response("NotNow"),
  };
  const refused = (description: string) => ({
    description,
    ...json(ref("ApiError")),
  });
  return {
    "/api/attachments": {
      servers,
      post: {
        operationId: "sendFile",
        summary: "Send a file, to be put in a record or in a comment",
        description:
          "Keeps one file and answers its key. A write then puts the key in a field of files of a record of that table, or a comment on one of its records carries it; a file nothing holds is removed after a while.",
        tags,
        parameters: [
          {
            name: "tableId",
            in: "query",
            required: true,
            schema: UUID,
            description:
              filled.length > 0
                ? `The table of the record or of the comment. Those whose records hold files: ${filled
                    .map((table) => `${table.id} (${table.name})`)
                    .join(", ")}`
                : "The table of the comment: none here has a field of files to write",
          },
          {
            name: "field",
            in: "query",
            schema: { type: "string" },
            description:
              "The field of files it is sent for, by its name: a file the field does not take is then refused at once, not when a record is given it",
          },
          {
            name: "for",
            in: "query",
            schema: { type: "string", enum: ["comment"] },
            description:
              "`comment` for a file a comment will carry: it takes the right to comment, not to write",
          },
        ],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                required: ["file"],
                properties: {
                  file: {
                    type: "string",
                    format: "binary",
                    description: "One file, under its own name",
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "The file as it is kept",
            ...json(ref("SentFile")),
          },
          "400": refused(
            "No file, a form malformed or cut on the way, a file that holds nothing (`attachment_empty`), a type the instance does not take (`attachment_type_refused`), or a kind the field named does not take (`file_not_taken`)",
          ),
          "403": response("Forbidden"),
          "413": refused("A file larger than the instance takes"),
          "415": refused("A body that is no `multipart/form-data`"),
          ...refusals,
        },
      },
    },
    "/api/attachments/{key}": {
      servers,
      get: {
        operationId: "getFile",
        summary: "Read a file of a record or of a comment",
        tags,
        parameters: [
          {
            name: "key",
            in: "path",
            required: true,
            schema: TEXT,
            description:
              "The file's `key`, as a read of its record or of its comments gives it",
          },
        ],
        responses: {
          "200": {
            description:
              "The file's bytes, its type and its name in the headers",
            // A picture, a text or a PDF is given its own type.
            content: {
              "*/*": {
                schema: { type: "string", format: "binary" },
              },
            },
          },
          "404": refused(
            "No such file in a record or a comment the token reads",
          ),
          ...refusals,
        },
      },
    },
  };
}

/**
 * The API's document for one base (ADR 0205), written to be read by people
 * and by the generators that write a program's client from it.
 */
export function buildOpenApi(
  base: { id: string; name: string },
  tables: readonly DescribedTable[],
  serverUrl: string,
) {
  const names = tableIdentifiers(tables);
  const schemas: Record<string, Schema> = { ...SCHEMAS };
  const paths: Record<string, Schema> = basePaths(base);
  const tags = [{ name: BASE_TAG, description: "Bases and their tables" }];
  for (const table of tables) {
    const naming = table.external ? CLIENT : OWN;
    const name = names.get(table.id) ?? table.id;
    tags.push({ name, description: table.name });
    Object.assign(
      schemas,
      sharedByRecords(naming),
      tableSchemas(table, name, naming),
    );
    Object.assign(paths, tablePaths(table, name, naming));
  }
  const files = filePaths(tables, serverUrl);
  if (Object.keys(files).length > 0) {
    tags.push({
      name: FILE_TAG,
      description: "The files that records hold and comments carry",
    });
    Object.assign(schemas, { SentFile: answer({ key: FILE_KEY, ...FILE }) });
    Object.assign(paths, files);
  }
  return {
    openapi: "3.1.0",
    info: {
      title: `TableurDB · ${base.name}`,
      version: "1",
      description:
        "Generated from the base schema. Authenticate with `Authorization: Bearer tdb_…`.",
    },
    servers: [{ url: `${serverUrl}/api/v1` }],
    security: [{ bearer: [] }],
    tags,
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      parameters: {
        ...queryParameters(listQuerySchema),
        ...Object.fromEntries(
          Object.entries(queryParameters(summaryQuerySchema)).map(
            ([name, parameter]) => [summaryParameter(name), parameter],
          ),
        ),
        reason: REASON,
        idempotencyKey: IDEMPOTENCY_KEY,
      } as Record<string, unknown>,
      responses: RESPONSES,
      schemas,
    },
    paths,
  };
}
