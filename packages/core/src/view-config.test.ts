import { describe, expect, it } from "vitest";
import { MAX_TABLE_FIELDS } from "./limits";
import { MAX_FILTER_CONDITIONS, type FilterGroup } from "./filter";
import {
  applyViewConfigPatch,
  filterNamesGone,
  feedsOtherwise,
  forgetColumnInConfig,
  keepUnreadable,
  REMOVED_FIELD,
  storedFilter,
  unreadableKeys,
  partialSettings,
  viewConfigShown,
  viewConfigToRead,
  viewFilter,
  filterWithin,
  formFields,
  type FormItem,
  formWindow,
  formWindowNeverOpens,
  MAX_CORRECTION_DAYS,
  MAX_FORM_ANSWERS,
  MAX_FORM_ENDINGS,
  MAX_FORM_SECTIONS,
  keepUnseenParts,
  keptFormFields,
  normalizeViewConfig,
  pageSettingsSchema,
  type ViewConfig,
  viewConfigForReader,
  type ViewConfigPatch,
  viewConfigPatchSchema,
  viewConfigSchema,
  viewConfigWithin,
  withRequiredFormFields,
  pruneViewConfig,
  viewConfigColumns,
  withPageSettings,
  stripColumnFromConfig,
} from "./view-config";

describe("normalizeViewConfig", () => {
  it("maps pre-v2 keys and drops invalid values", () => {
    const config = normalizeViewConfig(
      {
        filters: [{ column: "status", op: "eq", value: "Open" }],
        hiddenColumns: ["notes"],
        groupColumn: "status",
        dateColumn: "due",
        rowHeight: "giant",
        frozenColumns: 2,
      },
      "grid",
    );
    expect(config).toEqual({
      filter: {
        conjunction: "and",
        conditions: [{ column: "status", op: "is", value: "Open" }],
      },
      hiddenFields: ["notes"],
      stackColumn: "status",
      groupBy: [{ column: "status", direction: "asc" }],
      startColumn: "due",
      frozenColumns: 2,
    });
    expect(normalizeViewConfig(null)).toEqual({});
  });

  it("takes a setting of now before the one it replaced, and null for none", () => {
    const old = {
      hiddenColumns: ["a"],
      groupColumn: "a",
      dateColumn: "a",
    };
    const now = {
      hiddenFields: ["b"],
      stackColumn: "b",
      startColumn: "b",
      groupBy: [{ column: "b", direction: "desc" }],
    };
    expect(normalizeViewConfig({ ...old, ...now }, "grid")).toEqual(now);
    // Set to null, a setting says there is none: the older one is read.
    expect(
      normalizeViewConfig(
        { ...old, hiddenFields: null, stackColumn: null, search: null },
        "kanban",
      ),
    ).toEqual({ hiddenFields: ["a"], stackColumn: "a", startColumn: "a" });
    expect(normalizeViewConfig({ filters: [] })).toEqual({});
  });

  it("applies an older filter and the one of now together", () => {
    const filter: FilterGroup = {
      conjunction: "and",
      conditions: [{ column: "region", op: "is", value: "north" }],
    };
    const config = normalizeViewConfig({
      filters: [{ column: "status", op: "eq", value: "Open" }],
      filter,
    });
    expect(viewConfigColumns(config).sort()).toEqual(["region", "status"]);
    expect(normalizeViewConfig({ filters: [], filter })).toEqual({ filter });
  });

  it("keeps folded kanban stacks and a description, and drops bad ones", () => {
    expect(
      normalizeViewConfig({
        collapsedStacks: ["Done", ""],
        description: "  Tickets ouverts cette semaine  ",
      }),
    ).toEqual({
      collapsedStacks: ["Done", ""],
      description: "Tickets ouverts cette semaine",
    });
    expect(
      normalizeViewConfig({
        collapsedStacks: "Done",
        description: "x".repeat(1_001),
      }),
    ).toEqual({});
  });

  it("patches with null removal and lists referenced columns", () => {
    const next = applyViewConfigPatch(
      { rowHeight: "tall", frozenColumns: 1 },
      { rowHeight: null, frozenColumns: 2 },
    );
    expect(next).toEqual({ frozenColumns: 2 });
    expect(
      viewConfigColumns({
        sort: [{ column: "a", direction: "asc" }],
        filter: {
          conjunction: "and",
          conditions: [
            {
              conjunction: "or",
              conditions: [{ column: "b", op: "is_empty" }],
            },
          ],
        },
        stackColumn: "c",
      }).sort(),
    ).toEqual(["a", "b", "c"]);
  });

  describe("of a setting that holds several", () => {
    const stored: ViewConfig = {
      form: { title: "Cakes", submitLabel: "Order" },
      columnWidths: { name: 200, note: 90 },
      aggregations: { amount: "sum" },
      hiddenFields: ["note"],
      collapsedStacks: ["Done", "__proto__"],
    };
    /** What a request sends, as it is read. */
    const patch = (sent: string) =>
      applyViewConfigPatch(
        stored,
        viewConfigPatchSchema.parse(JSON.parse(sent)),
      );

    it("changes the parts it names and leaves the others", () => {
      expect(
        patch(`{
          "form": { "title": "Pies", "submitLabel": null, "maxAnswers": 3 },
          "columnWidths": { "note": null, "amount": 120 },
          "aggregations": { "name": "count_all" },
          "hiddenFields": { "amount": true, "note": null },
          "collapsedStacks": { "To do": true }
        }`),
      ).toEqual({
        form: { title: "Pies", maxAnswers: 3 },
        columnWidths: { name: 200, amount: 120 },
        aggregations: { amount: "sum", name: "count_all" },
        hiddenFields: ["amount"],
        collapsedStacks: ["Done", "__proto__", "To do"],
      });
    });

    describe("a list of a form, by its items", () => {
      const asked = (fields: unknown, change: object) =>
        applyViewConfigPatch(
          { form: { title: "Cakes", fields } } as ViewConfig,
          viewConfigPatchSchema.parse({ form: { fields: change } }),
        ).form;
      const list = [
        { column: "name", label: "Name" },
        { section: "s1", title: "Who" },
        { column: "mail", label: "Mail", required: true },
      ];

      it("changes what it names of each, and leaves the others", () => {
        expect(
          asked(list, {
            items: {
              mail: { label: "Your mail", required: null },
              "section:s1": { text: "You" },
            },
          }),
        ).toEqual({
          title: "Cakes",
          fields: [
            list[0],
            { section: "s1", title: "Who", text: "You" },
            { column: "mail", label: "Your mail" },
          ],
        });
      });

      it("adds one at the end, and puts them in the order asked, one it does not name kept where it followed", () => {
        const added = { items: { age: { column: "age" } } };
        expect(asked(list, added)?.fields?.at(-1)).toEqual({ column: "age" });
        expect(
          asked(list, { ...added, order: ["age", "mail", "name", "gone"] })
            ?.fields,
        ).toEqual([{ column: "age" }, list[2], list[0], list[1]]);
      });

      it("takes one out, and brings none back by a change of it", () => {
        expect(
          asked(list, {
            items: {
              "section:s1": null,
              age: { label: "Age" },
              // Nor does one pass for another.
              note: { column: "secret" },
            },
          })?.fields,
        ).toEqual([list[0], list[2]]);
        expect(asked(list.slice(0, 1), { items: { name: null } })).toEqual({
          title: "Cakes",
        });
      });

      it("refuses what is no part of an item", () => {
        for (const change of [
          { items: { mail: { colour: "red" } } },
          { items: { mail: { title: "Who", label: "Mail" } } },
          { items: { mail: { label: 3 } } },
          { items: {}, sort: [] },
        ]) {
          expect(
            viewConfigPatchSchema.safeParse({ form: { fields: change } })
              .success,
          ).toBe(false);
        }
      });
    });

    it("holds none once its last part is gone, or it is taken away whole", () => {
      const next = patch(`{
        "form": { "title": null, "submitLabel": null },
        "aggregations": { "amount": null },
        "columnWidths": null,
        "hiddenFields": ["amount", "name"]
      }`);
      expect(next).toEqual({
        hiddenFields: ["amount", "name"],
        collapsedStacks: stored.collapsedStacks,
      });
    });

    it("refuses a part that is none of its own, or a value it does not take", () => {
      for (const sent of [
        { form: { colour: "red" } },
        { form: { maxAnswers: 0 } },
        { columnWidths: { name: 3 } },
        { hiddenFields: { name: false } },
      ]) {
        expect(viewConfigPatchSchema.safeParse(sent).success).toBe(false);
      }
    });

    it("keeps what its author is not shown, and no condition twice", () => {
      const config: ViewConfig = {
        hiddenFields: ["secret", "note"],
        form: {
          title: "Cakes",
          fields: [
            { column: "name" },
            {
              column: "note",
              showIf: {
                conjunction: "and",
                conditions: [
                  { column: "name", op: "is_not_empty" },
                  { column: "gone", op: "is_empty" },
                ],
              },
            },
            { column: "secret" },
          ],
        },
      };
      const unseen = {
        hidden: new Set(["secret"]),
        trashed: new Set(["gone"]),
        fields: ["name", "note", "secret", "gone"],
      };
      const change = {
        form: { title: "Pies" },
        hiddenFields: { note: null, secret: null },
      };
      const sent = applyViewConfigPatch(
        config,
        change,
        viewConfigShown(
          config,
          new Set(["name", "note", "secret"]),
          unseen.hidden,
        ),
      );
      expect(
        keepUnseenParts(config, sent, unseen, Object.keys(change)),
      ).toEqual({
        hiddenFields: ["secret"],
        form: { ...config.form, title: "Pies" },
      });
    });
  });

  const on = (column: string): FilterGroup => ({
    conjunction: "and",
    conditions: [{ column, op: "is_empty" }],
  });

  it("names every field a setting holds, a form's conditions included", () => {
    // Each must name a field that exists, or one made later under its name
    // would take it up.
    expect(
      viewConfigColumns(
        normalizeViewConfig({
          groupBy: [{ column: "g", direction: "asc" }],
          color: {
            mode: "select",
            column: "c",
            rules: [{ color: "red", filter: on("r") }],
          },
          cardFields: ["k"],
          form: { fields: [{ column: "f", showIf: on("s") }] },
        }),
      ).sort(),
    ).toEqual(["c", "f", "g", "k", "r", "s"]);
  });

  it("says a filter is gone when it names a field outside those known", () => {
    const known = new Set(["a", "b"]);
    expect(filterNamesGone(on("a"), known)).toBe(false);
    expect(filterNamesGone(on("x"), known)).toBe(true);
    expect(
      filterNamesGone(
        { conjunction: "and", conditions: [...on("a").conditions, on("x")] },
        known,
      ),
    ).toBe(true);
    expect(filterNamesGone(undefined, known)).toBe(false);
  });

  it("strips one field from every setting and leaves the others", () => {
    const config = normalizeViewConfig({
      filter: {
        conjunction: "and",
        conditions: [
          { conjunction: "or", conditions: [...on("b").conditions] },
          ...on("a").conditions,
        ],
      },
      groupBy: [
        { column: "a", direction: "asc" },
        { column: "b", direction: "desc" },
      ],
      aggregations: { a: "sum", b: "count_filled" },
      color: {
        mode: "rules",
        rules: [
          { color: "red", filter: on("a") },
          { color: "blue", filter: on("b") },
        ],
      },
    });
    expect(stripColumnFromConfig(config, "a")).toEqual({
      // A group left holding one group reads as that group.
      filter: { conjunction: "or", conditions: on("b").conditions },
      groupBy: [{ column: "b", direction: "desc" }],
      aggregations: { b: "count_filled" },
      color: { mode: "rules", rules: [{ color: "blue", filter: on("b") }] },
    });
    expect(stripColumnFromConfig({ filter: on("a") }, "a")).toEqual({});
  });
});

