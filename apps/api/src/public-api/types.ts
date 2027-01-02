import {
  aggregateFunctionsFor,
  AppError,
  ceilingOf,
  filterNote,
  invalidInputFromZod,
  listItems,
  MAX_SUMMARY_FIGURES,
} from "@tableurdb/core";
import type { Binding, FilterKind } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { KeyRing } from "../auth/key-ring.js";
import type { Bus } from "../realtime/bus.js";
import type { SessionUser } from "../auth/session.js";
import type { TokenScope } from "../auth/tokens.js";
import type { ReadBudget } from "../read-budget.js";
import { z } from "zod";

export const MAX_RECORDS = ceilingOf("api.records_per_call");

/**
 * A whole number as a query writes one: digits and nothing else. `Number`
 * also reads `0x10`, `1e3` and a padded ` 1`, which the document does not
 * call integers. A number that is one already (a tool's argument) is
 * taken as it is.
 */
function wholeNumber(bounds: { min: number; max: number; fallback: number }) {
  return z.preprocess(
    digitsRead,
    z.number().int().min(bounds.min).max(bounds.max).default(bounds.fallback),
  );
}

function digitsRead(value: unknown): unknown {
  return typeof value === "string" && /^\d+$/.test(value)
    ? Number(value)
    : value;
}

/** A yes or no as a query writes one, or as a tool's argument is one. */
const yesOrNo = z.preprocess(
  (value) => (value === "true" ? true : value === "false" ? false : value),
  z.boolean().default(false),
);

const COMMA_IN_A_LABEL =
  "In a comma list, a label that holds a comma is written between double quotes with the signs that go with it, a quote in it doubled,";

/** The terms of a comma list of fields, as `COMMA_IN_A_LABEL` says. */
export function fieldTerms(raw: string | undefined): string[] {
  return listItems(raw ?? "", /,/);
}

/**
 * What a term of a sort names, and the way it orders: `-` before it for
 * descending, unless the sign is the label's own and no other field goes by
 * the rest.
 */
export function sortTerm(
  term: string,
  known: (key: string) => boolean,
): { key: string; direction: "asc" | "desc" } {
  const key = term.replace(/^[-+]/, "");
  return known(term) && !known(key)
    ? { key: term, direction: "asc" }
    : { key, direction: term.startsWith("-") ? "desc" : "asc" };
}

/**
 * What a list of records takes in its query. The document's parameters are
 * written from it, so that it cannot say otherwise than the server reads.
 */
export const listQuerySchema = z.object({
  limit: wholeNumber({ min: 1, max: 1000, fallback: 100 }).describe(
    "Records a page",
  ),
  after: z
    .string()
    .min(1)
    .max(6_000)
    .optional()
    .describe(
      "The `next` of the page before: the list goes on from there. Send the rest of the query as it was, and no `offset`",
    ),
  offset: wholeNumber({ min: 0, max: 10_000_000, fallback: 0 }).describe(
    "Records to skip. To read every page, send `after` instead: an offset misses a record for each one deleted before it meanwhile",
  ),
  exactTotal: yesOrNo.describe(
    "Count the records of a table read whole, however many it holds. `total` is otherwise estimated past a million, and `totalEstimated` says so",
  ),
  view: z
    .uuid()
    .optional()
    .describe(
      "A view of the table: its filter and its sort apply. Name the fields you want in `fields`: every one you may read comes otherwise, those the view hides included",
    ),
  sort: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Comma list of fields, `-` before one for descending, such as `-due,title`. Records where a field is empty come last, or first with `:empty_first` after it, such as `due:empty_first`",
    ),
  groupBy: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "With `perGroup`: comma list of one or two fields, the records that share their values being one group. A date's groups are its days, or `due:week`, `due:month`, `due:quarter`, `due:year`. The records where they are empty are a group too. The groups come one after the other, in their fields' own order",
    ),
  perGroup: z
    .preprocess(digitsRead, z.number().int().min(1).max(1000).optional())
    .describe(
      "Only the first records of each group of `groupBy`, this many at most, in the order `sort` asks: `groupBy=client&perGroup=3&sort=-date` gives the last three orders of every client. `total` counts the records given in all",
    ),
  filter: z.string().min(1).max(20_000).optional().describe(filterNote()),
  search: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Words to find, each in any of the fields that hold text, whatever their case and accents. Between quotes, they are found together, in their order",
    ),
  fields: z
    .string()
    .min(1)
    .max(5_000)
    .optional()
    .describe("Comma list of fields to return"),
  fieldKey: z
    .enum(["name", "label"])
    .default("name")
    .describe(
      `Whether \`sort\`, \`fields\`, \`groupBy\` and the records answered key a field by its name or by its label; a filter takes names. ${COMMA_IN_A_LABEL} such as \`"-Amount, net",Title\``,
    ),
  timeZone: z
    .string()
    .max(64)
    .optional()
    .describe(
      "IANA time zone the days of an instant are counted in, a filter's dates included, but for a field that keeps its own; UTC when absent or unknown",
    ),
});

