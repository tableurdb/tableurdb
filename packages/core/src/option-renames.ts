/**
 * What becomes of the settings that name an option once it is renamed. The
 * rows take its new name in the same transaction: a condition on it keeps
 * the rows it kept, on a view, a rule, a webhook or an automation.
 */
import type { AutomationAction, AutomationStep } from "./automation";
import type { AutomationParts } from "./automation-fields";
import { newOptionNames, type OptionRename } from "./field-config";
import {
  attributeOf,
  type FilterCondition,
  type FilterGroup,
  type FilterOperator,
  isFilterGroup,
} from "./filter";
import type { FormulaExpr } from "./formula";
import { REMOVED_FIELD, type ViewConfig } from "./view-config";

export type RenamedOptions = {
  /** What a value becomes, by the option it named: two merged are one. */
  values: ReadonlyMap<string, string>;
  /**
   * What a condition names now. Not an option merged into another: its rows
   * are no longer apart, and the condition would keep more or fewer of them.
   */
  conditions: ReadonlyMap<string, string>;
  /**
   * Options merged into another whose name a third one takes: a condition
   * left as it was would take that one up.
   */
  taken: ReadonlySet<string>;
  /**
   * Whether who renames may write the field on every row. Merging two
   * options is then no more than they could do row by row; from anyone
   * else, no condition may keep a row it did not keep before.
   */
  writes: boolean;
};

/** The renames of a field whose options were `before` and are `after`. */
export function renamedOptions(
  before: readonly string[],
  after: readonly string[],
  renames: readonly OptionRename[],
  writes: boolean,
): RenamedOptions | null {
  const values = newOptionNames(renames);
  if (values.size === 0) return null;
  const bearers = new Map<string, number>();
  for (const name of new Set([...before, ...values.keys()])) {
    const now = values.get(name) ?? name;
    bearers.set(now, (bearers.get(now) ?? 0) + 1);
  }
  const conditions = new Map<string, string>();
  const taken = new Set<string>();
  for (const [was, now] of values) {
    if (bearers.get(now) === 1) conditions.set(was, now);
    else if (after.includes(was)) taken.add(was);
  }
  return { values, conditions, taken, writes };
}

/** The operators that keep out the rows holding what they name. */
const EXCLUDING: ReadonlySet<FilterOperator> = new Set([
  "is_not",
  "is_none_of",
  "has_none_of",
  "not_contains",
]);

/** The operators whose value is an option, or a list of them. */
const NAMING_OPTIONS: ReadonlySet<FilterOperator> = new Set([
  "is",
  "is_not",
  "is_any_of",
  "is_none_of",
  "has_any_of",
  "has_all_of",
  "has_none_of",
  "is_exactly",
]);

/** A filter whose conditions on the field `column` follow its options. */
export function filterOptionsRenamed(
  group: FilterGroup,
  column: string,
  renamed: RenamedOptions,
): FilterGroup {
  return {
    ...group,
    conditions: group.conditions.map((node) => {
      if (isFilterGroup(node)) {
        return filterOptionsRenamed(node, column, renamed);
      }
      return node.column === column ? conditionRenamed(node, renamed) : node;
    }),
  };
}

/**
 * A condition that names its option as the rows now do. Where it cannot be
 * followed and would let through what it held back, it names no field any
 * more, and keeps every row out until someone who may change it saves it.
 */
function conditionRenamed(
  condition: FilterCondition,
  renamed: RenamedOptions,
): FilterCondition {
  const next = NAMING_OPTIONS.has(condition.op)
    ? namesRenamed(condition, renamed)
    : condition;
  if (!next) return { ...condition, column: REMOVED_FIELD };
  const wider =
    // The reader's own attribute: which options it names is not known here.
    attributeOf(condition.value) !== undefined ||
    [...renamed.values].some(
      ([was, now]) => !keeps(condition, was) && keeps(next, now),
    );
  return wider && (EXCLUDING.has(condition.op) || !renamed.writes)
    ? { ...condition, column: REMOVED_FIELD }
    : next;
}

