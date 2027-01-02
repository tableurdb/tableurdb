import { type FilterGroup, linksOneRow } from "@tableurdb/core";
import { getLocalTimeZone } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Additions, maybeMade } from "../../lib/additions";
import { useCopy } from "../../lib/clipboard";
import { whileUndoing } from "../../lib/drag";
import { refusedAs, unreached, useErrorText } from "../../lib/errors";
import type { RowPlace } from "../../lib/row-place";
import { trpc } from "../../lib/trpc";
import type { Keep, UndoEntry } from "../../lib/undo-stack";
import { whileUnsent } from "../../lib/unsent-changes";
import { unsentWords } from "../../lib/unsent-words";
import {
  cellDisplay,
  intlLocale,
  isLinkArray,
  type LinkValue,
} from "../../lib/format";
import { shownText } from "../../lib/formatted-text";
import { useLocale } from "../../lib/i18n";
import type { CatalogColumn, RowItem } from "../../lib/types";
import type { RowsState } from "../grid/use-rows";
import { useUndo } from "../grid/use-undo";
import { useCellFiles } from "./cell-files";
import { CellSaves } from "./cell-saves";
import { RowKeys } from "./row-keys";
import { RowsInOrder } from "./rows-in-order";
import {
  fieldsIn,
  lastInOrder,
  pastedRow,
  changedLinks,
  type LinkCell,
  type LinkChange,
  sentLinks,
  rowCopies,
  redoGesture,
  sentValues,
  refusedPlace,
  namedFirst,
  touchedFields,
  typedText,
  undoGesture,
  valuesBefore,
  valuesLeft,
  valuesReplaced,
  valuesSeen,
  writeInParts,
  writeValues,
  type Along,
  type CellUpdate,
  type HeldValue,
  type HowAdded,
  type PartsWritten,
  WRITE_BATCH,
} from "./row-writes";
import { rowRefused, sentences } from "./refusal-notice";
import {
  sayLinksLeft,
  sayPlacesKept,
  sayRowsKept,
  sayRowsLeft,
  sayValuesCleared,
} from "./restored-links";
import type { CellValue } from "./table-context";
import type { Reason } from "./use-reason";
import { prefillFromFilter } from "./view-read";
import { sayAndReport } from "../../lib/act";
import type { People } from "../../lib/people";

/**
 * When each row of a change was written, as the server answered it: the names
 * its values give their options are of then, and the undo of it says so.
 */
type WrittenAsOf = ReadonlyMap<string, string | null>;

/** Rows added where a paste counts them: the number the view gives the first. */
type HowInserted = HowAdded & { firstNumber?: number | undefined };

/**
 * Every change a table's page makes to its rows: cells and links written,
 * rows added, copied, deleted, and moved. A change shows at once and is
 * saved behind it; each can be undone and redone, asks for a reason where
 * a field wants one, and says when the server refuses it. Each is a gesture
 * of its own, or part of the one whose `keep` it is given.
 */
