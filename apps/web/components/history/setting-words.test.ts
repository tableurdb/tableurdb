import { msg } from "@lingui/core/macro";
import { describe, expect, it } from "vitest";
import type { CatalogBase } from "../../lib/types";
import { listsNamed, settingNames, settingWords } from "./setting-words";

const TASKS = "11111111-1111-4111-8111-111111111111";
const CLIENTS = "22222222-2222-4222-8222-222222222222";
const LINK = "33333333-3333-4333-8333-333333333333";

/** A table as the catalog gives it, of its fields' names and labels. */
const table = (
  id: string,
  name: string,
  columns: Array<[name: string, label: string, id?: string]>,
) => ({
  id,
  name,
  columns: columns.map(([field, label, columnId = `${id}-${field}`]) => ({
    id: columnId,
    name: field,
    label,
  })),
});
const base = {
  id: "shop",
  tables: [
    table(TASKS, "Tasks", [
      ["due_date", "Échéance"],
      ["title", "Titre"],
    ]),
    table(CLIENTS, "Clients", [
      ["title", "Civilité"],
      ["town", "Ville"],
      ["due_date", "Paiement"],
      ["client", "Client", LINK],
    ]),
  ],
} as unknown as Pick<CatalogBase, "id" | "tables">;

const words = (tableId: string | undefined) =>
  settingWords(
    settingNames([base], tableId),
    (word) => word.message ?? "",
    (type) => `<${type}>`,
  );

describe("settingNames", () => {
  it("gives a table's own labels, and another's when one alone holds them", () => {
    const { fields, ids } = settingNames([base], TASKS);
    expect(fields.get("title")).toBe("Titre");
    expect(fields.get("town")).toBe("Ville");
    expect(ids.get(CLIENTS)).toBe("Clients");
    expect(ids.get(LINK)).toBe("Client");
  });

  it("names the fields of a base's tables that one of them alone holds", () => {
    const { fields, ids } = settingNames([base], undefined, "shop");
    expect(fields.get("town")).toBe("Ville");
    expect(fields.has("title")).toBe(false);
    expect(ids.get(CLIENTS)).toBe("Clients");
    expect(settingNames([base], undefined, "another").ids.size).toBe(0);
  });

  it("names nothing of a table the person does not see", () => {
    const { fields, ids } = settingNames([base], "another");
    expect([...fields, ...ids]).toEqual([]);
  });
});

