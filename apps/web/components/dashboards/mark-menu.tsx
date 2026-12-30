/**
 * What a mark of a drawing offers once pressed (ADR 0301): the rows behind it,
 * and each filter of the dashboard its groups choose in.
 */
import { DropdownMenuItem, MenuAt } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Filter, FilterX, Rows3 } from "lucide-react";
import type { FigureTarget } from "./figure-address";
import type { FigurePick } from "./figure-picks";
import { useOpenRows } from "./rows-link";

export type NamedPick = { name: string; pick: FigurePick };

export function MarkMenu({
  point,
  name,
  target,
  picks,
  onClose,
}: {
  point: { x: number; y: number } | null;
  /** What the mark stands for, as its reader reads it. */
  name: string;
  target: FigureTarget | undefined;
  picks: readonly NamedPick[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const openRows = useOpenRows();
  return (
    <MenuAt point={point} onClose={onClose} aria-label={name}>
      {target ? (
        <DropdownMenuItem onSelect={() => openRows(target)}>
          <Rows3 className="h-4 w-4" aria-hidden />
          {t`See the rows`}
        </DropdownMenuItem>
      ) : null}
      {picks.map(({ name: group, pick }, place) => {
        const { filter } = pick;
        return (
          // Two filters may bear one name.
          <DropdownMenuItem key={place} onSelect={pick.toggle}>
            {pick.chosen ? (
              <FilterX className="h-4 w-4" aria-hidden />
            ) : (
              <Filter className="h-4 w-4" aria-hidden />
            )}
            {pick.chosen
              ? t`Stop filtering by “${filter}”`
              : t`Filter by “${filter}”: ${group}`}
          </DropdownMenuItem>
        );
      })}
    </MenuAt>
  );
}
