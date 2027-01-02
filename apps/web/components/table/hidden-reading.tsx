import { useLingui } from "@lingui/react/macro";
import type { RouterOutputs } from "../../lib/trpc";

type Reading = NonNullable<RouterOutputs["rows"]["read"]["hiddenReading"]>;

/**
 * Says of a view that it settles its rows, their order or their place by a
 * field hidden from who reads it: a list its maker sees otherwise looked whole
 * to them, one it left empty looked like a table without a row, and a board
 * like the one its maker drew.
 */
export function HiddenReadingNote({
  reading,
  className,
}: {
  reading: Reading | undefined;
  className?: string;
}) {
  const { t } = useLingui();
  if (reading === undefined) return null;
  const said = {
    filter: t`This view filters on a field hidden from you, which reads as empty: the rows here may not be those others see.`,
    order: t`This view sorts or groups by a field hidden from you, which reads as empty: the order here may not be the one others see.`,
    place: t`This view places its rows by a field hidden from you: they may not be where others see them.`,
  };
  return (
    <p role="status" className={className}>
      {said[reading]}
    </p>
  );
}