/**
 * A filter where the caller writes JSON, a body or a tool's arguments: the
 * group itself, or the JSON text a query carries. Both are read alike.
 */
export const filterArgument = z
  .union([listQuerySchema.shape.filter.unwrap(), z.looseObject({})])
  .optional()
  .describe(`${filterNote()} The group itself, not in a text, is read alike.`);

/** The filter as the text a query carries, which bounds and reads it. */
export function filterText(
  filter: z.infer<typeof filterArgument>,
): string | undefined {
  return typeof filter === "object" ? JSON.stringify(filter) : filter;
}

/** A read of records as a body asks it: what its query takes, in JSON. */
export const listBodySchema = listQuerySchema
  .extend({ filter: filterArgument })
  .strict();

/**
 * What a summary of a table takes in its query (ADR 0243): the records are
 * chosen as a list's are, and told by group in place of one by one.
 */
export const summaryQuerySchema = z.object({
  groupBy: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Comma list of one or two fields: the records that share their values are one group. A date's groups are its days, or `due:week`, `due:month`, `due:quarter`, `due:year`, each named by its first day. Absent, one group holds every record",
    ),
  measures: z
    .string()
    .min(1)
    .max(1_000)
    .default("count_all")
    .describe(
      `Comma list of the figures told of each group, ${String(MAX_SUMMARY_FIGURES)} at most: \`count_all\` counts its records, any other names the field it reads, such as \`count_all,sum:amount,avg:amount\`. A field of kind number takes ${figuresOf("number")}; date and datetime, ${figuresOf("date")}; boolean, ${figuresOf("boolean")}; any other kind, ${figuresOf("text")}. \`median\` is told without \`groupBy\` alone`,
    ),
  sort: z
    .string()
    .min(1)
    .max(1_000)
    .optional()
    .describe(
      "Comma list of what orders the groups, each a field of `groupBy` or a figure of `measures` as written there, `-` before one for descending, such as `-sum:amount`. Absent, the groups come in their fields' own order. What holds nothing comes last",
    ),
  limit: wholeNumber({ min: 1, max: 1000, fallback: 100 }).describe(
    "Groups a page",
  ),
  offset: wholeNumber({ min: 0, max: 10_000_000, fallback: 0 }).describe(
    "Groups to skip: those of the pages before",
  ),
  view: z
    .uuid()
    .optional()
    .describe("A view of the table: only the records its filter keeps"),
  filter: listQuerySchema.shape.filter,
  search: listQuerySchema.shape.search,
  fieldKey: z
    .enum(["name", "label"])
    .default("name")
    .describe(
      `Whether \`groupBy\`, \`measures\`, \`sort\` and the answer key a field by its name or by its label; a filter takes names. ${COMMA_IN_A_LABEL} such as \`count_all,"sum:Amount, net"\``,
    ),
  timeZone: z
    .string()
    .max(64)
    .optional()
    .describe(
      "IANA time zone the days of an instant are counted in, a filter's dates included, but for a field that keeps its own; UTC when absent or unknown",
    ),
});

/** A summary as a body asks it. */
export const summaryBodySchema = summaryQuerySchema
  .extend({ filter: filterArgument })
  .strict();

