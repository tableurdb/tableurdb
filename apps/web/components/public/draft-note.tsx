import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { ConfirmDialog } from "../shell/dialogs";
import { DRAFT_DAYS, type FormDraft } from "./form-draft";

/**
 * What a form says of an answer it keeps in the visitor's browser: that one
 * begun earlier is back, how long the device keeps it, and the way to erase
 * it.
 */
export function DraftNote(props: {
  /** The answer taken up again, if one was. */
  draft: FormDraft | undefined;
  onDevice: boolean;
  /** Something is answered: there is something to erase. */
  answered: boolean;
  onStartOver: () => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const [asking, setAsking] = useState(false);
  const { draft, onDevice } = props;
  if (!draft && !onDevice) return null;
  const when = draft?.at.toLocaleString(intlLocale(locale), {
    dateStyle: "long",
    timeStyle: "short",
  });
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-muted/40 p-3 text-sm">
      <div className="min-w-0 flex-1 basis-60">
        {when ? (
          <p role="status">
            {t`What you answered on ${{ when }} is here again.`}
            {draft?.files ? (
              <> {t`Choose its files again: they were not kept.`}</>
            ) : null}
          </p>
        ) : null}
        {onDevice ? (
          <p className="text-muted-foreground">
            {t`What you answer is kept in this browser for ${{ days: DRAFT_DAYS }} days, or until you send it.`}
          </p>
        ) : null}
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={!props.answered}
        onClick={() => setAsking(true)}
      >
        {t`Start over`}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t`Start over?`}
        description={t`What you answered here is erased.`}
        confirmLabel={t`Erase the answer`}
        danger
        onConfirm={props.onStartOver}
      />
    </div>
  );
}
