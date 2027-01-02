import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../../lib/errors";
import { useSubmitGuard } from "../../lib/submit-guard";
import { trpc } from "../../lib/trpc";

/**
 * What a link's table gained since it was made, and the link does not show:
 * said under it, with the way to show it to who may have it do so (ADR 0245).
 */
export function FieldsWaiting({
  link,
  mayShow,
  say,
  onShown,
}: {
  link: {
    id: string;
    createdBy: string;
    waiting: readonly { id: string; label: string }[];
  };
  mayShow: boolean;
  say: (text: string) => void;
  /** Once the link shows them: the list is read again. */
  onShown: () => Promise<unknown>;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const showing = useSubmitGuard();
  const { id, createdBy, waiting } = link;
  if (waiting.length === 0) return null;
  return (
    <>
      <span className="mt-1 block break-words text-xs">
        {t`Added to the table since, and not on this link: ${{ fields: waiting.map((field) => field.label).join(", ") }}`}
      </span>
      {mayShow ? (
        <Button
          size="xs"
          variant="outline"
          className="mt-1"
          aria-label={t`Show them on the link created by ${{ name: createdBy }}`}
          aria-disabled={showing.busy || undefined}
          onClick={() =>
            void showing.guard(async () => {
              say("");
              try {
                await trpc.catalog.showFieldsOnShare.mutate({
                  shareId: id,
                  fields: waiting.map((field) => field.id),
                });
                await onShown();
                say(t`The link now shows them.`);
              } catch (cause) {
                say(errorText(cause));
              }
            })
          }
        >
          {t`Show them`}
        </Button>
      ) : null}
    </>
  );
}
