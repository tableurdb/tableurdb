import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { FigureTrigger } from "@tableurdb/core";

/** What each aggregate is called, under a grid's column and on a dashboard. */
export const AGGREGATE_LABELS: Record<string, MessageDescriptor> = {
  count_all: msg({ message: "Number", context: "how many rows" }),
  count_empty: msg`Empty`,
  count_filled: msg`Filled`,
  count_unique: msg`Unique`,
  percent_empty: msg`% empty`,
  percent_filled: msg`% filled`,
  percent_unique: msg`% unique`,
  sum: msg`Sum`,
  avg: msg`Average`,
  median: msg`Median`,
  min: msg`Min`,
  max: msg`Max`,
  std_dev: msg`Standard deviation`,
  earliest: msg`Earliest`,
  latest: msg`Latest`,
  date_range_days: msg`Range (days)`,
  checked: msg({ message: "Checked", context: "boxes of a column" }),
  unchecked: msg`Unchecked`,
  percent_checked: msg`% checked`,
  percent_unchecked: msg`% unchecked`,
};

/** What a rollup makes of the rows it reads, as people name it. */
export const ROLLUP_LABELS: Record<string, MessageDescriptor> = {
  count: msg`Count of links`,
  counta: msg`Count of values`,
  count_unique: msg`Unique values`,
  sum: msg`Sum`,
  avg: msg`Average`,
  sum_distinct: msg`Sum of distinct values`,
  avg_distinct: msg`Mean of distinct values`,
  std_dev: msg`Standard deviation (sample)`,
  variance: msg`Variance (sample)`,
  std_dev_pop: msg`Standard deviation (population)`,
  variance_pop: msg`Variance (population)`,
  min: msg`Minimum`,
  max: msg`Maximum`,
  and: msg`All true`,
  or: msg`Any true`,
  concatenate: msg`Concatenate`,
  array_unique: msg`Unique list`,
  earliest: msg`Earliest date`,
  latest: msg`Latest date`,
};

/** How a figure passes its value, in words. */
export const FIGURE_PASSES: Record<FigureTrigger["is"], MessageDescriptor> = {
  lt: msg`falls below`,
  lte: msg`falls to or below`,
  gte: msg`rises to or above`,
  gt: msg`rises above`,
};
