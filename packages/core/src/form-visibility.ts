/**
 * Form fields shown only when earlier answers match a condition. The same
 * function decides in the browser, as the person answers, and in the API,
 * when the answers arrive: there, a field not shown is never required, and
 * an answer to one its condition hides is refused rather than lost, whoever
 * calls. The two may differ: a condition may count minutes from now.
 *
 * - A field left out of the form is never shown, and nobody answers it: a
 *   condition on it is left out, as on a field placed after.
 * - A field without a condition is shown.
 * - A condition counts only on fields placed before the field; the others
 *   are left out (the form's editor says so). A condition that applies to
 *   nothing shows the field.
 * - A condition reads only the answers of fields shown: a field hidden by
 *   its own condition reads as empty, so hiding it hides, in turn, the
 *   fields that depend on it.
 * - A condition on a field deleted for good (`REMOVED_FIELD`) can never be
 *   answered: it hides its field until it is set again (the form's editor
 *   says so).
 */
import { ownValue } from "./own-value";
import {
  isFilterGroup,
  type FilterCondition,
  type FilterGroup,
} from "./filter";
import { evaluateFilter, type FilterEvalContext } from "./filter-eval";
import { type CellColumn, coerceCellValue } from "./cell-values";
import { isBlankCell } from "./schemas";
import { REMOVED_FIELD } from "./view-config";

export type FormFieldRule = {
  column: string;
  hidden?: boolean;
  showIf?: FilterGroup;
};

/**
 * The condition of a field that is asked no more, whatever is answered: it is
 * not shown, and reads as empty where another's condition names it.
 */
export const NEVER_SHOWN: FilterGroup = {
  conjunction: "and",
  conditions: [{ column: REMOVED_FIELD, op: "is_not_empty" }],
};

/** The fields shown, in the form's order, given the answers so far. */
export function visibleFormFields(
  fields: readonly FormFieldRule[],
  answers: Readonly<Record<string, unknown>>,
  context: FilterEvalContext,
): string[] {
  const shown: string[] = [];
  const before = new Set<string>();
  const read: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.hidden) continue;
    const placed = new Set(before);
    before.add(field.column);
    if (field.showIf && conditionFields(field.showIf).includes(REMOVED_FIELD)) {
      continue;
    }
    const condition = field.showIf ? onFields(field.showIf, placed) : undefined;
    if (condition && evaluateFilter(condition, read, context) === false) {
      continue;
    }
    shown.push(field.column);
    read[field.column] = ownValue(answers, field.column);
  }
  return shown;
}

/**
 * Whether an answer says something, which is lost once its field is not
 * shown: a box left unticked does not.
 */
export function saysSomething(answer: unknown): boolean {
  return answer !== false && !isBlankCell(answer);
}

/**
 * Whether an answer a form requires is missing: nothing was said or, of a box
 * to tick, it is not ticked. "I accept the terms", required, is not answered
 * by a box ticked and unticked. A field that shows Yes and No asks for one of
 * them, and No is an answer.
 */
export function answerMissing(
  column: Pick<CellColumn, "fieldType" | "config">,
  answer: unknown,
): boolean {
  if (isBlankCell(answer)) return true;
  if (column.fieldType !== "boolean") return false;
  return (
    column.config.appearance !== "yes_no" &&
    coerceCellValue(column, answer) !== true
  );
}

/**
 * The fields a field's condition names that are not placed before it, or
 * that the form does not ask: a condition on them is left out.
 */
export function misplacedConditionFields(
  fields: readonly FormFieldRule[],
): Map<string, string[]> {
  const misplaced = new Map<string, string[]>();
  const before = new Set<string>();
  for (const field of fields) {
    if (field.hidden) continue;
    if (field.showIf) {
      const named = conditionFields(field.showIf).filter(
        (name) => !before.has(name) && name !== REMOVED_FIELD,
      );
      if (named.length > 0) misplaced.set(field.column, named);
    }
    before.add(field.column);
  }
  return misplaced;
}

/** The fields whose condition names a field deleted for good: hidden. */
export function heldConditionFields(
  fields: readonly FormFieldRule[],
): Set<string> {
  return new Set(
    fields
      .filter(
        (field) =>
          field.showIf && conditionFields(field.showIf).includes(REMOVED_FIELD),
      )
      .map((field) => field.column),
  );
}

function conditionFields(group: FilterGroup): string[] {
  return group.conditions.flatMap((node) =>
    isFilterGroup(node) ? conditionFields(node) : [node.column],
  );
}

/** `group` without its conditions on fields outside `allowed`. */
function onFields(
  group: FilterGroup,
  allowed: ReadonlySet<string>,
): FilterGroup {
  return {
    conjunction: group.conjunction,
    conditions: group.conditions.flatMap(
      (node): Array<FilterCondition | FilterGroup> => {
        if (isFilterGroup(node)) return [onFields(node, allowed)];
        return allowed.has(node.column) ? [node] : [];
      },
    ),
  };
}
