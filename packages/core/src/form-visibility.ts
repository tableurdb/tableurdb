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
 * - A section (ADR 0292) takes the fields that follow it, until the next one:
 *   not shown, it shows none of them. Its condition is read where it stands.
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
import {
  conditionApplies,
  evaluateFilter,
  type FilterEvalContext,
} from "./filter-eval";
import { type CellColumn, coerceCellValue } from "./cell-values";
import { isBlankCell } from "./schemas";
import { formItemKey, isFormSection, REMOVED_FIELD } from "./view-config";

/** What the visibility of a form's field is decided by. */
export type FormFieldRule = {
  column: string;
  hidden?: boolean;
  showIf?: FilterGroup;
};

/** What the visibility of one of its sections is. */
export type FormSectionRule = { section: string; showIf?: FilterGroup };

type FormItemRule = FormFieldRule | FormSectionRule;

/**
 * The condition of a field that is asked no more, whatever is answered: it is
 * not shown, and reads as empty where another's condition names it.
 */
export const NEVER_SHOWN: FilterGroup = {
  conjunction: "and",
  conditions: [{ column: REMOVED_FIELD, op: "is_not_empty" }],
};

/** What a form shows, given the answers so far: its fields and sections. */
export type FormShown = {
  fields: ReadonlySet<string>;
  sections: ReadonlySet<string>;
};

/** What a form shows, in its order, given the answers so far. */
export function shownOfForm(
  items: readonly FormItemRule[],
  answers: Readonly<Record<string, unknown>>,
  context: FilterEvalContext,
): FormShown {
  const fields = new Set<string>();
  const sections = new Set<string>();
  const before = new Set<string>();
  const read: Record<string, unknown> = {};
  const holds = (showIf: FilterGroup | undefined): boolean => {
    if (!showIf) return true;
    if (conditionFields(showIf).includes(REMOVED_FIELD)) return false;
    return evaluateFilter(onFields(showIf, before), read, context) !== false;
  };
  let within = true;
  for (const item of items) {
    if (isFormSection(item)) {
      within = holds(item.showIf);
      if (within) sections.add(item.section);
      continue;
    }
    if (item.hidden) continue;
    if (within && holds(item.showIf)) {
      fields.add(item.column);
      read[item.column] = ownValue(answers, item.column);
    }
    before.add(item.column);
  }
  return { fields, sections };
}

/** The fields shown, in the form's order, given the answers so far. */
export function visibleFormFields(
  items: readonly FormItemRule[],
  answers: Readonly<Record<string, unknown>>,
  context: FilterEvalContext,
): string[] {
  return [...shownOfForm(items, answers, context).fields];
}

/** A part of a form as it is drawn: what heads it, and its fields. */
export type FormPart<Section> = {
  /** What begins it, or null for what comes before the first section. */
  section: Section | null;
  fields: string[];
};

/** A page of a form: the section that begins it, null for the first. */
export type FormPage<Section> = {
  id: string | null;
  parts: FormPart<Section>[];
};

/**
 * The pages of a form as they are drawn, each made of its parts, given what is
 * shown of it. A part with nothing to answer nor to read is left out, its
 * title with it, and so is a page left with none: nobody turns an empty page.
 */
export function formPages<
  Section extends FormSectionRule & {
    text?: string | undefined;
    page?: boolean | undefined;
  },
>(
  items: readonly (FormFieldRule | Section)[],
  shown: FormShown,
): FormPage<Section>[] {
  let part: FormPart<Section> = { section: null, fields: [] };
  let page: FormPage<Section> = { id: null, parts: [part] };
  const pages = [page];
  for (const item of items) {
    if ("column" in item) {
      if (shown.fields.has(item.column)) part.fields.push(item.column);
      continue;
    }
    if (!shown.sections.has(item.section)) continue;
    part = { section: item, fields: [] };
    if (item.page === true) {
      page = { id: item.section, parts: [] };
      pages.push(page);
    }
    page.parts.push(part);
  }
  return pages.flatMap(({ id, parts }) => {
    const drawn = parts.filter(
      ({ section, fields }) =>
        fields.length > 0 || (section?.text ?? "") !== "",
    );
    return drawn.length > 0 ? [{ id, parts: drawn }] : [];
  });
}

/** What an ending of a form (ADR 0293) is chosen by. */
type FormEndingRule = { showIf?: FilterGroup | undefined };

/** Why an ending is never said. */
export type FormEndingFault = "no_condition" | "not_asked" | "says_nothing";

/**
 * Why an ending is never said: it has no condition, or its condition reads a
 * field nobody is asked, left out of the form or deleted, or a part of it
 * says nothing: it has no value, or no longer fits its field, whose type was
 * changed. Read without that part, it would be said to someone it is not for.
 */
export function endingFault(
  { showIf }: FormEndingRule,
  asked: ReadonlySet<string>,
  context: FilterEvalContext,
): FormEndingFault | undefined {
  const parts = showIf ? conditionsIn(showIf) : [];
  if (parts.length === 0) return "no_condition";
  if (!parts.every(({ column }) => asked.has(column))) return "not_asked";
  return parts.every((part) => conditionApplies(part, context))
    ? undefined
    : "says_nothing";
}

/**
 * The ending a form says once it is answered: the first whose condition the
 * answers meet, or none, and the form's own message is said. What was asked
 * and not shown reads as empty, as it does for the form's conditions.
 */
export function formEnding<Ending extends FormEndingRule>(
  endings: readonly Ending[] | undefined,
  answered: {
    asked: ReadonlySet<string>;
    shown: ReadonlySet<string>;
    answers: Readonly<Record<string, unknown>>;
  },
  context: FilterEvalContext,
): Ending | undefined {
  const read = Object.fromEntries(
    [...answered.shown].map((name) => [name, ownValue(answered.answers, name)]),
  );
  return endings?.find(
    (ending) =>
      ending.showIf &&
      endingFault(ending, answered.asked, context) === undefined &&
      evaluateFilter(ending.showIf, read, context) === true,
  );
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
 * The fields a condition names that are not placed before it, or that the
 * form does not ask: a condition on them is left out. By the field or the
 * section that has the condition (`formItemKey`).
 */
export function misplacedConditionFields(
  items: readonly FormItemRule[],
): Map<string, string[]> {
  const misplaced = new Map<string, string[]>();
  const before = new Set<string>();
  for (const item of items) {
    const isField = !isFormSection(item);
    if (isField && item.hidden) continue;
    if (item.showIf) {
      const named = conditionFields(item.showIf).filter(
        (name) => !before.has(name) && name !== REMOVED_FIELD,
      );
      if (named.length > 0) misplaced.set(formItemKey(item), named);
    }
    if (isField) before.add(item.column);
  }
  return misplaced;
}

/**
 * The fields and sections whose condition names a field deleted for good:
 * hidden (`formItemKey`).
 */
export function heldConditionFields(
  items: readonly FormItemRule[],
): Set<string> {
  return new Set(
    items
      .filter(
        (item) =>
          item.showIf && conditionFields(item.showIf).includes(REMOVED_FIELD),
      )
      .map((item) => formItemKey(item)),
  );
}

function conditionsIn(group: FilterGroup): FilterCondition[] {
  return group.conditions.flatMap((node) =>
    isFilterGroup(node) ? conditionsIn(node) : [node],
  );
}

function conditionFields(group: FilterGroup): string[] {
  return conditionsIn(group).map(({ column }) => column);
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
