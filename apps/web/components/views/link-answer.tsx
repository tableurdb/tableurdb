import { linksOneRow } from "@tableurdb/core";
import {
  Button,
  ListPicker,
  Loading,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SkeletonText,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import type { LinkValue } from "../../lib/format";
import type { CatalogColumn } from "../../lib/types";
import { useSearch } from "../../lib/use-search";
import { describedBy, formFieldIds } from "./form-field";
import { chosenRows, type LinkOption, rowsListed } from "./link-choice";

/** Where the rows a form's links may take are read from. */
export type LinkSource = {
  /** What tells its rows from another's, once read. */
  key: readonly string[];
  /** Those a search finds, or those `ids` names, where the link offers them. */
  read: (
    column: CatalogColumn,
    asked: { search?: string; ids?: string[] },
  ) => Promise<LinkOption[]>;
};

/**
 * The rows of another table that answer a form's link, chosen by their names
 * from a list that is searched. Named by the field's label and by what is
 * chosen, described by its description and by what is wrong with it.
 */
export function LinkAnswer(props: {
  column: CatalogColumn;
  value: readonly string[];
  /** What the rows known so far are called. */
  known: readonly LinkValue[];
  source: LinkSource;
  required: boolean;
  described: boolean;
  invalid: boolean;
  disabled: boolean;
  onChange: (rows: LinkValue[]) => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const { column, value, known, source, onChange } = props;
  const { id, label: labelId } = formFieldIds(column.name);
  const single = linksOneRow(column);
  const [open, setOpen] = useState(false);
  const { typed, setTyped, asked } = useSearch();
  // A row chosen before the page was opened is known by its id alone.
  const unnamed = value.filter((row) => !known.some((one) => one.id === row));
  const named = useQuery({
    queryKey: [...source.key, column.name, "ids", unnamed],
    queryFn: () => source.read(column, { ids: unnamed }),
    enabled: unnamed.length > 0,
  });
  const found = useQuery({
    queryKey: [...source.key, column.name, "search", asked],
    queryFn: () => source.read(column, asked === "" ? {} : { search: asked }),
    enabled: open,
    placeholderData: keepPreviousData,
  });
  const chosen = chosenRows(value, [...known, ...(named.data ?? [])]);
  const answered =
    found.isSuccess && !found.isPlaceholderData && asked === typed.trim();
  const listed = rowsListed({
    chosen,
    found: found.data ?? [],
    typed,
    answered,
  });
  const nameOf = (row: LinkValue) =>
    row.label || (named.isFetching ? "…" : t`A row this field does not offer`);
  const toggle = (row: string) => {
    const has = value.includes(row);
    const one = listed.find((item) => item.id === row);
    if (single) setOpen(false);
    if (has) onChange(chosen.filter((item) => item.id !== row));
    else if (one) onChange([...(single ? [] : chosen), one]);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setTyped("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          disabled={props.disabled}
          aria-labelledby={`${labelId} ${id}-chosen`}
          aria-describedby={describedBy(
            column.name,
            props.described,
            props.invalid,
          )}
          className="h-auto min-h-9 w-full justify-between whitespace-normal px-3 text-left font-normal"
        >
          <span id={`${id}-chosen`} className="min-w-0 break-words">
            {chosen.length > 0 ? (
              chosen.map(nameOf).join(", ")
            ) : (
              <span className="text-muted-foreground">
                {single ? t`Choose a row` : t`Choose rows`}
              </span>
            )}
            {props.required ? (
              <span className="sr-only">{` (${t`Required`})`}</span>
            ) : null}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-80 max-w-[95vw] p-0"
        aria-label={column.label}
      >
        <ListPicker
          label={t`Search a linked row`}
          listLabel={column.label}
          inputValue={typed}
          onInputChange={setTyped}
          options={listed.map((row) => ({
            id: row.id,
            textValue: nameOf(row),
            children: <span className="truncate">{nameOf(row)}</span>,
            ...(row.description ? { description: row.description } : {}),
          }))}
          selectionMode={single ? "single" : "multiple"}
          selected={value}
          onToggle={toggle}
          empty={
            found.isError ? (
              errorText(found.error)
            ) : answered ? (
              t`No matching row`
            ) : (
              <Loading>
                <SkeletonText lines={2} />
              </Loading>
            )
          }
          className="max-h-72"
        />
      </PopoverContent>
    </Popover>
  );
}
