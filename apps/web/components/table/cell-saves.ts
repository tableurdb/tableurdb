import { ownValue } from "@tableurdb/core";
import type { CellUpdate, HeldValue } from "./row-writes";
import type { CellValue } from "./table-context";

/** A save of a cell: what it writes, and what it says it saw there. */
type Save = {
  wrote: HeldValue;
  seen: CellValue | undefined;
  state: "sending" | "saved" | "failed";
};

/** A cell some save still writes: what it showed first, and each save. */
type Cell = { before: HeldValue; saves: Save[] };

const keyOf = (rowId: string, field: string) => `${rowId}\u0000${field}`;

/**
 * The saves of cells in flight, cell by cell. A save that fails puts back
 * what the server holds as far as the page knows: the value of the last
 * save of that cell still being sent or saved, or what the cell showed
 * before the first. Putting back what the page showed when the save began
 * would show a value another save, sent before and failed, never wrote.
 * For the same reason a save sent after one of its cell that failed says it
 * saw what that one saw, not the value the page showed it over.
 */
export class CellSaves {
  private readonly cells = new Map<string, Cell>();

  /**
   * A save begins: `updates` written over `shown`, what the page showed,
   * by someone who saw `seen` in those fields. Returns what it says it saw
   * when it is sent, and what settles it, given how many of `updates` were
   * saved, from the first: the values to show again in the cells of those
   * not saved.
   */
  begin(
    updates: readonly CellUpdate[],
    shown: readonly CellUpdate[],
    seen: ReadonlyArray<Readonly<Record<string, CellValue>>> = [],
  ): {
    seen: () => Array<Record<string, CellValue>>;
    settle: (saved: number) => CellUpdate[];
  } {
    const saves = updates.map((update, index) =>
      Object.entries(update.values).map(([field, wrote]) => {
        const key = keyOf(update.rowId, field);
        const save: Save = {
          wrote,
          seen: ownValue(seen[index], field),
          state: "sending",
        };
        const cell = this.cells.get(key) ?? {
          before: ownValue(shown[index]?.values, field) ?? null,
          saves: [],
        };
        cell.saves.push(save);
        this.cells.set(key, cell);
        return { key, field, save };
      }),
    );
    const settle = (saved: number) => {
      saves.forEach((row, index) => {
        for (const { save } of row)
          save.state = index < saved ? "saved" : "failed";
      });
      const back: CellUpdate[] = [];
      saves.forEach((row, index) => {
        const values: Record<string, HeldValue> = {};
        for (const { key, field } of row) {
          const cell = this.cells.get(key);
          if (!cell) continue;
          if (index >= saved) values[field] = this.held(cell);
          if (cell.saves.every((save) => save.state !== "sending"))
            this.cells.delete(key);
        }
        const rowId = updates[index]?.rowId;
        if (rowId !== undefined && Object.keys(values).length > 0)
          back.push({ rowId, values });
      });
      return back;
    };
    // Sent once the saves before it of its rows have answered: one of a
    // cell that failed left the server holding what that one saw.
    const seenNow = () =>
      saves.map((row, index) => {
        for (const { key, save } of row) {
          const kept = this.cells.get(key)?.saves;
          const before = kept?.[kept.indexOf(save) - 1];
          if (before?.state === "failed") save.seen = before.seen;
        }
        const written = new Map(row.map(({ field, save }) => [field, save]));
        return Object.fromEntries(
          Object.entries(seen[index] ?? {}).flatMap(([field, value]) => {
            const save = written.get(field);
            if (!save) return [[field, value]];
            return save.seen === undefined ? [] : [[field, save.seen]];
          }),
        );
      });
    return { seen: seenNow, settle };
  }

  /**
   * What an undo or a redo still has to write, and what it says its cells
   * hold: a cell written again since it was asked, by a save not answered
   * yet, keeps what was put there.
   */
  besides(
    updates: readonly CellUpdate[],
    left: readonly CellUpdate[],
  ): { updates: CellUpdate[]; left: CellUpdate[] } {
    const free = (rowId: string, values: CellUpdate["values"] = {}) => ({
      rowId,
      values: Object.fromEntries(
        Object.entries(values).filter(
          ([field]) => !this.cells.has(keyOf(rowId, field)),
        ),
      ),
    });
    const kept = updates.flatMap(({ rowId, values }, index) => {
      const update = free(rowId, values);
      return Object.keys(update.values).length > 0
        ? [{ update, left: free(rowId, left[index]?.values) }]
        : [];
    });
    return {
      updates: kept.map(({ update }) => update),
      left: kept.map((one) => one.left),
    };
  }

  /** What a cell holds as far as the page knows. */
  private held(cell: Cell): HeldValue {
    const last = cell.saves.findLast((save) => save.state !== "failed");
    return last ? last.wrote : cell.before;
  }
}