describe("a copy that lacks some fields", () => {
  const known = new Set(["kept", "other"]);

  it("marks the conditions on them, at any depth, and keeps the others", () => {
    expect(
      filterWithin(
        {
          conjunction: "and",
          conditions: [
            { column: "gone", op: "is", value: "a" },
            {
              conjunction: "or",
              conditions: [
                { column: "left", op: "is_empty" },
                { column: "kept", op: "is_empty" },
              ],
            },
          ],
        },
        known,
      ),
    ).toEqual({
      conjunction: "and",
      conditions: [
        { column: REMOVED_FIELD, op: "is", value: "a" },
        {
          conjunction: "or",
          conditions: [
            { column: REMOVED_FIELD, op: "is_empty" },
            { column: "kept", op: "is_empty" },
          ],
        },
      ],
    });
  });

  it("forgets them in a view's settings, its display included", () => {
    expect(
      viewConfigWithin(
        {
          filter: {
            conjunction: "and",
            conditions: [
              { column: "gone", op: "is_empty" },
              { column: REMOVED_FIELD, op: "is_empty" },
            ],
          },
          sort: [
            { column: "gone", direction: "asc" },
            { column: "kept", direction: "desc" },
          ],
          fieldOrder: ["gone", "kept", "left"],
          hiddenFields: ["left", "other"],
          stackColumn: "gone",
        },
        known,
      ),
    ).toEqual({
      filter: {
        conjunction: "and",
        conditions: [
          { column: REMOVED_FIELD, op: "is_empty" },
          { column: REMOVED_FIELD, op: "is_empty" },
        ],
      },
      sort: [{ column: "kept", direction: "desc" }],
      fieldOrder: ["kept"],
      hiddenFields: ["other"],
    });
  });

  it("leaves as it is what names none of them", () => {
    const config: ViewConfig = {
      sort: [{ column: "kept", direction: "asc" }],
      hiddenFields: ["other"],
    };
    expect(viewConfigWithin(config, known)).toBe(config);
  });
});

describe("feedsOtherwise", () => {
  const day: ViewConfig = { startColumn: "day" };

  it("says when a calendar's feed tells other rows, days or names", () => {
    for (const more of [
      { startColumn: "due" },
      { endColumn: "due" },
      { titleColumn: "code" },
      { filtersDisabled: true },
      {
        filter: {
          conjunction: "and" as const,
          conditions: [{ column: "code", op: "is_empty" as const }],
        },
      },
    ]) {
      expect(feedsOtherwise(day, { ...day, ...more })).toBe(true);
    }
  });

  it("says nothing of how the calendar is drawn", () => {
    expect(
      feedsOtherwise(day, {
        ...day,
        calendarScale: "week",
        colorColumn: "code",
        hiddenFields: ["code"],
      }),
    ).toBe(false);
  });
});

describe("forgetColumnInConfig", () => {
  it("drops every reference to a deleted field, but marks its conditions", () => {
    const next = forgetColumnInConfig(
      {
        filter: {
          conjunction: "and",
          conditions: [
            { column: "gone", op: "is_empty" },
            {
              conjunction: "or",
              conditions: [{ column: "gone", op: "is_not_empty" }],
            },
            { column: "kept", op: "is_empty" },
          ],
        },
        sort: [{ column: "gone", direction: "asc" }],
        hiddenFields: ["gone", "kept"],
        stackColumn: "gone",
      },
      "gone",
    );
    expect(next).toEqual({
      // Dropped from an "and", a condition would let through what it held
      // back: the view shows no row until its filter is saved without it.
      filter: {
        conjunction: "and",
        conditions: [
          { column: REMOVED_FIELD, op: "is_empty" },
          {
            conjunction: "or",
            conditions: [{ column: REMOVED_FIELD, op: "is_not_empty" }],
          },
          { column: "kept", op: "is_empty" },
        ],
      },
      sort: [],
      hiddenFields: ["kept"],
    });
    expect(filterNamesGone(next.filter, new Set(["kept"]))).toBe(true);
  });

  it("leaves its mark where nothing else is to take a field's place", () => {
    const calendar: ViewConfig = {
      startColumn: "day",
      endColumn: "day",
      titleColumn: "code",
    };
    expect(forgetColumnInConfig(calendar, "day")).toEqual({
      startColumn: REMOVED_FIELD,
      titleColumn: "code",
    });
    expect(viewConfigWithin(calendar, new Set(["day"]))).toEqual({
      ...calendar,
      titleColumn: REMOVED_FIELD,
    });
    // A form that names no field asks them all: the last one it named stays.
    const form = (...fields: string[]): ViewConfig => ({
      form: { fields: fields.map((column) => ({ column })) },
    });
    expect(forgetColumnInConfig(form("note"), "note")).toEqual(
      form(REMOVED_FIELD),
    );
    expect(forgetColumnInConfig(form("note", "city"), "note")).toEqual(
      form("city"),
    );
    expect(forgetColumnInConfig(form(), "note")).toEqual(form());
    // In the trash, it is read so too, and its author is shown it: saved as
    // it is shown, the form still asks none, until it lists another.
    expect(pruneViewConfig(form("note"), new Set(["city"]))).toEqual(
      form(REMOVED_FIELD),
    );
    const save = (fields: ViewConfig, trashed: string[]) =>
      keepUnseenParts(
        form(trashed[0] ?? REMOVED_FIELD),
        fields,
        {
          hidden: new Set(),
          trashed: new Set(trashed),
          fields: ["city"],
        },
        ["form"],
      );
    const titled = (config: ViewConfig): ViewConfig => ({
      form: { ...config.form, title: "Ask" },
    });
    expect(save(titled(form(REMOVED_FIELD)), [])).toEqual(
      titled(form(REMOVED_FIELD)),
    );
    expect(save(titled(form(REMOVED_FIELD)), ["note"])).toEqual(
      titled(form("note")),
    );
    expect(save(form(REMOVED_FIELD, "city"), [])).toEqual(form("city"));
    // A reader is told of no field for it.
    expect(
      pruneViewConfig(forgetColumnInConfig(calendar, "day"), new Set(["code"])),
    ).toEqual({ titleColumn: "code" });
  });

  it("marks a form field's condition on a deleted field, and keeps the mark as a read prunes", () => {
    const onKind = (column: string) => ({
      conjunction: "and" as const,
      conditions: [{ column, op: "is" as const, value: "other" }],
    });
    const next = forgetColumnInConfig(
      {
        form: {
          fields: [
            { column: "kind" },
            { column: "detail", showIf: onKind("kind") },
            { column: "note", showIf: onKind("title") },
          ],
        },
      },
      "kind",
    );
    // Dropped, the condition would show the field to every answer.
    expect(next.form?.fields).toEqual([
      { column: "detail", showIf: onKind(REMOVED_FIELD) },
      { column: "note", showIf: onKind("title") },
    ]);
    expect(
      pruneViewConfig(next, new Set(["detail", "note", "title"])).form?.fields,
    ).toEqual(next.form?.fields);
  });
});

