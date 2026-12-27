import {
  type FilterKind,
  filterInputSchema,
  MAX_FILTER_CONDITIONS,
  MAX_FILTER_DEPTH,
  OPERATORS_BY_KIND,
} from "./filter";

/**
 * A filter in words, for whoever writes one by hand: a program over the
 * API, an assistant over MCP. The operators come from the tables a filter
 * is read with, so that what is said is what is taken.
 */

const DAY =
  'a day as "2026-12-31", or {"mode": "today"}, or {"mode": "days_ago", "days": 7}; is_within takes {"mode": "past_days", "days": 7} or {"mode": "this_month"}; is_between takes [from, to], a blank end left open';
const CLOCK = `${DAY}. By the clock, is_within takes {"mode": "past_hours", "hours": 2} or {"mode": "next_minutes", "minutes": 30}, and is_before and is_after take {"mode": "now"}, {"mode": "hours_ago", "hours": 2} or {"mode": "minutes_from_now", "minutes": 30}`;
const NAMES = "a list of option names, written as the field has them";

/** What a condition on a field of each kind compares with. */
const VALUES_BY_KIND: Record<FilterKind, string> = {
  text: "a text; is_any_of and is_none_of take a list of texts",
  number:
    'a number, or its digits as a text; is_between takes two texts, ["1", "10"], a blank end left open',
  boolean: "true or false",
  date: DAY,
  datetime: CLOCK,
  options: `${NAMES}; contains and not_contains take a text`,
  users: "a list of account ids; me is the caller",
  user: "an account id, or a list of them; me is the caller",
  files: "no value",
  links:
    "a list of the linked records' ids; contains and not_contains take a text",
  array: "a list of texts; contains and not_contains take a text",
};

const GROUP =
  'a group is {"conjunction": "and" or "or", "conditions": [conditions or groups]}';
const CONDITION = 'a condition is {"column", "op", "value"}';
const COLUMN = "the name of a field, never its label";

/** The operators a field of this kind takes, and what they compare with. */
export function filterKindNote(kind: FilterKind): string {
  return `a field of kind ${kind} takes ${OPERATORS_BY_KIND[kind].join(", ")}, with ${VALUES_BY_KIND[kind]}`;
}

/** A filter's whole shape: what a caller needs to write one. */
export function filterNote(): string {
  // Two kinds read alike are said once.
  const said = new Map<string, FilterKind[]>();
  for (const kind of Object.keys(VALUES_BY_KIND) as FilterKind[]) {
    const line = `${OPERATORS_BY_KIND[kind].join(", ")}, with ${VALUES_BY_KIND[kind]}`;
    said.set(line, [...(said.get(line) ?? []), kind]);
  }
  return [
    'A filter as JSON text, such as {"conjunction":"and","conditions":[{"column":"due","op":"is_before","value":"2026-12-31"}]}.',
    `In it, ${GROUP}, and ${CONDITION}, where column is ${COLUMN}; is_empty and is_not_empty take no value, and every other operator needs one.`,
    "What op and value may be depends on the field's kind.",
    ...[...said].map(([line, kinds]) => `${kinds.join(" and ")}: ${line}.`),
  ].join(" ");
}

type Issue = {
  code?: string;
  path: PropertyKey[];
  errors?: Issue[][];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What `input` holds at a path. */
function heldAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let held = input;
  for (const step of path) {
    if (Array.isArray(held)) held = held[Number(step)];
    else if (isRecord(held) && Object.hasOwn(held, step))
      held = held[String(step)];
    else return undefined;
  }
  return held;
}

/**
 * Where the first fault lies. An entry of a group is a condition or a
 * group: it is read as the one it looks like.
 */
function faultPath(input: unknown, issue: Issue): PropertyKey[] {
  const { path } = issue;
  if (issue.code !== "invalid_union" || path.at(-1) === "value") return path;
  const entry = heldAt(input, path);
  const asGroup =
    isRecord(entry) && ("conditions" in entry || "conjunction" in entry);
  const inner = issue.errors?.[asGroup ? 1 : 0]?.[0];
  return inner ? [...path, ...faultPath(entry, inner)] : path;
}

/**
 * Why a filter's shape is refused, and what it should be; nothing when the
 * shape is right. Nothing the caller typed is said back: the place is told
 * by its keys and numbers, which are the filter's own.
 */
export function filterFault(input: unknown): string | undefined {
  const parsed = filterInputSchema.safeParse(input);
  if (parsed.success) return undefined;
  const issue = parsed.error.issues[0] as Issue | undefined;
  if (!issue || issue.code === "custom") {
    return issue && "params" in issue
      ? "is_between takes two ends, each a text"
      : `${MAX_FILTER_DEPTH} levels and ${MAX_FILTER_CONDITIONS} conditions at most`;
  }
  const path = faultPath(input, issue);
  const last = path.at(-1);
  const place = path.length === 0 ? "" : `${path.join(".")}: `;
  switch (last) {
    case "column":
      return `${place}${COLUMN}`;
    case "op":
      return `${place}one of ${[...new Set(Object.values(OPERATORS_BY_KIND).flat())].join(", ")}`;
    case "value":
      return `${place}a text, a number, true or false, a list of texts, or a day such as {"mode": "today"}`;
    case "conjunction":
    case "conditions":
      return `${place}${GROUP}`;
    default: {
      const held = heldAt(input, path);
      const group =
        path.length === 0 ||
        (isRecord(held) && ("conditions" in held || "conjunction" in held));
      return `${place}${group ? GROUP : CONDITION}`;
    }
  }
}
