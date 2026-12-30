import type { AutomationAction } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  offerAfter,
  offerInLoop,
  type Offer,
  valuesOffered,
} from "./offered-values";

const column = (name: string, label = name) =>
  ({ name, label, fieldType: "text" }) as unknown as CatalogColumn;
const offer: Offer = {
  columns: [column("title", "Title"), column("state", "State")],
  keys: ["record_id", "today"],
  before: [],
  tried: [
    { key: "response_id", value: "42" },
    { key: "script_total", value: "7" },
    { key: "response", value: '{"id":42}' },
  ],
};
const call = {
  type: "call_webhook",
  url: "https://hooks.example.org/in",
} satisfies AutomationAction;
const keys = (from: Offer) => valuesOffered(from).map(({ key }) => key);

describe("the values a text is offered", () => {
  it("are the fields by their label, then what the run knows", () => {
    expect(valuesOffered(offer)).toEqual([
      { key: "title", field: "Title" },
      { key: "state", field: "State" },
      { key: "record_id" },
      { key: "today" },
    ]);
  });

  it("take what the actions before it give, with what the last trial showed", () => {
    expect(valuesOffered(offerAfter(offer, [call])).slice(2, -2)).toEqual([
      { key: "http_status" },
      { key: "response", value: '{"id":42}' },
      { key: "response_id", value: "42" },
    ]);
    expect(
      keys(
        offerAfter(offer, [
          { type: "run_script", code: "" },
          { type: "create_record", tableId: "t", values: {} },
          { type: "make_link", viewId: "v", days: 1 },
          { type: "read_dashboard", dashboardId: "d" },
        ]),
      ).slice(2, -2),
    ).toEqual([
      "created_record_id",
      "created_record_url",
      "dashboard_text",
      "form_link",
      "script_total",
    ]);
  });

  it("keep what came before a list of actions, for those inside it", () => {
    const inside = offerAfter(offerAfter(offer, [call]), [
      { type: "make_link", viewId: "v", days: 1 },
    ]);
    expect(keys(inside)).toEqual(
      expect.arrayContaining(["response_id", "form_link"]),
    );
  });

  it("leave out what an action set aside would give", () => {
    expect(keys(offerAfter(offer, [{ ...call, aside: true }]))).toEqual(
      keys(offer),
    );
  });

  it("leave out what ended with each row of a loop", () => {
    const loop = {
      type: "for_each" as const,
      tableId: "t",
      limit: 5,
      actions: [{ type: "create_record" as const, tableId: "t", values: {} }],
    };
    expect(keys(offerAfter(offer, [loop]))).toEqual(keys(offer));
    // The row made before the loop is still the last one.
    expect(keys(offerAfter(offer, [...loop.actions, loop]))).toContain(
      "created_record_id",
    );
  });

  it("put a loop's own fields first, and a field before a key of its name", () => {
    const inside = offerInLoop(
      offer,
      [column("note", "Note"), column("title", "Its title"), column("today")],
      ["record_url"],
    );
    expect(valuesOffered(inside)).toEqual([
      { key: "note", field: "Note" },
      { key: "title", field: "Its title" },
      { key: "today", field: "today" },
      { key: "state", field: "State" },
      { key: "record_url" },
      { key: "record_id" },
    ]);
  });
});
