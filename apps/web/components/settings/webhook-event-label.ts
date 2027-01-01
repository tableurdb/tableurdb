import { useLingui } from "@lingui/react/macro";

/** What a webhook's event is called, in its own log and in Administration's list. */
export function useEventLabel() {
  const { t } = useLingui();
  return (event: string) =>
    event === "insert"
      ? t`Creation`
      : event === "update"
        ? t({ message: "Change", context: "webhook event" })
        : event === "delete"
          ? t({ message: "Deletion", context: "webhook event" })
          : event === "status"
            ? t`Status change`
            : event === "import"
              ? t({ message: "Import", context: "webhook event" })
              : event === "comment"
                ? t({ message: "Comment", context: "webhook event" })
                : event === "comment_resolved"
                  ? t`Thread resolved`
                  : event === "test"
                    ? t`Test`
                    : event;
}