describe("a narrowing setting that no longer reads", () => {
  const broken = {
    conjunction: "and",
    conditions: [{ column: "region", op: "is_like", value: "north" }],
  };

  it("is kept apart, never dropped, and an arranging one is dropped", () => {
    const config = normalizeViewConfig({
      filter: broken,
      hiddenFields: "salary",
      form: { fields: "all" },
      rowHeight: "giant",
      search: 42,
    });
    expect(config).toEqual({
      unreadable: {
        filter: broken,
        hiddenFields: "salary",
        form: { fields: "all" },
      },
    });
    expect(unreadableKeys(config)).toEqual(["filter", "hiddenFields", "form"]);
    // Stored so, it reads the same again.
    expect(normalizeViewConfig(JSON.parse(JSON.stringify(config)))).toEqual(
      config,
    );
    // An older filter that no longer reads is kept apart as well.
    expect(
      normalizeViewConfig({ filters: [{ column: "a", op: "near" }] })
        .unreadable,
    ).toEqual({ filter: [{ column: "a", op: "near" }] });
  });

  it("stays closed through other saves when one of two filters does not read", () => {
    const filter: FilterGroup = {
      conjunction: "and",
      conditions: [{ column: "region", op: "is", value: "north" }],
    };
    const older = [{ column: "status", op: "eq", value: "Open" }];
    for (const raw of [
      { filter, filters: [{ column: "salary", op: "near" }] },
      { filter: broken, filters: older },
    ]) {
      let config = normalizeViewConfig(raw);
      // Both are held as they were stored: neither is lost, nor read alone.
      const held = { filter: raw.filter, filters: raw.filters };
      for (let save = 0; save < 3; save += 1) {
        expect(config.filter).toBeUndefined();
        expect(config.unreadable).toEqual({ filter: held });
        expect(() => viewFilter(config)).toThrow(
          expect.objectContaining({ code: "invalid_filter" }),
        );
        const saved = applyViewConfigPatch(config, { rowHeight: "tall" });
        config = normalizeViewConfig(JSON.parse(JSON.stringify(saved)));
      }
      // Set again by someone who may, it is the one they set.
      expect(
        normalizeViewConfig(applyViewConfigPatch(config, { filter })),
      ).toEqual({ filter, rowHeight: "tall" });
    }
  });

  it("is a filter refused, never no filter, unless the view sets its filters aside", () => {
    const config = normalizeViewConfig({ filter: broken });
    expect(() => storedFilter(config)).toThrow(
      expect.objectContaining({ code: "invalid_filter" }),
    );
    expect(() => viewFilter(config)).toThrow(
      expect.objectContaining({ code: "invalid_filter" }),
    );
    expect(viewFilter({ ...config, filtersDisabled: true })).toBeUndefined();
    expect(() => storedFilter({ ...config, filtersDisabled: true })).toThrow(
      expect.objectContaining({ code: "invalid_filter" }),
    );
  });

  it("goes once the setting is saved again, and stays through other saves", () => {
    const stored = normalizeViewConfig({ filter: broken, hiddenFields: 3 });
    const filter: FilterGroup = {
      conjunction: "and",
      conditions: [{ column: "region", op: "is", value: "north" }],
    };
    expect(applyViewConfigPatch(stored, { filter }).unreadable).toEqual({
      hiddenFields: 3,
    });
    expect(
      applyViewConfigPatch(stored, { filter: null, hiddenFields: null })
        .unreadable,
    ).toBeUndefined();
    expect(
      applyViewConfigPatch(stored, { rowHeight: "tall" }).unreadable,
    ).toEqual(stored.unreadable);
    // A whole configuration saved without the setting keeps it apart: the
    // person saving could not see it. Named, it replaces it.
    expect(
      keepUnreadable(stored, { rowHeight: "tall" }, ["rowHeight"]).unreadable,
    ).toEqual(stored.unreadable);
    expect(keepUnreadable(stored, { filter }, ["filter", "rowHeight"])).toEqual(
      { filter, unreadable: { hiddenFields: 3 } },
    );
  });

  it("is applied whole by a read, even naming a field in the trash", () => {
    const filter: FilterGroup = {
      conjunction: "and",
      conditions: [
        { column: "notes", op: "is_empty" },
        { column: "status", op: "is", value: "Open" },
      ],
    };
    const read = viewConfigToRead(
      { filter, sort: [{ column: "notes", direction: "asc" }] },
      new Set(["status"]),
    );
    expect(read).toEqual({ filter, sort: [] });
  });

  it("is named to whoever reads the view, its value told to no one", () => {
    const filter: FilterGroup = {
      conjunction: "and",
      conditions: [
        { column: "notes", op: "is_empty" },
        { column: "status", op: "is", value: "Open" },
      ],
    };
    const known = new Set(["status"]);
    expect(viewConfigShown({ filter }, known, new Set())).toEqual({
      filter: {
        conjunction: "and",
        conditions: [{ column: "status", op: "is", value: "Open" }],
      },
      unreadable: ["filter"],
    });
    const shown = viewConfigShown(
      normalizeViewConfig({ filter: broken, hiddenFields: ["status"] }),
      known,
      new Set(),
    );
    expect(shown).toEqual({ hiddenFields: ["status"], unreadable: ["filter"] });
    expect(viewConfigShown({ filter }, undefined, new Set())).toEqual({
      filter,
    });
  });

  it("names what a reader is shown in part, a field hidden from them or gone", () => {
    const config: ViewConfig = {
      filter: {
        conjunction: "and",
        conditions: [
          { column: "status", op: "is", value: "Open" },
          { column: "score", op: "gt", value: 5 },
        ],
      },
      sort: [{ column: "score", direction: "asc" }],
      hiddenFields: ["status"],
      rowHeight: "tall",
    };
    const fields = new Set(["status", "score"]);
    const short = (known: Set<string>, hidden: Set<string>) =>
      partialSettings(config, viewConfigShown(config, known, hidden));
    expect(short(fields, new Set())).toEqual([]);
    expect(short(fields, new Set(["score"]))).toEqual(["filter", "sort"]);
    expect(short(new Set(["status"]), new Set())).toEqual(["filter", "sort"]);
    expect(short(fields, new Set(["status"]))).toEqual([
      "filter",
      "hiddenFields",
    ]);
    // What no longer reads at all is said elsewhere (`unreadable`).
    const broken = normalizeViewConfig({ hiddenFields: 3, rowHeight: "tall" });
    expect(
      partialSettings(broken, viewConfigShown(broken, fields, new Set())),
    ).toEqual([]);
  });

  it("is set aside by a page that holds its own choice of rows", () => {
    const stored = normalizeViewConfig({ filter: broken, hiddenFields: 3 });
    const filter: FilterGroup = {
      conjunction: "and",
      conditions: [{ column: "region", op: "is", value: "north" }],
    };
    expect(withPageSettings(stored, { rows: { filter } })).toEqual({
      filter,
      unreadable: { hiddenFields: 3 },
    });
  });
});

describe("a timeline's link to draw dependencies by (ROADMAP 10)", () => {
  it("is kept by a timeline, named among its fields, and dropped with its field", async () => {
    const { stripColumnFromConfig } = await import("./view-config");
    const config = normalizeViewConfig(
      { startColumn: "starts", dependencyColumn: "after" },
      "timeline",
    );
    expect(config).toEqual({
      startColumn: "starts",
      dependencyColumn: "after",
    });
    expect(viewConfigColumns(config).sort()).toEqual(["after", "starts"]);
    expect(stripColumnFromConfig(config, "after")).toEqual({
      startColumn: "starts",
    });
    expect(applyViewConfigPatch(config, { dependencyColumn: null })).toEqual({
      startColumn: "starts",
    });
  });

  it("is no field's name unless it is one", () => {
    expect(
      normalizeViewConfig({ dependencyColumn: "not a name" }, "timeline"),
    ).toEqual({});
  });
});

describe("a list's link to nest by", () => {
  it("is kept by a list view, and named among its fields", async () => {
    const { viewTypeSchema } = await import("./view-config");
    expect(viewTypeSchema.parse("list")).toBe("list");
    const config = normalizeViewConfig(
      { parentColumn: "parent", titleColumn: "name" },
      "list",
    );
    expect(config).toEqual({ parentColumn: "parent", titleColumn: "name" });
    expect(viewConfigColumns(config).sort()).toEqual(["name", "parent"]);
    // Chosen again, or left to the table's first such link.
    expect(applyViewConfigPatch(config, { parentColumn: "manager" })).toEqual({
      parentColumn: "manager",
      titleColumn: "name",
    });
    expect(applyViewConfigPatch(config, { parentColumn: null })).toEqual({
      titleColumn: "name",
    });
    // Empty, the list does not nest: unset would take the first link again.
    expect(applyViewConfigPatch(config, { parentColumn: "" })).toEqual({
      parentColumn: "",
      titleColumn: "name",
    });
    expect(
      normalizeViewConfig({ parentColumn: "", titleColumn: "name" }, "list"),
    ).toEqual({ parentColumn: "", titleColumn: "name" });
  });

  it("is none once its field is gone, and not the table's first", () => {
    const config = normalizeViewConfig(
      { parentColumn: "parent", titleColumn: "name" },
      "list",
    );
    const none = { parentColumn: "", titleColumn: "name" };
    // In the trash or hidden from who reads, which the stored settings keep.
    expect(pruneViewConfig(config, new Set(["name"]))).toEqual(none);
    expect(viewConfigForReader(config, new Set(["parent"]))).toEqual(none);
    expect(forgetColumnInConfig(config, "parent")).toEqual(none);
    expect(pruneViewConfig(config, new Set(["name", "parent"]))).toBe(config);
  });

  it("is no field's name unless it is one", () => {
    expect(normalizeViewConfig({ parentColumn: "not a name" }, "list")).toEqual(
      {},
    );
  });
});

describe("pruneViewConfig", () => {
  const config = normalizeViewConfig({
    filter: {
      conjunction: "and",
      conditions: [
        { column: "statut", op: "is", value: "Ouvert" },
        { column: "gone", op: "is_empty" },
      ],
    },
    sort: [{ column: "gone", direction: "asc" }],
    fieldOrder: ["nom", "gone", "statut"],
    hiddenFields: ["gone"],
    columnWidths: { gone: 200, nom: 120 },
    stackColumn: "gone",
  });

  it("drops every reference to a column the view cannot see", () => {
    const pruned = pruneViewConfig(config, new Set(["nom", "statut"]));
    expect(viewConfigColumns(pruned)).not.toContain("gone");
    expect(pruned.fieldOrder).toEqual(["nom", "statut"]);
    expect(pruned.hiddenFields).toEqual([]);
    expect(pruned.columnWidths).toEqual({ nom: 120 });
    expect(pruned.stackColumn).toBeUndefined();
    expect(pruned.filter?.conditions).toHaveLength(1);
  });

  it("takes several fields out at once as it does one after the other", () => {
    const config = normalizeViewConfig({
      filter: {
        conjunction: "and",
        conditions: [
          { column: "a", op: "is", value: "1" },
          {
            conjunction: "or",
            conditions: [
              { column: "b", op: "is", value: "2" },
              { column: "c", op: "is", value: "3" },
            ],
          },
        ],
      },
      sort: [
        { column: "a", direction: "asc" },
        { column: "c", direction: "desc" },
      ],
      fieldOrder: ["a", "b", "c"],
      columnWidths: { a: 100, c: 200 },
      color: { mode: "select", column: "b" },
      stackColumn: "a",
      form: {
        fields: [
          {
            column: "c",
            showIf: {
              conjunction: "and",
              conditions: [{ column: "a", op: "is", value: "1" }],
            },
          },
          { column: "b" },
        ],
      },
    });
    const left = pruneViewConfig(config, new Set(["c"]));
    expect(left).toEqual(
      stripColumnFromConfig(stripColumnFromConfig(config, "a"), "b"),
    );
    expect(viewConfigColumns(left)).toEqual(["c"]);
    expect(left).toMatchObject({
      filter: {
        conjunction: "or",
        conditions: [{ column: "c", op: "is", value: "3" }],
      },
      fieldOrder: ["c"],
      columnWidths: { c: 200 },
      color: { mode: "none" },
    });
  });

  it("leaves a config that only names known columns as it was", () => {
    const pruned = pruneViewConfig(config, new Set(["nom", "statut", "gone"]));
    expect(pruned).toEqual(config);
  });
});

