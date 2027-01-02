import {
  cellValueSchema,
  MAX_LINKS_WRITTEN,
  ownValue,
  sameAsSeen,
} from "@tableurdb/core";
import type { Additions } from "../../lib/additions";
import { reasonOf } from "../../lib/errors";
import { isLinkArray, type LinkValue, toWriteValue } from "../../lib/format";
import type { RowPlace } from "../../lib/row-place";
import type { CatalogColumn, RowItem } from "../../lib/types";
import type { Keep } from "../../lib/undo-stack";
import { editingOf } from "../fields/field-editing";
import { isLinkField } from "../fields/field-meta";
import { isEditableColumn } from "../grid/grid-clipboard";
import { isSharedLink } from "../grid/grid-links";
import type { CellValue } from "./table-context";

/**
 * A cell's value as a change holds it: a link's rows with their labels, to
 * show them at once. The server is sent their ids (`sentValues`).
 */
export type HeldValue = CellValue | LinkValue[];

export type CellUpdate = {
  rowId: string;
  values: Record<string, HeldValue>;
  /**
   * What the person saw in these fields when they began the change, where
   * that is not what the page holds now: an editor left open while the row
   * was read again (ADR 0103).
   */
  seen?: Record<string, CellValue>;
  /**
   * What the cells held when this change was first sent, its answer lost: the
   * server may have taken it then, and the page shows it by now.
   */
  replaced?: Record<string, HeldValue> | undefined;
};

/** What a gesture does besides changing cells: one step, and one reason. */
export type Along = Partial<
  Record<
    "save" | "undo" | "redo",
    (reason: string | undefined) => Promise<void>
  >
> & {
  /** Rows are added, whose every field may want a reason. */
  adds?: boolean;
  /**
   * The rows changed go elsewhere in the view: its pages are read again. They
   * are moved there, and nothing was typed.
   */
  carries?: boolean;
};

/**
 * Says why a row was refused where it is being written; `false` leaves it to
 * the page's notice.
 */
export type SayRefusal = (cause: unknown) => boolean;

/** Where rows are added, and as part of what. */
export type HowAdded = {
  place?: RowPlace | undefined;
  keep?: Keep | undefined;
  /**
   * Asks for them again, from the notice of a refusal: without it, they are as
   * they were asked for. False where what was typed is given back instead, to be
   * sent again from there.
   */
  again?: (() => void) | false | undefined;
  /** What names them, which asked for again they keep. */
  additions?: Additions | undefined;
  refused?: SayRefusal | undefined;
};

/**
 * Undoes a gesture, `values` putting back what its cells held, which says
 * whether it did. The rows it added go first: one may hold a value put back,
 * which its field gives to one row alone. A row it carried takes its values
 * back first: they are, even where the row it stood beside is gone, and a row
 * that someone else has carried on since stays where they put it.
 */
export async function undoGesture(
  values: () => Promise<boolean>,
  along: Pick<Along, "undo" | "carries"> | undefined,
  reason: string | undefined,
): Promise<void> {
  if (along?.carries) {
    if (await values()) await along.undo?.(reason);
    return;
  }
  await along?.undo?.(reason);
  await values();
}

/** Does a gesture again: its cells, then its rows, but for one left in place. */
export async function redoGesture(
  values: () => Promise<boolean>,
  along: Pick<Along, "redo" | "carries"> | undefined,
  reason: string | undefined,
): Promise<void> {
  const stood = await values();
  if (stood || !along?.carries) await along?.redo?.(reason);
}

/** What a step does with rows, and the ones it did it with. */
type OnRows = (
  rowIds: readonly string[],
  reason: string | undefined,
) => Promise<readonly string[]>;

/**
 * Rows a step added (`there`), or deleted (`gone`), undone and redone as
 * often as one likes: a row that stayed the one time is none that comes back
 * the next, and is asked for again after.
 */
export class StepRows {
  private there: readonly string[];
  private gone: readonly string[];

  constructor(
    rows: { there: readonly string[] } | { gone: readonly string[] },
    private readonly acts: { takeBack: OnRows; putBack: OnRows },
  ) {
    this.there = "there" in rows ? rows.there : [];
    this.gone = "gone" in rows ? rows.gone : [];
  }

  readonly takeBack = async (reason?: string): Promise<void> => {
    if (this.there.length === 0) return;
    const taken = new Set(await this.acts.takeBack(this.there, reason));
    this.there = this.there.filter((id) => !taken.has(id));
    this.gone = [...this.gone, ...taken];
  };

  readonly putBack = async (reason?: string): Promise<void> => {
    if (this.gone.length === 0) return;
    const back = new Set(await this.acts.putBack(this.gone, reason));
    this.gone = this.gone.filter((id) => !back.has(id));
    this.there = [...this.there, ...back];
  };
}

/** Each value as its field's type writes it. */
export function writeValues(
  updates: readonly CellUpdate[],
  columns: readonly CatalogColumn[],
): CellUpdate[] {
  const types = new Map(
    columns.map((column) => [column.name, column.fieldType]),
  );
  return updates.map((update) => ({
    rowId: update.rowId,
    values: Object.fromEntries(
      Object.entries(update.values).map(([key, value]) => [
        key,
        isLinkField(types.get(key) ?? "text")
          ? isLinkArray(value)
            ? value
            : []
          : toWriteValue(types.get(key) ?? "text", value),
      ]),
    ),
  }));
}