export function useRowWrites(input: {
  tableId: string;
  columns: readonly CatalogColumn[];
  rows: RowsState;
  rowsById: ReadonlyMap<string, RowItem>;
  /** Names the people a cell holds, where a notice writes what was typed. */
  people: People;
  /** A client's table: its rows live in another database. */
  external: boolean;
  /** Whether a row deleted here can be put back, and one added taken back. */
  givesBack: boolean;
  /** Asks before rows that nothing would bring back are deleted. */
  askForGood: (count: number) => Promise<boolean>;
  /** Rows keep the order given by hand: a copy goes under its row. */
  byHand: boolean;
  /** The view's filter: a new row takes the values it asks for. */
  filter: FilterGroup | undefined;
  /** What makes it one of the linked rows the page is kept to. */
  linked: Record<string, CellValue>;
  reason: Reason;
  /** Told of the rows deleted from here, by an undo or a redo too. */
  onRemoved: (rowIds: readonly string[]) => void;
}) {
  const { tableId, columns, rows, rowsById, external, byHand } = input;
  const { givesBack, askForGood } = input;
  const { onRemoved } = input;
  const { people } = input;
  const { ask, askForStep, everyField } = input.reason;
  const { t } = useLingui();
  const { locale } = useLocale();
  const errorText = useErrorText(columns);
  const copy = useCopy();
  // A value as its cell writes it: a percentage, a date in its own order.
  const shown = useCallback(
    (value: string | number, column: CatalogColumn) =>
      cellDisplay(value, column, locale, people),
    [locale, people],
  );
  const { gesture, undo, undoStep, redo, canUndo, canRedo } = useUndo();
  // As long as those steps: each names its rows as they were called then.
  const [keys] = useState(() => new RowKeys());
  const within = useCallback(
    <T>(keep: Keep | undefined, make: (keep: Keep) => Promise<T>) =>
      keep ? make(keep) : gesture(make),
    [gesture],
  );
  // Sends again a change the server never answered, from its notice.
  const resend = useRef<
    (
      lost: CellUpdate[],
      reason: string | undefined,
      carries: boolean | undefined,
    ) => Promise<boolean>
  >(() => Promise.resolve(false));
  const resendLinks = useRef<
    (
      cell: LinkCell,
      change: LinkChange,
      reason: string | undefined,
    ) => Promise<void>
  >(() => Promise.resolve());
  // Asks again for the reason of a change given up without one.
  const again = useRef<
    (
      given: CellUpdate[],
      how?: { carries?: boolean },
      part?: Keep,
    ) => Promise<boolean>
  >(() => Promise.resolve(false));
  // The notices of those changes, with what was typed: past this table
  // nothing asks for the reason any more, and they give the text to copy.
  const unsaved = useRef(new Map<string | number, string>());
  const leaveUnsaved = useRef<() => void>(() => undefined);
  useEffect(() => {
    leaveUnsaved.current = () => {
      for (const [id, text] of unsaved.current) {
        toast.info(t`Not saved: this field asks for a reason.`, {
          id,
          description: t`What you typed: ${text}`,
          duration: Number.POSITIVE_INFINITY,
          action: { label: t`Copy`, onClick: () => copy(text) },
        });
      }
      unsaved.current.clear();
    };
  }, [copy, t]);
  useEffect(() => () => leaveUnsaved.current(), [tableId]);
  /**
   * The rows as they are held now: an action that first read the rows it
   * needs (a long selection, a fill) is undone to what those held, which the
   * last drawing of the page did not know.
   */
  const rowsNow = useCallback(
    (): ReadonlyMap<string, RowItem> =>
      new Map([
        ...rowsById,
        ...rows.loadedRows().map((row) => [row.id, row] as const),
      ]),
    [rowsById, rows],
  );
  const latest = useRef(rowsNow);
  useEffect(() => {
    latest.current = rowsNow;
  }, [rowsNow]);
  const rowNow = useCallback(
    (rowId: string): RowItem | undefined => latest.current().get(rowId),
    [],
  );
  /** The first of these rows by their titles, for a notice about them. */
  const titlesOf = useCallback(
    (rowIds: readonly string[]): string | undefined => {
      const title = columns.find((column) => column.isPrimary);
      if (!title) return undefined;
      const { names, more } = namedFirst(
        rowIds,
        rows.indexesOf(new Set(rowIds)),
        (rowId) =>
          shownText(
            rowNow(rowId)?.[title.name as keyof RowItem],
            title,
            locale,
            people,
          ),
      );
      if (names.length === 0) return undefined;
      return new Intl.ListFormat(intlLocale(locale)).format(
        more === 0
          ? names
          : [...names, plural(more, { one: "# other", other: "# others" })],
      );
    },
    [columns, rows, rowNow, locale, people],
  );
  // The saves of cells in flight: what a failed one puts back.
  const [cellSaves] = useState(() => new CellSaves());
  // A row's saves reach the server in the order they were made.
  const [rowsInOrder] = useState(() => new RowsInOrder());
  // When the last write reached the database: the toolbar says so, once
  // nothing else is on its way there.
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "error">(
    "idle",
  );
  const [onTheirWay, setOnTheirWay] = useState(0);
  const leaves = useCallback(() => {
    setOnTheirWay((count) => count + 1);
    return () => setOnTheirWay((count) => count - 1);
  }, []);

  /**
   * Shows a change of cells at once and saves it behind. Refused, the rows
   * not saved go back to what they held, and the page says why. Says how
   * many of `updates` were `written`, from the first: a change of more rows
   * than one request takes goes request by request, and one refused after
   * the first keeps what the ones before it wrote. `seen` is what the
   * person saw in the fields they change. What was not saved is not lost
   * with the notice: it gives back the text typed in a cell and, when the
   * server could not be reached, sends the change again if `resendable`,
   * and stays until the person acts or closes it. `carries` says that the
   * rows go elsewhere in the view. `alone` is a change of one cell that
   * travels its own way, and how it is asked for again.
   */
  const saveCells = useCallback(
    async (
      updates: CellUpdate[],
      previous: CellUpdate[],
      reason: string | undefined,
      seen: ReadonlyArray<Record<string, CellValue>>,
      how: {
        resendable?: boolean;
        carries?: boolean | undefined;
        /** It takes back, or makes again, a change that was written then. */
        undoes?: WrittenAsOf;
        alone?: {
          send: () => Promise<unknown>;
          again?: (() => void) | undefined;
        };
      } = {},
    ): Promise<{ written: number; asOf: WrittenAsOf }> => {
      const rowIds = updates.map((update) => update.rowId);
      const asOf = new Map<string, string | null>();
      const save = cellSaves.begin(updates, previous, seen);
      for (const update of updates)
        rows.patchLocal(update.rowId, update.values);
      // Until the save answers, a read made elsewhere may still hold the
      // rows as they were: it must not put that back under an open editor.
      const release = rows.holdRows(rowIds);
      const back = leaves();
      // The server compares what the person saw with what the row holds
      // now, and refuses the change if a value moved (ADR 0028, ADR 0103):
      // told when it is sent, after the saves before it of its rows.
      const writeAll = () =>
        rowsInOrder.send(rowIds, () => {
          const said = save.seen();
          const sent = updates.map((update, index) => ({
            rowId: update.rowId,
            values: sentValues(update.values),
            expected: said[index] ?? {},
            asOf: how.undoes?.get(update.rowId),
          }));
          return writeInParts(sent, WRITE_BATCH, async (part) => {
            if (how.alone) return how.alone.send();
            const saved = await trpc.rows.updateMany.mutate({
              tableId,
              updates: part,
              reason,
              ...(how.undoes ? { undoes: true } : {}),
            });
            for (const { rowId } of part) asOf.set(rowId, saved.asOf);
          });
        });
      // Written in several requests, one after the other: a page left
      // meanwhile would send none of the rest, and asks first.
      const outcome = await (updates.length > WRITE_BATCH
        ? whileUnsent(writeAll)
        : writeAll());
      back();
      if (!outcome.refused) {
        save.settle(updates.length);
        release();
        void rows.readEdited(rowIds, how.carries);
        setSavedAt(new Date());
        setSaveStatus("saved");
        return { written: updates.length, asOf };
      }
      const { written, cause } = outcome;
      for (const update of save.settle(written))
        rows.patchLocal(update.rowId, update.values);
      release();
      // What the rows hold now, which may not be what was shown.
      void rows.readEdited(rowIds);
      setSaveStatus("error");
      const lost = updates.slice(written);
      const text = how.carries ? undefined : typedText(lost, columns, shown);
      // Alone, the row is the one the person has just changed.
      const place = updates.length > 1 ? refusedPlace(outcome) : undefined;
      const at =
        place === undefined
          ? undefined
          : rows.indexOfRow(updates[place]?.rowId ?? "");
      const number = at === undefined ? undefined : at + 1;
      // The session is over: the page leaves for the sign-in, and what was
      // typed waits for its writer there.
      if (text !== undefined && refusedAs(cause, "unauthenticated"))
        unsentWords.keepText(text);
      const sendAgain = how.resendable
        ? () =>
            void resend.current(
              // The page shows nothing of a row it has not read: what
              // was seen of it is said again.
              lost.map((update, index) => {
                const held = previous[written + index]?.values;
                return {
                  ...update,
                  replaced: update.replaced ?? held,
                  ...(rowNow(update.rowId)
                    ? {}
                    : { seen: held as Record<string, CellValue> }),
                };
              }),
              reason,
              how.carries,
            )
        : how.alone?.again;
      const action =
        sendAgain && unreached(cause)
          ? { label: t`Try again`, onClick: sendAgain }
          : text === undefined
            ? undefined
            : { label: t`Copy`, onClick: () => copy(text) };
      sayAndReport(cause, errorText, (said) =>
        toast.error(said, {
          // Something to act on stays until the person does, or closes it.
          duration: action ? Number.POSITIVE_INFINITY : undefined,
          description: sentences(
            rowRefused(number),
            written > 0
              ? plural(written, {
                  one: "The first row was saved, the others were not.",
                  other: "The first # rows were saved, the others were not.",
                })
              : text !== undefined && t`What you typed: ${text}`,
          ),
          action,
        }),
      );
      return { written, asOf };
    },
    [
      columns,
      rows,
      rowNow,
      tableId,
      errorText,
      cellSaves,
      rowsInOrder,
      leaves,
      t,
      copy,
      shown,
    ],
  );

  /**
   * A change of cells undone or redone: written again, with the reason it
   * needs, and not kept a second time. `left` is what the step it reverses
   * left in those cells: the write is refused if someone changed them
   * since, as any change to a value that moved is, and left out where the
   * person did meanwhile. Both are of when the change was first made (`asOf`),
   * undone and redone since or not. `why` is the reason already given for the
   * whole step, if it was asked. Says whether every cell was written back.
   */
  const replayCells = useCallback(
    async (
      given: CellUpdate[],
      left: CellUpdate[],
      asOf: WrittenAsOf,
      why?: string,
      carries?: boolean,
    ): Promise<boolean> => {
      const still = cellSaves.besides(keys.of(given), keys.of(left));
      if (still.updates.length === 0) return false;
      const updates = writeValues(still.updates, columns);
      const reason = why ?? (await askForStep(touchedFields(updates)));
      const { written } = await saveCells(
        updates,
        valuesBefore(updates, rowsNow()),
        reason,
        valuesLeft(still.left, columns),
        {
          carries,
          undoes: new Map([...asOf].map(([id, at]) => [keys.now(id), at])),
        },
      );
      return written === updates.length;
    },
    [columns, askForStep, saveCells, rowsNow, cellSaves, keys],
  );

  /**
   * A change of cells written, with the reason given for it, kept as one
   * step to undo. `given` holds what the person saw, where an editor says.
   * `along` is what the same gesture does once every cell is saved: redone
   * last, and undone as `undoGesture` says.
   */
  const keepCells = useCallback(
    (
      updates: CellUpdate[],
      given: readonly CellUpdate[],
      reason: string | undefined,
      along?: Along,
      part?: Keep,
    ): Promise<boolean> =>
      within(part, async (keep) => {
        const shown = valuesBefore(updates, rowsNow(), given);
        const previous = valuesReplaced(shown, given, columns);
        const { written, asOf } = await saveCells(
          updates,
          shown,
          reason,
          valuesSeen(given, shown, columns),
          { resendable: true, carries: along?.carries },
        );
        const whole = written === updates.length;
        if (whole) await along?.save?.(reason);
        // What was saved is taken back: all of it, or the rows before a
        // refusal.
        const [after, before] = [
          updates.slice(0, written),
          previous.slice(0, written),
        ];
        const why = async () =>
          along?.adds ? await askForStep(everyField) : undefined;
        const step: UndoEntry = {
          label: t`Edit`,
          undo: async () => {
            const given = await why();
            const values = () =>
              replayCells(before, after, asOf, given, along?.carries);
            await undoGesture(values, along, given);
          },
          redo: async () => {
            const given = await why();
            const values = () =>
              replayCells(after, before, asOf, given, along?.carries);
            await redoGesture(values, along, given);
          },
        };
        if (written > 0) keep(step);
        return whole;
      }),
    [
      columns,
      rowsNow,
      t,
      within,
      saveCells,
      replayCells,
      askForStep,
      everyField,
    ],
  );

  // Sent again, the change is a step of its own, over what the cells show
  // now, with the reason given the first time.
  useEffect(() => {
    resend.current = (lost, reason, carries) =>
      keepCells(lost, lost, reason, { carries: carries === true });
  }, [keepCells]);

  /**
   * A change of cells, kept as one step to undo, however many requests it
   * takes. Says whether every cell was saved: not when the person did not
   * give the reason asked, nor when the server refused. `carries` says that
   * the rows may go elsewhere in the view, undone and redone too; `part` is
   * the gesture it ends.
   */
  const updateCells = useCallback(
    async (
      given: CellUpdate[],
      how: { carries?: boolean } = {},
      part?: Keep,
    ): Promise<boolean> => {
      if (given.length === 0) return true;
      const updates = writeValues(given, columns);
      const reason = await ask(touchedFields(updates));
      if (reason === false) {
        // The question closed, the cell is as it was: what was typed there
        // is nowhere else.
        const text = typedText(updates, columns, shown);
        if (text !== undefined) {
          const id = toast.info(t`Not saved: this field asks for a reason.`, {
            description: t`What you typed: ${text}`,
            duration: Number.POSITIVE_INFINITY,
            onDismiss: () => unsaved.current.delete(id),
            action: {
              label: t`Give a reason`,
              onClick: () => {
                unsaved.current.delete(id);
                void again.current(given, how);
              },
            },
          });
          unsaved.current.set(id, text);
        }
        return false;
      }
      return keepCells(updates, given, reason, how, part);
    },
    [ask, columns, keepCells, shown, t],
  );
  useEffect(() => {
    again.current = updateCells;
  }, [updateCells]);
  // Written once they are sent, over what the cell holds by then.
  const writeFiles = useCallback(
    (given: CellUpdate[], keep: Keep) => again.current(given, {}, keep),
    [],
  );
  const failed = useCallback(() => setSaveStatus("error"), []);
  const addFiles = useCellFiles({
    tableId,
    rowNow,
    gesture,
    write: writeFiles,
    leaves,
    failed,
  });

  /** Changes the rows of a link cell; says whether the server took them. */
  const saveLinks = useCallback(
    async (
      { rowId, column }: LinkCell,
      change: LinkChange,
      reason: string | undefined,
      again?: () => void,
    ): Promise<boolean> => {
      const shown = rowNow(rowId)?.[column.name as keyof RowItem];
      const held = isLinkArray(shown) ? shown : [];
      const cell = (links: LinkValue[]) => [
        { rowId, values: { [column.name]: links } },
      ];
      const { written } = await saveCells(
        cell(changedLinks(held, change)),
        cell(held),
        reason,
        [],
        {
          alone: {
            send: () =>
              trpc.rows.setLinks.mutate({
                tableId,
                rowId,
                column: column.name,
                ...sentLinks(change, linksOneRow(column)),
                reason,
              }),
            again,
          },
        },
      );
      return written === 1;
    },
    [tableId, rowNow, saveCells],
  );

  /**
   * A change of links undone or redone, with the reason it needs: among
   * several, the rows it let go and those it took, and the others stay. The one
   * row of a link to one is put back only over the row the step left there.
   */
  const replayLinks = useCallback(
    async ({ rowId: was, column }: LinkCell, change: LinkChange) => {
      const rowId = keys.now(was);
      if (linksOneRow(column)) {
        const holding = (links: readonly LinkValue[]) => [
          { rowId, values: { [column.name]: [...links] } },
        ];
        // A link names no option.
        await replayCells(
          holding(change.add),
          holding(change.remove),
          new Map(),
        );
        return;
      }
      const reason = await askForStep([column.name]);
      await saveLinks({ rowId, column }, change, reason);
    },
    [askForStep, saveLinks, replayCells, keys],
  );

  /** A change of links kept as one step, sent again as one of its own. */
  const keepLinks = useCallback(
    (
      cell: LinkCell,
      change: LinkChange,
      reason: string | undefined,
    ): Promise<void> =>
      gesture(async (keep) => {
        const again = () => void resendLinks.current(cell, change, reason);
        if (!(await saveLinks(cell, change, reason, again))) return;
        keep({
          label: t`Edit`,
          undo: () =>
            replayLinks(cell, { add: change.remove, remove: change.add }),
          redo: () => replayLinks(cell, change),
        });
      }),
    [gesture, t, saveLinks, replayLinks],
  );
  useEffect(() => {
    resendLinks.current = keepLinks;
  }, [keepLinks]);

  const setLinks = useCallback(
    async (cell: LinkCell, change: LinkChange): Promise<void> => {
      const reason = await ask([cell.column.name]);
      if (reason !== false) await keepLinks(cell, change, reason);
    },
    [ask, keepLinks],
  );

  /**
   * Writes rows in as many requests as they take, one after the other: a
   * page left meanwhile would send none of the rest, and asks first. The
   * rows are read again for whatever was written.
   */
  const inParts = useCallback(
    async <T>(
      items: readonly T[],
      write: (part: T[]) => Promise<unknown>,
    ): Promise<PartsWritten> => {
      const writeAll = () => writeInParts(items, WRITE_BATCH, write);
      const outcome = await (items.length > WRITE_BATCH
        ? whileUnsent(writeAll)
        : writeAll());
      if (outcome.written > 0) rows.refresh();
      return outcome;
    },
    [rows],
  );

  /**
   * Says why rows were refused, and how many went before them. `numberOf`
   * gives the number of the one a refusal names, where it has one; `again`
   * sends them anew, offered where the server did not say what became of them.
   */
  const sayRefused = useCallback(
    (
      outcome: { written: number; cause: unknown },
      numberOf: (place: number) => number | undefined = () => undefined,
      again?: () => void,
    ) => {
      const { written, cause } = outcome;
      const action =
        again && maybeMade(cause)
          ? {
              label: t`Try again`,
              onClick: () => {
                // A notice left takes the keyboard back to where it was: let go
                // of first, for the row it opens to have it.
                const held = document.activeElement;
                if (
                  held instanceof HTMLElement &&
                  held.closest("[data-sonner-toast]")
                ) {
                  held.blur();
                }
                again();
              },
            }
          : undefined;
      const place = refusedPlace(outcome);
      setSaveStatus("error");
      sayAndReport(cause, errorText, (said) =>
        toast.error(said, {
          description: sentences(
            rowRefused(place === undefined ? undefined : numberOf(place)),
            written > 0 &&
              plural(written, {
                one: "Done for the first row, not for the others.",
                other: "Done for the first # rows, not for the others.",
              }),
          ),
          // Something to act on stays until the person does, or closes it.
          duration: action ? Number.POSITIVE_INFINITY : undefined,
          action,
        }),
      );
    },
    [errorText, t],
  );

  const removeRows = useCallback(
    async (rowIds: readonly string[], reason: string | undefined) => {
      const outcome = await inParts(rowIds, (part) =>
        trpc.rows.deleteMany.mutate({ tableId, rowIds: part, reason }),
      );
      onRemoved(rowIds.slice(0, outcome.written));
      return outcome;
    },
    [inParts, tableId, onRemoved],
  );

  /**
   * Takes back rows added, or put back, as a step undone or redone, with the
   * reason it needs: one that someone else has worked on since stays, and is
   * named. Every row of the step is asked for each time: the server knows
   * which are there, where an answer that was lost leaves the page unsure.
   */
  const takeBackRows = useCallback(
    async (rowIds: readonly string[], why?: string): Promise<void> => {
      if (rowIds.length === 0) return;
      const reason = why ?? (await askForStep(everyField));
      const gone: string[] = [];
      const kept: string[] = [];
      const outcome = await inParts(
        rowIds.map((rowId) => keys.now(rowId)),
        async (part) => {
          const done = await trpc.rows.deleteMany.mutate({
            tableId,
            rowIds: part,
            reason,
            takesBack: true,
          });
          gone.push(...done.ids);
          kept.push(...done.kept);
        },
      );
      onRemoved(gone);
      sayRowsKept(kept.length, titlesOf(kept));
      if (outcome.refused) sayRefused(outcome);
    },
    [
      askForStep,
      everyField,
      inParts,
      tableId,
      onRemoved,
      titlesOf,
      sayRefused,
      keys,
    ],
  );

  /**
   * Brings rows back as a step undone or redone, every row of it asked for as
   * above, and says what did not come.
   */
  const putBackRows = useCallback(
    async (rowIds: readonly string[], why?: string): Promise<void> => {
      if (rowIds.length === 0) return;
      const reason = why ?? (await askForStep(everyField));
      let left = 0;
      let links = 0;
      let values = 0;
      const outcome = await inParts(
        rowIds.map((rowId) => keys.now(rowId)),
        async (part) => {
          const back = await trpc.rows.restore.mutate({
            tableId,
            rowIds: part,
            reason,
            takesBack: true,
          });
          left += back.left.length;
          links += back.linksNotRestored;
          values += back.valuesCleared;
          keys.became(back.became);
        },
      );
      sayRowsLeft(left, external);
      sayLinksLeft(links);
      sayValuesCleared(values, external);
      if (outcome.refused) sayRefused(outcome);
    },
    [askForStep, everyField, inParts, tableId, sayRefused, external, keys],
  );

  // Adds again the rows a refusal left out, from its notice.
  const reinsert = useRef<
    (list: Array<Record<string, CellValue>>, how: HowInserted) => void
  >(() => undefined);

  /**
   * Writes rows added, with their reason, and gives the ids of those added.
   * Where the server did not say whether the others are, its notice adds them
   * again under the names they had: a step of its own.
   */
  const addRows = useCallback(
    async (
      list: Array<Record<string, CellValue>>,
      reason: string | undefined,
      how: HowInserted,
    ): Promise<string[]> => {
      const { place, firstNumber } = how;
      const additions = how.additions ?? new Additions();
      const ids: string[] = [];
      // Beside a row, the next ones follow those just added.
      const beside = (): RowPlace | undefined => {
        const last = ids.at(-1);
        return place && last !== undefined ? { after: last } : place;
      };
      const outcome = await inParts(list, async (part) => {
        const created = await additions.add(part, (attempt) =>
          trpc.rows.insertMany.mutate({
            tableId,
            rows: part,
            reason,
            timeZone: getLocalTimeZone(),
            place: beside(),
            attempt,
          }),
        );
        ids.push(...created.ids);
      });
      if (!outcome.refused) {
        setSavedAt(new Date());
        setSaveStatus("saved");
      } else if (!how.refused?.(outcome.cause)) {
        const { written } = outcome;
        const again = () =>
          reinsert.current(list.slice(written), {
            place: beside(),
            firstNumber: firstNumber && firstNumber + written,
            additions,
          });
        sayRefused(
          outcome,
          (at) => (firstNumber === undefined ? undefined : firstNumber + at),
          how.again === false ? undefined : (how.again ?? again),
        );
      }
      return ids;
    },
    [tableId, inParts, sayRefused],
  );

  /** Adds rows as one step to undo, and gives the ids of those added. */
  const insertRows = useCallback(
    (
      list: Array<Record<string, CellValue>>,
      how: HowInserted = {},
    ): Promise<string[]> =>
      within(how.keep, async (keep) => {
        const reason = await ask(fieldsIn(list)).catch((cause: unknown) => {
          const again = how.again ?? (() => reinsert.current(list, how));
          sayRefused({ written: 0, cause }, undefined, again || undefined);
          return false as const;
        });
        if (reason === false) return [];
        const ids = await addRows(list, reason, how);
        // Undone, they go to the trash: no undo where there is none.
        if (givesBack && ids.length > 0) {
          keep({
            label: t`Insert`,
            undo: () => takeBackRows(ids),
            redo: () => putBackRows(ids),
          });
        }
        return ids;
      }),
    [within, t, ask, addRows, takeBackRows, putBackRows, sayRefused, givesBack],
  );
  useEffect(() => {
    // The gesture they were part of is over: they are one of their own.
    reinsert.current = (list, how) =>
      void insertRows(list, { ...how, keep: undefined });
  }, [insertRows]);

  // What a row added takes to be one of those the page shows.
  const { filter, linked } = input;
  const asked = useMemo(
    () => ({
      ...prefillFromFilter(filter, columns, people.members),
      ...linked,
    }),
    [filter, linked, columns, people.members],
  );

  /**
   * A paste: the cells it writes over, then the rows it adds past the last
   * one, asked for one reason and kept as one step to undo. Rows added where
   * none can be put back are out of it. A paste whose cells were not all saved adds no row, and gives null; saved,
   * it gives the rows it added. `firstNumber` is the number the first of them
   * takes in the view.
   */
  const pasteCells = useCallback(
    async (
      given: CellUpdate[],
      pasted: Array<Record<string, HeldValue>>,
      firstNumber: number,
    ): Promise<string[] | null> => {
      const list = pasted.map((values) => pastedRow(values, asked));
      if (!givesBack || given.length === 0 || list.length === 0) {
        if (!(await updateCells(given))) return null;
        return list.length > 0 ? await insertRows(list, { firstNumber }) : [];
      }
      const updates = writeValues(given, columns);
      const reason = await ask([...touchedFields(updates), ...fieldsIn(list)]);
      if (reason === false) return null;
      let ids: string[] = [];
      const saved = await keepCells(updates, given, reason, {
        adds: true,
        save: async (why) => {
          ids = await addRows(list, why, { firstNumber });
        },
        undo: (why) => takeBackRows(ids, why),
        redo: (why) => putBackRows(ids, why),
      });
      return saved ? ids : null;
    },
    [
      asked,
      columns,
      ask,
      updateCells,
      insertRows,
      keepCells,
      addRows,
      takeBackRows,
      putBackRows,
      givesBack,
    ],
  );

  /**
   * Deletes rows, and gives those that were, from the first: none when the
   * person did not give the reason asked.
   */
  const deleteRows = useCallback(
    (rowIds: string[]): Promise<string[]> =>
      gesture(async (keep) => {
        if (rowIds.length === 0) return [];
        if (!givesBack && !(await askForGood(rowIds.length))) return [];
        const reason = await ask(everyField).catch((cause: unknown) => {
          sayRefused({ written: 0, cause });
          return false as const;
        });
        if (reason === false) return [];
        const outcome = await removeRows(rowIds, reason);
        const deleted = rowIds.slice(0, outcome.written);
        const said = external
          ? plural(deleted.length, {
              one: `# row deleted from the client's database`,
              other: `# rows deleted from the client's database`,
            })
          : plural(deleted.length, {
              one: "# row deleted",
              other: "# rows deleted",
            });
        if (deleted.length > 0 && !givesBack) toast.success(said);
        else if (deleted.length > 0) {
          const step: UndoEntry = {
            label: t`Delete`,
            undo: () => putBackRows(deleted),
            redo: () => takeBackRows(deleted),
          };
          toast.success(said, {
            action: {
              label: t`Undo`,
              onClick: () => {
                void undoStep(step).catch((cause: unknown) =>
                  sayAndReport(cause, errorText),
                );
              },
            },
          });
          keep(step);
        }
        if (outcome.refused) sayRefused(outcome);
        else {
          setSavedAt(new Date());
          setSaveStatus("saved");
        }
        return deleted;
      }),
    [
      gesture,
      t,
      undoStep,
      ask,
      everyField,
      removeRows,
      takeBackRows,
      putBackRows,
      sayRefused,
      errorText,
      external,
      givesBack,
      askForGood,
    ],
  );

  /** Copies rows: those that were, from the first, and their copies. */
  const copyRows = useCallback(
    async (rowIds: string[]): Promise<{ of: string[]; made: string[] }> => {
      // The copies go under the last row copied, where rows keep an order
      // of their own; at the end otherwise.
      const last = lastInOrder(rowIds, rows.loadedRows());
      const held = rowsNow();
      const copied = rowIds.filter((id) => held.has(id));
      const list = rowCopies(copied, held, columns);
      if (list.length === 0) return { of: [], made: [] };
      const made = await insertRows(list, {
        place: byHand && last ? { after: last } : undefined,
      });
      return { of: copied.slice(0, made.length), made };
    },
    [rowsNow, rows, columns, insertRows, byHand],
  );
  const duplicateRows = useCallback(
    async (rowIds: string[]) => (await copyRows(rowIds)).of,
    [copyRows],
  );
  const duplicateRow = useCallback(
    async (rowId: string) => (await copyRows([rowId])).made[0],
    [copyRows],
  );

  const addRow = useCallback(
    async (
      values: Record<string, unknown> = {},
      how: HowAdded = {},
    ): Promise<string | undefined> => {
      const ids = await insertRows(
        [{ ...asked, ...sentValues(values as Record<string, HeldValue>) }],
        how,
      );
      return ids[0];
    },
    [insertRows, asked],
  );

  /**
   * Puts rows beside another, and says beside which the first of them was.
   * A step undone or redone gives the change it first made (`since`): a row
   * that someone else has moved since stays, and is named.
   */
  const placeRows = useCallback(
    async (rowIds: string[], place: RowPlace, since?: string) => {
      const moved = await trpc.rows.move.mutate({
        tableId,
        rowIds: rowIds.map((rowId) => keys.now(rowId)),
        place: keys.place(place),
        since,
      });
      rows.refresh();
      sayPlacesKept(moved.kept.length, titlesOf(moved.kept));
      return moved;
    },
    [tableId, rows, titlesOf, keys],
  );
  /**
   * Puts rows beside another, and gives what puts them back where they were,
   * then there again; none when the server refused.
   */
  const tryPlace = useCallback(
    async (
      rowIds: string[],
      place: RowPlace,
    ): Promise<Pick<UndoEntry, "undo" | "redo"> | undefined> => {
      try {
        const { change, ...first } = await placeRows(rowIds, place);
        let { former } = first;
        setSavedAt(new Date());
        setSaveStatus("saved");
        return {
          undo: async () => {
            await placeRows(rowIds, former, change);
          },
          redo: async () => {
            const again = await placeRows(rowIds, place, change);
            if (again.ids.length > 0) former = again.former;
          },
        };
      } catch (cause) {
        setSaveStatus("error");
        sayAndReport(cause, errorText);
        return undefined;
      }
    },
    [placeRows, errorText],
  );
  /** Puts rows beside another by hand. Says whether the server took it. */
  const moveRows = useCallback(
    (rowIds: string[], place: RowPlace, part?: Keep): Promise<boolean> =>
      within(part, async (keep) => {
        const placed = await tryPlace(rowIds, place);
        if (placed) keep({ label: t`Move`, ...placed });
        return placed !== undefined;
      }),
    [within, tryPlace, t],
  );

  /**
   * Carries a row to another group or stack of the view: the values that
   * put it there, then, where rows keep an order of their own, its place
   * beside another. One step to undo; refused its values, the row stays
   * where it was. `seen` is what it held as it was taken, `reason` the one
   * given for it already.
   */
  const carryRow = useCallback(
    async (
      rowId: string,
      values: Record<string, HeldValue>,
      how: {
        to?: RowPlace | undefined;
        seen?: Record<string, CellValue> | undefined;
        reason?: string | undefined;
        keep?: Keep | undefined;
      } = {},
    ): Promise<boolean> => {
      const { to, seen, keep } = how;
      if (Object.keys(values).length === 0) {
        return to === undefined || moveRows([rowId], to, keep);
      }
      const updates = writeValues([{ rowId, values }], columns);
      const reason = how.reason ?? (await ask(touchedFields(updates)));
      if (reason === false) return false;
      let placed: Awaited<ReturnType<typeof tryPlace>>;
      const save = () =>
        keepCells(
          updates,
          [{ rowId, values, ...(seen ? { seen } : {}) }],
          reason,
          {
            carries: true,
            save: async () => {
              if (to) placed = await tryPlace([rowId], to);
            },
            undo: async () => placed?.undo(),
            redo: async () => placed?.redo(),
          },
          keep,
        );
      // Its values, then its place: a page left between the two would leave
      // the row where its new group puts it.
      return to ? whileUnsent(save) : save();
    },
    [columns, ask, keepCells, moveRows, tryPlace],
  );

  // A step that cannot be undone or redone says why.
  const undoLast = useCallback(() => {
    void whileUndoing(undo).catch((cause: unknown) =>
      sayAndReport(cause, errorText),
    );
  }, [undo, errorText]);
  const redoLast = useCallback(() => {
    void whileUndoing(redo).catch((cause: unknown) =>
      sayAndReport(cause, errorText),
    );
  }, [redo, errorText]);

  /** Rows came back from the trash, by another way than an undo. */
  const followKeys = useCallback(
    (rows: ReadonlyArray<{ was: string; is: string }>) => keys.became(rows),
    [keys],
  );

  return {
    gesture,
    followKeys,
    carryRow,
    rowNow,
    updateCells,
    addFiles,
    pasteCells,
    setLinks,
    deleteRows,
    duplicateRow,
    duplicateRows,
    addRow,
    moveRows,
    undo: undoLast,
    redo: redoLast,
    canUndo,
    canRedo,
    savedAt,
    saveStatus: onTheirWay > 0 ? ("saving" as const) : saveStatus,
  };
}
