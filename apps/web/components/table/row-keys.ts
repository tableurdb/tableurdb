import type { RowPlace } from "../../lib/row-place";

/**
 * What the rows of a page are called now. Another database may give a row put
 * back a key of its own: every step to undo that names the row by the key it
 * had goes on with the one it has.
 */
export class RowKeys {
  private readonly is = new Map<string, string>();

  /** Rows came back: each goes by another key from now on. */
  became(rows: ReadonlyArray<{ was: string; is: string }>): void {
    for (const { was, is } of rows) {
      // A key given again names the row that has it now.
      this.is.delete(is);
      this.is.set(was, is);
    }
  }

  now = (rowId: string): string => {
    let key = rowId;
    for (
      let next = this.is.get(key);
      next !== undefined;
      next = this.is.get(key)
    ) {
      key = next;
    }
    return key;
  };

  /** The same changes, each of the row as it is called now. */
  of<Change extends { rowId: string }>(changes: readonly Change[]): Change[] {
    return changes.map((change) => ({
      ...change,
      rowId: this.now(change.rowId),
    }));
  }

  place(place: RowPlace): RowPlace {
    return "after" in place
      ? { after: this.now(place.after) }
      : { before: this.now(place.before) };
  }
}
