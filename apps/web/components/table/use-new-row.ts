import { useLingui } from "@lingui/react/macro";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useState,
} from "react";
import { toast } from "sonner";
import { Additions } from "../../lib/additions";
import { type InOrder, useInOrder } from "../../lib/in-order";
import type { RowPlace } from "../../lib/row-place";
import { SubmitGuard } from "../../lib/submit-guard";
import type { UndoStack } from "../../lib/undo-stack";
import type { HowAdded } from "./row-writes";

/** What a row being added is known to hold. */
type NewValues = Record<string, unknown>;

type AddRow = (
  values?: NewValues,
  how?: HowAdded,
) => Promise<string | undefined>;

/** What adding a row, then opening it, takes of the page. */
type Adding = {
  add: AddRow;
  /** Undone in the order they are asked for, those that wait included. */
  gesture: UndoStack["gesture"];
  inTurn: InOrder["run"];
  /** Opens the row once it is there, or says that it is. */
  open: (rowId: string) => void;
  /** Changes which rows are on their way. */
  mark: Dispatch<SetStateAction<readonly NewValues[]>>;
  readsEnd: () => Promise<void>;
};

/**
 * Adds a row in its turn, and opens it. It is among those on their way until the
 * view has read it; asked for again, it is the same one to open.
 */
export async function addInTurn(
  values: NewValues,
  adding: Adding,
  additions = new Additions(),
): Promise<string | undefined> {
  const { add, gesture, inTurn, open, mark, readsEnd } = adding;
  mark((rows) => [...rows, values]);
  const arrived = () => mark((rows) => rows.filter((row) => row !== values));
  const again = () => void addInTurn(values, adding, additions);
  const added = gesture((keep) =>
    inTurn(async () => {
      const id = await add(values, { keep, again, additions });
      if (id) open(id);
      return id;
    }),
  );
  void added.then((id) => (id ? readsEnd() : undefined)).then(arrived, arrived);
  return added;
}

/**
 * How a new row starts. A client's table checks a new row as a whole, and
 * a table with a required field refuses an empty one: there the row is
 * filled first, in a dialog. Any other row of TableurDB's own starts
 * empty, and is filled where it lands.
 */
export function useNewRow(input: {
  /** The row is filled before it is added. */
  fillFirst: boolean;
  addRow: AddRow;
  gesture: UndoStack["gesture"];
  /** Opens a row's panel. */
  openRecord: (rowId: string) => void;
  /**
   * The same for a row asked for now and known later: what it gives opens it,
   * and says whether it did, which it does not over a row opened since.
   */
  openLater: () => (rowId: string) => boolean;
  /** Resolves once the rows read again have answered. */
  readsEnd: () => Promise<void>;
  /** What the view gives a row added from its bar, so that it shows it. */
  start: () => NewValues;
}) {
  const { fillFirst, addRow, gesture, openRecord, openLater, readsEnd, start } =
    input;
  const { t } = useLingui();
  // What the row being filled already holds; null while none is.
  const [values, setValues] = useState<NewValues | null>(null);
  // Where it goes, when it was asked for above or below another.
  const [place, setPlace] = useState<RowPlace | undefined>();
  // The rows to open, one after the other, until the view has read them.
  const [coming, setComing] = useState<readonly NewValues[]>([]);
  const inTurn = useInOrder();
  // One at a time of the bar's, and of the view's: a second press, before the
  // first row is there, asks for no other.
  const [ofBar] = useState(() => new SubmitGuard());
  const [ofView] = useState(() => new SubmitGuard());

  const addToOpen = useCallback(
    (known: NewValues): Promise<string | undefined> => {
      const starting = { ...start(), ...known };
      if (fillFirst) {
        setPlace(undefined);
        setValues(starting);
        return Promise.resolve(undefined);
      }
      const opens = openLater();
      const open = (rowId: string) => {
        if (opens(rowId)) return;
        toast.success(t`Row added`, {
          action: { label: t`Open`, onClick: () => openRecord(rowId) },
        });
      };
      const adding = {
        add: addRow,
        gesture,
        inTurn,
        open,
        mark: setComing,
        readsEnd,
      };
      return addInTurn(starting, adding);
    },
    [
      fillFirst,
      addRow,
      gesture,
      openRecord,
      openLater,
      readsEnd,
      start,
      inTurn,
      t,
    ],
  );

  /**
   * A new row that starts from a template, opened in its panel. What the
   * template says goes before what the view would give the row.
   */
  const addFrom = useCallback(
    (template: Readonly<NewValues>) => {
      void ofBar.run(() => addToOpen(template));
    },
    [addToOpen, ofBar],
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
      return addRow({}, { place: beside });
    },
    [fillFirst, addRow],
  );

  /**
   * A new row where the view shows it, holding what its place says: nothing
   * on a grid's last line, a value in a group or a kanban's stack, a day in
   * a calendar.
   */
  const addWith = useCallback(
    (known: NewValues = {}): Promise<string | undefined> => {
      if (fillFirst) {
        setPlace(undefined);
        setValues(known);
        return Promise.resolve(undefined);
      }
      return addRow(known);
    },
    [fillFirst, addRow],
  );

  /**
   * As `addWith`, for a view that has the row it adds opened: one at a time, so
   * that a double click makes one card and not two, but for a row `drawn`, which
   * always waits its turn. What its place says goes before what the view gives
   * any row: a group of a timeline, not its day.
   */
  const addOne = useCallback(
    async (known: NewValues, drawn = false): Promise<string | undefined> => {
      if (drawn) return addToOpen(known);
      let made: string | undefined;
      await ofView.run(async () => {
        made = await addToOpen(known);
      });
      return made;
    },
    [addToOpen, ofView],
  );

  const stopFilling = useCallback(() => {
    setValues(null);
    setPlace(undefined);
  }, []);

  return {
    /** What the row being filled holds, while one is. */
    filling: values,
    place,
    /** What the rows on their way hold, until the view has read them. */
    coming,
    addAndOpen,
    addFrom,
    addBeside,
    addWith,
    addOne,
    stopFilling,
  };
}
