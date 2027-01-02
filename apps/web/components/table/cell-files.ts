import { MAX_CELL_FILES } from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
import { useCallback } from "react";
import { toast } from "sonner";
import { sayAndReport } from "../../lib/act";
import { useErrorText } from "../../lib/errors";
import { useFileRefusal } from "../../lib/file-refusal";
import { attachmentList } from "../../lib/format";
import { useInOrder } from "../../lib/in-order";
import { useLargestFile } from "../../lib/largest-file";
import { reportFailure } from "../../lib/report-failure";
import {
  filesThatFit,
  type RefusedFile,
  sendEach,
  sendFile,
  type SentFile,
  tableFileUrl,
} from "../../lib/send-file";
import type { CatalogColumn, RowItem } from "../../lib/types";
import type { Keep, UndoStack } from "../../lib/undo-stack";
import { whileUnsent } from "../../lib/unsent-changes";
import { REASONS_SAID } from "../grid/grid-clipboard";
import type { CellUpdate } from "./row-writes";

/** Adds files to those a cell holds. Resolves once they are, or are refused. */
export type AddFiles = (
  row: RowItem,
  column: CatalogColumn,
  files: readonly File[],
) => Promise<void>;

/**
 * Sends files, then writes them after those the cell holds by then, as one
 * change: someone else may have added one meanwhile. What the cell has no
 * room for is not sent, and one refused stops none of the others. Says
 * whether the cell was given any.
 */
export async function addToCell(
  files: readonly File[],
  how: {
    /** The keys of the files the cell holds now. */
    held: () => string[];
    send: (file: File) => Promise<SentFile>;
    write: (keys: string[]) => Promise<boolean>;
    left: (count: number) => void;
    /** Those not kept, all at once. */
    refused: (files: RefusedFile[]) => void;
    /** The most bytes each may weigh, when it is known. */
    most?: number | undefined;
  },
): Promise<boolean> {
  const { fit, left } = filesThatFit(files, how.held().length, MAX_CELL_FILES);
  if (left > 0) how.left(left);
  const added: string[] = [];
  const refused = await sendEach(
    fit,
    how.send,
    ({ key }) => added.push(key),
    how.most,
  );
  if (refused.length > 0) how.refused(refused);
  return added.length > 0 && (await how.write([...how.held(), ...added]));
}

/**
 * What a notice says of the files that were not kept, a line each. Of many,
 * it names a few, one of each reason first, and counts the others: with a
 * line for each, its close button was above the window.
 */
export function refusedLines(
  refused: readonly RefusedFile[],
  why: (file: RefusedFile) => string,
): string[] {
  const reasons = new Set<string>();
  const first: RefusedFile[] = [];
  const again: RefusedFile[] = [];
  for (const file of refused) {
    // The same sentence, whatever the file, is the same reason.
    const reason = why({ ...file, name: "" });
    (reasons.has(reason) ? again : first).push(file);
    reasons.add(reason);
  }
  const named = new Set([...first, ...again].slice(0, REASONS_SAID));
  const others = refused.length - named.size;
  return [
    ...refused.filter((file) => named.has(file)).map(why),
    ...(others > 0
      ? [
          plural(others, {
            one: "# other file was not kept",
            other: "# other files were not kept",
          }),
        ]
      : []),
  ];
}

/**
 * What gives files to a cell of this table, chosen in its editor, pasted or
 * dropped: one gesture after the other, since the room left is counted from
 * the files the cell holds. Each has its place among the changes as it is
 * made: an undo asked while its files are sent waits for them, and takes them
 * back rather than what was done before.
 */
export function useCellFiles(input: {
  tableId: string;
  rowNow: (rowId: string) => RowItem | undefined;
  gesture: UndoStack["gesture"];
  write: (given: CellUpdate[], keep: Keep) => Promise<boolean>;
  /** Counts a change that leaves, until the answer is called. */
  leaves: () => () => void;
  failed: () => void;
}): AddFiles {
  const { tableId, rowNow, gesture, write, leaves, failed } = input;
  const refusal = useFileRefusal("cell");
  const errorText = useErrorText();
  const most = useLargestFile();
  const inTurn = useInOrder();
  return useCallback(
    (row, column, files) => {
      const field = column.name as keyof RowItem;
      const back = leaves();
      const add = (keep: Keep) =>
        addToCell(files, {
          held: () =>
            attachmentList((rowNow(row.id) ?? row)[field]).map(
              ({ key }) => key,
            ),
          send: (file) => sendFile(tableFileUrl(tableId, column.name), file),
          write: (keys) =>
            write([{ rowId: row.id, values: { [column.name]: keys } }], keep),
          left: (left) =>
            toast.warning(
              plural(left, {
                one: `# file was not added: a cell holds ${MAX_CELL_FILES} at most`,
                other: `# files were not added: a cell holds ${MAX_CELL_FILES} at most`,
              }),
            ),
          refused: (refused) => {
            for (const { cause } of refused) reportFailure("error", cause);
            const lines = refusedLines(refused, refusal);
            // One notice: of several, only the last few show. A list waits for
            // whoever reads it.
            toast.error(lines.join("\n"), {
              style: { whiteSpace: "pre-line" },
              duration: lines.length > 1 ? Number.POSITIVE_INFINITY : undefined,
            });
          },
          most,
        });
      return gesture((keep, undoing) =>
        inTurn(() =>
          whileUnsent(async () => {
            await undoing;
            return add(keep);
          }),
        ),
      )
        .then(
          (given) => {
            if (!given) failed();
          },
          (cause: unknown) => {
            failed();
            sayAndReport(cause, errorText);
          },
        )
        .finally(back);
    },
    [
      tableId,
      rowNow,
      gesture,
      write,
      leaves,
      failed,
      refusal,
      errorText,
      most,
      inTurn,
    ],
  );
}
