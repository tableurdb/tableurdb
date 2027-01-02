import { z } from "zod";
import { MAX_TABLE_FIELDS } from "./limits";
import { columnNameSchema } from "./names";
import { filterGroupSchema, type FilterGroup } from "./filter";
import { timeZoneInputSchema } from "./schemas";

const COLUMN_ACCESS = ["hide", "read", "write"] as const;
export type ColumnAccess = (typeof COLUMN_ACCESS)[number];

const columnAccessSchema = z.enum(COLUMN_ACCESS);

export const columnAclEntrySchema = z
  .object({
    column: columnNameSchema,
    access: columnAccessSchema,
    /**
     * The rows, among those the rule reaches, on which the field has this
     * access; hidden on the others (ADR 0145). Absent, every row.
     */
    rows: filterGroupSchema.optional(),
  })
  .strict()
  // A field hidden on every row is hidden on some of them too.
  .refine((entry) => entry.rows === undefined || entry.access !== "hide", {
    error: "A hidden field holds on no row",
    path: ["rows"],
  });

export const getTableAclInputSchema = z.object({ tableId: z.uuid() }).strict();

/**
 * Whom a table's rule is about (ADR 0131): one person, or a group, whose
 * attribution on the table it narrows. Exactly one: an input that names
 * both, or neither, is refused.
 */
export type AclSubject = { userId: string } | { groupId: string };

/**
 * The rule as whoever saves it was shown it, as `catalog.tableAcl` gives it:
 * it may name the mark left by fields deleted for good beside every field.
 */
const openedRuleSchema = z
  .object({
    rowFilter: filterGroupSchema.nullable(),
    columns: z.array(columnAclEntrySchema).max(MAX_TABLE_FIELDS + 1),
    viewIds: z.array(z.uuid()).nullable(),
  })
  .strict();

const ruleShape = {
  tableId: z.uuid(),
  rowFilter: filterGroupSchema.nullable(),
  columns: z.array(columnAclEntrySchema).max(MAX_TABLE_FIELDS),
  /**
   * Shared views this member may open. Null: every one. Omitted: those the
   * rule names already.
   */
  viewIds: z.array(z.uuid()).max(200).nullable().optional(),
  /** Refused when the rule is no longer this one (ADR 0311). */
  opened: openedRuleSchema.optional(),
};

export const setTableAclInputSchema = z.union([
  z.object({ ...ruleShape, userId: z.uuid() }).strict(),
  z.object({ ...ruleShape, groupId: z.uuid() }).strict(),
]);

const clearShape = { tableId: z.uuid(), opened: openedRuleSchema.optional() };

export const clearTableAclInputSchema = z.union([
  z.object({ ...clearShape, userId: z.uuid() }).strict(),
  z.object({ ...clearShape, groupId: z.uuid() }).strict(),
]);

/** The subject an input names, without its other keys. */
export function aclSubjectOf(input: AclSubject): AclSubject {
  return "userId" in input
    ? { userId: input.userId }
    : { groupId: input.groupId };
}

export const viewAsInputSchema = z
  .object({
    tableId: z.uuid(),
    userId: z.uuid(),
    limit: z.int().min(1).max(50).default(10),
    timeZone: timeZoneInputSchema.optional(),
  })
  .strict();

/** What a rule says: the rows, each field's access, and the views. */
export type AclRule = {
  rowFilter: FilterGroup | null;
  columns: readonly ColumnAclEntry[];
  /** Null: every shared view. */
  viewIds: readonly string[] | null;
};

/** One person's or one group's rules on a table. */
export type TableAcl = AclSubject & AclRule;
export type ColumnAclEntry = z.infer<typeof columnAclEntrySchema>;
