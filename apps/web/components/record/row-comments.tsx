import { plainMentions } from "@tableurdb/core";
import { Avatar, Button, cn, Loading, SkeletonText } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  BellRing,
  Check,
  CornerDownRight,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { useAct } from "../../lib/act";
import { formatInstant } from "../../lib/format";
import { useGiveBack } from "../../lib/give-back";
import { useSession } from "../../lib/session";
import { useSubmitGuard } from "../../lib/submit-guard";
import { trpc, useTRPC } from "../../lib/trpc";
import { type CatalogColumn, grants } from "../../lib/types";
import type { SentFile } from "../../lib/send-file";
import { holdUntilSent } from "../../lib/unsent-changes";
import {
  type CommentDraft,
  type DraftChange,
  saysSomething,
  sentAs,
} from "../../lib/unsent-words";
import { AttachmentPreview } from "../fields/attachment-preview";
import { FileChips } from "../fields/file-chips";
import { ConfirmDialog } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { useTable } from "../table/table-context";
import { draftOn, threadsAbout } from "./field-notes";
import { CommentBox } from "./comment-box";
import {
  type FilesComing,
  type FilesComingChange,
  NO_FILES_COMING,
} from "./comment-files";
import { CommentBody } from "./mention-input";

/**
 * What is said of a row: every thread of it, or those on one of its fields
 * alone (`field`), which a comment written then is about too (ADR 0248).
 */