describe("a view saved while a field is in the trash", () => {
  const trashed = new Set(["notes"]);
  const fields = ["name", "status", "due"];
  const unseen = { hidden: new Set<string>(), trashed, fields };
  const stored = normalizeViewConfig({
    fieldOrder: ["name", "notes", "status", "due"],
    hiddenFields: ["notes"],
    columnWidths: { name: 200, notes: 320 },
    aggregations: { notes: "count_filled" },
    sort: [
      { column: "notes", direction: "desc" },
      { column: "name", direction: "asc" },
    ],
    filter: {
      conjunction: "and",
      conditions: [
        { column: "status", op: "is", value: "Done" },
        { column: "notes", op: "is_not_empty" },
      ],
    },
    form: {
      title: "Ask",
      fields: [{ column: "name" }, { column: "notes", required: true }],
    },
  });

  it("keeps a trashed field's place and settings in what a person saved", () => {
    // What a person saved, having seen the view without "notes".
    const saw = pruneViewConfig(stored, new Set(fields));
    const change: ViewConfigPatch = {
      fieldOrder: ["due", "name", "status"],
      hiddenFields: null,
      columnWidths: { name: 240 },
      aggregations: null,
      sort: [{ column: "status", direction: "asc" }],
      filter: {
        conjunction: "or",
        conditions: [{ column: "status", op: "is", value: "To do" }],
      },
      form: { title: "Ask again", fields: [{ column: "status" }] },
    };
    const saved = applyViewConfigPatch(stored, change, saw);
    const kept = keepUnseenParts(stored, saved, unseen, [
      "fieldOrder",
      "hiddenFields",
      "columnWidths",
      "aggregations",
      "sort",
      "filter",
      "form",
    ]);
    expect(kept.fieldOrder).toEqual(["due", "name", "notes", "status"]);
    expect(kept.hiddenFields).toEqual(["notes"]);
    expect(kept.columnWidths).toEqual({ name: 240, notes: 320 });
    expect(kept.aggregations).toEqual({ notes: "count_filled" });
    expect(kept.sort).toEqual([
      { column: "notes", direction: "desc" },
      { column: "status", direction: "asc" },
    ]);
    // A filter is saved as it was seen: a condition on a field in the
    // trash keeps the view from showing any row, and saving the filter
    // without it is how a person lets the view show rows again.
    expect(kept.filter).toEqual(saved.filter);
    expect(kept.form).toEqual({
      title: "Ask again",
      fields: [{ column: "notes", required: true }, { column: "status" }],
    });
    // Without the field in the trash, the person sees what they saved.
    const seen = pruneViewConfig(kept, new Set(["name", "status", "due"]));
    expect(seen.fieldOrder).toEqual(saved.fieldOrder);
    expect(seen.hiddenFields).toEqual([]);
    expect(seen.columnWidths).toEqual(saved.columnWidths);
    expect(seen.sort).toEqual(saved.sort);
    expect(seen.filter).toEqual(saved.filter);
    expect(formFields(seen.form?.fields).map((field) => field.column)).toEqual([
      "status",
    ]);
  });

  it("leaves what was not saved, and fields that are not in the trash", () => {
    const saved = applyViewConfigPatch(stored, {
      fieldOrder: ["status", "name", "due"],
    });
    const none = {
      hidden: new Set<string>(),
      trashed: new Set<string>(),
      fields,
    };
    expect(keepUnseenParts(stored, saved, none, ["fieldOrder"])).toBe(saved);
    const taller = applyViewConfigPatch(stored, { rowHeight: "tall" });
    expect(keepUnseenParts(stored, taller, unseen, ["rowHeight"])).toEqual({
      ...stored,
      rowHeight: "tall",
    });
    // A whole configuration saved keeps them in every setting.
    const whole = keepUnseenParts(stored, { rowHeight: "tall" }, unseen, "all");
    expect(whole.hiddenFields).toEqual(["notes"]);
    expect(whole.columnWidths).toEqual({ notes: 320 });
    // Saved twice, nothing is put back twice.
    const twice = keepUnseenParts(
      stored,
      keepUnseenParts(stored, saved, unseen, ["fieldOrder", "filter"]),
      unseen,
      ["fieldOrder", "filter"],
    );
    expect(twice.fieldOrder).toEqual(["status", "name", "notes", "due"]);
    expect(twice.filter?.conditions).toHaveLength(2);
  });

  it("refuses a save that would show a field the view hides", () => {
    // The field in the trash is hidden: past the limit with it, the list
    // was kept without it, and the field came back shown.
    const full = Array.from(
      { length: MAX_TABLE_FIELDS },
      (_, index) => `f${String(index)}`,
    );
    expect(() =>
      keepUnseenParts(
        stored,
        applyViewConfigPatch(stored, { hiddenFields: full }),
        unseen,
        ["hiddenFields"],
      ),
    ).toThrow(expect.objectContaining({ code: "invalid_view" }));
    const fits = full.slice(1);
    expect(
      keepUnseenParts(
        stored,
        applyViewConfigPatch(stored, { hiddenFields: fits }),
        unseen,
        ["hiddenFields"],
      ).hiddenFields,
    ).toEqual(["notes", ...fits]);
  });

  it("drops what no longer fits a setting's limits", () => {
    const full = Array.from({ length: 10 }, (_, index) => ({
      column: `f${String(index)}`,
      direction: "asc" as const,
    }));
    const saved = applyViewConfigPatch(stored, { sort: full });
    expect(keepUnseenParts(stored, saved, unseen, ["sort"]).sort).toEqual(full);
  });
  const onNotes = { column: "notes", op: "is_not_empty" } as const;
  const onStatus = { column: "status", op: "is", value: "Done" } as const;
  const painted = normalizeViewConfig({
    color: {
      mode: "rules",
      rules: [
        { color: "red", filter: { conjunction: "and", conditions: [onNotes] } },
        {
          color: "blue",
          filter: { conjunction: "and", conditions: [onStatus, onNotes] },
        },
        {
          color: "green",
          filter: { conjunction: "and", conditions: [onStatus] },
        },
      ],
    },
    form: {
      fields: [
        { column: "name" },
        {
          column: "status",
          showIf: { conjunction: "and", conditions: [onNotes] },
        },
        {
          column: "due",
          showIf: { conjunction: "or", conditions: [onStatus, onNotes] },
        },
      ],
    },
  });

  it("keeps a field's colour rules and form conditions for its return", () => {
    const seen = pruneViewConfig(painted, new Set(["name", "status", "due"]));
    expect(JSON.stringify(seen)).not.toContain("notes");
    // A colour added, a label changed: saved as the person sees them.
    const sent = applyViewConfigPatch(seen, {
      color: {
        mode: "rules",
        rules: [
          ...(seen.color?.rules ?? []),
          {
            color: "gray",
            filter: { conjunction: "and", conditions: [onStatus] },
          },
        ],
      },
      form: {
        fields: formFields(seen.form?.fields).map((field) =>
          field.column === "name" ? { ...field, label: "Who" } : field,
        ),
      },
    });
    const kept = keepUnseenParts(painted, sent, unseen, ["color", "form"]);
    expect(kept.color).toEqual({
      mode: "rules",
      rules: [...(painted.color?.rules ?? []), sent.color?.rules?.[2]],
    });
    expect(kept.form?.fields).toEqual([
      { column: "name", label: "Who" },
      ...(painted.form?.fields ?? []).slice(1),
    ]);
    // Without the field in the trash, the person sees what they saved.
    const again = pruneViewConfig(kept, new Set(["name", "status", "due"]));
    expect(again.color).toEqual(sent.color);
    expect(again.form).toEqual(sent.form);
  });

  it("lets go of a rule or a condition the person removed", () => {
    const seen = pruneViewConfig(painted, new Set(["name", "status", "due"]));
    // The rule that also read "notes" was removed, and so was what "due"
    // showed of its condition.
    const sent = applyViewConfigPatch(seen, {
      color: {
        mode: "rules",
        rules: (seen.color?.rules ?? []).filter(
          (rule) => rule.color !== "blue",
        ),
      },
      form: {
        fields: formFields(seen.form?.fields).map((field) =>
          field.column === "due" ? { column: "due" } : field,
        ),
      },
    });
    const kept = keepUnseenParts(painted, sent, unseen, ["color", "form"]);
    expect(kept.color?.rules?.map((rule) => rule.color)).toEqual([
      "red",
      "green",
    ]);
    // What the person could not see of the condition stays with its field.
    expect(
      formFields(kept.form?.fields).find((f) => f.column === "due")?.showIf,
    ).toEqual({
      conjunction: "or",
      conditions: [onNotes],
    });
    // Colours removed altogether, with nothing in the trash left to keep.
    const plain = normalizeViewConfig({
      color: { mode: "rules", rules: [painted.color?.rules?.[2]] },
    });
    expect(
      keepUnseenParts(plain, { color: undefined }, unseen, ["color"]).color,
    ).toBeUndefined();
  });

  it("keeps a colour by a field in the trash until another is chosen", () => {
    const bySelect = normalizeViewConfig({
      color: { mode: "select", column: "notes" },
    });
    const seen = pruneViewConfig(bySelect, new Set(["name", "status"]));
    expect(seen.color).toEqual({ mode: "none" });
    expect(keepUnseenParts(bySelect, seen, unseen, ["color"]).color).toEqual({
      mode: "select",
      column: "notes",
    });
    expect(
      keepUnseenParts(
        bySelect,
        { color: { mode: "select", column: "status" } },
        unseen,
        ["color"],
      ).color,
    ).toEqual({ mode: "select", column: "status" });
  });

  it("keeps what a field hidden from the saver and one in the trash share", () => {
    const both = normalizeViewConfig({
      color: {
        mode: "rules",
        rules: [
          {
            color: "red",
            filter: {
              conjunction: "and",
              conditions: [
                onStatus,
                onNotes,
                { column: "pay", op: "gt", value: 9 },
              ],
            },
          },
        ],
      },
    });
    const hidden = new Set(["pay"]);
    const seen = viewConfigForReader(
      pruneViewConfig(both, new Set(["status", "pay"])),
      hidden,
    );
    expect(seen.color?.rules?.[0]?.filter.conditions).toEqual([onStatus]);
    const sent = applyViewConfigPatch(seen, { rowHeight: "tall" });
    const kept = keepUnseenParts(
      both,
      { ...sent, color: seen.color },
      { hidden, trashed, fields },
      ["color", "rowHeight"],
    );
    expect(kept.color).toEqual(both.color);
  });

  it("keeps a hidden field's condition in its group, not the trashed one's", () => {
    const onPay = { column: "pay", op: "gt", value: 9 } as const;
    const onName = { column: "name", op: "is", value: "Ada" } as const;
    const either = normalizeViewConfig({
      filter: {
        conjunction: "or",
        conditions: [
          { conjunction: "and", conditions: [onStatus, onPay, onNotes] },
          onName,
        ],
      },
    });
    const hidden = new Set(["pay"]);
    const seen = viewConfigForReader(
      pruneViewConfig(either, new Set(["name", "status", "pay"])),
      hidden,
    );
    expect(seen.filter).toEqual({
      conjunction: "or",
      conditions: [{ conjunction: "and", conditions: [onStatus] }, onName],
    });
    // The person changes the other alternative, and leaves the group.
    const other = { column: "name", op: "is", value: "Grace" } as const;
    const kept = keepUnseenParts(
      either,
      {
        filter: {
          conjunction: "or",
          conditions: [seen.filter?.conditions[0] ?? onStatus, other],
        },
      },
      { hidden, trashed, fields },
      ["filter"],
    );
    // The hidden condition stays where it narrowed; the trashed one goes,
    // as it does from every filter saved while its field is in the trash.
    expect(kept.filter).toEqual({
      conjunction: "or",
      conditions: [
        { conjunction: "and", conditions: [onStatus, onPay] },
        other,
      ],
    });
  });
});

