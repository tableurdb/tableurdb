import type { DashboardFilter } from "@tableurdb/core";
import type { UndoEntry } from "../../lib/undo-stack";
import type { WidgetDraft } from "./widget-form-model";

/** What a widget shows and where it sits, without the id the server gives it. */
export type WidgetBody = WidgetDraft & {
  x: number;
  y: number;
  w: number;
  h: number;
};

/** A widget's place, as `dashboards.layout` takes it. */
export type WidgetPlace = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

/**
 * The writes a dashboard's undo runs. Creating a widget always returns a
 * new id: undoing a delete, or redoing an add, cannot keep the old one.
 * What is saved whole names what it replaces (`opened`): undone, a change
 * never takes a colleague's away with it (ADR 0311).
 */
export type DashboardWrites = {
  create: (body: WidgetBody) => Promise<{ id: string }>;
  /** Gives back the widget as it now is. */
  update: (
    id: string,
    body: WidgetDraft,
    opened: WidgetDraft,
  ) => Promise<WidgetDraft>;
  remove: (id: string) => Promise<void>;
  layout: (widgets: readonly WidgetPlace[]) => Promise<void>;
  rename: (name: string) => Promise<void>;
  filters: (
    filters: readonly DashboardFilter[],
    opened: readonly DashboardFilter[],
  ) => Promise<void>;
};

/**
 * One widget's id for this session. A delete comes back as a new row, and
 * every later step of that widget reads the id written here.
 */
type IdCell = { id: string };

/**
 * The dashboard's changes in this session, recorded after each one has
 * been saved. Undo and redo call the same writes the gesture did, in
 * reverse and forward. Steps share an id cell per widget, so a widget
 * brought back under a new id is the one a later step still names.
 */
export class DashboardHistory {
  private current: DashboardWrites | null = null;
  private readonly cells: IdCell[] = [];

  constructor(private readonly stack: { push: (entry: UndoEntry) => void }) {}

  /** Replaced when the screen renders again, so undo calls the latest writes. */
  setWrites(writes: DashboardWrites): void {
    this.current = writes;
  }

  private writes(): DashboardWrites {
    if (!this.current) throw new Error("Internal error");
    return this.current;
  }

  private cellFor(id: string): IdCell {
    const found = this.cells.find((cell) => cell.id === id);
    if (found) return found;
    const cell = { id };
    this.cells.push(cell);
    return cell;
  }

  async add(body: WidgetBody, label: string): Promise<string> {
    const created = await this.writes().create(body);
    const cell = this.cellFor(created.id);
    this.stack.push({
      label,
      undo: () => this.writes().remove(cell.id),
      redo: async () => {
        const again = await this.writes().create(body);
        cell.id = again.id;
      },
    });
    return created.id;
  }

  async edit(
    id: string,
    before: WidgetDraft,
    after: WidgetDraft,
    label: string,
  ): Promise<void> {
    const cell = this.cellFor(id);
    let stands = before;
    const put = async (body: WidgetDraft) => {
      const saved = await this.writes().update(cell.id, body, stands);
      // The name as it was given: one a colleague gave it stays theirs.
      stands = { ...saved, title: body.title };
    };
    await put(after);
    this.stack.push({
      label,
      undo: () => put(before),
      redo: () => put(after),
    });
  }

  async remove(id: string, body: WidgetBody, label: string): Promise<void> {
    const cell = this.cellFor(id);
    await this.writes().remove(cell.id);
    this.stack.push({
      label,
      undo: async () => {
        const created = await this.writes().create(body);
        cell.id = created.id;
      },
      redo: () => this.writes().remove(cell.id),
    });
  }

  async move(
    before: readonly WidgetPlace[],
    after: readonly WidgetPlace[],
    label: string,
  ): Promise<void> {
    const past = before.map((item) => this.placed(item));
    const next = after.map((item) => this.placed(item));
    await this.writes().layout(this.resolve(next));
    this.stack.push({
      label,
      undo: () => this.writes().layout(this.resolve(past)),
      redo: () => this.writes().layout(this.resolve(next)),
    });
  }

  async rename(before: string, after: string, label: string): Promise<void> {
    await this.writes().rename(after);
    this.stack.push({
      label,
      undo: () => this.writes().rename(before),
      redo: () => this.writes().rename(after),
    });
  }

  async filters(
    before: readonly DashboardFilter[],
    after: readonly DashboardFilter[],
    label: string,
  ): Promise<void> {
    await this.writes().filters(after, before);
    this.stack.push({
      label,
      undo: () => this.writes().filters(before, after),
      redo: () => this.writes().filters(after, before),
    });
  }

  private placed(item: WidgetPlace): {
    cell: IdCell;
    x: number;
    y: number;
    w: number;
    h: number;
  } {
    return {
      cell: this.cellFor(item.id),
      x: item.x,
      y: item.y,
      w: item.w,
      h: item.h,
    };
  }

  private resolve(
    items: readonly {
      cell: IdCell;
      x: number;
      y: number;
      w: number;
      h: number;
    }[],
  ): WidgetPlace[] {
    return items.map(({ cell, x, y, w, h }) => ({
      id: cell.id,
      x,
      y,
      w,
      h,
    }));
  }
}
