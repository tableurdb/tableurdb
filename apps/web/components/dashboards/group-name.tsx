import { useLingui } from "@lingui/react/macro";
import type { FigurePick } from "./figure-picks";

/**
 * The name of a line, in a table of groups: pressed, it keeps the whole
 * dashboard to its rows where a filter reads them (ADR 0301), and that name
 * alone where none does.
 */
export function GroupName({
  name,
  pick,
}: {
  name: string;
  pick: FigurePick | undefined;
}) {
  const { t } = useLingui();
  if (!pick) return name;
  const { filter } = pick;
  return (
    <button
      type="button"
      aria-pressed={pick.chosen}
      aria-label={t`${name}: filter by “${filter}”`}
      className="-my-1 min-h-6 min-w-6 rounded-xs py-1 text-left underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring aria-pressed:font-medium"
      onClick={pick.toggle}
    >
      {name}
    </button>
  );
}
