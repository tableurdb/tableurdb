import { useLingui } from "@lingui/react/macro";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";

/**
 * Whether someone else has moved a row since it was picked up, when a view
 * drew it in `seen`: it is `now` somewhere else, and not where it is dropped,
 * or nowhere in the view any more. Said, the first as the server says it of a
 * value changed meanwhile (ADR 0103); the drop then writes nothing.
 */
export function useMovedSince(): (
  seen: string | undefined,
  now: string | undefined,
  to: string,
) => boolean {
  const { t } = useLingui();
  const errorText = useErrorText();
  return (seen, now, to) => {
    if (seen === undefined || seen === now || now === to) return false;
    toast.error(
      now === undefined
        ? t`Not moved: this view no longer shows this row`
        : errorText({ code: "row_conflict" }),
    );
    return true;
  };
}
