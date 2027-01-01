import type { ColumnConfig } from "./field-config";
import { followsFields } from "./field-stamp";
import type { FieldType } from "./field-types";
import {
  formulaChildren,
  type FormulaExpr,
  formulaReferences,
} from "./formula";

/** What is read here of a field of a table. */
type ChangingField = {
  name: string;
  fieldType: FieldType;
  config: Pick<ColumnConfig, "expr" | "relation"> & {
    watch?: readonly string[] | undefined;
  };
};

/** Whether a formula says when its row last changed. */
function saysLastChange(expr: FormulaExpr): boolean {
  return (
    (expr.op === "call" && expr.fn === "last_modified_time") ||
    formulaChildren(expr).some(saysLastChange)
  );
}

/**
 * These fields of a row, and those that may no longer hold what they did once
 * they are written: a formula that reads one of them, what is brought through
 * a link among them, and what says when, or by whom, the row last changed.
 */
export function changedWith(
  fields: readonly ChangingField[],
  written: Iterable<string>,
): Set<string> {
  const changed = new Set(written);
  const changes = ({ fieldType, config }: ChangingField): boolean => {
    const { expr, relation, watch = [] } = config;
    if (followsFields(fieldType) && watch.length === 0) return true;
    if (expr && saysLastChange(expr)) return true;
    return [
      ...(expr ? formulaReferences(expr) : []),
      ...(relation === undefined ? [] : [relation]),
      ...watch,
    ].some((name) => changed.has(name));
  };
  // Again while it finds some: a formula may read one that comes after it.
  for (let known = -1; known !== changed.size;) {
    known = changed.size;
    for (const field of fields) if (changes(field)) changed.add(field.name);
  }
  return changed;
}
