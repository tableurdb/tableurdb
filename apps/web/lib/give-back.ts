import { cutBetween } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import { toast } from "sonner";
import { useCopy } from "./clipboard";
import { refusedAs } from "./errors";
import { useSessionEnded } from "./session";
import { unsentWords } from "./unsent-words";

/** The most characters of a text given back that its notice shows. */
const MOST_SHOWN = 200;

/**
 * Gives back what someone was typing where it can no longer go, to copy:
 * the row, the field or the view left the page with the editor open. When
 * it is the session that ended, the text waits for them to sign in again
 * (`unsentWords`): the next to look at this screen may be someone else. What
 * refused it, where something did, may be the first to say so.
 */
export function useGiveBack(): (text: string, cause?: unknown) => void {
  const { t } = useLingui();
  const copy = useCopy();
  const sessionEnded = useSessionEnded();
  return useCallback(
    (text: string, cause?: unknown) => {
      if (!text.trim()) return;
      if (sessionEnded() || refusedAs(cause, "unauthenticated")) {
        unsentWords.keepText(text);
        return;
      }
      // Its beginning says which text it is: the copy is whole.
      const shown = cutBetween(text, MOST_SHOWN);
      toast.warning(t`What you were typing was not saved.`, {
        duration: Number.POSITIVE_INFINITY,
        description: t`What you typed: ${{ text: shown }}`,
        action: { label: t`Copy`, onClick: () => copy(text) },
      });
    },
    [t, copy, sessionEnded],
  );
}
