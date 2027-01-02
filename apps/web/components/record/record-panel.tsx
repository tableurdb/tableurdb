import {
  cellText,
  LINK_PERMISSIONS,
  ownValue,
  rowError,
  rowHidden,
} from "@tableurdb/core";
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  entityHeading,
  Label,
  Sheet,
  Spinner,
  Select,
  Tooltip,
} from "@tableurdb/ui";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  CopyPlus,
  EyeOff,
  GitPullRequestArrow,
  History as HistoryIcon,
  LayoutTemplate,
  Link as LinkIcon,
  Link2,
  Maximize2,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Printer,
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
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { rowLink } from "../../lib/address-search";
import { drawnBefore } from "../../lib/caret-place";
import { useCopy } from "../../lib/clipboard";
import { useFileDrop } from "../../lib/file-drop";
import { useGiveBack } from "../../lib/give-back";
import { attachmentList } from "../../lib/format";
import { isFormatted, shownText } from "../../lib/formatted-text";
import { onceMenuGivesBack } from "../../lib/menu-focus";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useTRPC } from "../../lib/trpc";
import { grants, type CatalogColumn, type RowItem } from "../../lib/types";
import { AttachmentPreview } from "../fields/attachment-preview";
import { CellEditor, type Move } from "../fields/cell-editor";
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
import { useTable } from "../table/table-context";
import {
  type CommentDraft,
  type DraftChange,
  saysSomething,
} from "../../lib/unsent-words";
import { CompleteRowDialog } from "./complete-row";
import type { FilesComing, FilesComingChange } from "./comment-files";
import { draftOn, fieldAbout } from "./field-notes";
import { CHANGES_FIELD, RowFilling } from "./field-walk";
import { usePanelFocus } from "./panel-focus";
import {
  type PanelAsk,
  SIDE_TABS,
  type SideTab,
  sideTabBeside,
} from "./panel-tab";
import { panelDrawing } from "./panel-value";
import { RowComments } from "./row-comments";
import { RowHistory } from "./row-history";
import { proposesOnly } from "./row-proposal-model";
import {
  type Proposal,
  ProposeDialog,
  RowProposals,
  useBegunProposal,
} from "./row-proposals";
import type { ReasonAnswer } from "../table/use-reason";
import { printAlone } from "../../lib/print-alone";
import { RowStatus, useFirstSteps } from "./row-status";
import { useTakeStep } from "./take-step";
import { useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";
import { tableAddress } from "../../lib/table-address";

function FieldRow({
  column,
  row,
  editable,
  comments,
  noted,
  onComments,
  filling,
  asking,
  asTitle = false,
}: {
  column: CatalogColumn;
  row: RowItem;
  editable: boolean;
  /** How many comments of an open thread are on it. */
  comments: number;
  /** Whether something is said of it on this row, or may be. */
  noted: boolean;
  /** Shows what is said of the field, and where to say more. */
  onComments: (field: string) => void;
  /** Takes the keyboard from this field to the next, as Tab asks. */
  filling: RowFilling;
  /** A question is asked over the page: the keyboard is its own meanwhile. */
  asking: boolean;
  /** The primary field, written large as the panel's title. */
  asTitle?: boolean;
}) {
  const { t } = useLingui();
  const table = useTable();
  const navigate = useNavigate();
  // Being edited, and what was drawn before the point clicked for it.
  const [edit, setEdit] = useState<{ clickedAfter?: string | undefined }>();
  const editing = edit !== undefined;
  const [preview, setPreview] = useState<number | null>(null);
  const value = row[column.name as keyof RowItem];
  const box = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const goOn = (backward: boolean) => {
    if (box.current) filling.goOn(box.current, backward);
  };
  const changes = {
    [CHANGES_FIELD]: "",
    ref: editButton,
    type: "button",
    onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== "Tab" || !filling.goesOnFrom(event.currentTarget))
        return;
      event.preventDefault();
      goOn(event.shiftKey);
    },
    onBlur: (event: ReactFocusEvent<HTMLButtonElement>) =>
      filling.leaves(event.currentTarget),
  } as const;
  // How the last edit ended, until the keyboard has gone on from it: after
  // the reason its change asks for, which the next editor would take it from.
  const ended = useRef<{ move: Move | undefined }>(null);
  const leaveEditor = useEffectEvent((move: Move | undefined) => {
    if (move === "left" || move === "right") {
      goOn(move === "left");
      return;
    }
    // Ended with nothing focused, it hands focus back to its button, so the
    // keyboard goes on from the field it left; given up with Escape, Tab does
    // not go on to the next field.
    const focused = document.activeElement;
    if (focused && focused !== document.body && !box.current?.contains(focused))
      return;
    editButton.current?.focus();
    if (move) filling.standsOn(editButton.current);
  });
  useEffect(() => {
    if (editing || asking || !ended.current) return;
    const { move } = ended.current;
    ended.current = null;
    leaveEditor(move);
  }, [editing, asking]);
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
  const growing = editing && takesLines(column.fieldType);
  // Files let go on the field join those it holds, its editor open or not.
  const [sending, setSending] = useState(0);
  const busy = sending > 0;
  const { over, dropProps } = useFileDrop(
    editable && column.fieldType === "attachment"
      ? (given) => {
          setSending((count) => count + 1);
          void table
            .addFiles(row, column, given)
            .then(() => setSending((count) => count - 1));
        }
      : undefined,
  );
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
      {...dropProps}
      className={cn(
        "group flex flex-col gap-1",
        asTitle ? "pt-4 pb-3" : "py-2.5",
      )}
    >
      <div
        className={cn(
          "flex items-center gap-1.5 text-xs font-medium text-muted-foreground",
          // The title has no line above it, but to say it has comments.
          asTitle && comments === 0 && "sr-only",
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
        {noted && (!asTitle || comments > 0) ? (
          <CommentsButton
            label={column.label}
            comments={comments}
            onPress={() => onComments(column.name)}
          />
        ) : null}
        {busy ? <Spinner className="h-3.5 w-3.5" /> : null}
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
          covered && !growing && "h-9",
          over && "outline-2 outline-primary outline-dashed",
          // A long text's editor takes the place of its words, which do not
          // move, and pushes what is under it as it grows (`--lines-room`).
          growing &&
            "border-0 p-0 [&>textarea]:relative [&>textarea]:max-h-(--lines-room) [&>textarea]:py-[3px] [&>textarea]:pr-[35px] [&>textarea]:pl-[7px]",
        )}
        onClick={(event) => {
          if (!editable || editing) return;
          if (ticks) {
            toggle();
            return;
          }
          setEdit({ clickedAfter: drawnBefore(event.currentTarget, event) });
        }}
      >
        {editable && !editing ? (
          ticks ? (
            <button
              {...changes}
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
                {...changes}
                aria-label={t`Edit ${{ field: column.label }}`}
                className="absolute top-1 right-1 z-lifted inline-flex h-6 w-6 scroll-mt-16 scroll-mb-80 items-center justify-center rounded-md text-muted-foreground opacity-100 hover:bg-muted [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
                onClick={(event) => {
                  event.stopPropagation();
                  setEdit({});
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
            clickedAfter={edit.clickedAfter}
            onDraft={onDraft}
            onDone={(move) => {
              draft.current = null;
              ended.current = { move };
              setEdit(undefined);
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

/**
 * What leads from a field to what is said of it: its open comments counted,
 * or, until there are some, shown when its line is pointed at or reached.
 */
function CommentsButton(props: {
  label: string;
  comments: number;
  onPress: () => void;
}) {
  const { t } = useLingui();
  const { label: field, comments } = props;
  const name =
    comments > 0
      ? plural(comments, {
          one: `# comment on ${field}`,
          other: `# comments on ${field}`,
        })
      : t`Comment on ${field}`;
  return (
    <Tooltip content={name}>
      <button
        type="button"
        aria-label={name}
        className={cn(
          "-my-1 inline-flex h-6 min-w-6 shrink-0 items-center justify-center gap-0.5 rounded-md px-0.5 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring",
          comments > 0
            ? "text-primary"
            : "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100",
        )}
        onClick={props.onPress}
      >
        <MessageSquare className="h-3.5 w-3.5" aria-hidden />
        {comments > 0 ? comments : null}
      </button>
    </Tooltip>
  );
}

/** An arrow to another row, where there is none. */
const STEP =
  "aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-transparent";

const SIDE_TAB_ICONS = {
  comments: MessageSquare,
  proposals: GitPullRequestArrow,
  history: HistoryIcon,
} as const;

export function RecordPanel({
  row,
  columns,
  onClose,
  onPrevious,
  onNext,
  commentDraft,
  onCommentDraft,
  filesComing,
  onFilesComing,
  onDuplicate,
  onSaveTemplate,
  onDelete,
  askReason,
  asking,
  asked,
  wide,
  onWide,
}: {
  row: RowItem | undefined;
  columns: readonly CatalogColumn[];
  onClose: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  /** The comment being written on the row, kept while another is open. */
  commentDraft: CommentDraft;
  onCommentDraft: (rowId: string, draft: DraftChange) => void;
  /** The files on their way to that comment. */
  filesComing: FilesComing;
  onFilesComing: (rowId: string, change: FilesComingChange) => void;
  /** Given when the reader may add rows to the table. */
  onDuplicate?: () => void;
  /** Given when the reader may write what a new row starts from. */
  onSaveTemplate?: (() => void) | undefined;
  /** Given when the reader may delete rows from the table. */
  onDelete?: () => void;
  /** Asks why, when a field touched wants a reason for every change. */
  askReason: (touched: readonly string[]) => Promise<ReasonAnswer>;
  /** It is being asked. */
  asking: boolean;
  /** What the row was opened on, when something asked for one of its tabs. */
  asked?: PanelAsk | undefined;
  /** Over the whole of the view, and not beside it; never on a phone. */
  wide: boolean;
  onWide: (wide: boolean) => void;
}) {
  const { t } = useLingui();
  const table = useTable();
  const copy = useCopy();
  const steps = useTakeStep(row);
  const review = useFirstSteps(row, steps);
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
  // The field its comments and its history are shown of; none, all the row.
  const fieldAsked =
    asked && asked.tab !== "proposals" ? asked.field : undefined;
  const [aboutName, setAbout] = useState<string | null>(
    fieldAsked ?? commentDraft.field,
  );
  // Asked again, for this row or another: the panel goes to that tab once,
  // and stays where the person puts it after.
  const [answered, setAnswered] = useState(asked);
  const proposalAsked = asked?.tab === "proposals" && asked.propose === true;
  // One the session ended under is open again as its row is.
  const begun = useBegunProposal(row?.id);
  const [proposing, setProposing] = useState(proposalAsked || begun);
  const [declining, setDeclining] = useState<Proposal | null>(null);
  if (asked !== answered) {
    setAnswered(asked);
    if (asked) {
      setTab(asked.tab);
      setAbout(fieldAsked ?? null);
    }
    if (proposalAsked) setProposing(true);
  }
  // From one row to the next the field stays; a comment begun on a row is
  // found again on the field it is about.
  const [draftedRow, setDraftedRow] = useState(row?.id);
  if (row && row.id !== draftedRow) {
    setDraftedRow(row.id);
    if (saysSomething(commentDraft) && !asked) setAbout(commentDraft.field);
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
  // A copy of a client's table takes no change, a stranger's no more.
  const mayLink =
    LINK_PERMISSIONS.row.every((asked) => grants(table.role, asked)) &&
    !table.table.external?.synced;
  const [completing, setCompleting] = useState(false);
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
  const [filling] = useState(() => new RowFilling());
  // A dialog of the panel goes with it: a phone turned while one is open leaves
  // the panel as it is, and with it what is typed in the dialog.
  const turned = useNarrowScreen();
  const [narrow, setNarrow] = useState(turned);
  const held =
    asking || steps.asking || proposing || completing || declining !== null;
  if (narrow !== turned && !held) setNarrow(turned);
  const panelRef = usePanelFocus(row?.id, !narrow);
  // A cell's comment is asked for to be written: the keyboard goes to the
  // box, once the panel has noted what opened it.
  const boxId = useId();
  const writes = asked?.tab === "comments";
  useEffect(() => {
    if (!asked || !writes || !drawn) return;
    return onceMenuGivesBack(() => document.getElementById(boxId)?.focus());
  }, [asked, writes, drawn, boxId]);
  const said = useQuery({
    ...api.rows.commentCounts.queryOptions({
      tableId: table.table.id,
      rowIds: row ? [row.id] : [],
    }),
    enabled: row !== undefined,
  });
  if (!row) return null;
  const field = fieldAbout(aboutName, table.table.columns, commentDraft);
  const about = table.table.columns.find((column) => column.name === field);
  const showAbout = (name: string | null) => {
    setAbout(name);
    if (saysSomething(commentDraft)) {
      onCommentDraft(row.id, draftOn(commentDraft, name));
    }
  };
  const openOn = ownValue(said.data?.cells, row.id);
  const mayComment = grants(table.role, "rows.comment");
  const showNotes = (name: string) => {
    flushSync(() => {
      setTab("comments");
      showAbout(name);
    });
    tabStrip.current?.scrollIntoView({ block: "start" });
    document.getElementById(boxId)?.focus();
  };
  /** What a field's row tells of its comments. */
  const notesOf = (column: CatalogColumn) => {
    const comments = ownValue(openOn, column.name) ?? 0;
    return {
      comments,
      noted: (mayComment || comments > 0) && !rowHidden(row, column.name),
    };
  };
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
  const sizeLabel = wide ? t`Show beside the view` : t`Enlarge`;
  const panel = (
    <aside
      ref={panelRef}
      tabIndex={-1}
      className={cn(
        "flex flex-col bg-card focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        narrow
          ? "h-full w-full"
          : wide
            ? "absolute inset-0 z-panel"
            : "w-[26rem] max-w-full shrink-0 border-l border-border",
        // How high a long text being written may be: most of an enlarged
        // panel, half the window where other fields are read beside it.
        wide && !narrow
          ? "[--lines-room:calc(100dvh-14rem)]"
          : "[--lines-room:50dvh]",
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
        {/* At an end the arrow stays, and says so: turned off under the
            keyboard, it dropped it out of the panel, which Escape then no
            longer closed. */}
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Previous row`}
          aria-disabled={!onPrevious || undefined}
          className={STEP}
          onClick={onPrevious}
        >
          <ChevronUp className="h-4 w-4" aria-hidden />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Next row`}
          aria-disabled={!onNext || undefined}
          className={STEP}
          onClick={onNext}
        >
          <ChevronDown className="h-4 w-4" aria-hidden />
        </Button>
        <span aria-hidden className="mx-1 h-4 w-px bg-border" />
        {narrow ? null : (
          <Tooltip content={sizeLabel}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={sizeLabel}
              onClick={() => onWide(!wide)}
            >
              {wide ? (
                <Minimize2 className="h-4 w-4" aria-hidden />
              ) : (
                <Maximize2 className="h-4 w-4" aria-hidden />
              )}
            </Button>
          </Tooltip>
        )}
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
            {mayLink ? (
              <DropdownMenuItem onSelect={() => setCompleting(true)}>
                <Link2 className="h-4 w-4" aria-hidden />
                {t`Have it completed by a link…`}
              </DropdownMenuItem>
            ) : null}
            {offersProposing ? (
              <DropdownMenuItem onSelect={() => setProposing(true)}>
                <GitPullRequestArrow className="h-4 w-4" aria-hidden />
                {t`Propose a change…`}
              </DropdownMenuItem>
            ) : null}
            {review.map((step) => (
              <DropdownMenuItem key={step.key} onSelect={step.take}>
                <Send className="h-4 w-4" aria-hidden />
                {step.label}
              </DropdownMenuItem>
            ))}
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
      <RowStatus row={row} steps={steps} />
      {steps.dialogs}
      <div className="@container flex-1 overflow-y-auto px-4">
        {/* Wide, what is said of the row stands beside its fields. */}
        <div className="mx-auto max-w-6xl gap-x-10 @4xl:grid @4xl:grid-cols-[minmax(0,1fr)_24rem]">
          <div className="min-w-0">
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
                {...notesOf(titleColumn)}
                onComments={showNotes}
                filling={filling}
                asking={asking}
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
                    {...notesOf(column)}
                    onComments={showNotes}
                    filling={filling}
                    asking={asking}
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
                        {...notesOf(column)}
                        onComments={showNotes}
                        filling={filling}
                        asking={asking}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="mt-2 min-w-0 pb-6">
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
              {tab === "proposals" ? null : (
                <Label className="mb-3 flex items-center gap-2">
                  {t`About`}
                  <Select
                    reads
                    className="h-8 min-w-0 flex-1 text-sm font-normal text-foreground"
                    value={field ?? ""}
                    onChange={(event) => showAbout(event.target.value || null)}
                  >
                    <option value="">{t`The whole row`}</option>
                    {field !== null && !about ? (
                      <option value={field}>{t`Unknown field`}</option>
                    ) : null}
                    {table.table.columns
                      .filter((column) => !rowHidden(row, column.name))
                      .map((column) => (
                        <option key={column.name} value={column.name}>
                          {column.label}
                        </option>
                      ))}
                  </Select>
                </Label>
              )}
              {tab === "comments" ? (
                <RowComments
                  key={row.id}
                  rowId={row.id}
                  field={field}
                  about={about}
                  boxId={boxId}
                  draft={commentDraft}
                  onDraft={(draft) => onCommentDraft(row.id, draft)}
                  coming={filesComing}
                  onComing={(change) => onFilesComing(row.id, change)}
                  onRead={showAsked}
                />
              ) : tab === "proposals" ? (
                <RowProposals
                  key={row.id}
                  row={row}
                  askReason={askReason}
                  onPropose={() => setProposing(true)}
                  declining={declining}
                  onDeclining={setDeclining}
                  onRead={showAsked}
                />
              ) : (
                <>
                  {table.table.external ? (
                    <p className="mb-3 text-xs text-muted-foreground">
                      {t`Only changes made in TableurDB show here: those of other applications stay in the client's database.`}
                    </p>
                  ) : null}
                  <RowHistory row={row} about={about} onRead={showAsked} />
                </>
              )}
            </div>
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
      {completing ? (
        <CompleteRowDialog
          key={row.id}
          tableId={table.table.id}
          rowId={row.id}
          onClose={() => setCompleting(false)}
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
