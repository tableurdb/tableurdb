import { cn } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

/**
 * Which of its rows a view reads, and so a search of it: all of them, those
 * of the days it shows, or those that have a place.
 */
export type RowsWithin = "all" | "period" | "places";

/**
 * How many rows there are beside their search, or that it finds none: told
 * while the keyboard stays in the search's field. It is kept in the page while
 * it has nothing to say, as words that come with their own region are not
 * always heard.
 */
export function RowsFound(props: {
  /** Unknown while the rows are being read. */
  total: number | undefined;
  /** The total is the client's database's estimate. */
  estimated?: boolean | undefined;
  within: RowsWithin;
  searched: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  const none = {
    all: t`No row matches this search.`,
    period: t`No row of this period matches this search.`,
    places: t`No row with a place matches this search.`,
  };
  const counted = (total: number) =>
    ({
      all: plural(total, { one: "# row", other: "# rows" }),
      period: plural(total, {
        one: "# row in this period",
        other: "# rows in this period",
      }),
      places: plural(total, {
        one: "# row with a place",
        other: "# rows with a place",
      }),
    })[props.within];
  return (
    <span role="status" className={cn("text-xs", props.className)}>
      {props.total === undefined
        ? null
        : props.total === 0 && props.searched
          ? none[props.within]
          : `${props.estimated ? "≈ " : ""}${counted(props.total)}`}
    </span>
  );
}