/** The condition with the new names, or null when another took one of them. */
function namesRenamed(
  condition: FilterCondition,
  { conditions, taken }: RenamedOptions,
): FilterCondition | null {
  const { op, value } = condition;
  if (typeof value !== "string" && !Array.isArray(value)) return condition;
  // These two compare without case, as they read.
  const folded = op === "is" || op === "is_not";
  const optionOf = (name: string, options: Iterable<string>) => {
    const known = [...options];
    return known.includes(name)
      ? name
      : known.find((option) => folded && sameText(option, name));
  };
  const named = Array.isArray(value) ? value : [value];
  if (named.some((name) => optionOf(name, taken) !== undefined)) return null;
  const now = (name: string) =>
    conditions.get(optionOf(name, conditions.keys()) ?? "") ?? name;
  return {
    ...condition,
    value: Array.isArray(value) ? value.map(now) : now(value),
  };
}

const sameText = (left: string, right: string) =>
  left.toLowerCase() === right.toLowerCase();

/** Whether a condition keeps a row for the option `name` it holds. */
function keeps({ op, value }: FilterCondition, name: string): boolean {
  const names = Array.isArray(value) ? value : [value];
  const text = typeof value === "string" ? value.toLowerCase() : null;
  const option = name.toLowerCase();
  switch (op) {
    case "is":
      return text === option;
    case "is_not":
      return text !== null && text !== option;
    case "is_any_of":
    case "has_any_of":
    case "has_all_of":
    case "is_exactly":
      return names.includes(name);
    case "is_none_of":
    case "has_none_of":
      return !names.includes(name);
    case "contains":
      return text !== null && option.includes(text);
    case "not_contains":
      return text !== null && !option.includes(text);
    case "starts_with":
      return text !== null && option.startsWith(text);
    case "ends_with":
      return text !== null && option.endsWith(text);
    default:
      return false;
  }
}

/** A view's settings that follow the options of its field `column`. */
export function viewOptionsRenamed(
  config: ViewConfig,
  column: string,
  renamed: RenamedOptions,
): ViewConfig {
  const on = (filter: FilterGroup) =>
    filterOptionsRenamed(filter, column, renamed);
  const { filter, color, format, form, collapsedStacks } = config;
  return {
    ...config,
    ...(filter ? { filter: on(filter) } : {}),
    ...(color?.rules
      ? {
          color: {
            ...color,
            rules: color.rules.map((rule) => ({
              ...rule,
              filter: on(rule.filter),
            })),
          },
        }
      : {}),
    ...(format
      ? {
          format: format.map((rule) => ({ ...rule, filter: on(rule.filter) })),
        }
      : {}),
    ...(form?.fields
      ? {
          form: {
            ...form,
            fields: form.fields.map((field) =>
              field.showIf ? { ...field, showIf: on(field.showIf) } : field,
            ),
          },
        }
      : {}),
    ...(collapsedStacks && config.stackColumn === column
      ? {
          collapsedStacks: [
            ...new Set(
              collapsedStacks.map((name) => renamed.values.get(name) ?? name),
            ),
          ],
        }
      : {}),
  };
}

/**
 * A formula whose texts compared to the field `column` follow its options:
 * `{state} = "Done"`, either way round, and what SWITCH compares it to. Any
 * other text of it may mean something else, and stays.
 */
export function formulaOptionsRenamed(
  expr: FormulaExpr,
  column: string,
  { values }: Pick<RenamedOptions, "values">,
): FormulaExpr {
  const inside = (node: FormulaExpr) =>
    formulaOptionsRenamed(node, column, { values });
  const isField = (node: FormulaExpr | undefined) =>
    node?.op === "col" && node.name === column;
  const option = (node: FormulaExpr): FormulaExpr =>
    node.op === "str"
      ? { ...node, value: values.get(node.value) ?? node.value }
      : inside(node);
  switch (expr.op) {
    case "num":
    case "str":
    case "bool":
    case "col":
      return expr;
    case "neg":
      return { ...expr, arg: inside(expr.arg) };
    case "if":
      return {
        ...expr,
        cond: inside(expr.cond),
        then: inside(expr.then), // NOSONAR: a formula node's key, never a function
        else: inside(expr.else),
      };
    case "call": {
      const matches = expr.fn === "switch" && isField(expr.args[0]);
      return {
        ...expr,
        // The subject, then each text and its result; a last one alone is
        // what is given when none matches.
        args: expr.args.map((arg, index) =>
          matches && index % 2 === 1 && index < expr.args.length - 1
            ? option(arg)
            : inside(arg),
        ),
      };
    }
    case "eq":
    case "neq":
      return {
        ...expr,
        left: isField(expr.right) ? option(expr.left) : inside(expr.left),
        right: isField(expr.left) ? option(expr.right) : inside(expr.right),
      };
    default:
      return { ...expr, left: inside(expr.left), right: inside(expr.right) };
  }
}

