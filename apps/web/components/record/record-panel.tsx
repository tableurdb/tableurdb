import {
  cellText,
  ownValue,
  readLongList,
  rowError,
  rowHidden,
} from "@tableurdb/core";
import {
  Avatar,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  entityHeading,
  Loading,
  Sheet,
  SkeletonText,
  Tooltip,
} from "@tableurdb/ui";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ArrowUpRight,
  EyeOff,
  Check,
  ChevronDown,
  ChevronUp,
  CopyPlus,
  Printer,
  RotateCcw,
  CornerDownRight,
  GitPullRequestArrow,
  Link as LinkIcon,
  History as HistoryIcon,
  LayoutTemplate,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { rowLink } from "../../lib/address-search";
import { useCopy } from "../../lib/clipboard";
import { useGiveBack } from "../../lib/give-back";
import { attachmentList, cellDisplay, formatInstant } from "../../lib/format";
import { isFormatted, shownText } from "../../lib/formatted-text";
import { useLocale } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useSession } from "../../lib/session";
import { useSubmitGuard } from "../../lib/submit-guard";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { grants, type CatalogColumn, type RowItem } from "../../lib/types";
import { AttachmentPreview } from "../fields/attachment-preview";
import { CellEditor } from "../fields/cell-editor";
import { editingOf, opensPanel, takesLines } from "../fields/field-editing";
import { linkTarget, namesRows } from "../fields/link-actions";
import { linkedAddress } from "../table/linked-scope";
import { ButtonCell } from "../fields/button-cell";
import { CellValueView, UntickedBox } from "../fields/cell-value";
import { formatClass } from "../table/cell-format";
import { booleanAppearance } from "../fields/field-appearance";
import { FieldIcon } from "../fields/field-meta";
import { FormattingHint } from "../fields/formatting-hint";
import { cellLets } from "../table/cell-lets";
import { ConfirmDialog } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { useTable } from "../table/table-context";
import type { CommentDraft } from "../../lib/unsent-words";
import { CommentBody, MentionTextarea } from "./mention-input";
import { linkedTitles } from "./history-links";
import { usePanelFocus } from "./panel-focus";
import { panelDrawing } from "./panel-value";
import { offersWholeRow } from "./put-back";
import { proposesOnly } from "./row-proposal-model";
import { ProposeDialog, RowProposals } from "./row-proposals";
import type { ReasonAnswer } from "../table/use-reason";
import { printAlone } from "../../lib/print-alone";
import { RowStatus, useSubmitRow } from "./row-status";
import { canSubmitRow } from "./row-status-model";
import { useTableCircuit } from "./use-table-circuit";
import { useLingui } from "@lingui/react/macro";
import { sayAndReport, useAct } from "../../lib/act";
import { useErrorText } from "../../lib/errors";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { raw } from "../../lib/known-text";
import { tableAddress } from "../../lib/table-address";

const SKIP = new Set([
  "id",
  "tableurdb_status",
  "tableurdb_seq",
  "tableurdb_position",
  "tableurdb_created_at",
  "tableurdb_updated_at",
  "tableurdb_created_by",
  "tableurdb_updated_by",
]);

