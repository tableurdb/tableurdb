import { cn } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

/**
 * How many rows there are beside their search, or that it finds none: told
 * while the keyboard stays in the search's field. It is kept in the page while
 * it has nothing to say, as words that come with their own region are not
 * always heard.
 */
export function RowsFound({
  total,
  estimated,
  searched,
  className,
}: {
  /** Unknown while the rows are being read. */
  total: number | undefined;
  /** The total is the client's database's estimate. */
  estimated?: boolean | undefined;
  searched: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  return (
    <span role="status" className={cn("text-xs", className)}>
      {total === undefined
        ? null
        : total === 0 && searched
          ? t`No row matches this search.`
          : estimated
            ? plural(total, { one: `≈ # row`, other: `≈ # rows` })
            : plural(total, { one: "# row", other: "# rows" })}
    </span>
  );
}
