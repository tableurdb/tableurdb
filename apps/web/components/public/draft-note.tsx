import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { ConfirmDialog } from "../shell/dialogs";
import { DRAFT_DAYS, type FormDraft, TAB_DRAFT_MINUTES } from "./form-draft";

/**
 * What a form says of an answer it keeps in the visitor's browser: that one
 * begun earlier is back, where it is kept and how long it comes back, and the
 * way to erase it. Said once there is an answer, or before anything is typed
 * where the device keeps it.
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
  const { draft, onDevice, answered } = props;
  if (!draft && !onDevice && !answered) return null;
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
        <p className="text-muted-foreground">
          {onDevice
            ? t`What you answer stays in this browser until you send it. Come back within ${{ days: DRAFT_DAYS }} days to go on.`
            : t`What you answer stays in this tab until you send it. Come back within ${{ minutes: TAB_DRAFT_MINUTES }} minutes to go on.`}
        </p>
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={!answered}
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