describe("the sections of a form", () => {
  const kept = (fields: unknown[]) =>
    viewConfigSchema.safeParse({ form: { fields } }).data?.form?.fields;
  const on = (column: string) => ({
    conjunction: "and" as const,
    conditions: [{ column, op: "is" as const, value: "x" }],
  });

  it("stand among its fields, each under a name of its own", () => {
    const fields = [
      { column: "name" },
      { section: "a1", title: "Who", text: "Two\nlines", page: true },
      { column: "city" },
      { section: "b2", showIf: on("name") },
    ];
    expect(kept(fields)).toEqual(fields);
    expect(kept([{ section: "a1" }, { section: "a1" }])).toBeUndefined();
    expect(kept([{ section: "A 1" }])).toBeUndefined();
    expect(kept([{ section: "a1", column: "name" }])).toBeUndefined();
    const many = (count: number) =>
      Array.from({ length: count }, (_, at) => ({ section: `s${String(at)}` }));
    expect(kept(many(MAX_FORM_SECTIONS))).toHaveLength(MAX_FORM_SECTIONS);
    expect(kept(many(MAX_FORM_SECTIONS + 1))).toBeUndefined();
  });

  it("stay when a field goes, their condition held once it is for good", () => {
    const config: ViewConfig = {
      form: {
        fields: [
          { column: "name" },
          { section: "a1", title: "More", showIf: on("name") },
          { column: "city" },
        ],
      },
    };
    expect(viewConfigColumns(config)).toEqual(["name", "city"]);
    expect(forgetColumnInConfig(config, "name").form?.fields).toEqual([
      { section: "a1", title: "More", showIf: on(REMOVED_FIELD) },
      { column: "city" },
    ]);
    expect(stripColumnFromConfig(config, "city").form?.fields).toEqual([
      { column: "name" },
      { section: "a1", title: "More", showIf: on("name") },
    ]);
  });

  it("keep what someone cannot see of their condition, and their place", () => {
    const stored: ViewConfig = {
      form: {
        fields: [
          { column: "salary" },
          { section: "a1", showIf: on("salary") },
          { column: "name" },
        ],
      },
    };
    const sent: ViewConfig = {
      form: { fields: [{ section: "a1", title: "Pay" }, { column: "name" }] },
    };
    expect(
      keepUnseenParts(
        stored,
        sent,
        {
          hidden: new Set(["salary"]),
          trashed: new Set(),
          fields: ["salary", "name"],
        },
        ["form"],
      ).form?.fields,
    ).toEqual([
      { column: "salary" },
      { section: "a1", title: "Pay", showIf: on("salary") },
      { column: "name" },
    ]);
  });

  it("never hide a field the table requires", () => {
    const hides = { section: "a1", title: "More", showIf: on("name") };
    const last = { section: "b2", showIf: on("name") };
    expect(
      withRequiredFormFields(
        [{ column: "name" }, hides, { column: "due" }, last],
        ["name", "due"],
        ["due"],
      ),
    ).toEqual([
      { column: "name" },
      { section: "a1", title: "More" },
      { column: "due", required: true },
      last,
    ]);
    // The required one is under the next section: this one may hide.
    const parted = [
      { column: "name" },
      hides,
      { column: "city" },
      { section: "c3" },
      { column: "due", required: true },
    ];
    expect(withRequiredFormFields(parted, [], ["due"])).toEqual(parted);
    // One the form does not list is asked before what may be hidden.
    expect(
      withRequiredFormFields(
        [{ column: "name" }, { section: "c3" }, hides, { column: "city" }],
        [],
        ["due"],
      ),
    ).toEqual([
      { column: "name" },
      { section: "c3" },
      { column: "due", required: true },
      hides,
      { column: "city" },
    ]);
  });
});

describe("the endings of a form", () => {
  const kept = (endings: unknown) =>
    viewConfigSchema.safeParse({ form: { endings } }).data?.form?.endings;
  const on = (column: string) => ({
    conjunction: "and" as const,
    conditions: [{ column, op: "is" as const, value: "x" }],
  });

  it("each say something and lead somewhere, under a name of their own", () => {
    const endings = [
      { ending: "a1", showIf: on("name"), successMessage: "Sorry, {{name}}" },
      { ending: "b2", redirectUrl: "https://example.org/pay" },
    ];
    expect(kept(endings)).toEqual(endings);
    expect(kept([{ ending: "a1" }, { ending: "a1" }])).toBeUndefined();
    expect(
      kept([{ ending: "a1", redirectUrl: "http://example.org" }]),
    ).toBeUndefined();
    const many = (count: number) =>
      Array.from({ length: count }, (_, at) => ({ ending: `e${String(at)}` }));
    expect(kept(many(MAX_FORM_ENDINGS))).toHaveLength(MAX_FORM_ENDINGS);
    expect(kept(many(MAX_FORM_ENDINGS + 1))).toBeUndefined();
  });

  it("name fields, and are held once one is deleted for good", () => {
    const config: ViewConfig = {
      form: { endings: [{ ending: "a1", showIf: on("name") }] },
    };
    expect(viewConfigColumns(config)).toEqual(["name"]);
    expect(forgetColumnInConfig(config, "name").form?.endings).toEqual([
      { ending: "a1", showIf: on(REMOVED_FIELD) },
    ]);
  });

  it("are marked, not said to more, while a field they read is away", () => {
    const both = {
      conjunction: "and" as const,
      conditions: [...on("name").conditions, ...on("salary").conditions],
    };
    const stored: ViewConfig = {
      form: { endings: [{ ending: "a1", showIf: both }] },
    };
    const mark = { column: REMOVED_FIELD, op: "is_not_empty" as const };
    const seen = pruneViewConfig(stored, new Set(["name"]));
    expect(seen.form?.endings).toEqual([
      {
        ending: "a1",
        showIf: { ...both, conditions: [...on("name").conditions, mark] },
      },
    ]);
    const unseen = {
      hidden: new Set<string>(),
      trashed: new Set(["salary"]),
      fields: ["salary", "name"],
    };
    const saved = (showIf: FilterGroup | undefined) =>
      keepUnseenParts(
        stored,
        { form: { endings: [{ ending: "a1", ...(showIf && { showIf }) }] } },
        unseen,
        ["form"],
      ).form?.endings?.[0]?.showIf;
    // Sent back as it was read, it is what it was, and holds no mark.
    expect(saved(seen.form?.endings?.[0]?.showIf)).toEqual(both);
    // What they changed of it is kept beside what they did not see.
    const [salary] = on("salary").conditions;
    expect(
      saved({ ...both, conditions: [...on("city").conditions, mark] })
        ?.conditions,
    ).toEqual(expect.arrayContaining([...on("city").conditions, salary]));
    // Taken out whole, it is gone: nobody sees a field in the trash.
    expect(saved(undefined)).toBeUndefined();
    // One deleted for good keeps what was asked of it.
    const deleted: ViewConfig = {
      form: { endings: [{ ending: "a1", showIf: on(REMOVED_FIELD) }] },
    };
    expect(pruneViewConfig(deleted, new Set(["name"])).form?.endings).toEqual(
      deleted.form?.endings,
    );
    // A mark that was stored stays one.
    const lost: ViewConfig = {
      form: {
        endings: [
          {
            ending: "a1",
            showIf: { ...both, conditions: [mark, ...both.conditions] },
          },
        ],
      },
    };
    const again = pruneViewConfig(lost, new Set(["name"]));
    expect(
      keepUnseenParts(lost, again, unseen, ["form"]).form?.endings,
    ).toEqual(lost.form?.endings);
  });

  it("keep what someone cannot see of their condition", () => {
    const stored: ViewConfig = {
      form: {
        endings: [
          { ending: "a1", showIf: on("salary") },
          { ending: "b2", showIf: on("name") },
        ],
      },
    };
    const sent: ViewConfig = {
      form: {
        endings: [
          { ending: "b2", showIf: on("name") },
          { ending: "a1", successMessage: "Noted" },
        ],
      },
    };
    expect(
      keepUnseenParts(
        stored,
        sent,
        {
          hidden: new Set(["salary"]),
          trashed: new Set(),
          fields: ["salary", "name"],
        },
        ["form"],
      ).form?.endings,
    ).toEqual([
      { ending: "b2", showIf: on("name") },
      { ending: "a1", successMessage: "Noted", showIf: on("salary") },
    ]);
  });
});

describe("an ending repaired by someone who does not see all of its condition", () => {
  const on = (column: string) => ({
    column,
    op: "is_not_empty" as const,
  });
  const all = (...conditions: FilterGroup["conditions"]): FilterGroup => ({
    conjunction: "and",
    conditions,
  });
  const any = (...conditions: FilterGroup["conditions"]): FilterGroup => ({
    conjunction: "or",
    conditions,
  });
  const mark = on(REMOVED_FIELD);
  const saved = (
    before: FilterGroup,
    after: FilterGroup | undefined,
    hidden: string[] = [],
  ) =>
    keepUnseenParts(
      { form: { endings: [{ ending: "a1", showIf: before }] } },
      {
        form: {
          title: "Again",
          endings: [{ ending: "a1", ...(after ? { showIf: after } : {}) }],
        },
      },
      {
        hidden: new Set(hidden),
        trashed: new Set(["old", "older"]),
        fields: ["kind", "city", "salary", "old", "older"],
      },
      ["form"],
    ).form?.endings?.[0]?.showIf;

  it("loses what is on a field in the trash, once its mark is taken out", () => {
    const broken = all(on("kind"), on("old"));
    expect(saved(broken, all(on("kind"), mark))).toEqual(broken);
    expect(saved(broken, all(on("kind")))).toEqual(all(on("kind")));
    expect(saved(broken, undefined)).toBeUndefined();
  });

  it("keeps what is on a field hidden from them, and says as much as they left", () => {
    const both = all(on("kind"), on("old"), on("salary"));
    expect(saved(both, all(on("kind"), mark), ["salary"])).toEqual(
      all(on("kind"), on("salary")),
    );
    expect(saved(both, all(on("kind")), ["salary"])).toEqual(
      all(on("kind"), on("salary")),
    );
    // One of two taken out: which, nothing tells. The ending says so still.
    expect(
      saved(all(on("kind"), on("old"), on("older")), all(on("kind"), mark)),
    ).toEqual(all(on("kind"), mark));
    // A mark that was stored is one of those that stay.
    expect(
      saved(
        all(on("kind"), on("old"), mark, on("salary")),
        all(on("kind"), mark, mark),
        ["salary"],
      ),
    ).toEqual(all(on("kind"), mark, on("salary")));
  });

  it("is as it was when it is sent back as it was shown, marks in two groups", () => {
    const before = any(all(on("kind"), on("salary")), all(on("city"), mark));
    const shown = any(all(on("kind"), mark), all(on("city"), mark));
    expect(saved(before, shown, ["salary"])).toEqual(before);
  });
});

