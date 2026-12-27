/** The change an automation waits for: a list field, from some options to others. */
import { type AutomationTrigger, REMOVED_FIELD } from "@tableurdb/core";
import { Checkbox, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import type { CatalogColumn } from "../../lib/types";
import { optionsOf } from "../fields/cell-value";

type Change = Extract<AutomationTrigger, { type: "value_changed" }>;

/** The fields whose change is waited for by its values. */
export function changingFields(
  columns: readonly CatalogColumn[],
): CatalogColumn[] {
  return columns.filter((column) => column.fieldType === "single_select");
}

export function ChangeEditor(props: {
  trigger: Change;
  columns: readonly CatalogColumn[];
  onChange: (trigger: Change) => void;
}) {
  const { t } = useLingui();
  const { trigger } = props;
  const fields = changingFields(props.columns);
  const field = fields.find((column) => column.name === trigger.column);
  const options = field ? optionsOf(field).map((option) => option.name) : [];
  return (
    <div className="flex flex-col gap-3 text-xs">
      <Select
        aria-label={t`Field`}
        className="h-8 w-56 text-xs"
        value={trigger.column}
        onChange={(event) =>
          // Another field has other options.
          props.onChange({ type: trigger.type, column: event.target.value })
        }
      >
        {field ? null : (
          <option value={trigger.column}>
            {trigger.column === REMOVED_FIELD
              ? t`Deleted field`
              : // No longer a list, it is still named as the table names it.
                (props.columns.find(({ name }) => name === trigger.column)
                  ?.label ?? trigger.column)}
          </option>
        )}
        {fields.map((column) => (
          <option key={column.name} value={column.name}>
            {column.label}
          </option>
        ))}
      </Select>
      <div className="flex flex-wrap gap-6">
        <OptionsNamed
          legend={t`From (none: any value)`}
          options={options}
          named={trigger.before ?? []}
          onChange={(before) => props.onChange({ ...trigger, before })}
        />
        <OptionsNamed
          legend={t`To (none: any value)`}
          options={options}
          named={trigger.after ?? []}
          onChange={(after) => props.onChange({ ...trigger, after })}
        />
      </div>
    </div>
  );
}

/** Options checked by name, `""` for a field left empty. */
function OptionsNamed(props: {
  legend: string;
  options: readonly string[];
  named: readonly string[];
  onChange: (named: string[]) => void;
}) {
  const { t } = useLingui();
  const offered = [...props.options, ""];
  const gone = props.named.filter((name) => !offered.includes(name));
  return (
    <fieldset className="min-w-40">
      <legend className="mb-1 text-muted-foreground">{props.legend}</legend>
      <div className="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-md border border-border p-1">
        {[...offered, ...gone].map((name) => (
          <label
            key={name}
            className={
              gone.includes(name)
                ? "flex min-h-6 items-center gap-1.5 text-danger"
                : "flex min-h-6 items-center gap-1.5"
            }
          >
            <Checkbox
              checked={props.named.includes(name)}
              onChange={(event) =>
                props.onChange(
                  event.target.checked
                    ? [...props.named, name]
                    : props.named.filter((kept) => kept !== name),
                )
              }
            />
            {name === "" ? t`No value` : name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
