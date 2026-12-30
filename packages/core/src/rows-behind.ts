/**
 * What keeps a read to the rows a figure is worked out from (ADR 0295): the
 * groups it stands for, told apart as the figure tells them, and not by a
 * filter, which finds "north" where a chart draws it beside "North".
 */
import { z } from "zod";
import { filterInputSchema } from "./filter";
import { ceilingOf } from "./limits";
import { columnNameSchema } from "./names";

/** A key longer than this is no address: its rows are not asked for. */
export const MAX_KEY_CHARS = ceilingOf("read.group_key_chars");

const groupKeptSchema = z.strictObject({
  column: columnNameSchema,
  /** What a key covers when the values are dates: its day unless said. */
  span: z.enum(["week", "month", "quarter", "year"]).optional(),
  /**
   * The keys kept, as a figure gives them: `null` for the rows that hold
   * nothing. A funnel's step is several: its own and those after it.
   */
  keys: z
    .array(z.string().max(MAX_KEY_CHARS).nullable())
    .min(1)
    .max(ceilingOf("read.groups")),
});
export type GroupKept = z.infer<typeof groupKeptSchema>;

/** One of the equal bins a number field is counted in, from 0. */
const binKeptSchema = z
  .strictObject({
    column: columnNameSchema,
    /** The least and the greatest value the bins share. */
    lo: z.number(),
    hi: z.number(),
    bins: z.int().min(1).max(ceilingOf("chart.histogram_bins")),
    at: z.int().min(0),
  })
  .refine(({ lo, hi, bins, at }) => lo <= hi && at < bins);
export type BinKept = z.infer<typeof binKeptSchema>;

export const rowsBehindSchema = z.strictObject({
  /**
   * The view the figure reads: its filter and its search hold, whichever view
   * the rows are then shown in.
   */
  viewId: z.uuid().optional(),
  /** What its dashboard's filters keep, and what its measure counts. */
  filter: filterInputSchema.optional(),
  /** A chart's category and series, a pivot table's line and column. */
  groups: z.array(groupKeptSchema).max(2).optional(),
  bin: binKeptSchema.optional(),
});
export type RowsBehind = z.infer<typeof rowsBehindSchema>;