/** The most records one call changes or deletes by a filter. */
export const MAX_MATCHING = ceilingOf("api.matching_records");

/**
 * What a write by a filter takes (ADR 0277): the records, chosen as a list's
 * are, and how many of them the caller counted.
 */
export const matchingQuerySchema = z.object({
  view: summaryQuerySchema.shape.view,
  filter: listQuerySchema.shape.filter,
  search: listQuerySchema.shape.search,
  timeZone: listQuerySchema.shape.timeZone,
  expected: z
    .number()
    .int()
    .min(0)
    .max(MAX_MATCHING)
    .describe(
      `How many records you counted with the same view, filter and words, as a summary's \`count_all\` or a list's \`total\` told it, ${String(MAX_MATCHING)} at most. When another number matches, nothing is written, and the refusal \`matches_differ\` says how many do`,
    ),
});

/** The records a body deletes by a filter. */
export const deleteMatchingBodySchema = matchingQuerySchema
  .extend({ filter: filterArgument })
  .strict();

/** The figures a field of this kind takes, but the count of records. */
function figuresOf(kind: FilterKind): string {
  return aggregateFunctionsFor(kind)
    .filter((fn) => fn !== "count_all")
    .join(", ");
}

/** What a read of a table's changes takes in its query (ADR 0232). */
export const changesQuerySchema = z.object({
  since: z
    .string()
    .min(1)
    .max(300)
    .optional()
    .describe(
      "The `next` of the answer before: what changed after it is told. Absent, nothing is told and `next` is the place of now: take it, read the table whole, then ask from it",
    ),
  limit: wholeNumber({ min: 1, max: 1000, fallback: 100 }).describe(
    "Changes read a call: the records told are at most as many",
  ),
  fieldKey: listQuerySchema.shape.fieldKey,
});

/** What one record takes in its query. */
export const recordQuerySchema = listQuerySchema.pick({ fieldKey: true });

/**
 * What a query says. A parameter it does not take is refused, as a body's
 * and a tool's are: left aside, a filter misspelt answers every record.
 * The refusal lists what is taken, and repeats nothing of what was sent.
 */
export function readQuery<Schema extends z.ZodObject>(
  schema: Schema,
  value: unknown,
): z.output<Schema> {
  const parsed = schema.strict().safeParse(value);
  if (parsed.success) return parsed.data as z.output<Schema>;
  if (parsed.error.issues[0]?.code === "unrecognized_keys") {
    const taken = Object.keys(schema.shape).join(", ");
    throw new AppError(
      "invalid_query",
      taken === "" ? "it takes no parameter" : `the parameters are ${taken}`,
    );
  }
  throw invalidInputFromZod(parsed.error, "invalid_query");
}

/** The filter in its place: a refusal says that it is the one at fault. */
const filterBodySchema = z.object({ filter: filterArgument });

/**
 * A body that asks what a query does, as that query: the filter in the text
 * a query carries, so that both are bounded, read and refused by one schema.
 */
export function queryOfBody(
  body: unknown,
  /** What a part of it wrong is refused as: a query's, or a write's body. */
  code: "invalid_query" | "invalid_body" = "invalid_query",
): unknown {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new AppError("invalid_body");
  }
  if (!("filter" in body)) return body;
  const read = filterBodySchema.safeParse(body);
  if (!read.success) throw invalidInputFromZod(read.error, code);
  return { ...body, filter: filterText(read.data.filter) };
}

export type PublicApiDeps = {
  db: Database;
  bus: Bus;
  publicUrl: string;
  /** Seals the text a list gives for its next page. */
  keys: KeyRing;
  log: (error: unknown, message: string) => void;
};

/** Who calls: a person, and the token's scope when a token was used. */
export type Actor = {
  user: SessionUser;
  bindings: Binding[];
  scope?: TokenScope;
  /** A script, which may send what it reads anywhere, as a token may. */
  takesOut?: boolean;
  /** What this request may hold of the rows it reads (ADR 0110). */
  readBudget?: ReadBudget;
};
