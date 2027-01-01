import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";

/**
 * Whether someone else has moved a row since it was picked up, when a view
 * drew it in `seen`: it is `now` somewhere else, and not where it is dropped.
 * Said as the server says it of a value changed meanwhile (ADR 0103); the
 * drop then writes nothing.
 */
export function useMovedSince(): (
  seen: string | undefined,
  now: string,
  to: string,
) => boolean {
  const errorText = useErrorText();
  return (seen, now, to) => {
    if (seen === undefined || seen === now || now === to) return false;
    toast.error(errorText({ code: "row_conflict" }));
    return true;
  };
}