/** The values a request carries: a link names its rows by their ids. */
export function sentValues(
  values: Readonly<Record<string, HeldValue>>,
): Record<string, CellValue> {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      isLinkArray(value) ? value.map((item) => item.id) : value,
    ]),
  );
}

/** Whether a cell pasted holds nothing at all. */
const holdsNothing = (value: HeldValue | undefined) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

/**
 * What a row pasted past the last one holds: what was pasted, and, where
 * nothing was, what any row added here takes to be one of the rows shown.
 */
export function pastedRow(
  pasted: Readonly<Record<string, HeldValue>>,
  asked: Readonly<Record<string, CellValue>>,
): Record<string, CellValue> {
  const given = Object.entries(asked).filter(([field]) =>
    holdsNothing(ownValue(pasted, field)),
  );
  return { ...sentValues(pasted), ...Object.fromEntries(given) };
}

/** The fields a batch of updates changes, each named once. */
export function touchedFields(updates: readonly CellUpdate[]): string[] {
  return fieldsIn(updates.map((update) => update.values));
}

/** The fields these rows give a value, each once. */
export function fieldsIn(rows: readonly object[]): string[] {
  return [...new Set(rows.flatMap((values) => Object.keys(values)))];
}

/**
 * What the person typed in the one cell a refused change was writing, to
 * give back as `shown` writes that field: a text, a number, a date. Nothing
 * for a change of several cells, nor for a value nobody types (a list's
 * options, a file, a person).
 */
export function typedText(
  lost: readonly CellUpdate[],
  columns: readonly CatalogColumn[],
  shown: (value: string | number, column: CatalogColumn) => string,
): string | undefined {
  const [only, ...more] = lost;
  if (!only || more.length > 0) return;
  const cells = Object.entries(only.values);
  const [cell] = cells;
  if (!cell || cells.length !== 1) return;
  const [field, value] = cell;
  const typed =
    (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "string" && value.trim() !== "");
  if (!typed) return;
  const column = columns.find(({ name }) => name === field);
  // Deleted meanwhile, its field takes no text of it along.
  if (!column) return String(value);
  const { by } = editingOf(column.fieldType);
  return by === "typing" || by === "date" ? shown(value, column) : undefined;
}

/**
 * What the page shows in the fields an update changes: what a refused one puts
 * back. Of a row the page has not read, what `given` says was seen: it was
 * read beside the page.
 */
export function valuesBefore(
  updates: readonly CellUpdate[],
  rowsById: ReadonlyMap<string, RowItem>,
  given: readonly CellUpdate[] = [],
): CellUpdate[] {
  return updates.map((update, index) => {
    const row: Readonly<Record<string, unknown>> | undefined =
      rowsById.get(update.rowId) ?? given[index]?.seen;
    return {
      rowId: update.rowId,
      values: Object.fromEntries(
        Object.keys(update.values).map((key) => [
          key,
          (row?.[key] ?? null) as CellValue,
        ]),
      ),
    };
  });
}

/**
 * What undoing a change writes back: what the page showed (`valuesBefore`),
 * but where `given` says what was seen. A change that the server took had that
 * under it, whatever the page went on showing. Sent again where the page shows
 * it already, a change had under it what its first sending replaced.
 */
export function valuesReplaced(
  shown: readonly CellUpdate[],
  given: readonly CellUpdate[],
  columns: readonly CatalogColumn[],
): CellUpdate[] {
  const types = new Map(
    columns.map((column) => [column.name, column.fieldType]),
  );
  return shown.map(({ rowId, values }, index) => {
    const { seen = {}, replaced = {}, values: sent = {} } = given[index] ?? {};
    return {
      rowId,
      values: Object.fromEntries(
        Object.entries(values).map(([key, value]) => {
          if (Object.hasOwn(seen, key)) return [key, seen[key] ?? null];
          const taken =
            Object.hasOwn(replaced, key) &&
            sameAsSeen(types.get(key) ?? "text", value, sent[key]);
          return [key, taken ? (replaced[key] ?? null) : value];
        }),
      ),
    };
  });
}

/**
 * What the person saw in the fields each update changes: what its editor
 * showed when it opened, else what the page held when they acted. Each
 * value travels as its field's type writes it, a document as its text, a
 * link as the ids of its rows. A value too long to travel is left out, and so
 * are the rows of a link that nobody says were seen, which the page may hold
 * in part: their field is then not compared.
 */
export function valuesSeen(
  given: readonly CellUpdate[],
  previous: readonly CellUpdate[],
  columns: readonly CatalogColumn[],
): Array<Record<string, CellValue>> {
  const types = new Map(
    columns.map((column) => [column.name, column.fieldType]),
  );
  return given.map((update, index) => {
    const seen: Record<string, unknown> = {
      ...previous[index]?.values,
      ...update.seen,
    };
    return Object.fromEntries(
      Object.entries(seen).flatMap(([key, value]) => {
        const type = types.get(key) ?? "text";
        const link = isLinkField(type);
        if (link && !Object.hasOwn(update.seen ?? {}, key)) return [];
        const sent = cellValueSchema.safeParse(
          link ? linkedIds(value) : asWritten(type, value),
        );
        return sent.success ? [[key, sent.data]] : [];
      }),
    );
  });
}

