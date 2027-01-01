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

/** Widgets kept in memory, each under the id it is made with. */
function memory(): {
  widgets: Map<string, WidgetBody>;
  kept: DashboardFilter[];
  /** Whether what is written is answered. */
  heard: { answers: boolean };
  writes: DashboardWrites;
} {
  const heard = { answers: true };
  const answer = <T>(value: T): Promise<T> =>
    heard.answers
      ? Promise.resolve(value)
      : Promise.reject(new TypeError("Failed to fetch"));
  const kept: DashboardFilter[] = [];
  const widgets = new Map<string, WidgetBody>();
  const writes: DashboardWrites = {
    widget: (id) => {
      const stored = widgets.get(id);
      if (!stored) return Promise.reject(new Error(`missing ${id}`));
      const { title, kind, config } = stored;
      return Promise.resolve({ title, kind, config });
    },
    storedFilters: () => Promise.resolve([...kept]),
    create: (id, body) => {
      widgets.set(id, { ...body, config: tidied(body.config) });
      return Promise.resolve();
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
      return answer({ title, kind: body.kind, config });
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
      return answer(undefined);
    },
  };
  return { widgets, kept, heard, writes };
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
    const id = "w1";
    await history.add(id, metric("Total"), "Add");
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

  it("undoes a create and an edit, then redoes them on the same widget", async () => {
    const { widgets, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => true });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    await history.add("w1", metric("Total"), "Add");
    const before = widgets.get("w1");
    if (!before) throw new Error("expected a widget");
    await history.edit("w1", before, metric("Changed"), "Edit");

    await stack.undo();
    expect(widgets.get("w1")?.title).toBe("Total");
    await stack.undo();
    expect(widgets.size).toBe(0);

    await stack.redo();
    expect([...widgets.keys()]).toEqual(["w1"]);
    expect(widgets.get("w1")?.title).toBe("Total");
    await stack.redo();
    expect(widgets.get("w1")?.title).toBe("Changed");
  });

  it("goes on from an edit whose answer was lost, and undoes both", async () => {
    const { widgets, heard, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => true });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    await history.add("w1", metric("Total"), "Add");
    const before = await history.widget("w1");
    const draft = (title: string, fn: string) => ({
      ...before,
      title,
      config: { ...before.config, fn },
    });
    const edit = (title: string, fn: string) =>
      history.edit("w1", before, draft(title, fn), "Edit");
    heard.answers = false;
    await expect(edit("Least", "min")).rejects.toThrow("fetch");
    heard.answers = true;
    await edit("Most", "max");
    expect(widgets.get("w1")).toMatchObject({
      title: "Most",
      config: { fn: "max" },
    });
    await stack.undo();
    expect(widgets.get("w1")).toMatchObject({
      title: "Total",
      config: { fn: "sum" },
    });
    // Renamed by someone else since the answer was lost: their name stays,
    // and so does what they drew.
    heard.answers = false;
    await expect(edit("Total", "min")).rejects.toThrow("fetch");
    heard.answers = true;
    const stored = widgets.get("w1") ?? metric("");
    widgets.set("w1", { ...stored, title: "Theirs" });
    await edit("Total", "max");
    expect(widgets.get("w1")).toMatchObject({
      title: "Theirs",
      config: { fn: "max" },
    });
    await stack.undo();
    heard.answers = false;
    await expect(edit("Least", "min")).rejects.toThrow("fetch");
    heard.answers = true;
    // An editor opened on another drawing than the one that was replaced.
    const other = draft("Least", "count_all");
    await expect(
      history.edit("w1", other, draft("Most", "max"), "Edit"),
    ).rejects.toThrow("saved meanwhile");
    widgets.set("w1", { ...metric("Total"), config: { fn: "avg" } });
    await expect(edit("Most", "max")).rejects.toThrow("saved meanwhile");
  });

  it("gives its new name to a widget that the first save never reached", async () => {
    const { widgets, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => true });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    await history.add("w1", metric("Total"), "Add");
    const before = await history.widget("w1");
    const named = { ...before, title: "Renamed" };
    history.setWrites({
      ...writes,
      update: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const edit = (after: typeof before) =>
      history.edit("w1", before, after, "Edit");
    await expect(edit(named)).rejects.toThrow("fetch");
    history.setWrites(writes);
    await edit(named);
    expect(widgets.get("w1")?.title).toBe("Renamed");
  });

  it("goes on from filters whose answer was lost, and undoes both", async () => {
    const { kept, heard, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => true });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    const on = (label: string) => [{ id: "when", label, fields: [] }];
    heard.answers = false;
    await expect(history.filters([], on("First"), "Filters")).rejects.toThrow(
      "fetch",
    );
    heard.answers = true;
    await history.filters([], on("Second"), "Filters");
    expect(kept).toEqual(on("Second"));
    await stack.undo();
    expect(kept).toEqual([]);
  });

  it("lays a recreated widget out with the move that followed its create", async () => {
    const { widgets, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => true });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    const [first, second] = ["w1", "w2"];
    await history.add(first, metric("A"), "Add");
    await history.add(second, metric("B", 3), "Add");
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

    const places = [...widgets].map(([id, { x }]) => ({ id, x }));
    expect(places).toEqual([
      { id: first, x: 3 },
      { id: second, x: 0 },
    ]);
  });

  it("keeps an edit whose undoing failed, and brings a deleted widget back", async () => {
    const { widgets, writes } = memory();
    const stack = new UndoStack(() => undefined, { keepFailed: () => true });
    const history = new DashboardHistory(stack);
    history.setWrites(writes);
    const created = "w1";
    await history.add(created, metric("Total"), "Add");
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
    expect([...widgets.keys()]).toEqual([created]);
    expect(widgets.get(created)?.title).toBe("Total");
    await stack.redo();
    expect(widgets.size).toBe(0);
  });
});
