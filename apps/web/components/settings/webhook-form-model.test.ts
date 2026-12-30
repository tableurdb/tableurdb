import type { FilterGroup } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  draftHeaderRefusal,
  draftHeaders,
  type Hook,
  webhookChanges,
  webhookDraft,
  webhookTyped,
} from "./webhook-form-model";

const fields = new Set(["name", "status"]);
const saved: Hook = {
  id: "01a20eab-d2d2-7a3f-8569-9dc74a139929",
  name: "Orders",
  kind: "http",
  target: "https://hooks.example.org/in",
  events: ["insert", "update"],
  filter: {
    conjunction: "and",
    conditions: [{ column: "status", op: "is", value: "done" }],
  },
  watchColumns: ["status"],
  includeValues: true,
  hasHeaders: true,
  active: true,
  failingSince: null,
  disabledReason: null,
  createdBy: "Ada",
  createdAt: "2026-01-02T03:04:05.000Z",
  filterBroken: false,
  failed: 0,
  waiting: 0,
  formerSignsUntil: null,
};

describe("webhookDraft", () => {
  it("starts a new webhook from the events most want, and no condition", () => {
    expect(webhookDraft(null, fields)).toMatchObject({
      kind: "http",
      target: "",
      events: ["insert", "update", "delete"],
      filter: { conditions: [] },
      keepHeaders: false,
    });
  });

  it("leaves out a condition on a field that went, and keeps one it waits for", () => {
    const draft = webhookDraft(
      {
        ...saved,
        watchColumns: ["status", "gone"],
        filter: {
          conjunction: "or",
          conditions: [
            { column: "gone", op: "is", value: "x" },
            {
              conjunction: "and",
              conditions: [{ column: "gone", op: "is", value: "y" }],
            },
            { column: "name", op: "is", value: "z" },
          ],
        },
      },
      fields,
    );
    expect(draft.watch).toEqual(["status", "gone"]);
    expect(draft.filter).toEqual({
      conjunction: "or",
      conditions: [{ column: "name", op: "is", value: "z" }],
    });
  });
});

describe("webhookChanges", () => {
  const draft = webhookDraft(saved, fields);

  it("sends nothing of a form saved as it was opened", () => {
    expect(webhookChanges(saved, draft)).toEqual({});
  });

  it("sends nothing of events ticked in another order", () => {
    expect(
      webhookChanges(saved, { ...draft, events: ["update", "insert"] }),
    ).toEqual({});
  });

  it("sends a new name alone, which changes nobody's rights", () => {
    expect(webhookChanges(saved, { ...draft, name: " Sales " })).toEqual({
      name: "Sales",
    });
  });

  it("sends each part that changed, and takes off what was emptied", () => {
    expect(
      webhookChanges(saved, {
        ...draft,
        target: "https://other.example.org/in",
        events: ["insert"],
        filter: { conjunction: "and", conditions: [] },
        includeValues: false,
        keepHeaders: false,
      }),
    ).toEqual({
      target: "https://other.example.org/in",
      events: ["insert"],
      watchColumns: null,
      filter: null,
      includeValues: false,
      headers: null,
    });
  });

  it("sends a header typed again, and none for a mail", () => {
    const typed = {
      ...draft,
      keepHeaders: false,
      headerName: " X-Team ",
      headerValue: "ops",
    };
    expect(webhookChanges(saved, typed)).toEqual({
      headers: { "X-Team": "ops" },
    });
    expect(draftHeaders({ ...typed, kind: "smtp" })).toBeUndefined();
  });
});

describe("webhookTyped", () => {
  const opened = webhookDraft(saved, fields);

  it("holds nothing of a form left as it opened", () => {
    expect(webhookTyped(saved, opened, opened)).toBe(false);
    expect(
      webhookTyped(saved, opened, { ...opened, events: ["update", "insert"] }),
    ).toBe(false);
    const blank = webhookDraft(null, fields);
    expect(webhookTyped(null, blank, { ...blank, name: " " })).toBe(false);
  });

  it("holds nothing of a condition whose field went, until one is typed", () => {
    const left = webhookDraft(saved, new Set(["name"]));
    const filter: FilterGroup = {
      conjunction: "and",
      conditions: [{ column: "name", op: "is", value: "Chair" }],
    };
    expect(webhookTyped(saved, left, left)).toBe(false);
    expect(webhookTyped(saved, left, { ...left, filter })).toBe(true);
  });

  it("holds what was typed in a new one, and what changed in another", () => {
    const blank = webhookDraft(null, fields);
    expect(
      webhookTyped(null, blank, { ...blank, target: "https://a.example" }),
    ).toBe(true);
    expect(webhookTyped(saved, opened, { ...opened, keepHeaders: false })).toBe(
      true,
    );
  });
});

describe("draftHeaderRefusal", () => {
  const refused = (headerName: string, headerValue: string, kept = false) =>
    draftHeaderRefusal({
      ...webhookDraft(null, fields),
      kind: "http",
      keepHeaders: kept,
      headerName,
      headerValue,
    });

  it("takes a header of its own, none, and one already kept", () => {
    expect(refused("X-Team", "blue")).toBeNull();
    expect(refused("", "")).toBeNull();
    expect(refused("Host", "", true)).toBeNull();
  });

  it("refuses a value without a name, a name that is not one, and one the instance sets", () => {
    expect(refused("", "blue")).toBe("name");
    expect(refused("X Team", "blue")).toBe("name");
    expect(refused("Content-Type", "text/csv")).toBe("reserved");
  });
});
