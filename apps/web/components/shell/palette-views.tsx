import { CommandGroup, CommandItem } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTRPC } from "../../lib/trpc";
import { VIEW_ICONS, viewKind } from "../table/view-kinds";
import { viewOptions } from "./palette-views-model";

/**
 * The views of the base on screen, each found by its name, its table's, or
 * a word of its description:
 * read as the palette opens there, so a view is as near as a table. A list
 * that is not read yet, or could not be, adds nothing: the tables are
 * still the way to their views.
 */
export function PaletteViews(props: {
  base: {
    id: string;
    tables: ReadonlyArray<{ id: string; name: string }>;
  };
  /** The table on screen, whose views come first. */
  tableId: string | undefined;
  go: (navigation: () => Promise<void>) => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const navigate = useNavigate();
  const { base } = props;
  const read = useQuery({
    ...api.catalog.baseViews.queryOptions({ baseId: base.id }),
    // Asked again each time the palette opens: a view made, renamed or
    // removed since is as it is now, and what was read before shows
    // meanwhile.
    staleTime: 0,
    refetchOnMount: "always",
  });
  const options = viewOptions(
    read.data?.views ?? [],
    base.tables,
    props.tableId,
  );
  if (options.length === 0) return null;
  return (
    <CommandGroup heading={t`Views`}>
      {options.map((option) => {
        const Icon = VIEW_ICONS[viewKind(option.viewType)];
        return (
          <CommandItem
            key={option.id}
            value={option.value}
            about={option.description}
            onSelect={() =>
              props.go(() =>
                navigate({
                  to: "/b/$baseId/t/$tableId/{-$viewId}",
                  params: {
                    baseId: base.id,
                    tableId: option.tableId,
                    viewId: option.id,
                  },
                }),
              )
            }
          >
            <Icon className="h-4 w-4 opacity-70" aria-hidden />
            <span className="truncate">{option.name}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {option.tableName}
            </span>
          </CommandItem>
        );
      })}
    </CommandGroup>
  );
}
