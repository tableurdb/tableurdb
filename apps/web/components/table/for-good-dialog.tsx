import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ConfirmDialog } from "../shell/dialogs";

/** The question before rows are deleted for good: closed, it deletes none. */
export function ForGoodDialog({
  count,
  onAnswer,
}: {
  count: number;
  onAnswer: (yes: boolean) => void;
}) {
  const { t } = useLingui();
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onAnswer(false);
      }}
      title={plural(count, {
        one: "Delete # row for good?",
        other: "Delete # rows for good?",
      })}
      description={t`They leave the connected database at once, and you cannot put them back from here.`}
      confirmLabel={t`Delete for good`}
      danger
      onConfirm={() => onAnswer(true)}
    />
  );
}
