import { useLingui } from "@lingui/react/macro";
import { isBlankCell } from "@tableurdb/core";
import type { HeldValue } from "../table/row-writes";
import { useTable } from "../table/table-context";
import { fieldRefusing } from "./group-values";

/**
 * Why no row may take the values that put it in a group or a stack, in the
 * person's words; undefined where the server would take them.
 */
export function useGroupRefusal(): (
  values: Readonly<Record<string, HeldValue>>,
) => string | undefined {
  const { t } = useLingui();
  const { columns, people } = useTable();
  return (values) => {
    const field = fieldRefusing(values, columns, people.members);
    if (!field) return undefined;
    if (isBlankCell(values[field.name])) return t`A value is required`;
    return field.kind === "users" || field.config.options
      ? t`Nothing goes there any more: its person has left the base, or its option was removed.`
      : t`Invalid value for ${{ field: field.label }}`;
  };
}
