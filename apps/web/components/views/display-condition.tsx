import type { FilterGroup } from "@tableurdb/core";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Filter } from "lucide-react";
import { type ReactElement, useState } from "react";
import type { People } from "../../lib/people";
import type { CatalogColumn } from "../../lib/types";
import { countConditions, FilterBuilder } from "../table/filter-builder";

type Condition = {
  showIf: FilterGroup | undefined;
  columns: readonly CatalogColumn[];
  people: People;
  onChange: (showIf: FilterGroup | undefined) => void;
};

/**
 * A condition of the form, set in a panel that `children` opens, and kept
 * when it closes, once, rather than at each letter of a value.
 */
export function ConditionPanel(
  props: Condition & {
    /** What the panel says over the conditions. */
    hint: string;
    children: ReactElement;
  },
) {
  const [draft, setDraft] = useState<FilterGroup | null>(null);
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
      <PopoverTrigger>{props.children}</PopoverTrigger>
      <PopoverContent className="w-[36rem] max-w-[95vw]">
        <p className="mb-2 text-xs text-muted-foreground">{props.hint}</p>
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

/** When a field of the form shows, or a section of it. */
export function DisplayCondition({
  label,
  ...condition
}: Condition & { label: string }) {
  const { t } = useLingui();
  const count = countConditions(condition.showIf);
  return (
    <ConditionPanel
      {...condition}
      hint={t`Show “${{ field: label }}” only when earlier answers match:`}
    >
      <Button
        size="icon"
        variant={count > 0 ? "outline" : "ghost"}
        className="h-6 w-6"
        aria-label={
          count > 0
            ? t`Display condition of ${{ field: label }}: ${{ count }}`
            : t`Show ${{ field: label }} on a condition`
        }
      >
        <Filter className="h-3.5 w-3.5" aria-hidden />
      </Button>
    </ConditionPanel>
  );
}
