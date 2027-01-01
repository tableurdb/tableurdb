import {
  type DashboardFilter,
  dashboardWidgetConfigSchema,
  sameDocument,
} from "@tableurdb/core";
import type { UndoEntry } from "../../lib/undo-stack";
import { Unheard } from "../../lib/unheard";
import type { WidgetDraft } from "./widget-form-model";

/** What a widget shows and where it sits, without its id. */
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
 * The writes a dashboard's undo runs. What is saved whole names what it replaces (`opened`): undone, a change
 * never takes a colleague's away with it (ADR 0311).
 */
export type DashboardWrites = {
  /** The widget as it now is, whoever changed it. */
  widget: (id: string) => Promise<WidgetDraft>;
  /** The filters as they now are, whoever changed them. */
  storedFilters: () => Promise<readonly DashboardFilter[]>;
  /** Under an id the page gave it: sent again, it is there once. */
  create: (id: string, body: WidgetBody) => Promise<void>;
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

/** What an editor was opened on, and what it sent. */
type Sent<Saved> = { before: Saved; after: Saved };

/** Whether two widgets draw the same once written, whatever their names. */
function sameDrawing(one: WidgetDraft, other: WidgetDraft): boolean {
  const written = ({ kind, config }: WidgetDraft) =>
    dashboardWidgetConfigSchema.safeParse({ kind, config }).data ?? {
      kind,
      config,
    };
  return sameDocument(written(one), written(other));
}

/**
 * The dashboard's changes in this session, recorded after each one has
 * been saved. Undo and redo call the same writes the gesture did, in
 * reverse and forward. A widget brought back takes the id it had: a later
 * step still names it, and one brought back twice is there once.
 */
export class DashboardHistory {
  private current: DashboardWrites | null = null;
  private readonly edits = new Unheard<Sent<WidgetDraft>>();
  private readonly filterings = new Unheard<Sent<readonly DashboardFilter[]>>();

  constructor(private readonly stack: { push: (entry: UndoEntry) => void }) {}

  /** Replaced when the screen renders again, so undo calls the latest writes. */
  setWrites(writes: DashboardWrites): void {
    this.current = writes;
  }

  private writes(): DashboardWrites {
    if (!this.current) throw new Error("Internal error");
    return this.current;
  }

  widget(id: string): Promise<WidgetDraft> {
    return this.writes().widget(id);
  }

  storedFilters(): Promise<readonly DashboardFilter[]> {
    return this.writes().storedFilters();
  }

  async add(id: string, body: WidgetBody, label: string): Promise<void> {
    const redo = () => this.writes().create(id, body);
    await redo();
    this.stack.push({
      label,
      undo: () => this.writes().remove(id),
      redo,
    });
  }

  /** Saves a widget drawn otherwise, over what was saved here unheard too. */
  async edit(
    id: string,
    before: WidgetDraft,
    after: WidgetDraft,
    label: string,
  ): Promise<void> {
    const made = await this.edits.made(
      id,
      () => this.writes().widget(id),
      (sent, now) =>
        sameDocument(sent.before, before) && sameDrawing(sent.after, now),
    );
    let opened = before;
    if (made) {
      const { changes, now } = made;
      const named = changes.some((sent) => sent.after.title === now.title);
      // Another name is a colleague's, or that of before.
      opened = { ...now, title: named ? now.title : before.title };
    }
    const put = async (body: WidgetDraft) => {
      const saved = await this.writes().update(id, body, opened);
      // The name as it was given: one a colleague gave it stays theirs.
      opened = { ...saved, title: body.title };
    };
    await this.edits.send(id, { before, after }, () => put(after));
    this.edits.settle(id);
    this.stack.push({
      label,
      undo: () => put(before),
      redo: () => put(after),
    });
  }

  async remove(id: string, body: WidgetBody, label: string): Promise<void> {
    const redo = () => this.writes().remove(id);
    await redo();
    this.stack.push({
      label,
      undo: () => this.writes().create(id, body),
      redo,
    });
  }

  async move(
    before: readonly WidgetPlace[],
    after: readonly WidgetPlace[],
    label: string,
  ): Promise<void> {
    const redo = () => this.writes().layout(after);
    await redo();
    this.stack.push({
      label,
      undo: () => this.writes().layout(before),
      redo,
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

  /** Saves the filters, over those saved here unheard too. */
  async filters(
    before: readonly DashboardFilter[],
    after: readonly DashboardFilter[],
    label: string,
  ): Promise<void> {
    const made = await this.filterings.made(
      "filters",
      () => this.writes().storedFilters(),
      (sent, now) =>
        sameDocument(sent.before, before) && sameDocument(sent.after, now),
    );
    await this.filterings.send("filters", { before, after }, () =>
      this.writes().filters(after, made?.now ?? before),
    );
    this.filterings.settle("filters");
    this.stack.push({
      label,
      undo: () => this.writes().filters(before, after),
      redo: () => this.writes().filters(after, before),
    });
  }
}
