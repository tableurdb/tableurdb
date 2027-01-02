import { useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import { isErrorCode } from "@tableurdb/core";
import { useErrorText } from "./errors";
import { useFormatBytes } from "./format-bytes";
import { FileRefused, type RefusedFile } from "./send-file";

/**
 * Why a file was not kept, with its name: several are sent together, and a
 * refusal that names none leaves a person to find which is missing. A
 * cell says which storage is full; a form, which a visitor may be
 * answering, does not.
 */
export function useFileRefusal(place: "cell" | "form") {
  const { t } = useLingui();
  const errorText = useErrorText();
  const formatBytes = useFormatBytes();
  return useCallback(
    ({ name, cause }: RefusedFile): string => {
      const refused = cause instanceof FileRefused ? cause : undefined;
      if (
        isErrorCode(refused?.code) &&
        (refused.reason === "refused" ||
          (refused.reason === "full" && place === "cell"))
      ) {
        return t`“${{ name }}” was not kept. ${{ reason: errorText(refused) }}`;
      }
      switch (refused?.reason) {
        case "too_large":
          return refused.most === undefined
            ? t`“${{ name }}” is too large`
            : t`“${{ name }}” is too large: a file weighs ${{ size: formatBytes(refused.most) }} at most`;
        case "full":
          return t`“${{ name }}” could not be kept: the storage an administrator allows is full`;
        case "unavailable":
          return t`“${{ name }}” could not be sent right now. Try again in a moment.`;
        case "busy":
          return t`“${{ name }}” could not be sent: too many files are being sent right now. Try again in a moment.`;
        case "too_many":
          return t`“${{ name }}” could not be sent: too many files were sent in a short time. Wait a minute, then try again.`;
        default:
          return t`“${{ name }}” could not be sent`;
      }
    },
    [t, errorText, formatBytes, place],
  );
}