/** A text an automation writes in the field: an option, or a list of them. */
function textRenamed(
  text: string,
  values: ReadonlyMap<string, string>,
): string {
  const whole = values.get(text.trim());
  if (whole !== undefined) return whole;
  const parts = text.split(",").map((part) => part.trim());
  return parts.some((part) => values.has(part))
    ? parts.map((part) => values.get(part) ?? part).join(", ")
    : text;
}

/**
 * A change waited for, between the options as they are now named. Each side
 * is followed as a condition on its options is: where one cannot be, the
 * trigger names no field any more, and waits for someone to save it.
 */
function changeRenamed(
  trigger: Extract<AutomationParts["trigger"], { type: "value_changed" }>,
  renamed: RenamedOptions,
): AutomationParts["trigger"] {
  const { before, after, column } = trigger;
  const side = (options: readonly string[]) =>
    conditionRenamed({ column, op: "is_any_of", value: [...options] }, renamed);
  const sides = [before, after].map((options) =>
    options?.length ? side(options) : undefined,
  );
  if (sides.some((next) => next?.column === REMOVED_FIELD)) {
    return { ...trigger, column: REMOVED_FIELD };
  }
  const [left, taken] = sides.map((next) =>
    Array.isArray(next?.value) ? next.value : undefined,
  );
  return {
    ...trigger,
    ...(left ? { before: left } : {}),
    ...(taken ? { after: taken } : {}),
  };
}

/**
 * An automation that follows the options of the field `name` of `tableId`,
 * or null when it names none: its filters, and the values it writes. A
 * script's code is a text of its own, left as written.
 */
export function automationOptionsRenamed(
  parts: AutomationParts,
  tableId: string,
  name: string,
  renamed: RenamedOptions,
): (Pick<AutomationParts, "trigger"> & { actions: AutomationAction[] }) | null {
  const on = (filter: FilterGroup, rowsOf: string) =>
    rowsOf === tableId ? filterOptionsRenamed(filter, name, renamed) : filter;
  const written = (values: Readonly<Record<string, string>>, into: string) =>
    into === tableId && Object.hasOwn(values, name)
      ? { ...values, [name]: textRenamed(values[name] ?? "", renamed.values) }
      : { ...values };
  const steps = (
    list: readonly AutomationStep[],
    rowsOf: string,
  ): AutomationStep[] =>
    list.map((step) => {
      if (step.type === "update_record") {
        return { ...step, values: written(step.values, rowsOf) };
      }
      if (step.type === "create_record") {
        return { ...step, values: written(step.values, step.tableId) };
      }
      return step;
    });
  let { trigger } = parts;
  if (trigger.type === "enters_filter") {
    trigger = { ...trigger, filter: on(trigger.filter, parts.tableId) };
  } else if (
    trigger.type === "value_changed" &&
    parts.tableId === tableId &&
    trigger.column === name
  ) {
    trigger = changeRenamed(trigger, renamed);
  }
  const actions = parts.actions.flatMap((action): AutomationAction[] => {
    if (action.type === "branch") {
      const { otherwise } = action;
      return [
        {
          ...action,
          when: on(action.when, parts.tableId),
          then: steps(action.then, parts.tableId), // NOSONAR: a stored JSON key holding steps, never a function
          ...(otherwise ? { otherwise: steps(otherwise, parts.tableId) } : {}),
        },
      ];
    }
    if (action.type === "for_each") {
      return [
        {
          ...action,
          ...(action.filter
            ? { filter: on(action.filter, action.tableId) }
            : {}),
          actions: steps(action.actions, action.tableId),
        },
      ];
    }
    if (action.type === "wait") {
      return [
        action.until
          ? { ...action, until: on(action.until, parts.tableId) }
          : action,
      ];
    }
    return action.type === "import_file"
      ? [action]
      : steps([action], parts.tableId);
  });
  const next = { trigger, actions };
  return JSON.stringify(next) ===
    JSON.stringify({ trigger: parts.trigger, actions: parts.actions })
    ? null
    : next;
}