describe("settingWords", () => {
  it("says where a setting is, its fields by their labels", () => {
    const { place } = words(TASKS);
    expect(place(["1", "values", "due_date"])).toBe("1 › Values › Échéance");
    expect(place(["aggregations", "town"])).toBe("Totals › Ville");
    expect(place(["timeZone"])).toBe("Time zone");
  });

  it("names a field by the table its settings are about, and none it does not see", () => {
    const { place, value } = words(TASKS);
    const at = ["2", "values", "due_date"];
    expect(place(at, CLIENTS)).toBe("2 › Values › Paiement");
    expect(place(at, "another")).toBe("2 › Values › due_date");
    expect(value(["1", "key"], "title", CLIENTS)).toBe("Civilité");
  });

  it("says a value in words: a kind, a choice, a yes, a name", () => {
    const { value } = words(TASKS);
    expect(value(["trigger", "type"], "schedule")).toBe("<schedule>");
    expect(value(["trigger", "every"], "day")).toBe("Every day");
    expect(value(["trigger", "weekday"], "1")).toBe("Monday");
    expect(value(["trigger", "every"], "workday")).toBe("Monday to Friday");
    expect(value(["enabled"], "true")).toBe("Yes");
    expect(value(["config", "hideEmptyStacks"], "false")).toBe("No");
    expect(value(["config", "aggregations", "town"], "sum")).toBe("Sum");
    expect(value(["actions", "1", "tableId"], CLIENTS)).toBe("Clients");
    expect(value(["config", "sort", "1", "column"], "due_date")).toBe(
      "Échéance",
    );
    expect(value(["watchColumns", "2"], "title")).toBe("Titre");
    // A timeline's scale as its bar names it, a calendar's by its own word.
    expect(value(["config", "timelineScale"], "week")).toBe("Quarter");
    expect(value(["config", "calendarScale"], "week")).toBe("Week");
    expect(value(["events", "1"], "update")).toBe("Change");
  });

  it("says a formula with its fields by their labels", () => {
    const { value } = words(TASKS);
    expect(value(["config", "expr"], '{due_date} > "{title}"')).toBe(
      '{Échéance} > "{title}"',
    );
    expect(value(["config", "expr"], "{gone} + 1")).toBe("{gone} + 1");
  });

  it("says one key by what holds it", () => {
    const { place } = words(TASKS);
    expect(place(["format"])).toBe("Format rules");
    expect(place(["date", "format"])).toBe("Date format › Format");
    expect(place(["1", "value", "minutes"])).toBe("1 › Value › Minutes");
    expect(place(["1", "values", "minutes"])).toBe("1 › Values › minutes");
    // A dashboard's filter bears a name of the program's own.
    expect(place(["1", "filters", "ab12", "choice", "checked"])).toBe(
      "1 › Filters › Choice › Checked",
    );
  });

  it("names a field's setting as the editor of its type does", () => {
    const of = (fieldType: string) =>
      settingWords(
        { ...settingNames([base], TASKS), fieldType },
        (word) => word.message ?? "",
        (type) => type,
      );
    expect(of("date").place(["min"])).toBe("Earliest");
    expect(of("datetime").place(["max"])).toBe("Latest");
    expect(of("number").place(["min"])).toBe("Smallest value");
    expect(of("single_line_text").place(["appearance"])).toBe("Display");
    expect(of("long_text").value(["richText"], "true")).toBe(
      "Formatted text (Markdown)",
    );
    expect(of("rollup").place(["fn"])).toBe("Aggregation");
    expect(of("button").place(["button", "label"])).toBe(
      "Button › Button text",
    );
    // A condition on the rows a rollup reads names its own parts.
    expect(of("rollup").place(["filter", "conditions", "1", "value"])).toBe(
      "Only the linked rows that match › Conditions › 1 › Value",
    );
  });

  // The same word is said of a thing verified, which other languages tell apart.
  it("calls a box checked as the dashboard's filter does", () => {
    const { place } = settingWords(
      settingNames([base], TASKS),
      (word) => word.id,
      (type) => type,
    );
    expect(place(["checked"])).toBe(
      msg({ message: "Checked", context: "a box" }).id,
    );
  });

  it("leaves what a person wrote as they wrote it", () => {
    const { value } = words(TASKS);
    expect(value(["actions", "1", "message"], "true")).toBe("true");
    expect(value(["actions", "1", "values", "due_date"], "title")).toBe(
      "title",
    );
    expect(value(["name"], "title")).toBe("title");
    expect(value(["config", "goalName"], "title")).toBe("title");
    // An option a change is waited for from, though a field bears its name.
    expect(value(["trigger", "before", "1"], "title")).toBe("title");
  });

  it("says what a call proves itself with, and the header it is read in", () => {
    const words = settingWords(
      settingNames([base], TASKS),
      (word) => word.message ?? "",
      (type) => `an action: ${type}`,
    );
    const at = (key: string) => ["trigger", "proof", key];
    expect(words.value(at("type"), "body_signed")).toBe(
      "A signature of its body, in a header",
    );
    // The same words elsewhere, and what whoever set it typed.
    expect(words.value(["trigger", "type"], "signed")).toBe(
      "an action: signed",
    );
    expect(words.value(at("header"), "title")).toBe("title");
    expect(words.value(at("type"), "later")).toBe("later");
    expect(words.place(at("header")).split(" › ").slice(1)).toEqual([
      "What a call proves itself with",
      "HTTP header",
    ]);
    expect(words.place(["actions", "0", "fields", "0", "header"])).toMatch(
      /Column of the file$/,
    );
  });

  it("says a default's rule in the words of its field's type", () => {
    const value = (fieldType: string | undefined, text: string) =>
      settingWords(
        { ...settingNames([base], TASKS), fieldType },
        (word) => word.message ?? "",
        (type) => type,
      ).value(["config", "defaultValue"], text);
    expect(value("date", "today")).toBe("The day the row is added");
    expect(value("datetime", "now")).toBe("The moment the row is added");
    expect(value("user", "me")).toBe("Whoever adds the row");
    // The same words, typed in a field of text.
    expect(value("text", "today")).toBe("today");
    expect(value(undefined, "me")).toBe("me");
  });

  it("leaves what it does not know as the trail kept it", () => {
    const { place, value } = words(undefined);
    expect(place(["constructor", "later_key"])).toBe("constructor › later_key");
    expect(value(["config", "constructor"], "toString")).toBe("toString");
    expect(value(["actions", "1", "tableId"], CLIENTS)).toBe(CLIENTS);
    expect(place(["1", "values", "gone"])).toBe("1 › Values › gone");
  });
});

describe("listsNamed", () => {
  const part = (path: string[], table?: string) => ({
    path,
    before: "",
    after: "",
    ...(table === undefined ? {} : { table }),
  });

  it("gives the tables whose lists hold what is named by its identifier", () => {
    const changes = [
      { parts: [part(["1", "viewId"]), part(["2", "viewId"], CLIENTS)] },
      { parts: [part(["3", "actions", "1", "automationId"], CLIENTS)] },
      { parts: [part(["4", "dashboardId"]), part(["5", "dashboardId"])] },
    ];
    expect(listsNamed(changes, TASKS)).toEqual({
      views: [TASKS, CLIENTS],
      automations: [CLIENTS],
      dashboards: [TASKS],
    });
  });

  it("asks for none when none is named", () => {
    const none = { views: [], automations: [], dashboards: [] };
    expect(
      listsNamed([{ parts: [part(["1", "subject"])] }, {}], TASKS),
    ).toEqual(none);
    expect(listsNamed([{ parts: [part(["viewId"])] }], undefined)).toEqual(
      none,
    );
  });
});