export function RowComments({
  rowId,
  field,
  about,
  boxId,
  draft,
  onDraft,
  coming,
  onComing,
  onRead,
}: {
  rowId: string;
  field: string | null;
  /** That field, unless it is gone since. */
  about: CatalogColumn | undefined;
  /** The writing box's id: a reply, and a cell's own comment, go to it. */
  boxId: string;
  draft: CommentDraft;
  onDraft: (draft: DraftChange) => void;
  /** The files on their way to it. */
  coming: FilesComing;
  onComing: (change: FilesComingChange) => void;
  /** Told once the list is drawn: the panel then shows it whole. */
  onRead: () => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const table = useTable();
  const session = useSession();
  const comments = useQuery(
    api.rows.comments.queryOptions({ tableId: table.table.id, rowId }),
  );
  const shown = draftOn(draft, field);
  const { body, files, replyTo } = shown;
  // From the draft as it is when it happens: a file may arrive as one types.
  const change = (part: Partial<Pick<CommentDraft, "body" | "replyTo">>) =>
    onDraft((was) => ({ ...draftOn(was, field), ...part }));
  const setReplyTo = (id: string | null) => change({ replyTo: id });
  const read = comments.data !== undefined;
  const told = useEffectEvent(onRead);
  useEffect(() => {
    if (read) told();
  }, [read]);
  const [editing, setEditing] = useState<{
    id: string;
    body: string;
    files: readonly SentFile[];
    coming: FilesComing;
  } | null>(null);
  /** The comment whose files are looked at, and the one of them shown. */
  const [preview, setPreview] = useState<{ id: string; index: number } | null>(
    null,
  );
  const [deleting, setDeleting] = useState<{
    id: string;
    displayName: string;
  } | null>(null);
  // One that arrives once the edit was left goes nowhere.
  const changeEdit = (
    id: string,
    next: (now: NonNullable<typeof editing>) => Partial<typeof now>,
  ) => setEditing((now) => (now?.id === id ? { ...now, ...next(now) } : now));
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: api.rows.comments.queryKey({
          tableId: table.table.id,
          rowId,
        }),
      }),
      // The grid's comment badges.
      queryClient.invalidateQueries({
        queryKey: api.rows.commentCounts.pathKey(),
      }),
    ]);
  const sending = useSubmitGuard();
  const { run } = useAct(refresh);
  const follow = useAct(refresh);
  const list = comments.data?.comments ?? [];
  // A comment being corrected is lost with the page, which asks before; left
  // for another comment, another tab or another row, its words are given back.
  const corrected = list.find((comment) => comment.id === editing?.id);
  const correcting =
    editing !== null &&
    (editing.body !== corrected?.body ||
      editing.files.length !== corrected.files.length ||
      editing.files.some((file, at) => file.key !== corrected.files[at]?.key));
  useEffect(() => (correcting ? holdUntilSent() : undefined), [correcting]);
  const giveBack = useGiveBack();
  const leaveCorrection = () => {
    if (correcting) giveBack(plainMentions(editing.body));
  };
  const gone = useEffectEvent(leaveCorrection);
  useEffect(() => () => gone(), []);
  const roots = threadsAbout(list, field);
  const answered = list.find((comment) => comment.id === replyTo);
  const labelOf = (name: string) =>
    table.table.columns.find((column) => column.name === name)?.label ?? name;
  // A resolved thread stays where it was, said so and written in the
  // quieter ink: what was settled is still read, and anyone may open it
  // again. Never by fading the whole of it: faded text is hard to read.
  const render = (
    comment: (typeof list)[number],
    reply: boolean,
    resolved: boolean,
  ) => (
    <li key={comment.id} className={cn("flex gap-2", reply && "ml-8")}>
      <Avatar name={comment.displayName} />
      <div className="min-w-0 flex-1">
        <p className="text-xs">
          <span className="font-medium">{comment.displayName}</span>{" "}
          <span className="text-muted-foreground">
            {formatInstant(comment.createdAt, table.locale)}
            {comment.updatedAt ? ` · ${t`edited`}` : ""}
            {!reply && comment.resolvedAt
              ? ` · ${
                  comment.resolvedByName
                    ? t`resolved by ${{ name: comment.resolvedByName }}`
                    : t`resolved`
                }`
              : ""}
          </span>
        </p>
        {!reply && comment.field !== null && field === null ? (
          <p className="text-xs break-words text-muted-foreground">
            {t`On ${{ field: labelOf(comment.field) }}`}
          </p>
        ) : null}
        {editing?.id === comment.id ? (
          <form
            className="mt-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (editing.coming.count > 0 || !saysSomething(editing)) return;
              void run(async () => {
                await trpc.rows.updateComment.mutate({
                  commentId: comment.id,
                  body: editing.body,
                  files: editing.files.map((file) => file.key),
                });
                setEditing(null);
              });
            }}
          >
            <CommentBox
              className="min-h-14"
              aria-label={t`Comment`}
              tableId={table.table.id}
              people={table.people}
              body={editing.body}
              onBody={(text) => changeEdit(comment.id, () => ({ body: text }))}
              files={editing.files}
              onFiles={(become) =>
                changeEdit(comment.id, (now) => ({ files: become(now.files) }))
              }
              coming={editing.coming}
              onComing={(become) =>
                changeEdit(comment.id, (now) => {
                  const { count, problem } = become(now.coming);
                  // The edit may be another one of the same comment.
                  return { coming: { count: Math.max(0, count), problem } };
                })
              }
            >
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setEditing(null)}
              >
                {t`Cancel`}
              </Button>
              <Button
                size="xs"
                type="submit"
                disabled={editing.coming.count > 0 || !saysSomething(editing)}
              >
                {t`Save`}
              </Button>
            </CommentBox>
          </form>
        ) : (
          <>
            {comment.body || comment.files.length === 0 ? (
              <p
                className={cn(
                  "text-sm break-words whitespace-pre-wrap",
                  !comment.body && "text-muted-foreground italic",
                  resolved && "text-muted-foreground",
                )}
              >
                {comment.deleted ? (
                  t`Comment deleted`
                ) : comment.body ? (
                  <CommentBody body={comment.body} />
                ) : (
                  t`The file this comment carried is no longer here`
                )}
              </p>
            ) : null}
            {comment.files.length > 0 ? (
              <div className="my-1">
                <FileChips
                  files={comment.files}
                  large
                  wraps
                  inName={false}
                  onOpenFile={(index) => setPreview({ id: comment.id, index })}
                />
              </div>
            ) : null}
          </>
        )}
        {!comment.deleted ? (
          <div className="flex gap-2 text-xs text-muted-foreground *:min-h-6">
            {!reply && grants(table.role, "rows.comment") ? (
              <button
                type="button"
                className="hover:text-foreground"
                onClick={() => {
                  setReplyTo(comment.id);
                  // The box is under every comment, out of sight past some.
                  document.getElementById(boxId)?.focus();
                }}
              >
                {t`Reply`}
              </button>
            ) : null}
            {!reply && grants(table.role, "rows.comment") ? (
              <button
                type="button"
                className="hover:text-foreground"
                onClick={() =>
                  void run(() =>
                    trpc.rows.resolveComment.mutate({
                      commentId: comment.id,
                      resolved: !comment.resolvedAt,
                    }),
                  )
                }
              >
                {comment.resolvedAt ? (
                  <>
                    <RotateCcw className="inline h-3.5 w-3.5" aria-hidden />{" "}
                    {t`Reopen`}
                  </>
                ) : (
                  <>
                    <Check className="inline h-3.5 w-3.5" aria-hidden />{" "}
                    {t`Resolve`}
                  </>
                )}
              </button>
            ) : null}
            {comment.authorId === session.data?.id ? (
              <button
                type="button"
                className="hover:text-foreground"
                onClick={() => {
                  if (editing?.id === comment.id) return;
                  leaveCorrection();
                  setEditing({
                    id: comment.id,
                    body: comment.body,
                    files: comment.files,
                    coming: NO_FILES_COMING,
                  });
                }}
              >
                <Pencil className="inline h-3.5 w-3.5" aria-hidden /> {t`Edit`}
              </button>
            ) : null}
            {comment.authorId === session.data?.id ||
            grants(table.role, "base.manage") ? (
              <button
                type="button"
                className="hover:text-danger"
                onClick={() =>
                  setDeleting({
                    id: comment.id,
                    displayName: comment.displayName,
                  })
                }
              >
                <Trash2 className="inline h-3.5 w-3.5" aria-hidden />{" "}
                {t`Delete`}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
  const following = comments.data?.following ?? false;
  const looked =
    list.find((comment) => comment.id === preview?.id)?.files ?? [];
  return (
    <div className="flex flex-col gap-3">
      {comments.data && field === null ? (
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {following
              ? t`You are told of every comment on this row.`
              : t`You are told of the answers to you, and when you are named.`}
          </p>
          <Button
            size="xs"
            variant={following ? "default" : "outline"}
            className="shrink-0"
            aria-pressed={following}
            aria-disabled={follow.busy || undefined}
            onClick={() =>
              void follow.run(() =>
                trpc.rows.followRow.mutate({
                  tableId: table.table.id,
                  rowId,
                  follow: !following,
                }),
              )
            }
          >
            {following ? (
              <BellRing className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <Bell className="h-3.5 w-3.5" aria-hidden />
            )}
            {t`Follow`}
          </Button>
        </div>
      ) : null}
      <ul className="flex flex-col gap-3">
        {roots.map((comment) => {
          const resolved = comment.resolvedAt !== null && !comment.deleted;
          return [
            render(comment, false, resolved),
            ...list
              .filter((reply) => reply.parentId === comment.id)
              .map((reply) => render(reply, true, resolved)),
          ];
        })}
        {comments.isPending ? (
          <li>
            <Loading>
              <SkeletonText lines={2} />
            </Loading>
          </li>
        ) : comments.isError && !comments.data ? (
          <li>
            <LoadFailed error={comments.error} part />
          </li>
        ) : roots.length === 0 ? (
          <li className="text-sm text-muted-foreground">{t`No comments`}</li>
        ) : null}
      </ul>
      {grants(table.role, "rows.comment") ? (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (coming.count > 0 || !saysSomething(shown)) return;
            void sending.guard(() =>
              run(async () => {
                const sent = sentAs(shown);
                onDraft((was) => ({ ...was, sent }));
                await trpc.rows.addComment.mutate({
                  id: sent.id,
                  tableId: table.table.id,
                  rowId,
                  body,
                  files: files.map((file) => file.key),
                  // A reply is on the field of what it answers.
                  ...(replyTo
                    ? { parentId: replyTo }
                    : { field: field ?? undefined }),
                });
                // A file added while it left is the next comment's.
                onDraft((was) => ({
                  body: "",
                  files: was.files.filter((file) => !files.includes(file)),
                  replyTo: null,
                  field,
                }));
              }),
            );
          }}
        >
          {replyTo ? (
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <CornerDownRight className="h-3.5 w-3.5" aria-hidden />
              {answered
                ? t`Reply to ${{ name: answered.displayName }}`
                : t`Reply`}
              <button
                type="button"
                aria-label={t`Cancel`}
                onClick={() => setReplyTo(null)}
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </p>
          ) : null}
          <CommentBox
            id={boxId}
            aria-label={
              about ? t`Comment on ${{ field: about.label }}` : t`Comment`
            }
            className="min-h-16"
            placeholder={
              about
                ? t`Write a comment on ${{ field: about.label }}… (@ to mention)`
                : t`Write a comment… (@ to mention)`
            }
            tableId={table.table.id}
            people={table.people}
            body={body}
            onBody={(text) => change({ body: text })}
            files={files}
            onFiles={(become) =>
              onDraft((was) => {
                // Begun by a file, it is about what is shown now.
                const begun =
                  saysSomething(was) || was.replyTo ? was : draftOn(was, field);
                return { ...begun, files: become(begun.files) };
              })
            }
            coming={coming}
            onComing={onComing}
          >
            <Button
              size="sm"
              type="submit"
              disabled={coming.count > 0 || !saysSomething(shown)}
              aria-disabled={sending.busy || undefined}
            >
              {t`Comment`}
            </Button>
          </CommentBox>
        </form>
      ) : null}
      {preview && looked.length > 0 ? (
        <AttachmentPreview
          files={looked}
          index={Math.min(preview.index, looked.length - 1)}
          onIndex={(index) => setPreview({ ...preview, index })}
          onClose={() => setPreview(null)}
        />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setDeleting(null)}
          title={t`Delete this comment?`}
          description={t`The comment by ${{ name: deleting.displayName }} is replaced by “Comment deleted” for everyone, and cannot be put back.`}
          confirmLabel={t`Delete`}
          onConfirm={async () => {
            await trpc.rows.deleteComment.mutate({ commentId: deleting.id });
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}
