import { watchedFields } from "@tableurdb/core";
import { Checkbox } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import type { CatalogColumn } from "../../lib/types";

type Of = {
  columns: readonly CatalogColumn[];
  /** The fields it waits for, by name. */
  watched: readonly string[];
};

/**
 * The fields a webhook or an automation waits for a change of: those a change
 * tells, and why the others are not offered. One it already waits for stays
 * in reach, to be taken out.
 */
export function WatchedFields(
  props: Of & { onChange: (watched: string[]) => void },
) {
  const { t } = useLingui();
  const why = useId();
  const { columns, watched } = props;
  const { told, untold } = watchedFields(columns);
  const left = untold.filter(({ name }) => !watched.includes(name));
  const offered = new Set(told.map(({ name }) => name));
  const labels = new Map(columns.map(({ name, label }) => [name, label]));
  const fields = left.map(({ label }) => label).join(", ");
  return (
    <fieldset
      className="flex flex-wrap gap-3 text-xs"
      aria-describedby={left.length > 0 ? why : undefined}
    >
      <legend className="mb-1 text-xs font-medium text-muted-foreground">
        {t`Watched fields (none checked: all)`}
      </legend>
      {told.map(({ name, label }) => (
        <label key={name} className="flex items-center gap-1">
          <Checkbox
            checked={watched.includes(name)}
            onChange={(event) =>
              props.onChange(
                event.target.checked
                  ? [...watched, name]
                  : watched.filter((kept) => kept !== name),
              )
            }
          />
          {label}
        </label>
      ))}
      {watched
        .filter((name) => !offered.has(name))
        .map((name) => (
          <label key={name} className="flex items-center gap-1 text-danger">
            <Checkbox
              checked
              onChange={() =>
                props.onChange(watched.filter((kept) => kept !== name))
              }
            />
            {labels.get(name) ?? t`Deleted field`}
          </label>
        ))}
      {left.length > 0 ? (
        <p id={why} className="basis-full wrap-anywhere text-muted-foreground">
          {t`${{ fields }}: not offered, since a change that comes from other rows, from today's date or from the instance starts nothing.`}
        </p>
      ) : null}
    </fieldset>
  );
}

/** That something saved waits for fields whose changes start nothing. */
export function UntoldNotice({ columns, watched }: Of) {
  const { t } = useLingui();
  const told = new Set(watchedFields(columns).told);
  const fields = columns
    .filter((one) => watched.includes(one.name) && !told.has(one))
    .map(({ label }) => label)
    .join(", ");
  if (fields === "") return null;
  return (
    <p className="text-xs wrap-anywhere text-danger">
      {t`It waits for a change of ${{ fields }}, and a change that comes from other rows, from today's date or from the instance starts nothing: watch the fields it is made from.`}
    </p>
  );
}
