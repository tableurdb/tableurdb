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
import { useSession } from "../../lib/session";
import { useSubmitGuard } from "../../lib/submit-guard";
import { trpc, useTRPC } from "../../lib/trpc";
import { type CatalogColumn, grants } from "../../lib/types";
import type { CommentDraft } from "../../lib/unsent-words";
import { ConfirmDialog } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { useTable } from "../table/table-context";
import { draftOn, threadsAbout } from "./field-notes";
import { CommentBody, MentionTextarea } from "./mention-input";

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
  onRead,
}: {
  rowId: string;
  field: string | null;
  /** That field, unless it is gone since. */
  about: CatalogColumn | undefined;
  /** The writing box's id: a reply, and a cell's own comment, go to it. */
  boxId: string;
  draft: CommentDraft;
  onDraft: (draft: CommentDraft) => void;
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
  const { body, replyTo } = draftOn(draft, field);
  const setReplyTo = (id: string | null) =>
    onDraft({ body, replyTo: id, field });
  const read = comments.data !== undefined;
  const told = useEffectEvent(onRead);
  useEffect(() => {
    if (read) told();
  }, [read]);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(
    null,
  );
  const [deleting, setDeleting] = useState<{
    id: string;
    displayName: string;
  } | null>(null);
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
            className="mt-1 flex flex-col gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await trpc.rows.updateComment.mutate({
                  commentId: comment.id,
                  body: editing.body,
                });
                setEditing(null);
              });
            }}
          >
            <MentionTextarea
              className="min-h-14"
              people={table.people}
              value={editing.body}
              onValueChange={(body) => setEditing({ id: comment.id, body })}
            />
            <div className="flex gap-1">
              <Button size="xs" type="submit">
                {t`Save`}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setEditing(null)}
              >
                {t`Cancel`}
              </Button>
            </div>
          </form>
        ) : (
          <p
            className={cn(
              "text-sm break-words whitespace-pre-wrap",
              comment.deleted && "text-muted-foreground italic",
              resolved && "text-muted-foreground",
            )}
          >
            {comment.deleted ? (
              t`Comment deleted`
            ) : (
              <CommentBody body={comment.body} />
            )}
          </p>
        )}
        {!comment.deleted ? (
          <div className="flex gap-2 text-xs text-muted-foreground">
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
                onClick={() =>
                  setEditing({ id: comment.id, body: comment.body })
                }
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
            if (!body.trim()) return;
            void sending.guard(() =>
              run(async () => {
                await trpc.rows.addComment.mutate({
                  tableId: table.table.id,
                  rowId,
                  body,
                  // A reply is on the field of what it answers.
                  ...(replyTo
                    ? { parentId: replyTo }
                    : { field: field ?? undefined }),
                });
                onDraft({ body: "", replyTo: null, field });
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
          <MentionTextarea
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
            people={table.people}
            value={body}
            onValueChange={(text) => onDraft({ body: text, replyTo, field })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <Button
            size="sm"
            type="submit"
            className="self-end"
            disabled={!body.trim()}
            aria-disabled={sending.busy || undefined}
          >
            {t`Comment`}
          </Button>
        </form>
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
