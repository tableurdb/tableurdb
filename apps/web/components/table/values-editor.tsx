/** The fields an action fills, each with the text it takes. */
import { isRelationType, REMOVED_FIELD } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { Button, Input, Select } from "@tableurdb/ui";
import { X } from "lucide-react";
import { useId } from "react";
import type { CatalogColumn } from "../../lib/types";
import { PartMissing, usePart } from "./automation-part";
import { begunWith } from "./automation-values";
import { WithValues } from "./with-values";

/** Column → template rows, used by the update and create actions. */
export function ValuesEditor(props: {
  /** The action's place, when it must fill a field (an update). */
  at?: string;
  columns: readonly CatalogColumn[];
  /** The table of the row the action is about, when a new one may link to it. */
  rowsOf?: string | undefined;
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const { t } = useLingui();
  const field = usePart(props.at ?? "", "values");
  const hint = useId();
  const columnOf = (name: string) =>
    props.columns.find((column) => column.name === name);
  const unused = props.columns.filter(
    (column) => !Object.hasOwn(props.values, column.name),
  );
  const isLink = (name: string) => {
    const column = columnOf(name);
    return column !== undefined && isRelationType(column.fieldType);
  };
  return (
    <div className="flex flex-col gap-1">
      {Object.entries(props.values).map(([name, template]) => {
        const label =
          columnOf(name)?.label ??
          (name === REMOVED_FIELD ? t`Deleted field` : name);
        return (
          <div key={name} className="flex items-center gap-1">
            <span className="w-36 shrink-0 text-xs break-words">{label}</span>
            <WithValues name={label}>
              <Input
                aria-label={t`Value`}
                {...(isLink(name) ? { "aria-describedby": hint } : {})}
                className="h-8 text-xs"
                value={template}
                onChange={(event) =>
                  props.onChange({
                    ...props.values,
                    [name]: event.target.value,
                  })
                }
              />
            </WithValues>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t`Remove ${{ name: label }}`}
              onClick={() => {
                const next = { ...props.values };
                Reflect.deleteProperty(next, name);
                props.onChange(next);
              }}
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </div>
        );
      })}
      {Object.keys(props.values).some(isLink) ? (
        <p id={hint} className="text-xs text-muted-foreground">
          {t`A link field takes the title or the identifier of a row, or several set apart by commas; ${{ key: "{{record_id}}" }} is the row this action is about.`}
        </p>
      ) : null}
      {unused.length > 0 ? (
        <Select
          aria-label={t`Field to fill`}
          {...(props.at ? field.props : {})}
          className="h-8 w-56 text-xs"
          value=""
          onChange={(event) => {
            const name = event.target.value;
            if (!name) return;
            const value = begunWith(columnOf(name), props.rowsOf);
            props.onChange({ ...props.values, [name]: value });
          }}
        >
          <option value="">{t`+ Field to fill`}</option>
          {unused.map((column) => (
            <option key={column.name} value={column.name}>
              {column.label}
            </option>
          ))}
        </Select>
      ) : null}
      {props.at ? <PartMissing at={props.at} part="values" /> : null}
    </div>
  );
}
