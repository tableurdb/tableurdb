import { describe, expect, it, vi } from "vitest";
import { hasUnsentChanges } from "../../lib/unsent-changes";
import {
  joined,
  patchOf,
  readKey,
  saveQueue,
  textsOf,
  withoutSaved,
} from "./view-patch";

describe("the texts typed of a change to a form", () => {
  it("are found wherever they are in it, and nothing that is chosen is", () => {
    const shown = {
      form: {
        title: "Cakes",
        fields: [
          { column: "name" },
          { column: "title" },
          { section: "s1", title: "You" },
        ],
        endings: [{ ending: "e1", successMessage: "Bye" }],
      },
    };
    const { form } = patchOf(
      {
        form: {
          title: "Cakes",
          description: "Order by noon",
          submitLabel: "Order",
          redirectUrl: "https://example.org/done",
          maxAnswers: 20,
          fields: [
            { column: "name", label: "Who you are", required: true },
            {
              column: "title",
              description: "As on your card",
              showIf: {
                conjunction: "and",
                conditions: [{ column: "name", op: "is", value: "Ada" }],
              },
            },
            { section: "s1", title: "You", text: "All of it is kept" },
          ],
          endings: [{ ending: "e1", successMessage: "See you" }],
        },
      },
      shown,
    );
    expect(textsOf(form).sort()).toEqual([
      "All of it is kept",
      "As on your card",
      "Order",
      "Order by noon",
      "See you",
      "Who you are",
      "https://example.org/done",
    ]);
  });

  it("are none where one is taken away, or the form is not what changes", () => {
    expect(textsOf({ title: null, fields: { order: ["b", "a"] } })).toEqual([]);
    expect(textsOf(undefined)).toEqual([]);
  });
});

describe("a change of a setting that holds several", () => {
  const shown = {
    form: { title: "Cakes", submitLabel: "Order" },
    columnWidths: { name: 200 },
    hiddenFields: ["note"],
  };

  it("is the parts that differ from those shown, and nothing when none does", () => {
    expect(
      patchOf(
        {
          form: { ...shown.form, title: "Pies", submitLabel: undefined },
          columnWidths: { name: 200, note: 90 },
          hiddenFields: ["amount"],
          rowHeight: "tall",
        },
        shown,
      ),
    ).toEqual({
      form: { title: "Pies", submitLabel: null },
      columnWidths: { note: 90 },
      hiddenFields: { note: null, amount: true },
      rowHeight: "tall",
    });
    expect(patchOf({ form: { ...shown.form } }, shown)).toEqual({});
    // Taken away whole, it is the parts seen that go.
    expect(patchOf({ hiddenFields: null, filter: null }, shown)).toEqual({
      hiddenFields: { note: null },
      filter: null,
    });
  });

  it("follows another one part by part, and waits part by part", () => {
    const both = joined(
      { form: { title: "Pies" }, rowHeight: "tall" },
      { form: { title: "Tarts", submitLabel: null }, rowHeight: "short" },
    );
    expect(both).toEqual({
      form: { title: "Tarts", submitLabel: null },
      rowHeight: "short",
    });
    expect(
      withoutSaved(both, { form: { title: "Pies", submitLabel: null } }),
    ).toEqual({ form: { title: "Tarts" }, rowHeight: "short" });
    expect(withoutSaved(both, both)).toEqual({});
  });
});

describe("a view's settings saved one after another", () => {
  it("drops a setting once its own save is stored, and keeps a newer one", () => {
    const first = [{ column: "name", direction: "asc" as const }];
    const second = [{ column: "status", direction: "asc" as const }];
    const local = { groupBy: second, rowHeight: "tall" as const };
    // The first save answers after the second change: its value is gone.
    expect(withoutSaved(local, { groupBy: first })).toEqual(local);
    expect(withoutSaved(local, { groupBy: second })).toEqual({
      rowHeight: "tall",
    });
  });

  it("stores saves in the order they were asked, past a failed one", async () => {
    const queue = saveQueue();
    const stored: string[] = [];
    const slow = (name: string, ms: number) => () =>
      new Promise<string>((resolve) =>
        setTimeout(() => {
          stored.push(name);
          resolve(name);
        }, ms),
      );
    const failed = queue(() => Promise.reject(new Error("refused")));
    const first = queue(slow("name", 20));
    const second = queue(slow("status", 1));
    await expect(failed).rejects.toThrow("refused");
    await expect(Promise.all([first, second])).resolves.toEqual([
      "name",
      "status",
    ]);
    expect(stored).toEqual(["name", "status"]);
  });

  it("holds the page while a save waits for its turn, not once it is sent", async () => {
    const queue = saveQueue();
    const sent: string[] = [];
    let answer = () => {};
    const first = queue(() => {
      sent.push("name");
      return new Promise<void>((resolve) => {
        answer = resolve;
      });
    });
    const second = queue(() => {
      sent.push("status");
      return Promise.resolve();
    });
    // Both wait for their turn: leaving now would send neither.
    expect(hasUnsentChanges()).toBe(true);
    await vi.waitFor(() => {
      expect(sent).toEqual(["name"]);
    });
    // The first is on its way, which the browser finishes; the second
    // still waits for it.
    expect(hasUnsentChanges()).toBe(true);
    answer();
    await Promise.all([first, second]);
    expect(sent).toEqual(["name", "status"]);
    expect(hasUnsentChanges()).toBe(false);
  });

  it("lets the page go once every save is sent, even one that failed", async () => {
    const queue = saveQueue();
    const refused = queue(() => {
      throw new Error("refused");
    });
    const failed = queue(() => Promise.reject(new Error("offline")));
    await expect(refused).rejects.toThrow("refused");
    await expect(failed).rejects.toThrow("offline");
    expect(hasUnsentChanges()).toBe(false);
  });

  it("gives a read one key whatever the order of its settings' keys", () => {
    const local = {
      filter: {
        conjunction: "and",
        conditions: [{ op: "is", column: "status", value: "Done" }],
      },
      sort: [{ direction: "desc", column: "name" }],
    };
    const stored = {
      sort: [{ column: "name", direction: "desc" }],
      filter: {
        conditions: [{ column: "status", op: "is", value: "Done" }],
        conjunction: "and",
      },
    };
    expect(readKey(local)).toBe(readKey(stored));
  });

  it("tells reads apart when a setting differs", () => {
    expect(readKey({ sort: [{ column: "name", direction: "asc" }] })).not.toBe(
      readKey({ sort: [{ column: "name", direction: "desc" }] }),
    );
    // The order of a list is the order of the sort.
    expect(readKey({ sort: [{ column: "a" }, { column: "b" }] })).not.toBe(
      readKey({ sort: [{ column: "b" }, { column: "a" }] }),
    );
    expect(readKey({ filter: undefined })).toBe(readKey({}));
  });
});