function FieldRow({
  column,
  row,
  editable,
  asTitle = false,
}: {
  column: CatalogColumn;
  row: RowItem;
  editable: boolean;
  /** The primary field, written large as the panel's title. */
  asTitle?: boolean;
}) {
  const { t } = useLingui();
  const table = useTable();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const value = row[column.name as keyof RowItem];
  const box = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  // An edit that ends with nothing focused hands focus back to its button,
  // so the keyboard goes on from the field it left.
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing) {
      const focused = document.activeElement;
      if (
        !focused ||
        focused === document.body ||
        box.current?.contains(focused)
      ) {
        editButton.current?.focus();
      }
    }
    wasEditing.current = editing;
  }, [editing]);
  // What an open editor holds is given back when the field leaves the page
  // with it: its row or the field itself deleted, the panel closed on a
  // value the field refuses.
  const giveBack = useGiveBack();
  const draft = useRef<(() => string) | null>(null);
  const onDraft = useCallback((read: () => string) => {
    draft.current = read;
  }, []);
  const leave = useEffectEvent(() => {
    const typed = draft.current?.() ?? "";
    draft.current = null;
    giveBack(typed);
  });
  useEffect(() => () => leave(), []);
  // A linked row opens in its own table, where the reader can see it.
  const target = linkTarget(column, table.tables);
  const openLink = target
    ? (link: { id: string }) =>
        void navigate({
          to: "/b/$baseId/t/$tableId/{-$viewId}",
          params: tableAddress(table.baseId, target.id),
          search: { row: link.id },
        })
    : undefined;
  const files = column.holds === "files" ? attachmentList(value) : [];
  // A field the reader sees on other rows and not on this one (ADR 0144).
  const hiddenHere = rowHidden(row, column.name);
  // A checkbox is ticked by a click on it, and opens no editor.
  const ticks = editingOf(column.fieldType).by === "checkbox";
  // An editor in the value's own place: the value shows no more under it, or
  // its other lines stood out below.
  const covered = editing && !opensPanel(column.fieldType);
  const toggle = () =>
    void table.updateCells([
      { rowId: row.id, values: { [column.name]: !value } },
    ]);
  // An empty value says so, where a click fills it in. A checkbox and a
  // rating draw their own empty state.
  const drawing = panelDrawing({
    fieldType: column.fieldType,
    appearance:
      column.fieldType === "boolean" ? booleanAppearance(column) : null,
    value,
    failed: rowError(row, column.name) !== null,
  });
  return (
    <div
      ref={box}
      className={cn(
        "group flex flex-col gap-1",
        asTitle ? "pt-4 pb-3" : "py-2.5",
      )}
    >
      <div
        className={cn(
          "flex items-center gap-1.5 text-xs font-medium text-muted-foreground",
          asTitle && "sr-only",
        )}
      >
        <FieldIcon fieldType={column.fieldType} />
        <span className="break-words">{column.label}</span>
        {target && namesRows(value) ? (
          <Tooltip content={t`Open these rows in ${{ table: target.name }}`}>
            <Link
              to="/b/$baseId/t/$tableId/{-$viewId}"
              params={tableAddress(table.baseId, target.id)}
              search={linkedAddress(column, row.id)}
              aria-label={t`Open the rows of ${{ field: column.label }} in ${{ table: target.name }}`}
              className="-my-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </Tooltip>
        ) : null}
      </div>
      <div // NOSONAR: keyboard edit is the button inside; click here is mouse-only
        {...(asTitle ? { role: "heading", "aria-level": 2 } : {})}
        className={cn(
          "relative -mx-2 min-h-8 rounded-md border border-unseen px-2 py-1",
          asTitle
            ? "text-title leading-tight font-semibold break-words"
            : "text-sm",
          editable && "cursor-text hover:border-border",
          // The pencil stands beside the value, not over its end.
          editable && !editing && !ticks && "pr-9",
          !editing && formatClass(table.formatOf?.(row, column.name)),
          covered && "h-9",
          takesLines(column.fieldType) && editing && "h-40",
        )}
        onClick={() => {
          if (!editable || editing) return;
          if (ticks) {
            toggle();
            return;
          }
          setEditing(true);
        }}
      >
        {editable && !editing ? (
          ticks ? (
            <button
              ref={editButton}
              type="button"
              role="checkbox"
              aria-checked={value === true}
              aria-label={column.label}
              className="absolute inset-0 z-lifted rounded-md focus-visible:outline-2 focus-visible:outline-ring"
              onClick={(event) => {
                event.stopPropagation();
                toggle();
              }}
            />
          ) : (
            <Tooltip content={t`Edit ${{ field: column.label }}`} side="left">
              <button
                ref={editButton}
                type="button"
                aria-label={t`Edit ${{ field: column.label }}`}
                className="absolute top-1 right-1 z-lifted inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground opacity-100 hover:bg-muted [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
                onClick={(event) => {
                  event.stopPropagation();
                  setEditing(true);
                }}
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden />
              </button>
            </Tooltip>
          )
        ) : null}
        {covered ? null : hiddenHere ? (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <EyeOff className="h-3.5 w-3.5" aria-hidden />
            {t`Hidden on this row`}
          </span>
        ) : column.fieldType === "button" ? (
          <ButtonCell column={column} row={row} />
        ) : drawing.kind === "blank" ? (
          <span className="text-muted-foreground">
            {asTitle ? t`Untitled` : t`No value`}
          </span>
        ) : drawing.kind === "unticked" ? (
          <UntickedBox />
        ) : (
          <CellValueView
            value={drawing.value}
            column={column}
            locale={table.locale}
            people={table.people}
            wrap
            codes
            formatted={!asTitle}
            error={rowError(row, column.name)}
            onOpenLink={openLink}
            onOpenFile={files.length > 0 ? setPreview : undefined}
          />
        )}
        {preview !== null ? (
          <AttachmentPreview
            files={files}
            index={Math.min(preview, files.length - 1)}
            onIndex={setPreview}
            onClose={() => setPreview(null)}
          />
        ) : null}
        {editing ? (
          <CellEditor
            column={column}
            row={row}
            onDraft={onDraft}
            onDone={() => {
              draft.current = null;
              setEditing(false);
            }}
          />
        ) : null}
      </div>
      {column.description ? (
        <p className="text-xs text-muted-foreground">{column.description}</p>
      ) : null}
      {editing && isFormatted(column) ? <FormattingHint /> : null}
    </div>
  );
}

