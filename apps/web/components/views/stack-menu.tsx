import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Columns3, EyeOff, MoreHorizontal } from "lucide-react";

/** What chooses the columns a board shows, from the head of one of them. */
export function StackMenu(props: {
  /** The column's name; none for the rows that hold nothing. */
  label: string;
  /** Unset where the filter may not leave its rows out. */
  onHide: (() => void) | undefined;
  onOnly: () => void;
}) {
  const { t } = useLingui();
  const name = props.label || t`No value`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t`Actions for the column ${{ name: name }}`}
        className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-card hover:text-foreground"
      >
        <MoreHorizontal className="h-3.5 w-3.5" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {props.onHide ? (
          <DropdownMenuItem onSelect={props.onHide}>
            <EyeOff className="h-4 w-4" aria-hidden />
            {t`Hide this column`}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={props.onOnly}>
          <Columns3 className="h-4 w-4" aria-hidden />
          {t`Show only this column`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
