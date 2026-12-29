/** The fields of its row an action reads people or files from. */
import { useLingui } from "@lingui/react/macro";
import { type HeldKeys, REMOVED_FIELD } from "@tableurdb/core";
import { Checkbox } from "@tableurdb/ui";
import type { CatalogColumn } from "../../lib/types";

/**
 * The fields that hold what the action wants, each to tick. One that went, or
 * no longer holds any, stays there to be taken out: the server refuses it.
 */
export function RowFields(props: {
  holding: HeldKeys;
  legend: string;
  /** The fields of the rows the step is about. */
  columns: readonly CatalogColumn[];
  /** Whether no row started the run: none holds anything. */
  rowless: boolean;
  named: readonly string[];
  onChange: (named: string[]) => void;
}) {
  const { t } = useLingui();
  const offered = props.rowless
    ? []
    : props.columns.filter((column) => column.holds === props.holding);
  const stale = props.named.filter(
    (name) => !offered.some((column) => column.name === name),
  );
  if (offered.length === 0 && stale.length === 0) return null;
  const labelOf = (name: string) =>
    props.columns.find((column) => column.name === name)?.label ??
    (name === REMOVED_FIELD ? t`Deleted field` : name);
  const toggled = (name: string, on: boolean) =>
    on ? [...props.named, name] : props.named.filter((kept) => kept !== name);
  return (
    <fieldset className="flex flex-wrap gap-3 text-xs">
      <legend className="mb-1 text-xs text-muted-foreground">
        {props.legend}
      </legend>
      {offered.map((column) => (
        <label key={column.name} className="flex items-center gap-1">
          <Checkbox
            checked={props.named.includes(column.name)}
            onChange={(event) =>
              props.onChange(toggled(column.name, event.target.checked))
            }
          />
          {column.label}
        </label>
      ))}
      {stale.map((name) => (
        <label key={name} className="flex items-center gap-1 text-danger">
          <Checkbox
            checked
            onChange={() => props.onChange(toggled(name, false))}
          />
          {labelOf(name)}
        </label>
      ))}
    </fieldset>
  );
}