/**
 * What a step left in the cells it is now taken back from, as the server is
 * told it, the rows of a link included: it wrote each cell whole.
 */
export function valuesLeft(
  left: readonly CellUpdate[],
  columns: readonly CatalogColumn[],
): Array<Record<string, CellValue>> {
  return valuesSeen(
    left.map(({ rowId, values }) => ({
      rowId,
      values,
      seen: values as Record<string, CellValue>,
    })),
    [],
    columns,
  );
}

/** A value a page holds, as its field takes it back. */
function asWritten(fieldType: string, value: unknown): CellValue {
  if (fieldType === "json" && value !== null && typeof value === "object") {
    return JSON.stringify(value);
  }
  return toWriteValue(fieldType, value);
}

/** The ids of the rows a link cell holds. */
export function linkedIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((item: unknown) =>
        item && typeof item === "object" && "id" in item
          ? [String(item.id)]
          : [],
      )
    : [];
}

/** A cell of a link's field. */
export type LinkCell = { rowId: string; column: CatalogColumn };

/** What a choice in a link's list changes: rows it links, and rows it lets go. */
export type LinkChange = {
  add: readonly LinkValue[];
  remove: readonly LinkValue[];
};

/** The rows a link cell holds once changed, those it held first. */
export function changedLinks(
  held: readonly LinkValue[],
  { add, remove }: LinkChange,
): LinkValue[] {
  const gone = new Set(remove.map(({ id }) => id));
  const had = new Set(held.map(({ id }) => id));
  return [
    ...held.filter(({ id }) => !gone.has(id)),
    ...add.filter(({ id }) => !had.has(id)),
  ];
}

/**
 * How that change travels: as what changes, so that what someone else linked
 * meanwhile stays, and a list the page holds in part too. The one row of a link
 * to one takes the place of whichever is there.
 */
export function sentLinks(
  { add, remove }: LinkChange,
  toOne: boolean,
): { targetIds: string[] } | { add: string[]; remove: string[] } {
  return toOne
    ? { targetIds: linkedIds(add) }
    : { add: linkedIds(add), remove: linkedIds(remove) };
}

/**
 * What a copy of each row holds: the values of its editable fields, and its
 * links, but for one that names more rows than a write takes.
 */
export function rowCopies(
  rowIds: readonly string[],
  rowsById: ReadonlyMap<string, RowItem>,
  columns: readonly CatalogColumn[],
): Array<Record<string, CellValue>> {
  const editable = columns.filter((column) => isEditableColumn(column));
  const shared = columns.filter((column) => isSharedLink(column));
  return rowIds.flatMap((id) => {
    const row = rowsById.get(id);
    if (!row) return [];
    return [
      Object.fromEntries([
        ...editable.map((column) => [
          column.name,
          asWritten(column.fieldType, row[column.name as keyof RowItem]),
        ]),
        ...shared.flatMap((column) => {
          const ids = linkedIds(row[column.name as keyof RowItem]);
          return ids.length > 0 && ids.length <= MAX_LINKS_WRITTEN
            ? [[column.name, ids]]
            : [];
        }),
      ]) as Record<string, CellValue>,
    ];
  });
}

/** The row that comes last in the view's order: its copies go under it. */
export function lastInOrder(
  rowIds: readonly string[],
  loaded: readonly RowItem[],
): string | undefined {
  const order = new Map(loaded.map((row, index) => [row.id, index]));
  return [...rowIds].sort(
    (a, b) => (order.get(a) ?? -1) - (order.get(b) ?? -1),
  )[rowIds.length - 1];
}

/** What a change written in several requests came to. */
export type PartsWritten =
  | { written: number; refused: false }
  | { written: number; refused: true; cause: unknown };

/**
 * Which of the items written was refused, by its place in all of them: a
 * refusal names it by its place in its request.
 */
export function refusedPlace(outcome: {
  written: number;
  cause: unknown;
}): number | undefined {
  const { record } = reasonOf(outcome.cause);
  return record === undefined ? undefined : outcome.written + record;
}

/** A long list of rows is written this many at a time: what a request takes. */
export const WRITE_BATCH = 500;

/**
 * Writes `items` in parts of `size`, one request after the other, and
 * says how many were written: all of them, or those before the part that
 * was refused, which stay written, and why it was.
 */
export async function writeInParts<T>(
  items: readonly T[],
  size: number,
  write: (part: T[]) => Promise<unknown>,
): Promise<PartsWritten> {
  let written = 0;
  try {
    for (let index = 0; index < items.length; index += size) {
      const part = items.slice(index, index + size);
      await write(part);
      written += part.length;
    }
    return { written, refused: false };
  } catch (cause) {
    return { written, refused: true, cause };
  }
}
