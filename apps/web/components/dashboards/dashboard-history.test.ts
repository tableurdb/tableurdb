import { type DashboardFilter, sameDocument } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { UndoStack } from "../../lib/undo-stack";
import {
  DashboardHistory,
  type DashboardWrites,
  type WidgetBody,
  type WidgetPlace,
} from "./dashboard-history";

function metric(title: string, x = 0): WidgetBody {
  return {
    title,
    kind: "metric",
    x,
    y: 0,
    w: 3,
    h: 2,
    config: { tableId: "t", column: "amount", fn: "sum" },
  };
}

/** A widget's settings as the server keeps them: not always as sent. */
const tidied = (config: WidgetBody["config"]) => ({ ...config, tidy: true });

/** Widgets kept in memory, each create handing out a new id. */
function memory(): {
  widgets: Map<string, WidgetBody>;
  kept: DashboardFilter[];
  writes: DashboardWrites;
} {
  const kept: DashboardFilter[] = [];
  const widgets = new Map<string, WidgetBody>();
  let n = 0;
  const writes: DashboardWrites = {
    create: (body) => {
      const id = `w${++n}`;
      widgets.set(id, { ...body, config: tidied(body.config) });
      return Promise.resolve({ id });
    },
    update: (id, body, opened) => {
      const stored = widgets.get(id);
      if (!stored) return Promise.reject(new Error(`missing ${id}`));
      if (!sameDocument(stored.config, opened.config)) {
        return Promise.reject(new Error("saved meanwhile"));
      }
      // A name left alone is not written.
      const title = body.title === opened.title ? stored.title : body.title;
      const config = tidied(body.config);
      widgets.set(id, { ...stored, title, config });
      return Promise.resolve({ title, kind: body.kind, config });
    },
    remove: (id) => {
      if (!widgets.delete(id))
        return Promise.reject(new Error(`missing ${id}`));
      return Promise.resolve();
    },
    layout: (placed) => {
      for (const item of placed) {
        const body = widgets.get(item.id);
        if (!body) return Promise.reject(new Error(`missing ${item.id}`));
        widgets.set(item.id, {
          ...body,
          x: item.x,
          y: item.y,
          w: item.w,
          h: item.h,
        });
      }
      return Promise.resolve();
    },
    rename: () => Promise.resolve(),
    filters: (next, opened) => {
      if (!sameDocument(kept, opened)) {
        return Promise.reject(new Error("saved meanwhile"));
      }
      kept.splice(0, kept.length, ...next);
      return Promise.resolve();
    },
  };
  return { widgets, kept, writes };
}

describe("a dashboard's undo", () => {
  it("puts its filters back, and sets them again", async () => {
    const { kept, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => true });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    const when = {
      id: "when",
      label: "When",
      fields: [{ tableId: "t", column: "due" }],
    };
    await history.filters([], [when], "Filters");
    expect(kept).toEqual([when]);
    await stack.undo();
    expect(kept).toEqual([]);
    await stack.redo();
    expect(kept).toEqual([when]);
    // Set again by someone else since: theirs stay.
    const theirs = { ...when, label: "Until when" };
    kept.splice(0, kept.length, theirs);
    await expect(stack.undo()).rejects.toThrow("saved meanwhile");
    expect(kept).toEqual([theirs]);
  });

  it("undoes an edit, never what a colleague made of the widget since", async () => {
    const { widgets, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => false });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    const id = await history.add(metric("Total"), "Add");
    const theirs = (change: Partial<WidgetBody>) =>
      widgets.set(id, { ...metric("Total"), ...widgets.get(id), ...change });
    const max = { ...metric("Total"), config: { fn: "max" } };
    const before = { ...metric("Total"), config: tidied(metric("").config) };
    await history.edit(id, before, max, "Edit");
    theirs({ title: "Renamed", x: 6 });
    await stack.undo();
    expect(widgets.get(id)).toMatchObject({
      title: "Renamed",
      x: 6,
      config: { fn: "sum" },
    });
    await stack.redo();
    expect(widgets.get(id)?.config).toMatchObject({ fn: "max" });
    theirs({ config: { fn: "min" } });
    await expect(stack.undo()).rejects.toThrow("saved meanwhile");
    expect(widgets.get(id)?.config).toEqual({ fn: "min" });
  });

  it("undoes a create and an edit, then redoes them on the recreated widget", async () => {
    const { widgets, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => true });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    const created = await history.add(metric("Total"), "Add");
    const before = widgets.get(created);
    if (!before) throw new Error("expected a widget");
    await history.edit(created, before, metric("Changed"), "Edit");

    await stack.undo();
    expect(widgets.get(created)?.title).toBe("Total");
    await stack.undo();
    expect(widgets.size).toBe(0);

    await stack.redo();
    expect(widgets.size).toBe(1);
    const id = [...widgets.keys()][0];
    if (!id) throw new Error("expected a widget");
    expect(id).not.toBe(created);
    expect(widgets.get(id)?.title).toBe("Total");
    await stack.redo();
    expect(widgets.get(id)?.title).toBe("Changed");
  });

  it("lays a recreated widget out with the move that followed its create", async () => {
    const { widgets, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => true });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    const first = await history.add(metric("A"), "Add");
    const second = await history.add(metric("B", 3), "Add");
    const before: WidgetPlace[] = [
      { id: first, x: 0, y: 0, w: 3, h: 2 },
      { id: second, x: 3, y: 0, w: 3, h: 2 },
    ];
    const after: WidgetPlace[] = [
      { id: second, x: 0, y: 0, w: 3, h: 2 },
      { id: first, x: 3, y: 0, w: 3, h: 2 },
    ];
    await history.move(before, after, "Move");

    await stack.undo();
    await stack.undo();
    await stack.undo();
    expect(widgets.size).toBe(0);
    await stack.redo();
    await stack.redo();
    await stack.redo();

    const places = [...widgets.entries()].map(([id, body]) => ({
      id,
      title: body.title,
      x: body.x,
    }));
    expect(places.map((item) => item.id)).not.toContain(first);
    expect(places.map((item) => item.id)).not.toContain(second);
    expect(places).toEqual([
      { id: places[0]?.id, title: "A", x: 3 },
      { id: places[1]?.id, title: "B", x: 0 },
    ]);
  });

  it("keeps an edit whose undoing failed, and brings a deleted widget back", async () => {
    const { widgets, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => true });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    const created = await history.add(metric("Total"), "Add");
    const shown = () => {
      const found = widgets.get(created);
      if (!found) throw new Error("expected a widget");
      return found;
    };
    await history.edit(created, shown(), metric("Changed"), "Edit");
    const after = shown();
    widgets.delete(created);
    await expect(stack.undo()).rejects.toThrow(`missing ${created}`);
    widgets.set(created, after);
    await stack.undo();
    expect(widgets.get(created)?.title).toBe("Total");

    await history.remove(created, metric("Total"), "Delete");
    await stack.undo();
    const restored = [...widgets.keys()][0];
    if (!restored) throw new Error("expected a widget");
    expect(restored).not.toBe(created);
    expect(widgets.get(restored)?.title).toBe("Total");
    await stack.redo();
    expect(widgets.size).toBe(0);
  });
});
