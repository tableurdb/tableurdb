import { useLingui } from "@lingui/react/macro";
import type { RouterOutputs } from "../../lib/trpc";

/**
 * Says of a view that it settles its rows, or their order, by a field hidden
 * from who reads it: a list its maker sees otherwise looked whole to them, and
 * one it left empty looked like a table without a row.
 */
export function HiddenReadingNote({
  reading,
  className,
}: {
  reading: RouterOutputs["rows"]["read"]["hiddenReading"];
  className?: string;
}) {
  const { t } = useLingui();
  if (reading === undefined) return null;
  return (
    <p role="status" className={className}>
      {reading === "filter"
        ? t`This view filters on a field hidden from you, which reads as empty: the rows here may not be those others see.`
        : t`This view sorts or groups by a field hidden from you, which reads as empty: the order here may not be the one others see.`}
    </p>
  );
}