describe("a section taken out by someone who does not see all it heads", () => {
  const when = (column: string, value: string) => ({
    conjunction: "and" as const,
    conditions: [{ column, op: "is" as const, value }],
  });
  const stored: ViewConfig = {
    form: {
      fields: [
        { column: "kind" },
        { section: "a1", title: "Money", showIf: when("kind", "Raise") },
        { column: "city" },
        { column: "salary" },
        { column: "bonus", showIf: when("city", "Paris") },
        { section: "b2" },
        { column: "ssn" },
      ],
    },
  };
  const unseen = {
    hidden: new Set(["salary", "bonus", "ssn"]),
    trashed: new Set<string>(),
    fields: ["kind", "city", "salary", "bonus", "ssn"],
  };
  const saved = (fields: FormItem[]) =>
    keepUnseenParts(stored, { form: { fields } }, unseen, ["form"]).form
      ?.fields;

  it("gives its condition to the fields they did not see", () => {
    expect(saved([{ column: "kind" }, { column: "city" }])).toEqual([
      { column: "kind" },
      { column: "city" },
      { column: "salary", showIf: when("kind", "Raise") },
      {
        column: "bonus",
        showIf: {
          conjunction: "and",
          conditions: [when("kind", "Raise"), when("city", "Paris")],
        },
      },
      // One whose section had no condition is asked as it was.
      { column: "ssn" },
    ]);
  });

  it("gives them nothing while it is there", () => {
    const seen = viewConfigForReader(stored, unseen.hidden).form?.fields ?? [];
    expect(saved(seen)).toEqual(stored.form?.fields);
    const renamed = (items: readonly FormItem[]) =>
      items.map((item) =>
        "section" in item && item.section === "a1"
          ? { ...item, title: "Pay" }
          : item,
      );
    expect(saved(renamed(seen))).toEqual(renamed(stored.form?.fields ?? []));
  });

  it("keeps them where they are asked as they were, whatever moves beside them", () => {
    const [kind, money, city, salary, bonus, other, ssn] =
      stored.form?.fields ?? [];
    const as = (...items: Array<FormItem | undefined>) =>
      items.flatMap((item) => (item ? [item] : []));
    // City goes up, out of the section; then the section goes to the end.
    expect(saved(as(kind, city, money, other))).toEqual(
      as(kind, city, money, salary, bonus, other, ssn),
    );
    expect(saved(as(kind, city, other, money))).toEqual(
      as(kind, city, other, ssn, money, salary, bonus),
    );
    // One in the trash is there once, though every field is listed again.
    const listed = keepUnseenParts(
      stored,
      { form: { title: "Again" } },
      { ...unseen, trashed: new Set(["ssn"]), hidden: new Set(["salary"]) },
      ["form"],
    ).form?.fields;
    expect(
      listed?.filter((item) => "column" in item && item.column === "ssn"),
    ).toHaveLength(1);
    // One that no section headed is not taken into the first.
    const first: ViewConfig = {
      form: { fields: as(kind, ssn, money, city) },
    };
    expect(
      keepUnseenParts(first, { form: { fields: as(money, kind) } }, unseen, [
        "form",
      ]).form?.fields,
    ).toEqual(as(ssn, money, kind));
  });

  it("asks them under no other section's condition", () => {
    const person = { section: "c3", showIf: when("kind", "Person") };
    const two: ViewConfig = {
      form: {
        fields: [
          { column: "kind" },
          { section: "a1", showIf: when("kind", "Raise") },
          { column: "city" },
          person,
          { column: "salary" },
        ],
      },
    };
    const left = (two.form?.fields ?? []).slice(0, 3);
    expect(
      keepUnseenParts(two, { form: { fields: left } }, unseen, ["form"]).form
        ?.fields,
    ).toEqual([
      { column: "kind" },
      { column: "salary", showIf: person.showIf },
      ...left.slice(1),
    ]);
  });
});

describe("a form's fields kept once changed as they were drawn", () => {
  const when = {
    conjunction: "and" as const,
    conditions: [{ column: "kind", op: "is" as const, value: "Raise" }],
  };
  const stored: FormItem[] = [
    { column: "kind" },
    { section: "a1", title: "Money", showIf: when },
    { column: "due", showIf: when },
  ];
  const names = ["kind", "due", "city"];
  const drawn = withRequiredFormFields(stored, names, ["due", "city"]);

  it("lose nothing to the table's rules", () => {
    expect(drawn).not.toEqual(stored);
    expect(keptFormFields(drawn, drawn, stored)).toEqual([
      ...stored.slice(0, 3),
      { column: "city" },
    ]);
  });

  it("take what was changed of them", () => {
    const changed = drawn.map((item) =>
      "section" in item
        ? { ...item, title: "Pay" }
        : item.column === "kind"
          ? { ...item, required: true, label: "What" }
          : item,
    );
    expect(keptFormFields(changed, drawn, stored).slice(0, 2)).toEqual([
      { column: "kind", required: true, label: "What" },
      { section: "a1", title: "Pay", showIf: when },
    ]);
    // A section begun since stands as it is, and one taken out stays out.
    expect(
      keptFormFields([{ section: "c3" }, { column: "kind" }], drawn, stored),
    ).toEqual([{ section: "c3" }, { column: "kind" }]);
    expect(keptFormFields([{ column: "kind" }], drawn, undefined)).toEqual([
      { column: "kind" },
    ]);
  });
});

describe("how many answers a form takes", () => {
  const kept = (form: Record<string, unknown>) =>
    viewConfigSchema.safeParse({ form }).data?.form;

  it("is a whole number, from one to its ceiling", () => {
    for (const maxAnswers of [1, 20, MAX_FORM_ANSWERS]) {
      expect(kept({ maxAnswers })).toEqual({ maxAnswers });
    }
    for (const maxAnswers of [0, -1, 1.5, MAX_FORM_ANSWERS + 1, "20", null]) {
      expect(kept({ maxAnswers })).toBeUndefined();
    }
  });

  it("is one from each person, or not", () => {
    for (const correctDays of [1, 7, MAX_CORRECTION_DAYS]) {
      expect(kept({ correctDays })).toEqual({ correctDays });
    }
    for (const correctDays of [0, -1, 1.5, MAX_CORRECTION_DAYS + 1, "7"]) {
      expect(kept({ correctDays })).toBeUndefined();
    }
    expect(kept({ oncePerPerson: true })).toEqual({ oncePerPerson: true });
    expect(kept({ oncePerPerson: "yes" })).toBeUndefined();
  });
});

describe("the time a form takes answers", () => {
  const noon = new Date("2026-11-15T12:00:00Z");

  it("is always, without a first or a last instant", () => {
    expect(formWindow(undefined, noon)).toBe("open");
    expect(formWindow({}, noon)).toBe("open");
  });

  it("starts at its first instant, and ends just before its last", () => {
    const form = {
      openFrom: "2026-11-15T09:00:00Z",
      openUntil: "2026-11-15T18:00:00+02:00",
    };
    expect(formWindow(form, new Date("2026-11-15T08:59:59Z"))).toBe("not_yet");
    expect(formWindow(form, new Date("2026-11-15T09:00:00Z"))).toBe("open");
    expect(formWindow(form, new Date("2026-11-15T15:59:59Z"))).toBe("open");
    // 18:00 at +02:00 is 16:00 UTC: the last instant is no longer open.
    expect(formWindow(form, new Date("2026-11-15T16:00:00Z"))).toBe("ended");
    expect(formWindow({ openFrom: form.openFrom }, noon)).toBe("open");
    expect(formWindow({ openUntil: form.openFrom }, noon)).toBe("ended");
  });

  it("is never, for a window that ends before it starts", () => {
    const form = {
      openFrom: "2026-11-16T09:00:00Z",
      openUntil: "2026-11-14T09:00:00Z",
    };
    // Ended at any time: its link never names a day the form would open.
    expect(formWindow(form, new Date("2026-11-13T00:00:00Z"))).toBe("ended");
    expect(formWindow(form, noon)).toBe("ended");
    expect(formWindow(form, new Date("2026-11-17T00:00:00Z"))).toBe("ended");
    expect(formWindowNeverOpens(form)).toBe(true);
    // The same instant on both sides opens nothing either.
    const instant = { openFrom: form.openFrom, openUntil: form.openFrom };
    expect(formWindowNeverOpens(instant)).toBe(true);
    expect(formWindow(instant, new Date(form.openFrom))).toBe("ended");
    expect(
      formWindowNeverOpens({
        openFrom: form.openUntil,
        openUntil: form.openFrom,
      }),
    ).toBe(false);
    expect(formWindowNeverOpens({ openFrom: form.openFrom })).toBe(false);
    expect(formWindowNeverOpens(undefined)).toBe(false);
  });

  it("is kept with the form, and a save that names no instant is refused", async () => {
    const { viewConfigPatchSchema } = await import("./view-config");
    const kept = normalizeViewConfig(
      {
        form: {
          title: "Survey",
          openFrom: "2026-11-15T09:00:00Z",
          openUntil: "2026-11-14T09:00:00Z",
        },
      },
      "form",
    );
    // An inverted window costs the form nothing of its settings.
    expect(kept.form).toEqual({
      title: "Survey",
      openFrom: "2026-11-15T09:00:00Z",
      openUntil: "2026-11-14T09:00:00Z",
    });
    expect(
      viewConfigPatchSchema.safeParse({
        form: { openFrom: "2026-11-15T09:00:00Z" },
      }).success,
    ).toBe(true);
    for (const openFrom of ["tomorrow", "2026-11-15", "2026-13-40T00:00:00Z"]) {
      expect(
        viewConfigPatchSchema.safeParse({ form: { openFrom } }).success,
      ).toBe(false);
    }
  });
});