function Comments({
  rowId,
  draft,
  onDraft,
}: {
  rowId: string;
  draft: CommentDraft;
  onDraft: (draft: CommentDraft) => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const table = useTable();
  const session = useSession();
  const comments = useQuery(
    api.rows.comments.queryOptions({ tableId: table.table.id, rowId }),
  );
  const { body, replyTo } = draft;
  const setReplyTo = (id: string | null) => onDraft({ body, replyTo: id });
  const boxId = useId();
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
  const list = comments.data?.comments ?? [];
  const roots = list.filter((comment) => !comment.parentId);
  const answered = roots.find((comment) => comment.id === replyTo);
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
  return (
    <div className="flex flex-col gap-3">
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
        ) : list.length === 0 ? (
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
                  parentId: replyTo ?? undefined,
                });
                onDraft({ body: "", replyTo: null });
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
            aria-label={t`Comment`}
            className="min-h-16"
            placeholder={t`Write a comment… (@ to mention)`}
            people={table.people}
            value={body}
            onValueChange={(text) => onDraft({ body: text, replyTo })}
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

const ACTION_LABELS: Record<string, MessageDescriptor> = {
  insert: msg`created the row`,
  update: msg({ message: "edited", context: "what someone did" }),
  delete: msg`deleted the row`,
  submit: msg`submitted`,
  lock: msg`locked`,
  unlock: msg`unlocked`,
  sign: msg`signed`,
  changed: msg`found a change made outside TableurDB`,
  restored: msg`found the sealed values back`,
  resealed: msg`renewed the seal after an update, the values unchanged`,
  remapped: msg`moved the row to another state when the table's circuit changed`,
};

const MOVED = msg`moved the row`;

/** One change of a row's history, of TableurDB's own row or of a client's. */
type HistoryEvent = RouterOutputs["rows"]["audit"]["events"][number];

function History({ row }: { row: RowItem }) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const errorText = useErrorText();
  const table = useTable();
  const { locale } = useLocale();
  // The latest changes first; each earlier page is asked for from where
  // the one before it ended.
  const audit = useInfiniteQuery(
    api.rows.audit.infiniteQueryOptions(
      { tableId: table.table.id, recordId: row.id },
      { getNextPageParam: (page) => page.next ?? undefined },
    ),
  );
  const events = (audit.data?.pages ?? []).flatMap<HistoryEvent>(
    (page) => page.events,
  );
  async function putBack(eventId: string, field?: string) {
    try {
      await trpc.rows.revert.mutate({
        tableId: table.table.id,
        recordId: row.id,
        eventId,
        ...(field ? { field } : {}),
        seen: row,
      });
      await queryClient.invalidateQueries({
        queryKey: api.rows.audit.infiniteQueryKey({
          tableId: table.table.id,
          recordId: row.id,
        }),
      });
    } catch (cause) {
      sayAndReport(cause, errorText);
      await audit.refetch();
    }
  }
  const byName = new Map(
    table.table.columns.map((column) => [column.name, column]),
  );
  const named = Object.assign(
    {},
    ...(audit.data?.pages ?? []).map((page) => page.linked),
  ) as Record<string, string>;
  // Linked rows as the history writes them: by their titles, those it cannot
  // name counted, never by their ids. A client's rows are named while they
  // are linked: nothing is asked of its database for the others.
  const linkNames = (key: string, value: unknown) => {
    const links = linkedTitles(value, row[key as keyof RowItem], named);
    if (!links) return undefined;
    const unnamed = table.table.external
      ? plural(links.unnamed, {
          one: "# row no longer linked",
          other: "# rows no longer linked",
        })
      : plural(links.unnamed, {
          one: "# row deleted or not shared with you",
          other: "# rows deleted or not shared with you",
        });
    return [...links.titles, ...(links.unnamed > 0 ? [unnamed] : [])].join(
      ", ",
    );
  };
  // A list too long to be kept whole: its length, and what changed in it.
  const linkText = (key: string, value: unknown) => {
    const long = readLongList(value);
    if (!long) return linkNames(key, value);
    const removed = linkNames(key, long.removed);
    const added = linkNames(key, long.added);
    return [
      plural(long.count, { one: "# linked row", other: "# linked rows" }),
      ...(removed ? [t`removed: ${{ rows: removed }}`] : []),
      ...(added ? [t`added: ${{ rows: added }}`] : []),
    ].join(" · ");
  };
  const show = (key: string, value: unknown) => {
    const column = byName.get(key);
    if (!column) return JSON.stringify(value ?? null);
    const links =
      column.fieldType === "relation_one_to_many" ||
      column.fieldType === "relation_many_to_many"
        ? linkText(key, value)
        : undefined;
    const kept = column.fieldType === "attachment" ? attachmentList(value) : [];
    const text =
      links !== undefined
        ? links || "∅"
        : kept.length > 0
          ? kept
              .map(({ key: stored, filename }) =>
                // Deleted for good since, its name with it.
                filename === stored ? t`a file no longer kept` : filename,
              )
              .join(", ")
          : cellDisplay(value, column, locale, table.people) || "∅";
    return text.length > 280 ? `${text.slice(0, 280)}…` : text;
  };
  // Whether one field of a change can be put back alone.
  const puttable = (key: string) => {
    const column = byName.get(key);
    return (
      grants(table.role, "rows.write") &&
      column !== undefined &&
      column.access !== "read" &&
      column.fieldType !== "formula" &&
      column.fieldType !== "lookup" &&
      column.fieldType !== "rollup" &&
      column.fieldType !== "relation_many_to_many"
    );
  };
  return (
    <ul className="flex flex-col gap-3">
      {audit.isPending ? (
        <li>
          <Loading>
            <SkeletonText lines={3} />
          </Loading>
        </li>
      ) : audit.isError && !audit.data ? (
        <li>
          <LoadFailed error={audit.error} part />
        </li>
      ) : events.length === 0 ? (
        <li className="text-sm text-muted-foreground">{t`No changes yet.`}</li>
      ) : null}
      {events.map((event, index) => {
        const before = (event.oldValue ?? {}) as Record<string, unknown>;
        const after = (event.newValue ?? {}) as Record<string, unknown>;
        const changed = [
          ...new Set([...Object.keys(before), ...Object.keys(after)]),
        ].filter(
          (key) =>
            !SKIP.has(key) &&
            !key.startsWith("tableurdb_tmp_") &&
            JSON.stringify(ownValue(before, key) ?? null) !==
              JSON.stringify(ownValue(after, key) ?? null),
        );
        // Only its place changed: the row was moved, not edited.
        const moved =
          event.action === "update" &&
          changed.length === 0 &&
          JSON.stringify(before.tableurdb_position ?? null) !==
            JSON.stringify(after.tableurdb_position ?? null);
        const eventId =
          "id" in event && typeof event.id === "string" ? event.id : null;
        const rowPuttable =
          eventId !== null &&
          event.action === "update" &&
          grants(table.role, "rows.write") &&
          offersWholeRow({
            changed,
            typeOf: (key) => byName.get(key)?.fieldType,
            puttable,
          });
        return (
          <li key={index} className="flex gap-2 text-sm">
            <Avatar name={event.displayName ?? "TableurDB"} />
            <div className="min-w-0 flex-1">
              <p className="text-xs">
                <span className="font-medium">
                  {event.actingName
                    ? t`${event.displayName ?? "TableurDB"}, acting as ${event.actingName}`
                    : (event.displayName ?? "TableurDB")}
                </span>{" "}
                {t(
                  moved
                    ? MOVED
                    : (ACTION_LABELS[event.action] ?? raw(event.action)),
                )}{" "}
                <span className="text-muted-foreground">
                  {formatInstant(event.occurredAt, locale)}
                  {event.source === "revert"
                    ? ` · ${t`put back`}`
                    : event.source === "proposal"
                      ? ` · ${t`a proposed change, accepted`}`
                      : event.source &&
                          event.source !== "web" &&
                          event.source !== "check"
                        ? ` · ${event.source}`
                        : ""}
                </span>
              </p>
              {event.state === "pending" || event.state === "unverified" ? (
                <p className="text-xs text-muted-foreground">
                  {event.state === "pending"
                    ? t`Pending: the client's database has not confirmed this change yet.`
                    : t`Unverified: the row has changed since, in the client's database.`}
                </p>
              ) : null}
              {event.fingerprint ? (
                <p
                  className="font-mono text-micro text-muted-foreground"
                  title={event.fingerprint}
                >
                  {t`SHA-256 fingerprint: ${{ short: event.fingerprint.slice(0, 16) }}…`}
                </p>
              ) : null}
              {event.missing ? (
                <p className="text-xs text-danger">
                  {t`The row has disappeared from the client's database.`}
                </p>
              ) : null}
              {event.reason ? (
                <p className="text-xs text-muted-foreground">
                  {t`Reason: ${{ reason: event.reason }}`}
                </p>
              ) : null}
              {event.action === "update" || event.action === "changed" ? (
                <ul className="mt-1 flex flex-col gap-1">
                  {changed.map((key) => {
                    const column = byName.get(key);
                    const valuePuttable =
                      eventId !== null &&
                      event.action === "update" &&
                      puttable(key);
                    return (
                      <li
                        key={key}
                        className="rounded bg-muted px-2 py-1 text-xs"
                      >
                        <span className="font-medium">
                          {t`${{ field: column?.label ?? key }}:`}
                        </span>{" "}
                        <span className="text-danger line-through">
                          {show(key, ownValue(before, key))}
                        </span>{" "}
                        →{" "}
                        <span className="text-primary">
                          {show(key, ownValue(after, key))}
                        </span>
                        {valuePuttable ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="ml-1 h-6 px-1 text-xs"
                            onClick={() => void putBack(eventId, key)}
                          >
                            {t`Put this value back`}
                          </Button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {rowPuttable ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-1 h-6 px-1 text-xs"
                  onClick={() => void putBack(eventId)}
                >
                  {t`Put the row back`}
                </Button>
              ) : null}
            </div>
          </li>
        );
      })}
      {audit.isFetchNextPageError ? (
        <li>
          <LoadFailed error={audit.error} part />
        </li>
      ) : audit.hasNextPage ? (
        <li>
          <Button
            reads
            size="sm"
            variant="outline"
            disabled={audit.isFetchingNextPage}
            onClick={() => void audit.fetchNextPage()}
          >
            {audit.isFetchingNextPage
              ? t`Loading earlier changes…`
              : t`Show earlier changes`}
          </Button>
        </li>
      ) : audit.data?.pages.at(-1)?.cut ? (
        <li className="text-xs text-muted-foreground">
          {t`Earlier changes are kept, but not shown here.`}
        </li>
      ) : null}
    </ul>
  );
}

/** What the panel shows under a row's fields, a tab each. */
const SIDE_TABS = ["comments", "proposals", "history"] as const;
type SideTab = (typeof SIDE_TABS)[number];

/**
 * A row opened on one of its tabs: a new one each time it is asked.
 * `propose` opens the form of a proposal with it.
 */
export type PanelAsk = { rowId: string; tab: SideTab; propose?: true };
const SIDE_TAB_ICONS = {
  comments: MessageSquare,
  proposals: GitPullRequestArrow,
  history: HistoryIcon,
} as const;

/** The tab an arrow key goes to: the next or the one before, around. */
function sideTabBeside(tab: SideTab, step: 1 | -1): SideTab {
  const at = SIDE_TABS.indexOf(tab);
  return (
    SIDE_TABS[(at + step + SIDE_TABS.length) % SIDE_TABS.length] ?? "comments"
  );
}

export function RecordPanel({
  row,
  columns,
  onClose,
  onPrevious,
  onNext,
  commentDraft,
  onCommentDraft,
  onDuplicate,
  onSaveTemplate,
  onDelete,
  askReason,
  asked,
}: {
  row: RowItem | undefined;
  columns: readonly CatalogColumn[];
  onClose: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  /** The comment being written on the row, kept while another is open. */
  commentDraft: CommentDraft;
  onCommentDraft: (rowId: string, draft: CommentDraft) => void;
  /** Given when the reader may add rows to the table. */
  onDuplicate?: () => void;
  /** Given when the reader may write what a new row starts from. */
  onSaveTemplate?: (() => void) | undefined;
  /** Given when the reader may delete rows from the table. */
  onDelete?: () => void;
  /** Asks why, when a field touched wants a reason for every change. */
  askReason: (touched: readonly string[]) => Promise<ReasonAnswer>;
  /** What the row was opened on, when something asked for one of its tabs. */
  asked?: PanelAsk | undefined;
}) {
  const { t } = useLingui();
  const table = useTable();
  const copy = useCopy();
  const review = useSubmitRow();
  const circuit = useTableCircuit(table.table.id);
  // While the print dialog is open, the record is rendered under <body>
  // for the print style to show alone.
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done, { once: true });
    printAlone(window, "record");
    return () => window.removeEventListener("afterprint", done);
  }, [printing]);
  const api = useTRPC();
  const [tab, setTab] = useState<SideTab>(asked?.tab ?? "comments");
  // Asked again, for this row or another: the panel goes to that tab once,
  // and stays where the person puts it after.
  const [answered, setAnswered] = useState(asked);
  const [proposing, setProposing] = useState(asked?.propose === true);
  if (asked !== answered) {
    setAnswered(asked);
    if (asked) setTab(asked.tab);
    if (asked?.propose) setProposing(true);
  }
  // The tabs sit under every field: a row asked for on one is shown there,
  // or it reads as if nothing had been asked. Once the row is drawn.
  const tabStrip = useRef<HTMLDivElement>(null);
  // Still to show whole: the list under the tabs is read after they are
  // drawn, and until then the panel is too short to bring them to its top.
  const toShow = useRef(false);
  const drawn = row?.id;
  useEffect(() => {
    if (!asked || !drawn) return;
    toShow.current = true;
    tabStrip.current?.scrollIntoView({ block: "start" });
  }, [asked, drawn]);
  const showAsked = () => {
    if (!toShow.current) return;
    toShow.current = false;
    tabStrip.current?.scrollIntoView({ block: "start" });
  };
  const offersProposing = proposesOnly(table.role, table.table);
  const tabIds = useId();
  const tabId = (of: SideTab) => `${tabIds}-${of}-tab`;
  const panelId = (of: SideTab) => `${tabIds}-${of}-panel`;
  const onSideTabKey = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = sideTabBeside(tab, event.key === "ArrowRight" ? 1 : -1);
    setTab(next);
    document.getElementById(tabId(next))?.focus();
  };
  const waiting = useQuery({
    ...api.rows.proposalCounts.queryOptions({
      tableId: table.table.id,
      rowIds: row ? [row.id] : [],
    }),
    enabled: row !== undefined,
  });
  const proposalsWaiting = row
    ? (ownValue(waiting.data?.counts, row.id) ?? 0)
    : 0;
  const [showHidden, setShowHidden] = useState(false);
  const narrow = useNarrowScreen();
  const panelRef = usePanelFocus(row?.id, !narrow);
  if (!row) return null;
  const primary = table.table.columns.find((column) => column.isPrimary);
  const title = primary
    ? shownText(
        row[primary.name as keyof RowItem],
        primary,
        table.locale,
        table.people,
      )
    : "";
  const titleColumn = primary
    ? columns.find((column) => column.name === primary.name)
    : undefined;
  const visible = new Set(columns.map((column) => column.name));
  const hidden = table.table.columns.filter(
    (column) => !visible.has(column.name),
  );
  const mayWrite = grants(table.role, "rows.write");
  const editableField = (column: CatalogColumn) =>
    mayWrite && cellLets(row, column, table.states);
  const panel = (
    <aside
      ref={panelRef}
      tabIndex={-1}
      className={cn(
        "flex flex-col bg-card focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        narrow
          ? "h-full w-full"
          : "w-[26rem] max-w-full shrink-0 border-l border-border",
      )}
      aria-label={t`Row details`}
      onKeyDown={(event) => {
        // What the panel holds answers Escape first: a list of people to
        // mention closes, and the comment being written stays.
        if (event.key === "Escape" && !event.defaultPrevented) onClose();
      }}
    >
      <header className="flex h-11 shrink-0 items-center gap-0.5 border-b border-border pr-2 pl-4">
        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {row.tableurdb_seq === null || row.tableurdb_seq === undefined
            ? row.id
            : t`No. ${{ number: cellText(row.tableurdb_seq) }}`}
        </p>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Previous row`}
          disabled={!onPrevious}
          onClick={onPrevious}
        >
          <ChevronUp className="h-4 w-4" aria-hidden />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Next row`}
          disabled={!onNext}
          onClick={onNext}
        >
          <ChevronDown className="h-4 w-4" aria-hidden />
        </Button>
        <span aria-hidden className="mx-1 h-4 w-px bg-border" />
        <Tooltip content={t`Copy row link`}>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t`Copy row link`}
            onClick={() =>
              copy(rowLink(window.location, row.id), t`Link copied`)
            }
          >
            <LinkIcon className="h-4 w-4" aria-hidden />
          </Button>
        </Tooltip>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" aria-label={t`More actions`}>
              <MoreHorizontal className="h-4 w-4" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setPrinting(true)}>
              <Printer className="h-4 w-4" aria-hidden />
              {t`Print the row`}
            </DropdownMenuItem>
            {onDuplicate ? (
              <DropdownMenuItem onSelect={onDuplicate}>
                <CopyPlus className="h-4 w-4" aria-hidden />
                {t`Duplicate row`}
              </DropdownMenuItem>
            ) : null}
            {onSaveTemplate ? (
              <DropdownMenuItem onSelect={onSaveTemplate}>
                <LayoutTemplate className="h-4 w-4" aria-hidden />
                {t`Save as a template…`}
              </DropdownMenuItem>
            ) : null}
            {offersProposing ? (
              <DropdownMenuItem onSelect={() => setProposing(true)}>
                <GitPullRequestArrow className="h-4 w-4" aria-hidden />
                {t`Propose a change…`}
              </DropdownMenuItem>
            ) : null}
            {canSubmitRow(row, table.role, circuit.data) && review.label ? (
              <DropdownMenuItem onSelect={() => review.submit(row)}>
                <Send className="h-4 w-4" aria-hidden />
                {review.label}
              </DropdownMenuItem>
            ) : null}
            {onDelete ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem danger onSelect={onDelete}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                  {t`Delete row`}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Close`}
          onClick={onClose}
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </header>
      <RowStatus row={row} />
      {review.dialogs}
      <div className="flex-1 overflow-y-auto px-4">
        {/* The primary field is the title, edited where it is read; a
            view that hides it still names the row. */}
        {titleColumn ? (
          <FieldRow
            // An edit left open is its row's: without the row in its key, it
            // went on with the next row, and was saved there.
            key={`${row.id}:${titleColumn.name}`}
            column={titleColumn}
            row={row}
            editable={editableField(titleColumn)}
            asTitle
          />
        ) : (
          <h2 className={entityHeading("pt-4 pb-3 leading-tight")}>
            {title || t`Untitled`}
          </h2>
        )}
        <div className="divide-y divide-rule border-t border-rule">
          {columns
            .filter((column) => column !== titleColumn)
            .map((column) => (
              <FieldRow
                key={`${row.id}:${column.name}`}
                column={column}
                row={row}
                editable={editableField(column)}
              />
            ))}
        </div>
        {hidden.length > 0 ? (
          <div className="py-2">
            <button
              type="button"
              className="text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setShowHidden(!showHidden)}
            >
              {showHidden
                ? t`Hide ${plural(hidden.length, { one: "# hidden field", other: "# hidden fields" })}`
                : t`Show ${plural(hidden.length, { one: "# hidden field", other: "# hidden fields" })}`}
            </button>
            {showHidden ? (
              <div className="divide-y divide-border">
                {hidden.map((column) => (
                  <FieldRow
                    key={`${row.id}:${column.name}`}
                    column={column}
                    row={row}
                    editable={editableField(column)}
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="mt-2 pb-6">
          <div
            ref={tabStrip}
            className="mb-3 flex gap-x-4 border-b border-rule max-md:gap-x-2.5"
            role="tablist"
            aria-label={t`Row side notes`}
          >
            {SIDE_TABS.map((of) => {
              const Icon = SIDE_TAB_ICONS[of];
              return (
                <button
                  key={of}
                  type="button"
                  id={tabId(of)}
                  role="tab"
                  aria-selected={tab === of}
                  aria-controls={panelId(of)}
                  tabIndex={tab === of ? 0 : -1}
                  className={cn(
                    "-mb-px inline-flex items-center gap-1.5 border-b-2 px-0.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring",
                    tab === of
                      ? "border-primary font-medium text-foreground"
                      : "border-unseen text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => setTab(of)}
                  onKeyDown={onSideTabKey}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden />
                  {of === "comments"
                    ? t`Comments`
                    : of === "history"
                      ? t`History`
                      : proposalsWaiting > 0
                        ? t`Proposals (${{ count: proposalsWaiting }})`
                        : t`Proposals`}
                </button>
              );
            })}
          </div>
          <div id={panelId(tab)} role="tabpanel" aria-labelledby={tabId(tab)}>
            {tab === "comments" ? (
              <Comments
                key={row.id}
                rowId={row.id}
                draft={commentDraft}
                onDraft={(draft) => onCommentDraft(row.id, draft)}
              />
            ) : tab === "proposals" ? (
              <RowProposals
                key={row.id}
                row={row}
                askReason={askReason}
                onRead={showAsked}
              />
            ) : (
              <>
                {table.table.external ? (
                  <p className="mb-3 text-xs text-muted-foreground">
                    {t`Only changes made in TableurDB show here: those of other applications stay in the client's database.`}
                  </p>
                ) : null}
                <History row={row} />
              </>
            )}
          </div>
        </div>
      </div>
      {proposing ? (
        <ProposeDialog
          key={row.id}
          row={row}
          onClose={() => setProposing(false)}
          onProposed={() => {
            setTab("proposals");
            tabStrip.current?.scrollIntoView({ block: "start" });
          }}
        />
      ) : null}
      {printing
        ? createPortal(
            <div data-print-root className="bg-white p-6 text-black">
              <p className="text-xs">
                {table.table.name},{" "}
                {row.tableurdb_seq === null || row.tableurdb_seq === undefined
                  ? row.id
                  : t`No. ${{ number: cellText(row.tableurdb_seq) }}`}
              </p>
              <h1 className="mb-4 text-title font-semibold">
                {title || t`Untitled`}
              </h1>
              <dl className="grid grid-cols-[12rem_1fr] gap-x-4 gap-y-2 text-sm">
                {columns
                  .filter((column) => column.fieldType !== "button")
                  .map((column) => (
                    <div key={column.name} className="contents">
                      <dt className="font-medium break-words">
                        {column.label}
                      </dt>
                      <dd className="break-words whitespace-pre-wrap">
                        {shownText(
                          row[column.name as keyof RowItem],
                          column,
                          table.locale,
                          table.people,
                        )}
                      </dd>
                    </div>
                  ))}
              </dl>
            </div>,
            document.body,
          )
        : null}
    </aside>
  );
  if (!narrow) return panel;
  // On a narrow screen the row covers the page, and the page waits under it.
  return (
    <Sheet label={t`Row details`} onClose={onClose}>
      {panel}
    </Sheet>
  );
}
