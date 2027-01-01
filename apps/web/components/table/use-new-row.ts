import { useCallback, useState } from "react";
import type { RowPlace } from "../../lib/row-place";
import { SubmitGuard } from "../../lib/submit-guard";

/**
 * How a new row starts. A client's table checks a new row as a whole, and
 * a table with a required field refuses an empty one: there the row is
 * filled first, in a dialog. Any other row of TableurDB's own starts
 * empty, and is filled where it lands.
 */
export function useNewRow(input: {
  /** The row is filled before it is added. */
  fillFirst: boolean;
  addRow: (
    values?: Record<string, unknown>,
    place?: RowPlace,
    again?: () => void,
  ) => Promise<string | undefined>;
  /** Opens a row's panel. */
  openRecord: (rowId: string) => void;
  /** What the view gives a row added from its bar, so that it shows it. */
  start: () => Record<string, unknown>;
}) {
  const { fillFirst, addRow, openRecord, start } = input;
  // What the row being filled already holds; null while none is.
  const [values, setValues] = useState<Record<string, unknown> | null>(null);
  // Where it goes, when it was asked for above or below another.
  const [place, setPlace] = useState<RowPlace | undefined>();
  // One row to open at a time: a second press, before the first row is
  // there, asks for no other.
  const [opening] = useState(() => new SubmitGuard());

  /**
   * A new row that starts from a template, opened in its panel. What the
   * template says goes before what the view would give the row.
   */
  const addFrom = useCallback(
    (template: Readonly<Record<string, unknown>>) => {
      const known = { ...start(), ...template };
      if (fillFirst) {
        setPlace(undefined);
        setValues(known);
        return;
      }
      void opening.run(async () => {
        const id = await addRow(known);
        if (id) openRecord(id);
      });
    },
    [fillFirst, addRow, openRecord, start, opening],
  );

  /** A new row, opened in its panel: the toolbar's button. */
  const addAndOpen = useCallback(() => addFrom({}), [addFrom]);

  /** A new row just above or below another: a row's menu. */
  const addBeside = useCallback(
    (beside: RowPlace): Promise<string | undefined> => {
      if (fillFirst) {
        setPlace(beside);
        setValues({});
        return Promise.resolve(undefined);
      }
      return addRow({}, beside);
    },
    [fillFirst, addRow],
  );

  /**
   * A new row where the view shows it, holding what its place says: nothing
   * on a grid's last line, a value in a group or a kanban's stack, a day in
   * a calendar.
   */
  const addWith = useCallback(
    (
      known: Record<string, unknown> = {},
      again?: () => void,
    ): Promise<string | undefined> => {
      if (fillFirst) {
        setPlace(undefined);
        setValues(known);
        return Promise.resolve(undefined);
      }
      return addRow(known, undefined, undefined, again);
    },
    [fillFirst, addRow],
  );

  /**
   * As `addWith`, for a view that opens the row it adds: one at a time, so
   * that a double click makes one card and not two. What its place says goes
   * before what the view gives any row: a group of a timeline, not its day.
   */
  const addOne = useCallback(
    async (
      known: Record<string, unknown>,
      again?: () => void,
    ): Promise<string | undefined> => {
      let made: string | undefined;
      await opening.run(async () => {
        made = await addWith({ ...start(), ...known }, again);
      });
      return made;
    },
    [addWith, start, opening],
  );

  const stopFilling = useCallback(() => {
    setValues(null);
    setPlace(undefined);
  }, []);

  return {
    /** What the row being filled holds, while one is. */
    filling: values,
    place,
    addAndOpen,
    addFrom,
    addBeside,
    addWith,
    addOne,
    stopFilling,
  };
}