describe("withRequiredFormFields", () => {
  it("keeps a form as it is when the table requires nothing", () => {
    const fields = [{ column: "title", hidden: true }];
    expect(withRequiredFormFields(fields, ["title"], [])).toEqual(fields);
  });

  it("puts a field the table requires on the form, required, unconditioned", () => {
    expect(
      withRequiredFormFields(
        [
          { column: "notes", label: "Anything else?" },
          {
            column: "title",
            hidden: true,
            showIf: { conjunction: "and", conditions: [] },
            label: "What is it?",
          },
        ],
        ["title", "notes", "due"],
        ["title", "due"],
      ),
    ).toEqual([
      { column: "notes", label: "Anything else?" },
      { column: "title", label: "What is it?", required: true },
      { column: "due", required: true },
    ]);
  });

  it("keeps a field the table requires shown, its condition on a deleted field gone", () => {
    expect(
      withRequiredFormFields(
        [
          {
            column: "title",
            showIf: {
              conjunction: "and",
              conditions: [{ column: REMOVED_FIELD, op: "is_not_empty" }],
            },
          },
        ],
        ["title"],
        ["title"],
      ),
    ).toEqual([{ column: "title", required: true }]);
  });

  it("lists every field of a form that lists none", () => {
    expect(
      withRequiredFormFields(undefined, ["title", "due"], ["due"]),
    ).toEqual([{ column: "title" }, { column: "due", required: true }]);
  });
});

describe("a view's settings under a reader's field rules", () => {
  const hidden = new Set(["salary"]);
  const fields = ["name", "salary", "team"];
  const unseen = { hidden, trashed: new Set<string>(), fields };
  const nothing = {
    hidden: new Set<string>(),
    trashed: new Set<string>(),
    fields,
  };
  const onSalary = { column: "salary", op: "gt", value: 91234 } as const;
  const onName = { column: "name", op: "is", value: "Ada" } as const;
  const stored = normalizeViewConfig({
    filter: {
      conjunction: "and",
      conditions: [
        onName,
        onSalary,
        { conjunction: "or", conditions: [onSalary, onName] },
      ],
    },
    sort: [
      { column: "salary", direction: "desc" },
      { column: "name", direction: "asc" },
    ],
    groupBy: [{ column: "salary", direction: "asc" }],
    fieldOrder: ["name", "salary", "team"],
    hiddenFields: ["salary"],
    columnWidths: { name: 200, salary: 120 },
    aggregations: { salary: "sum" },
    color: {
      mode: "rules",
      rules: [
        {
          color: "red",
          filter: { conjunction: "and", conditions: [onSalary] },
        },
        {
          color: "blue",
          filter: { conjunction: "and", conditions: [onName, onSalary] },
        },
      ],
    },
    stackColumn: "salary",
    collapsedStacks: ["91234"],
    coverColumn: "salary",
    cardFields: ["name", "salary"],
    form: {
      title: "Ask",
      fields: [
        {
          column: "name",
          showIf: { conjunction: "and", conditions: [onSalary] },
        },
        { column: "salary", label: "Pay", required: true },
      ],
    },
  });

  it("says nothing of a hidden field to the reader", () => {
    const seen = viewConfigForReader(stored, hidden);
    const text = JSON.stringify(seen);
    expect(text).not.toContain("salary");
    expect(text).not.toContain("91234");
    expect(text).not.toContain("Pay");
    expect(seen.fieldOrder).toEqual(["name", "team"]);
    expect(seen.collapsedStacks).toBeUndefined();
  });

  it("gives everything back when nothing is hidden", () => {
    expect(viewConfigForReader(stored, new Set())).toEqual(stored);
    expect(keepUnseenParts(stored, { sort: [] }, nothing, ["sort"])).toEqual({
      sort: [],
    });
  });

  it("lets nobody set aside a filter they do not see whole", () => {
    const save = (config: ViewConfig, of = unseen) => {
      const sent = applyViewConfigPatch(config, { filtersDisabled: true });
      return keepUnseenParts(config, sent, of, ["filtersDisabled"]);
    };
    expect(() => save(stored)).toThrow(
      expect.objectContaining({ code: "access_denied" }),
    );
    expect(save(stored, nothing).filtersDisabled).toBe(true);
    const visible = normalizeViewConfig({
      filter: { conjunction: "and", conditions: [onName] },
    });
    expect(save(visible).filtersDisabled).toBe(true);
    // Already set aside by someone who saw it whole, it stays so.
    const aside = { ...stored, filtersDisabled: true };
    expect(save(aside)).toEqual(aside);
  });

  it("lets nobody who does not see every field set again what no longer reads", () => {
    const closed = normalizeViewConfig({ hiddenFields: 3, rowHeight: "tall" });
    const patch = (key: "hiddenFields" | "rowHeight", of = unseen) =>
      keepUnseenParts(
        closed,
        applyViewConfigPatch(closed, { [key]: null }),
        of,
        [key],
      );
    expect(() => patch("hiddenFields")).toThrow(
      expect.objectContaining({ code: "access_denied" }),
    );
    expect(patch("rowHeight").unreadable).toEqual({ hiddenFields: 3 });
    expect(patch("hiddenFields", nothing)).toEqual({ rowHeight: "tall" });
    // A whole configuration that names it sets it again as well.
    expect(() =>
      keepUnseenParts(closed, { hiddenFields: [] }, unseen, "all"),
    ).toThrow(expect.objectContaining({ code: "access_denied" }));
    expect(() =>
      keepUnseenParts(closed, { rowHeight: "short" }, unseen, "all"),
    ).not.toThrow();
  });

  it("lists the fields the saver sees in a form whose list they empty", () => {
    const save = (form: ViewConfigPatch["form"], of = unseen) =>
      keepUnseenParts(stored, applyViewConfigPatch(stored, { form }), of, [
        "form",
      ]).form;
    const pay = { column: "salary", label: "Pay", required: true };
    for (const form of [null, { fields: null }, { fields: [] }]) {
      expect(save(form)?.fields).toEqual([
        {
          column: "name",
          showIf: { conjunction: "and", conditions: [onSalary] },
        },
        pay,
        { column: "team" },
      ]);
    }
    expect(save(null, nothing)).toBeUndefined();
    // One that asked nothing any more asks those they see, and no more.
    const lost = normalizeViewConfig({
      form: { fields: [{ column: REMOVED_FIELD }] },
    });
    expect(
      keepUnseenParts(lost, { form: { title: "Ask" } }, unseen, "all").form,
    ).toEqual({
      title: "Ask",
      fields: unseen.fields
        .filter((name) => !unseen.hidden.has(name))
        .map((column) => ({ column })),
    });
    // A form that held only what they do not see still holds nothing else.
    const alone = normalizeViewConfig({ form: { fields: [pay] } });
    expect(
      keepUnseenParts(
        alone,
        applyViewConfigPatch(alone, { form: { title: "Ask" } }),
        unseen,
        ["form"],
      ).form,
    ).toEqual({ title: "Ask", fields: [pay] });
  });

  it("keeps a stack's folded values when the stack stays visible", () => {
    const config = normalizeViewConfig({
      stackColumn: "team",
      collapsedStacks: ["North"],
    });
    expect(viewConfigForReader(config, hidden).collapsedStacks).toEqual([
      "North",
    ]);
  });

  it("leaves out folded values that nothing says the field of, and keeps them stored", () => {
    const config = normalizeViewConfig({ collapsedStacks: ["91234"] });
    const seen = viewConfigForReader(config, hidden);
    expect(seen).toEqual({});
    expect(viewConfigForReader(config, new Set()).collapsedStacks).toEqual([
      "91234",
    ]);
    expect(keepUnseenParts(config, seen, unseen, "all")).toEqual(config);
    // Folded by that reader, with the field they see: theirs from then on.
    const folded = applyViewConfigPatch(config, {
      stackColumn: "team",
      collapsedStacks: ["North"],
    });
    expect(
      keepUnseenParts(config, folded, unseen, [
        "stackColumn",
        "collapsedStacks",
      ]),
    ).toEqual({ stackColumn: "team", collapsedStacks: ["North"] });
  });

  it("loses nothing when a reader saves back what they saw", () => {
    const seen = viewConfigForReader(stored, hidden);
    expect(keepUnseenParts(stored, seen, unseen, "all")).toEqual(stored);
  });

  it("keeps every other setting when one is patched", () => {
    const seen = viewConfigForReader(stored, hidden);
    const sent = applyViewConfigPatch(stored, { rowHeight: "tall" });
    const kept = keepUnseenParts(stored, sent, unseen, ["rowHeight"]);
    expect(kept).toEqual({ ...stored, rowHeight: "tall" });
    expect(seen.rowHeight).toBeUndefined();
  });

  it("puts what the reader cannot see back into what they changed", () => {
    const seen = viewConfigForReader(stored, hidden);
    const sent: ViewConfig = {
      ...seen,
      filter: {
        conjunction: "and",
        conditions: [{ column: "team", op: "is", value: "North" }],
      },
      sort: [{ column: "team", direction: "asc" }],
      fieldOrder: ["team", "name"],
      columnWidths: { name: 300 },
      form: {
        title: "Ask again",
        fields: [
          {
            column: "name",
            showIf: {
              conjunction: "and",
              conditions: [{ column: "team", op: "is", value: "North" }],
            },
          },
        ],
      },
    };
    const kept = keepUnseenParts(stored, sent, unseen, "all");
    const conditions = kept.filter?.conditions ?? [];
    expect(conditions).toContainEqual({
      column: "team",
      op: "is",
      value: "North",
    });
    expect(conditions).toContainEqual(onSalary);
    expect(conditions).toContainEqual({
      conjunction: "or",
      conditions: [onSalary],
    });
    expect(conditions).not.toContainEqual(onName);
    expect(kept.sort).toContainEqual({ column: "salary", direction: "desc" });
    expect(kept.fieldOrder).toContain("salary");
    expect(kept.columnWidths).toEqual({ name: 300, salary: 120 });
    expect(kept.aggregations).toEqual({ salary: "sum" });
    expect(kept.stackColumn).toBe("salary");
    expect(kept.coverColumn).toBe("salary");
    expect(kept.color).toEqual(stored.color);
    const salaryField = formFields(kept.form?.fields).find(
      (f) => f.column === "salary",
    );
    expect(salaryField?.label).toBe("Pay");
    const nameField = formFields(kept.form?.fields).find(
      (f) => f.column === "name",
    );
    expect(JSON.stringify(nameField?.showIf)).toContain("salary");
    expect(JSON.stringify(nameField?.showIf)).toContain("team");
  });

  it("keeps an alternative on a hidden field in an either-or filter", () => {
    const either = normalizeViewConfig({
      filter: { conjunction: "or", conditions: [onName, onSalary] },
    });
    const sent: ViewConfig = {
      filter: {
        conjunction: "or",
        conditions: [{ column: "team", op: "is", value: "North" }],
      },
    };
    const kept = keepUnseenParts(either, sent, unseen, ["filter"]);
    expect(kept.filter?.conjunction).toBe("or");
    expect(kept.filter?.conditions).toContainEqual(onSalary);
    expect(kept.filter?.conditions).toContainEqual({
      column: "team",
      op: "is",
      value: "North",
    });
  });

  it("keeps a reader's own group whole in an either-or filter", () => {
    const either = normalizeViewConfig({
      filter: { conjunction: "or", conditions: [onName, onSalary] },
    });
    const onTeam = { column: "team", op: "is", value: "North" } as const;
    const sent: ViewConfig = {
      filter: { conjunction: "and", conditions: [onTeam, onName] },
    };
    // Spread into the "or", each of their conditions would let rows in.
    expect(keepUnseenParts(either, sent, unseen, ["filter"]).filter).toEqual({
      conjunction: "or",
      conditions: [
        { conjunction: "and", conditions: [onTeam, onName] },
        onSalary,
      ],
    });
  });

  describe("with a hidden condition inside one alternative", () => {
    const is = (column: string, value: string) =>
      ({ column, op: "is", value }) as const;
    const all = (...conditions: FilterGroup["conditions"]): FilterGroup => ({
      conjunction: "and",
      conditions,
    });
    const any = (...conditions: FilterGroup["conditions"]): FilterGroup => ({
      conjunction: "or",
      conditions,
    });
    const north = is("team", "North");
    const east = is("team", "East");
    const held = any(all(north, onSalary), onName);
    const save = (from: FilterGroup, filter: FilterGroup | undefined) =>
      keepUnseenParts({ filter: from }, { filter }, unseen, ["filter"]).filter;

    it("keeps it in the alternative they change", () => {
      expect(save(held, any(all(east), onName))).toEqual(
        any(all(east, onSalary), onName),
      );
    });

    it("leaves the alternative whole when they change another", () => {
      expect(save(held, any(all(north), is("name", "Eve")))).toEqual(
        any(all(north, onSalary), is("name", "Eve")),
      );
    });

    it("drops it with the alternative they take out", () => {
      expect(save(held, any(onName))).toEqual(any(onName));
      // An alternative on the hidden field alone stays.
      expect(save(any(any(north, onSalary), onName), any(onName))).toEqual(
        any(onName, any(onSalary)),
      );
    });

    it("keeps it alone when they empty the filter", () => {
      expect(save(held, undefined)).toEqual(any(all(onSalary)));
    });

    it("keeps it when the alternative was all they saw", () => {
      const alone = any(all(north, onSalary), onSalary);
      expect(save(alone, any(east, onName))).toEqual(
        any(all(any(east, onName), onSalary), onSalary),
      );
    });

    it("refuses two alternatives changed for one, not knowing which is which", () => {
      const two = any(all(north, onSalary), all(east, onSalary), onName);
      expect(() => save(two, any(all(is("team", "West")), onName))).toThrow(
        expect.objectContaining({ code: "invalid_view" }),
      );
    });
  });

  it("refuses a filter that no longer fits with what the reader cannot see", () => {
    const sent: ViewConfig = {
      filter: {
        conjunction: "and",
        conditions: Array.from({ length: MAX_FILTER_CONDITIONS }, () => onName),
      },
    };
    // Saved without the hidden conditions, the view would keep fewer rows out.
    expect(() => keepUnseenParts(stored, sent, unseen, ["filter"])).toThrow(
      expect.objectContaining({ code: "invalid_view" }),
    );
  });

  it("takes the reader's filter on a view that had none", () => {
    const plain = normalizeViewConfig({ sort: [] });
    const sent: ViewConfig = {
      filter: { conjunction: "and", conditions: [onName] },
    };
    expect(keepUnseenParts(plain, sent, unseen, ["filter"]).filter).toEqual(
      sent.filter,
    );
  });

  it("takes a setting the reader chose on a field they see", () => {
    const seen = viewConfigForReader(stored, hidden);
    const kept = keepUnseenParts(
      stored,
      { ...seen, stackColumn: "team" },
      unseen,
      ["stackColumn"],
    );
    expect(kept.stackColumn).toBe("team");
  });

  it("drops what a reader names of a field hidden from them", () => {
    const plain = normalizeViewConfig({ sort: [] });
    const kept = keepUnseenParts(
      plain,
      {
        filter: { conjunction: "and", conditions: [onSalary] },
        sort: [{ column: "salary", direction: "asc" }],
        stackColumn: "salary",
        cardFields: ["salary", "name"],
      },
      unseen,
      "all",
    );
    expect(JSON.stringify(kept)).not.toContain("salary");
    expect(kept.cardFields).toEqual(["name"]);
  });
});

