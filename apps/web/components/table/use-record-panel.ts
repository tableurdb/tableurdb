import { plainMentions } from "@tableurdb/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { WRITTEN_IN } from "../../lib/edit-ends-on-back";
import { useGiveBack } from "../../lib/give-back";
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
  /** The days the view shows, where it shows some. */
  days: string | undefined;
}) {
  const { rowsById, rows, nameRow, order, days } = input;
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
  // What is open now and how many rows were, for what an answer opens long
  // after it was asked for: the page was drawn again since.
  const now = useRef({ rowId: recordId, named, nameRow, days, opened: 0 });
  useEffect(() => {
    const { rowId, opened } = now.current;
    const another = recordId !== null && recordId !== rowId;
    now.current = {
      rowId: recordId,
      named,
      nameRow,
      days,
      opened: another ? opened + 1 : opened,
    };
  });
  // Left for another page, it opens nothing by itself any more: an answer that
  // comes after would bring one back from there.
  useEffect(
    () => () => {
      const { opened } = now.current;
      now.current = { ...now.current, rowId: null, opened: opened + 1 };
    },
    [],
  );
  const show = (rowId: string | null) => {
    const from = now.current;
    if (rowId === from.rowId) return;
    setAsked({ rowId, named: from.named });
    from.nameRow(rowId, from.rowId);
  };
  // The row that was added on days the person has gone on from since.
  const [left, setLeft] = useState<string | null>(null);
  if (left !== null && left !== recordId) setLeft(null);
  const open = (rowId: string) => {
    setLeft(null);
    show(rowId);
  };
  const close = () => show(null);
  /**
   * Asks for the panel of a row being added. What it gives opens that row once
   * it is there, and says whether it did: not over another opened since or being
   * written in, nor once one has left the page.
   */
  const openLater = () => {
    const asked = now.current;
    return (rowId: string): boolean => {
      if (now.current.opened !== asked.opened) return false;
      if (document.querySelector(`aside :is(${WRITTEN_IN})`)) return false;
      setLeft(now.current.days === asked.days ? null : rowId);
      show(rowId);
      return true;
    };
  };
  /**
   * Shows `rowId` in the place of `from`, and says whether it did: not over
   * another row, or a panel, the person closed while it was being made.
   */
  const replace = (from: string, rowId: string): boolean => {
    if (now.current.rowId !== from) return false;
    show(rowId);
    return true;
  };
  const { keep } = rows;
  useEffect(() => {
    keep(recordId);
  }, [keep, recordId]);
  const apart = rows.apart?.rowId === recordId ? rows.apart : undefined;
  const row =
    recordId !== null ? (rowsById.get(recordId) ?? apart?.row) : undefined;
  // The row beside, or its place alone where the view has not read it: the
  // rows read have gaps, and the next of them may be far below.
  const beside = (step: -1 | 1): string | number | undefined => {
    if (!row) return undefined;
    const drawn = order
      ? drawnBeside(order, row.id, rows.indexOfRow(row.id), step)
      : undefined;
    if (drawn === null) return undefined;
    if (typeof drawn === "string") return drawn;
    const place = drawn ?? neighbourPlace(rows, row.id, step);
    return place === undefined ? undefined : (rows.rowAt(place)?.id ?? place);
  };
  const [before, after] = [beside(-1), beside(1)];
  const goBeside = (to: string | number) => {
    if (typeof to === "string") {
      show(to);
      return;
    }
    void rows.waitFor(to, to).then(() => {
      const next = rows.rowAt(to)?.id;
      // Not over another row, or a panel, the person closed meanwhile.
      if (next !== undefined && now.current.rowId === recordId) show(next);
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
  const keepDraft = useCallback((rowId: string, draft: CommentDraft) => {
    latest.current = { ...latest.current, [rowId]: draft };
    setComments(latest.current);
    unsentWords.keepComment(rowId, draft);
  }, []);
  const giveBack = useGiveBack();
  /**
   * Rows were deleted from this page: a comment begun on one of them can go
   * nowhere, its panel closed or not.
   */
  const onRemoved = useCallback(
    (rowIds: readonly string[]) => {
      for (const rowId of rowIds) {
        const draft = latest.current[rowId];
        if (!draft) continue;
        giveBack(plainMentions(draft.body));
        keepDraft(rowId, NO_COMMENT);
      }
    },
    [giveBack, keepDraft],
  );
  // The files on their way to each, whichever row or tab is shown meanwhile.
  const [coming, setComing] = useState<Readonly<Record<string, FilesComing>>>(
    {},
  );
  // A link or a notification may name a row the view has not read: the
  // panel says when that read fails, or finds none, and when the row it
  // showed is there no more.
  const lacks =
    recordId !== null && !row ? (apart?.lacks ?? "reading") : undefined;
  // A comment begun on a row that is gone is given back in the panel: the
  // page is not held for it. It is there still if the row comes back.
  useEffect(() => {
    if (recordId !== null && lacks === "gone")
      unsentWords.keepComment(recordId, NO_COMMENT);
  }, [recordId, lacks]);
  return {
    /** The row the panel shows, read yet or not. */
    rowId: recordId ?? undefined,
    row,
    /** Added on days the person has gone on from: the view stays on its own. */
    daysLeft: left !== null && left === recordId,
    open,
    openLater,
    close,
    replace,
    previous: before === undefined ? undefined : () => goBeside(before),
    next: after === undefined ? undefined : () => goBeside(after),
    commentDraft: comments[recordId ?? ""] ?? NO_COMMENT,
    onCommentDraft: (rowId: string, change: DraftChange) =>
      keepDraft(
        rowId,
        typeof change === "function"
          ? change(latest.current[rowId] ?? NO_COMMENT)
          : change,
      ),
    onRemoved,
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
