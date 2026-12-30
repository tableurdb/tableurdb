import type { FilterGroup } from "@tableurdb/core";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Filter } from "lucide-react";
import { useState } from "react";
import type { People } from "../../lib/people";
import type { CatalogColumn } from "../../lib/types";
import { countConditions, FilterBuilder } from "../table/filter-builder";

/**
 * When a field of the form shows, or a section of it: set in a panel, and kept when it closes,
 * once, rather than at each letter of a value.
 */
export function DisplayCondition(props: {
  label: string;
  showIf: FilterGroup | undefined;
  columns: readonly CatalogColumn[];
  people: People;
  onChange: (showIf: FilterGroup | undefined) => void;
}) {
  const { t } = useLingui();
  const [draft, setDraft] = useState<FilterGroup | null>(null);
  const count = countConditions(props.showIf);
  return (
    <Popover
      open={draft !== null}
      onOpenChange={(open) => {
        if (open) {
          setDraft(props.showIf ?? { conjunction: "and", conditions: [] });
          return;
        }
        setDraft(null);
        const next = draft && draft.conditions.length > 0 ? draft : undefined;
        if (JSON.stringify(next) !== JSON.stringify(props.showIf)) {
          props.onChange(next);
        }
      }}
    >
      <PopoverTrigger>
        <Button
          size="icon"
          variant={count > 0 ? "outline" : "ghost"}
          className="h-6 w-6"
          aria-label={
            count > 0
              ? t`Display condition of ${{ field: props.label }}: ${{ count }}`
              : t`Show ${{ field: props.label }} on a condition`
          }
        >
          <Filter className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[36rem] max-w-[95vw]">
        <p className="mb-2 text-xs text-muted-foreground">
          {t`Show “${{ field: props.label }}” only when earlier answers match:`}
        </p>
        {draft ? (
          <FilterBuilder
            group={draft}
            columns={props.columns}
            people={props.people}
            onChange={setDraft}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
