import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Columns3, EyeOff, MoreHorizontal, Rows3 } from "lucide-react";

/** What chooses the columns a board shows, or its lanes, from the head of one. */
export function StackMenu(props: {
  of: "column" | "lane";
  /** Its name; none for the rows that hold nothing. */
  label: string;
  /** Unset where the filter may not leave its rows out. */
  onHide: (() => void) | undefined;
  onOnly: () => void;
}) {
  const { t } = useLingui();
  const name = props.label || t`No value`;
  const words =
    props.of === "lane"
      ? {
          actions: t`Actions for the lane ${{ name: name }}`,
          hide: t`Hide this lane`,
          only: t`Show only this lane`,
        }
      : {
          actions: t`Actions for the column ${{ name: name }}`,
          hide: t`Hide this column`,
          only: t`Show only this column`,
        };
  const Only = props.of === "lane" ? Rows3 : Columns3;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={words.actions}
        className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-card hover:text-foreground"
      >
        <MoreHorizontal className="h-3.5 w-3.5" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {props.onHide ? (
          <DropdownMenuItem onSelect={props.onHide}>
            <EyeOff className="h-4 w-4" aria-hidden />
            {words.hide}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={props.onOnly}>
          <Only className="h-4 w-4" aria-hidden />
          {words.only}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
