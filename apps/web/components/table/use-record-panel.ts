import { useEffect, useRef, useState } from "react";
import {
  type CommentDraft,
  type DraftChange,
  unsentWords,
} from "../../lib/unsent-words";
import type { RowItem } from "../../lib/types";
import type { RowsState } from "../grid/use-rows";
import { drawnBeside, type DrawnOrder } from "./drawn-order";
import {
  type FilesComing,
  type FilesComingChange,
  NO_FILES_COMING,
} from "../record/comment-files";

const NO_COMMENT: CommentDraft = {
  body: "",
  files: [],
  replyTo: null,
  field: null,
};

/**
 * Where the row before (`-1`) or after (`1`) this one stands in the view,
 * read yet or not; undefined past the view's ends, and for a row the view
 * has not read, whose place is not known.
 */
export function neighbourPlace(
  rows: Pick<RowsState, "indexOfRow" | "rowAt" | "total">,
  rowId: string,
  step: -1 | 1,
): number | undefined {
  const index = rows.indexOfRow(rowId);
  if (index === undefined) return undefined;
  const place = index + step;
  if (place < 0) return undefined;
  // A large client table's total may be an estimate, short of its rows.
  return place < rows.total || rows.rowAt(place) ? place : undefined;
}

/**
 * The row open in the side panel, which the page's address names, and the
 * rows before and after it in the view's order. A row the view has not read
 * (one opened by its link) is kept beside its pages, and follows what
 * changes as they do.
 */
export function useRecordPanel(input: {
  /** Who writes: the comments they had begun are found again. */
  person: string | undefined;
  /** The row the page's address names. */
  rowId: string | undefined;
  /** Has the address name another row than `from`, or none. */
  nameRow: (rowId: string | null, from: string | null) => void;
  rowsById: ReadonlyMap<string, RowItem>;
  rows: RowsState;
  /** The order the view draws its rows in, where it is not the one read. */
  order: DrawnOrder | null;
}) {
  const { rowsById, rows, nameRow, order } = input;
  const named = input.rowId ?? null;
  // The panel opens and closes at once, while what was clicked still has the
  // keyboard to give back; the address follows, a moment later. Wherever it
  // goes then, it is what the panel shows.
  const [asked, setAsked] = useState<{
    rowId: string | null;
    named: string | null;
  } | null>(null);
  if (asked && asked.named !== named) setAsked(null);
  const recordId = asked?.named === named ? asked.rowId : named;
  const shown = useRef(recordId);
  useEffect(() => {
    shown.current = recordId;
  }, [recordId]);
  const show = (rowId: string | null) => {
    if (rowId === recordId) return;
    setAsked({ rowId, named });
    nameRow(rowId, recordId);
  };
  const open = (rowId: string) => show(rowId);
  const close = () => show(null);
  /**
   * Shows `rowId` in the place of `from`, and says whether it did: not over
   * another row, or a panel, the person closed while it was being made.
   */
  const replace = (from: string, rowId: string): boolean => {
    if (shown.current !== from) return false;
    show(rowId);
    return true;
  };
  const { keep } = rows;
  useEffect(() => {
    keep(recordId);
  }, [keep, recordId]);
  const apart = rows.apart?.rowId === recordId ? rows.apart : undefined;
  const row = recordId ? (rowsById.get(recordId) ?? apart?.row) : undefined;
  // The row beside is read when it is asked for, if the view has not read
  // it: the rows read have gaps, and the next of them may be far below.
  const beside = (step: -1 | 1) => {
    if (!row) return undefined;
    const drawn = order
      ? drawnBeside(order, row.id, rows.indexOfRow(row.id), step)
      : undefined;
    if (drawn === null) return undefined;
    if (typeof drawn === "string") return () => show(drawn);
    const place = drawn ?? neighbourPlace(rows, row.id, step);
    if (place === undefined) return undefined;
    const read = rows.rowAt(place);
    if (read) return () => show(read.id);
    return () =>
      void rows.waitFor(place, place).then(() => {
        const next = rows.rowAt(place)?.id;
        // Not over another row, or a panel, the person closed meanwhile.
        if (next && shown.current === recordId) show(next);
      });
  };
  // What is being written on a row stays that row's, found again when the
  // panel comes back to it, and past the end of a session.
  const [comments, setComments] = useState<
    Readonly<Record<string, CommentDraft>>
  >(() => unsentWords.commentsOf(input.person));
  // As it is when a file arrives, not as it was when the file left: words
  // were typed meanwhile, or the panel shows another row.
  const latest = useRef(comments);
  // The files on their way to each, whichever row or tab is shown meanwhile.
  const [coming, setComing] = useState<Readonly<Record<string, FilesComing>>>(
    {},
  );
  // A link or a notification may name a row the view has not read: the
  // panel says when that read fails, or finds none, and when the row it
  // showed is there no more.
  const lacks = recordId && !row ? (apart?.lacks ?? "reading") : undefined;
  return {
    /** The row the panel shows, read yet or not. */
    rowId: recordId ?? undefined,
    row,
    open,
    close,
    replace,
    previous: beside(-1),
    next: beside(1),
    commentDraft: comments[recordId ?? ""] ?? NO_COMMENT,
    onCommentDraft: (rowId: string, change: DraftChange) => {
      const draft =
        typeof change === "function"
          ? change(latest.current[rowId] ?? NO_COMMENT)
          : change;
      latest.current = { ...latest.current, [rowId]: draft };
      setComments(latest.current);
      unsentWords.keepComment(rowId, draft);
    },
    filesComing: coming[recordId ?? ""] ?? NO_FILES_COMING,
    onFilesComing: (rowId: string, change: FilesComingChange) =>
      setComing((now) => ({
        ...now,
        [rowId]: change(now[rowId] ?? NO_FILES_COMING),
      })),
    lacks,
    error: apart?.error,
  };
}
