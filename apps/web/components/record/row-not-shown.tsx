import { plainMentions } from "@tableurdb/core";
import { Button, Loading } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useCopy } from "../../lib/clipboard";
import type { CommentDraft } from "../../lib/unsent-words";
import type { RowApart } from "../grid/use-rows";
import { LoadFailed } from "../shell/load-failed";

/**
 * The panel of a row there is nothing to show of: on its way, not read,
 * not there for this reader, or deleted while they had it open. A comment
 * they were writing on it is given back, its files by their names: it can go
 * nowhere.
 */
export function RowNotShown(props: {
  lacks: NonNullable<RowApart["lacks"]>;
  error: unknown;
  /** The comment being written on the row. */
  comment: Pick<CommentDraft, "body" | "files">;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const copy = useCopy();
  const { lacks } = props;
  const { body, files } = props.comment;
  const typed = lacks === "gone" ? plainMentions(body).trim() : "";
  const carried =
    lacks === "gone" ? files.map((file) => file.filename).join(", ") : "";
  return (
    <aside
      className="flex w-[26rem] max-w-full shrink-0 flex-col border-l border-border bg-card max-md:w-full"
      aria-label={t`Row details`}
    >
      <div className="flex flex-1 flex-col items-start gap-3 p-4">
        {lacks === "reading" ? (
          <Loading>
            <p className="text-sm text-muted-foreground">{t`Opening the row…`}</p>
          </Loading>
        ) : lacks === "failed" ? (
          <LoadFailed error={props.error} part />
        ) : (
          <p className="text-sm text-muted-foreground" role="status">
            {lacks === "gone"
              ? t`This row was deleted, or is no longer shared with you.`
              : t`This row could not be opened.`}
          </p>
        )}
        {typed ? (
          <p className="text-sm break-words whitespace-pre-wrap">
            {t`What you typed: ${{ text: typed }}`}
          </p>
        ) : null}
        {carried ? (
          <p className="text-sm break-words">
            {t`Files your comment carried: ${{ names: carried }}`}
          </p>
        ) : null}
        {lacks === "reading" ? null : (
          <div className="flex gap-2">
            {typed ? (
              <Button size="sm" variant="outline" onClick={() => copy(typed)}>
                {t`Copy`}
              </Button>
            ) : null}
            <Button size="sm" variant="outline" onClick={props.onClose}>
              {t`Close`}
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}