describe("withPageSettings (a view printed as it is shown)", () => {
  const stored: ViewConfig = {
    filter: {
      conjunction: "and",
      conditions: [{ column: "status", op: "is", value: "Open" }],
    },
    sort: [{ column: "due", direction: "asc" }],
    hiddenFields: ["notes"],
    rowHeight: "tall",
  };

  it("keeps what is stored when the page holds nothing of its own", () => {
    expect(withPageSettings(stored, undefined)).toEqual(stored);
    expect(withPageSettings(stored, {})).toEqual(stored);
  });

  it("puts each part the page holds in the place of the stored one, whole", () => {
    expect(
      withPageSettings(stored, {
        rows: { sort: [{ column: "due", direction: "desc" }] },
        layout: { fieldOrder: ["due"] },
      }),
    ).toEqual({
      sort: [{ column: "due", direction: "desc" }],
      fieldOrder: ["due"],
      rowHeight: "tall",
    });
  });

  it("puts the page's own format rules in the place of the stored ones", () => {
    const rule = (column: string) => ({
      filter: {
        conjunction: "and" as const,
        conditions: [{ column, op: "is_not_empty" as const }],
      },
      fields: "row" as const,
      style: { bold: true as const },
    });
    const painted: ViewConfig = { ...stored, format: [rule("due")] };
    expect(
      withPageSettings(painted, { paint: { format: [rule("status")] } }),
    ).toEqual({ ...stored, format: [rule("status")] });
    expect(withPageSettings(painted, { paint: {} }).format).toBeUndefined();
    expect(withPageSettings(painted, { layout: {} }).format).toEqual([
      rule("due"),
    ]);
  });

  it("refuses a setting that chooses nothing of the rows or the fields", () => {
    expect(
      pageSettingsSchema.safeParse({ layout: { rowHeight: "tall" } }).success,
    ).toBe(false);
    expect(pageSettingsSchema.safeParse({ search: "x" }).success).toBe(false);
  });
});

describe("format rules of a view", () => {
  const rule = {
    filter: {
      conjunction: "and" as const,
      conditions: [{ column: "tension", op: "gte" as const, value: 14 }],
    },
    fields: ["tension"],
    style: { fill: "red" as const, bold: true as const },
  };

  it("keeps a rule that reads, and drops one with no style", () => {
    expect(normalizeViewConfig({ format: [rule] }).format).toEqual([rule]);
    expect(
      normalizeViewConfig({
        format: [{ ...rule, style: {} }],
      }).format,
    ).toBeUndefined();
  });

  it("stops painting a field deleted for good, and keeps the rule for the others", () => {
    const config: ViewConfig = {
      format: [{ ...rule, fields: ["tension", "note"] }, rule],
    };
    expect(forgetColumnInConfig(config, "note").format).toEqual([rule, rule]);
    const noteAlone: ViewConfig = { format: [{ ...rule, fields: ["note"] }] };
    expect(forgetColumnInConfig(noteAlone, "note").format).toBeUndefined();
  });

  it("drops whole a rule whose condition names a field deleted for good", () => {
    const both = {
      ...rule,
      fields: ["note"],
      filter: {
        conjunction: "and" as const,
        conditions: [
          ...rule.filter.conditions,
          { column: "note", op: "is_not_empty" as const },
        ],
      },
    };
    const next = forgetColumnInConfig({ format: [both, rule] }, "tension");
    expect(next.format).toBeUndefined();
    // A field made later under that name takes nothing up.
    expect(JSON.stringify(next)).not.toContain("tension");
  });

  it("tells a reader nothing of a rule that names a hidden field", () => {
    const seen = viewConfigForReader({ format: [rule] }, new Set(["tension"]));
    expect(seen.format).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain("tension");
  });

  it("paints the fields left while another it paints is hidden or in the trash", () => {
    const both = { ...rule, fields: ["tension", "note"] };
    const alone = { ...rule, fields: ["note"] };
    const seen = viewConfigForReader(
      { format: [both, alone] },
      new Set(["note"]),
    );
    expect(seen.format).toEqual([rule]);
    expect(JSON.stringify(seen)).not.toContain("note");
  });

  it("gives a rule its unseen fields back once saved, while it is left as it was seen", () => {
    const both = { ...rule, fields: ["tension", "note"] };
    const alone = { ...rule, fields: ["note"] };
    const other = { ...rule, style: { italic: true as const } };
    const save = (format: ViewConfig["format"]) =>
      keepUnseenParts(
        { format: [alone, both] },
        { format },
        {
          hidden: new Set(),
          trashed: new Set(["note"]),
          fields: ["tension", "note"],
        },
        ["format"],
      ).format;
    // Left as they saw it, with one more under it.
    expect(save([rule, other])).toEqual([alone, both, other]);
    // Changed: theirs stands, and the one they did not see keeps its place.
    expect(save([other])).toEqual([alone, other]);
    expect(save([])).toEqual([alone]);
  });

  it("puts back a rule the saver could not see", () => {
    const stored = { format: [rule] };
    const kept = keepUnseenParts(
      stored,
      { format: [] },
      {
        hidden: new Set(["tension"]),
        trashed: new Set(),
        fields: ["tension", "note"],
      },
      ["format"],
    );
    expect(kept.format).toEqual([rule]);
  });
});
