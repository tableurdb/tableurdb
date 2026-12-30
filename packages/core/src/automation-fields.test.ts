import { describe, expect, it } from "vitest";
import type {
  AutomationAction,
  AutomationStep,
  AutomationTrigger,
} from "./automation";
import {
  automationFieldsGone,
  automationTables,
  forgetFieldInAutomation,
  type TableFields,
  daysNamed,
  responseKeysNamed,
  writesAnswerFields,
  unknownTextKeys,
  withoutScriptMarks,
} from "./automation-fields";

import { REMOVED_FIELD } from "./view-config";

const OWN = "00000000-0000-4000-8000-000000000001";
const LOG = "00000000-0000-4000-8000-000000000002";
const OTHER = "00000000-0000-4000-8000-000000000003";
const HOOK = "https://hooks.example.org/in";

const is = (column: string, value: string | boolean) => ({
  conjunction: "and" as const,
  conditions: [{ column, op: "is" as const, value }],
});

const parts = (
  trigger: AutomationTrigger,
  actions: AutomationAction[],
  tableId = OWN,
) => ({ tableId, trigger, actions });

const tables = (
  own: { live: string[]; trashed?: string[] },
  log?: { live: string[]; trashed?: string[] },
) => {
  const make = (fields: { live: string[]; trashed?: string[] }) => ({
    live: new Set(fields.live),
    trashed: new Set(fields.trashed ?? []),
  });
  const known = new Map<string, TableFields>([[OWN, make(own)]]);
  if (log) known.set(LOG, make(log));
  return (tableId: string) => known.get(tableId);
};

describe("forgetFieldInAutomation", () => {
  it("marks the field whose change it waits for, in its own table alone", () => {
    const waits = parts(
      { type: "value_changed", column: "state", before: ["Done"] },
      [],
    );
    expect(forgetFieldInAutomation(waits, OWN, "state")?.trigger).toEqual({
      type: "value_changed",
      column: "tableurdb_removed",
      before: ["Done"],
    });
    expect(forgetFieldInAutomation(waits, LOG, "state")).toBeNull();
    expect(forgetFieldInAutomation(waits, OWN, "title")).toBeNull();
  });

  it("marks every place an automation names a field of its table", () => {
    const next = forgetFieldInAutomation(
      parts({ type: "row_updated", columns: ["owner", "title"] }, [
        {
          type: "branch",
          when: is("owner", "Ada"),
          then: [{ type: "update_record", values: { owner: "{{owner}}!" } }],
          otherwise: [
            {
              type: "send_email",
              to: "{{ owner }}",
              subject: "{{title}}",
              body: "Hi {{owner}}",
            },
          ],
        },
        { type: "notify", users: [OWN], message: "{{owner}}" },
      ]),
      OWN,
      "owner",
    );
    expect(next?.trigger).toEqual({
      type: "row_updated",
      columns: ["tableurdb_removed", "title"],
    });
    expect(next?.actions).toEqual([
      {
        type: "branch",
        when: is("tableurdb_removed", "Ada"),
        then: [
          {
            type: "update_record",
            values: { tableurdb_removed: "{{tableurdb_removed}}!" },
          },
        ],
        otherwise: [
          {
            type: "send_email",
            to: "{{tableurdb_removed}}",
            subject: "{{title}}",
            body: "Hi {{tableurdb_removed}}",
          },
        ],
      },
      { type: "notify", users: [OWN], message: "{{tableurdb_removed}}" },
    ]);
  });

  it("marks a field a call's address puts in", () => {
    const call = { type: "call_webhook", url: `${HOOK}/{{owner}}/{{title}}` };
    const marked = forgetFieldInAutomation(
      parts({ type: "row_created" }, [call as AutomationAction]),
      OWN,
      "owner",
    );
    expect(marked?.actions).toEqual([
      { ...call, url: `${HOOK}/{{tableurdb_removed}}/{{title}}` },
    ]);
    const live = tables({ live: ["title"], trashed: ["owner"] });
    expect(
      automationFieldsGone(
        parts({ type: "row_created" }, [call as AutomationAction]),
        live,
      ).fields,
    ).toBe(true);
  });

  it("marks the condition a wait ends on, and holds the automation meanwhile", () => {
    const waits = (column?: string): AutomationAction => ({
      type: "wait",
      id: OTHER,
      amount: 3,
      unit: "days",
      ...(column ? { until: is(column, "done") } : {}),
    });
    const flow = (column?: string) =>
      parts({ type: "row_created" }, [waits(column)]);
    expect(
      forgetFieldInAutomation(flow("state"), OWN, "state")?.actions,
    ).toEqual([waits("tableurdb_removed")]);
    expect(forgetFieldInAutomation(flow("state"), LOG, "state")).toBeNull();
    expect(forgetFieldInAutomation(flow(), OWN, "state")).toBeNull();
    const live = tables({ live: ["title"], trashed: ["state"] });
    expect(automationFieldsGone(flow("state"), live).fields).toBe(true);
    expect(automationFieldsGone(flow("title"), live).fields).toBe(false);
    expect(automationFieldsGone(flow(), live).fields).toBe(false);
  });

  it("marks a filter, a button and a loop's fields, each on its own table", () => {
    const loop: AutomationAction = {
      type: "for_each",
      tableId: LOG,
      filter: is("state", "open"),
      limit: 10,
      actions: [
        { type: "update_record", values: { state: "{{state}}" } },
        { type: "create_record", tableId: LOG, values: { state: "x" } },
      ],
    };
    expect(
      forgetFieldInAutomation(
        parts({ type: "enters_filter", filter: is("state", "a") }, [loop]),
        LOG,
        "state",
      ),
    ).toEqual({
      // The trigger reads its own table's `state`, not the loop's.
      trigger: { type: "enters_filter", filter: is("state", "a") },
      actions: [
        {
          ...loop,
          filter: is("tableurdb_removed", "open"),
          actions: [
            {
              type: "update_record",
              values: { tableurdb_removed: "{{tableurdb_removed}}" },
            },
            {
              type: "create_record",
              tableId: LOG,
              values: { tableurdb_removed: "x" },
            },
          ],
        },
      ],
    });
    expect(
      forgetFieldInAutomation(
        parts({ type: "button", column: "go" }, [{ type: "delete_record" }]),
        OWN,
        "go",
      )?.trigger,
    ).toEqual({ type: "button", column: "tableurdb_removed" });
  });

  it("marks the fields whose files a mail carries, on the rows it is about", () => {
    const mails = (attachments: string[]): AutomationStep => ({
      type: "send_email",
      to: "ada@example.org",
      subject: "s",
      body: "",
      attachments,
    });
    const loop = (actions: AutomationStep[]): AutomationAction => ({
      type: "for_each",
      tableId: LOG,
      limit: 10,
      actions,
    });
    const flow = parts({ type: "row_created" }, [
      mails(["owner", "lead"]),
      loop([mails(["owner"])]),
    ]);
    expect(forgetFieldInAutomation(flow, OWN, "owner")?.actions).toEqual([
      mails(["tableurdb_removed", "lead"]),
      loop([mails(["owner"])]),
    ]);
    expect(forgetFieldInAutomation(flow, LOG, "owner")?.actions).toEqual([
      mails(["owner", "lead"]),
      loop([mails(["tableurdb_removed"])]),
    ]);
    // And one in the trash keeps the automation from running.
    const gone = (own: string[], log: string[]) =>
      automationFieldsGone(flow, (tableId) => ({
        live: new Set(tableId === OWN ? own : log),
        trashed: new Set(["owner"]),
      })).fields;
    expect(gone(["owner", "lead"], ["owner"])).toBe(false);
    expect(gone(["lead"], ["owner"])).toBe(true);
    expect(gone(["owner", "lead"], [])).toBe(true);
  });

  it("marks the fields whose people a notification tells, on the rows it is about", () => {
    const tells = (columns: string[]): AutomationStep => ({
      type: "notify",
      users: [],
      columns,
      message: "m",
    });
    const loop = (actions: AutomationStep[]): AutomationAction => ({
      type: "for_each",
      tableId: LOG,
      limit: 10,
      actions,
    });
    const flow = parts({ type: "row_created" }, [
      tells(["owner", "lead"]),
      loop([tells(["owner"])]),
    ]);
    // The table's own field: the top step names it, the loop's row does not.
    expect(forgetFieldInAutomation(flow, OWN, "owner")?.actions).toEqual([
      tells(["tableurdb_removed", "lead"]),
      loop([tells(["owner"])]),
    ]);
    expect(forgetFieldInAutomation(flow, LOG, "owner")?.actions).toEqual([
      tells(["owner", "lead"]),
      loop([tells(["tableurdb_removed"])]),
    ]);
    // Two deleted under one mark are one name.
    expect(
      forgetFieldInAutomation(
        parts({ type: "row_created" }, [tells(["tableurdb_removed", "lead"])]),
        OWN,
        "lead",
      )?.actions,
    ).toEqual([tells(["tableurdb_removed"])]);
  });

  it("keeps a script's code and names the field it may read beside it", () => {
    const next = forgetFieldInAutomation(
      parts({ type: "row_created" }, [
        { type: "run_script", code: "return input.values.score + 1;" },
        { type: "run_script", code: "return input.values.scores;" },
      ]),
      LOG,
      "score",
    );
    expect(next?.actions).toEqual([
      {
        type: "run_script",
        code: "return input.values.score + 1;",
        removed: ["score"],
      },
      { type: "run_script", code: "return input.values.scores;" },
    ]);
  });

  it("leaves a script handed no row of the table, once another has a field of that name", () => {
    const script: AutomationAction = {
      type: "run_script",
      code: "const score = 1;",
    };
    const marked = { ...script, removed: ["score"] };
    const stored = parts({ type: "row_created" }, [script]);
    expect(forgetFieldInAutomation(stored, LOG, "score", true)).toBeNull();
    expect(
      forgetFieldInAutomation(stored, LOG, "score", false)?.actions,
    ).toEqual([marked]);
    expect(
      forgetFieldInAutomation(stored, OWN, "score", true)?.actions,
    ).toEqual([marked]);
    const loop = (actions: AutomationStep[]): AutomationAction => ({
      type: "for_each",
      tableId: LOG,
      limit: 100,
      actions,
    });
    expect(
      forgetFieldInAutomation(
        parts({ type: "row_created" }, [loop([script])]),
        LOG,
        "score",
        true,
      )?.actions,
    ).toEqual([loop([marked])]);
  });

  it("answers null for an automation that names the field nowhere", () => {
    expect(
      forgetFieldInAutomation(
        parts({ type: "enters_filter", filter: is("title", "x") }, [
          { type: "send_email", to: "a@example.org", subject: "s", body: "b" },
        ]),
        OWN,
        "owner",
      ),
    ).toBeNull();
    // Another table's field of the same name is not this one.
    expect(
      forgetFieldInAutomation(
        parts({ type: "enters_filter", filter: is("owner", "x") }, [
          { type: "update_record", values: { owner: "{{owner}}" } },
        ]),
        LOG,
        "owner",
      ),
    ).toBeNull();
  });
});

describe("a followed file's fields", () => {
  const follow = (
    fields: Array<{ header: string; column: string }>,
    key: string,
  ): AutomationAction => ({
    type: "import_file",
    url: "https://files.example.org/stock.csv",
    fields,
    key,
    addOptions: true,
  });
  const action = follow(
    [
      { header: "Ref", column: "ref" },
      { header: "Name", column: "title" },
    ],
    "ref",
  );
  const stored = parts({ type: "webhook" }, [action]);

  it("marks the field deleted, its key with it, and keeps the file's names", () => {
    expect(forgetFieldInAutomation(stored, OWN, "ref")?.actions).toEqual([
      follow(
        [
          { header: "Ref", column: REMOVED_FIELD },
          { header: "Name", column: "title" },
        ],
        REMOVED_FIELD,
      ),
    ]);
    expect(forgetFieldInAutomation(stored, LOG, "ref")).toBeNull();
  });

  it("holds the automation while one of them is gone", () => {
    const gone = (live: string[], trashed: string[]) =>
      automationFieldsGone(stored, tables({ live, trashed })).fields;
    expect(gone(["ref", "title"], [])).toBe(false);
    expect(gone(["ref"], ["title"])).toBe(true);
  });
});

describe("forgetFieldInAutomation, in what a message carries", () => {
  it("marks a deleted field in a webhook's body, a chat message and its title", () => {
    const actions: AutomationAction[] = [
      { type: "call_webhook", url: HOOK, body: '{"price":"{{price}}"}' },
      {
        type: "call_webhook",
        url: HOOK,
        headers: { "X-Price": "{{price}}" },
      },
      { type: "call_webhook", url: HOOK },
      { type: "send_slack", url: HOOK, message: "Price {{price}}" },
      {
        type: "send_teams",
        url: HOOK,
        message: "{{ price }} now",
        title: "New {{price}}",
      },
      { type: "send_teams", url: HOOK, message: "{{price}}" },
      { type: "delete_record" },
    ];
    expect(
      forgetFieldInAutomation(
        parts({ type: "row_created" }, actions),
        OWN,
        "price",
      )?.actions,
    ).toEqual([
      {
        type: "call_webhook",
        url: HOOK,
        body: '{"price":"{{tableurdb_removed}}"}',
      },
      {
        type: "call_webhook",
        url: HOOK,
        headers: { "X-Price": "{{tableurdb_removed}}" },
      },
      { type: "call_webhook", url: HOOK },
      { type: "send_slack", url: HOOK, message: "Price {{tableurdb_removed}}" },
      {
        type: "send_teams",
        url: HOOK,
        message: "{{tableurdb_removed}} now",
        title: "New {{tableurdb_removed}}",
      },
      { type: "send_teams", url: HOOK, message: "{{tableurdb_removed}}" },
      { type: "delete_record" },
    ]);
  });

  it("marks the trigger's filter, and keeps the first value two deleted fields would write", () => {
    expect(
      forgetFieldInAutomation(
        parts({ type: "enters_filter", filter: is("state", "a") }, [
          {
            type: "update_record",
            values: { tableurdb_removed: "first", state: "second" },
          },
        ]),
        OWN,
        "state",
      ),
    ).toEqual({
      trigger: { type: "enters_filter", filter: is("tableurdb_removed", "a") },
      actions: [
        { type: "update_record", values: { tableurdb_removed: "first" } },
      ],
    });
  });

  it("leaves a field of the same name on another table where it is", () => {
    const unchanged: Array<[string, ReturnType<typeof parts>, string, string]> =
      [
        [
          "a watched field",
          parts({ type: "row_updated", columns: ["state"] }, []),
          LOG,
          "state",
        ],
        [
          "a button",
          parts({ type: "button", column: "state" }, []),
          LOG,
          "state",
        ],
        [
          "another button",
          parts({ type: "button", column: "go" }, []),
          OWN,
          "stop",
        ],
        [
          "a new row elsewhere",
          parts({ type: "row_created" }, [
            { type: "create_record", tableId: LOG, values: { state: "x" } },
          ]),
          OWN,
          "state",
        ],
        [
          "a loop elsewhere",
          parts({ type: "row_created" }, [
            {
              type: "for_each",
              tableId: LOG,
              filter: is("state", "open"),
              limit: 5,
              actions: [],
            },
          ]),
          OWN,
          "state",
        ],
        [
          "a loop's texts, on neither table",
          parts({ type: "row_created" }, [
            {
              type: "for_each",
              tableId: LOG,
              limit: 5,
              actions: [{ type: "notify", users: [OWN], message: "{{state}}" }],
            },
          ]),
          OTHER,
          "state",
        ],
      ];
    for (const [label, automation, tableId, name] of unchanged) {
      expect(
        forgetFieldInAutomation(automation, tableId, name),
        label,
      ).toBeNull();
    }
  });
});

describe("a text of a step", () => {
  // One of each kind, every text it fills given, or the record does not
  // compile: a text left out of these walks would keep a deleted field's name,
  // and take up the field made later under it.
  const named = "{{owner}}";
  const url = `${HOOK}/${named}`;
  const STEPS: Record<AutomationStep["type"], object> = {
    update_record: { values: { title: named } },
    create_record: { tableId: LOG, values: { title: named } },
    delete_record: {},
    send_email: {
      to: named,
      cc: named,
      replyTo: named,
      subject: named,
      body: named,
    },
    call_webhook: { url, body: named, headers: { "X-Owner": named } },
    send_slack: { url: HOOK, message: named },
    send_teams: { url: HOOK, title: named, message: named },
    notify: { users: [OWN], message: named },
    make_link: { viewId: OWN, days: 1 },
    read_dashboard: { dashboardId: OWN },
    run_script: { code: "return {};" },
    call_automation: { automationId: OWN },
    answer: { status: 200, body: named },
  };

  it.each(Object.entries(STEPS))(
    "of the kind %s forgets a deleted field, wherever it names it",
    (type, step) => {
      const automation = parts({ type: "row_created" }, [
        { type, ...step } as AutomationAction,
      ]);
      const names = JSON.stringify(automation.actions).includes(named);
      const next = forgetFieldInAutomation(automation, OWN, "owner");
      expect(next !== null).toBe(names);
      expect(JSON.stringify(next?.actions ?? [])).not.toContain(named);
      // And what it names is seen, wherever it stands.
      expect(
        unknownTextKeys(automation, tables({ live: ["title"] })).length > 0,
      ).toBe(names);
    },
  );
});

describe("automationFieldsGone", () => {
  const flow = parts({ type: "enters_filter", filter: is("state", "a") }, [
    {
      type: "send_email",
      to: "{{owner}}",
      subject: "{{record_id}} {{body_x}}",
      body: "b",
    },
  ]);

  it("holds an automation that names a field in the trash or deleted", () => {
    expect(
      automationFieldsGone(
        flow,
        tables({ live: ["owner"], trashed: ["state"] }),
      ),
    ).toEqual({ fields: true, script: [] });
    expect(
      automationFieldsGone(
        flow,
        tables({ live: ["state"], trashed: ["owner"] }),
      ),
    ).toEqual({ fields: true, script: [] });
    expect(
      automationFieldsGone(
        parts({ type: "row_created" }, [
          { type: "notify", users: [OWN], message: "{{tableurdb_removed}}" },
        ]),
        tables({ live: [] }),
      ).fields,
    ).toBe(true);
    expect(
      automationFieldsGone(
        parts({ type: "row_created" }, [
          { type: "run_script", code: "return 1;", removed: ["score"] },
        ]),
        tables({ live: [] }),
      ),
    ).toEqual({ fields: false, script: ["score"] });
  });

  it("runs an automation whose fields are all there, and keys that are no field", () => {
    expect(
      automationFieldsGone(flow, tables({ live: ["state", "owner"] })),
    ).toEqual({ fields: false, script: [] });
    // In a loop, a key the loop's table still has is that field.
    expect(
      automationFieldsGone(
        parts(
          { type: "schedule", every: "day", at: "09:00", timeZone: "UTC" },
          [
            {
              type: "for_each",
              tableId: LOG,
              limit: 5,
              actions: [{ type: "notify", users: [OWN], message: "{{owner}}" }],
            },
          ],
        ),
        tables({ live: [], trashed: ["owner"] }, { live: ["owner"] }),
      ).fields,
    ).toBe(false);
  });

  it("holds an update or a new row that writes a field no longer there", () => {
    expect(
      automationFieldsGone(
        parts({ type: "row_created" }, [
          { type: "create_record", tableId: LOG, values: { entry: "x" } },
        ]),
        tables({ live: ["entry"] }, { live: [], trashed: ["entry"] }),
      ).fields,
    ).toBe(true);
  });
});

describe("the fields of a figure an automation watches", () => {
  const watch = (column: string, state: string, text = "{{figure}}") =>
    parts(
      {
        type: "figure_passes",
        fn: "sum",
        column,
        filter: is(state, "a"),
        is: "lt",
        value: "10",
      },
      [{ type: "notify", users: [OWN], message: text }],
    );

  it("marks the one deleted, its own or its filter's, in its own table alone", () => {
    const flow = watch("stock", "state");
    const trigger = (column: string, state: string) =>
      watch(column, state).trigger;
    expect(forgetFieldInAutomation(flow, OWN, "stock")?.trigger).toEqual(
      trigger("tableurdb_removed", "state"),
    );
    expect(forgetFieldInAutomation(flow, OWN, "state")?.trigger).toEqual(
      trigger("stock", "tableurdb_removed"),
    );
    expect(forgetFieldInAutomation(flow, OWN, "title")).toBeNull();
    expect(forgetFieldInAutomation(flow, LOG, "stock")).toBeNull();
  });

  it("holds it while one is in the trash or deleted", () => {
    const flow = watch("stock", "state");
    const gone = (live: string[], trashed: string[] = []) =>
      automationFieldsGone(flow, tables({ live, trashed })).fields;
    expect(gone(["stock", "state"])).toBe(false);
    expect(gone(["state"], ["stock"])).toBe(true);
    expect(gone(["stock"], ["state"])).toBe(true);
  });

  it("gives the figure to its texts, and to no other's", () => {
    const own = tables({ live: ["stock", "state"] });
    expect(unknownTextKeys(watch("stock", "state"), own)).toEqual([]);
    const { actions } = watch("stock", "state");
    expect(
      unknownTextKeys(parts({ type: "row_created" }, actions), own),
    ).toEqual(["figure"]);
    // No row passes a value: a field has nothing to say there.
    expect(unknownTextKeys(watch("stock", "state", "{{stock}}"), own)).toEqual([
      "stock",
    ]);
  });
});

describe("automationFieldsGone, step by step", () => {
  const trashedPrice = tables({ live: [], trashed: ["price"] });

  it("holds an automation whose message, title or body names a field in the trash", () => {
    for (const action of [
      { type: "send_slack", url: HOOK, message: "{{price}}" },
      { type: "send_teams", url: HOOK, message: "m", title: "{{price}}" },
      { type: "call_webhook", url: HOOK, body: "{{price}}" },
      {
        type: "call_webhook",
        url: HOOK,
        headers: { "X-Price": "{{price}}" },
      },
    ] satisfies AutomationAction[]) {
      expect(
        automationFieldsGone(
          parts({ type: "row_created" }, [action]),
          trashedPrice,
        ).fields,
        action.type,
      ).toBe(true);
    }
    expect(
      automationFieldsGone(
        parts({ type: "row_created" }, [
          { type: "call_webhook", url: HOOK },
          { type: "send_teams", url: HOOK, message: "m" },
        ]),
        trashedPrice,
      ).fields,
    ).toBe(false);
  });

  it("holds an update of a field in the trash, and a trigger watching one", () => {
    expect(
      automationFieldsGone(
        parts({ type: "row_created" }, [
          { type: "update_record", values: { price: "1" } },
        ]),
        trashedPrice,
      ).fields,
    ).toBe(true);
    expect(
      automationFieldsGone(
        parts({ type: "row_updated", columns: ["price"] }, []),
        trashedPrice,
      ).fields,
    ).toBe(true);
    expect(
      automationFieldsGone(parts({ type: "row_updated" }, []), trashedPrice)
        .fields,
    ).toBe(false);
    expect(
      automationFieldsGone(
        parts({ type: "value_changed", column: "price" }, []),
        trashedPrice,
      ).fields,
    ).toBe(true);
  });

  it("holds a notification to the people of a field in the trash, on its own rows", () => {
    const tells: AutomationStep = {
      type: "notify",
      users: [OWN],
      columns: ["price"],
      message: "m",
    };
    const gone = (actions: AutomationAction[], fields = trashedPrice) =>
      automationFieldsGone(parts({ type: "row_created" }, actions), fields)
        .fields;
    expect(gone([tells])).toBe(true);
    expect(gone([tells], tables({ live: ["price"] }))).toBe(false);
    // Purged, the mark is no field: it stays held until it is saved again.
    expect(
      gone(
        [{ ...tells, columns: ["tableurdb_removed"] }],
        tables({ live: [] }),
      ),
    ).toBe(true);
    // A loop's step names the loop's table's field, not its own table's.
    const loop: AutomationAction = {
      type: "for_each",
      tableId: LOG,
      limit: 10,
      actions: [tells],
    };
    expect(gone([loop], tables({ live: [] }, { live: ["price"] }))).toBe(false);
    expect(
      gone(
        [loop],
        tables({ live: ["price"] }, { live: [], trashed: ["price"] }),
      ),
    ).toBe(true);
  });

  it("holds a loop's key that neither of its tables has live", () => {
    expect(
      automationFieldsGone(
        parts({ type: "row_created" }, [
          {
            type: "for_each",
            tableId: LOG,
            limit: 5,
            actions: [{ type: "notify", users: [OWN], message: "{{price}}" }],
          },
        ]),
        tables({ live: [], trashed: ["price"] }, { live: [] }),
      ).fields,
    ).toBe(true);
  });

  it("holds a button, a branch's condition or step, and a loop's filter on a field in the trash", () => {
    const held: Array<[string, ReturnType<typeof parts>]> = [
      ["a button", parts({ type: "button", column: "price" }, [])],
      [
        "a branch's condition",
        parts({ type: "row_created" }, [
          { type: "branch", when: is("price", "1"), then: [] },
        ]),
      ],
      [
        "a branch's other step",
        parts({ type: "row_created" }, [
          {
            type: "branch",
            when: is("state", "a"),
            then: [],
            otherwise: [{ type: "notify", users: [OWN], message: "{{price}}" }],
          },
        ]),
      ],
    ];
    const fields = tables({ live: ["state"], trashed: ["price"] });
    for (const [label, automation] of held) {
      expect(automationFieldsGone(automation, fields).fields, label).toBe(true);
    }
    expect(
      automationFieldsGone(
        parts({ type: "row_created" }, [
          {
            type: "for_each",
            tableId: LOG,
            filter: is("price", "1"),
            limit: 5,
            actions: [],
          },
        ]),
        tables({ live: ["price"] }, { live: [], trashed: ["price"] }),
      ).fields,
    ).toBe(true);
  });

  it("leaves a table it does not know to the run, and a script with no mark runs", () => {
    expect(
      automationFieldsGone(
        parts({ type: "row_created" }, [
          { type: "create_record", tableId: OTHER, values: { entry: "x" } },
          { type: "run_script", code: "return 1;" },
          {
            type: "for_each",
            tableId: OTHER,
            limit: 5,
            actions: [{ type: "notify", users: [OWN], message: "{{owner}}" }],
          },
        ]),
        tables({ live: ["owner"] }),
      ),
    ).toEqual({ fields: false, script: [] });
  });
});

describe("automationTables", () => {
  it("names each table a step makes rows in, a branch's and a loop's included", () => {
    const create = (tableId: string): AutomationStep => ({
      type: "create_record",
      tableId,
      values: {},
    });
    const named = (actions: AutomationAction[]) =>
      automationTables(parts({ type: "row_created" }, actions));
    expect(named([{ type: "delete_record" }])).toEqual([OWN]);
    expect(named([create(LOG)])).toEqual([OWN, LOG]);
    expect(
      named([
        {
          type: "branch",
          when: is("a", "b"),
          then: [create(LOG)],
          otherwise: [create(OTHER)],
        },
      ]),
    ).toEqual([OWN, LOG, OTHER]);
    expect(
      named([
        {
          type: "for_each",
          tableId: OTHER,
          limit: 1,
          actions: [{ type: "create_record", tableId: LOG, values: {} }],
        },
      ]),
    ).toEqual([OWN, OTHER, LOG]);
  });
});

describe("withoutScriptMarks", () => {
  it("saves a loop's script unmarked, and every other step as it is", () => {
    const steps: AutomationStep[] = [
      { type: "run_script", code: "x", removed: ["a"] },
      { type: "delete_record" },
    ];
    expect(
      withoutScriptMarks([
        { type: "for_each", tableId: LOG, limit: 1, actions: steps },
        { type: "delete_record" },
      ]),
    ).toEqual([
      {
        type: "for_each",
        tableId: LOG,
        limit: 1,
        actions: [{ type: "run_script", code: "x" }, { type: "delete_record" }],
      },
      { type: "delete_record" },
    ]);
  });
});

describe("automationTables and withoutScriptMarks", () => {
  it("names the tables whose fields it names, and saves a script unmarked", () => {
    const actions: AutomationAction[] = [
      {
        type: "branch",
        when: is("a", "b"),
        then: [{ type: "run_script", code: "x", removed: ["a"] }],
      },
      {
        type: "for_each",
        tableId: LOG,
        limit: 1,
        actions: [{ type: "create_record", tableId: LOG, values: {} }],
      },
    ];
    expect(automationTables(parts({ type: "row_created" }, actions))).toEqual([
      OWN,
      LOG,
    ]);
    expect(withoutScriptMarks(actions)[0]).toEqual({
      type: "branch",
      when: is("a", "b"),
      then: [{ type: "run_script", code: "x" }],
    });
  });
});

describe("daysNamed", () => {
  it("gives each day the texts name, in a branch and a loop too, once", () => {
    const write = (due: string): AutomationStep => ({
      type: "update_record",
      values: { due },
    });
    expect(
      Object.fromEntries(
        daysNamed([
          write("{{today}}"),
          {
            type: "branch",
            when: { conjunction: "and", conditions: [] },
            then: [write("{{today_plus_14}}")],
            otherwise: [write("{{ today_minus_7 }} {{title}} {{now}}")],
          },
          {
            type: "for_each",
            tableId: LOG,
            limit: 5,
            actions: [write("{{today_plus_14}} {{today_plus_30}}")],
          },
        ]),
      ),
    ).toEqual({
      today: 0,
      today_plus_14: 14,
      today_minus_7: -7,
      today_plus_30: 30,
    });
    expect(daysNamed([write("{{due}}")]).size).toBe(0);
  });
});

describe("unknownTextKeys", () => {
  const mail = (body: string): AutomationStep => ({
    type: "send_email",
    to: "{{email}}",
    subject: "{{table}}",
    body,
  });
  const tell = (message: string): AutomationStep => ({
    type: "notify",
    users: [OWN],
    message,
  });
  const own = tables({ live: ["email", "title"] }, { live: ["note"] });

  it("finds nothing where each name is given", () => {
    expect(
      unknownTextKeys(
        parts({ type: "row_created" }, [
          mail("{{title}} {{ record_url }} {{record_id}} {{now}}"),
        ]),
        own,
      ),
    ).toEqual([]);
    // A webhook's body, a script's values, and a loop's own row.
    expect(
      unknownTextKeys(
        parts({ type: "webhook" }, [
          { type: "run_script", code: "return { total: 1 };" },
          tell("{{body}} {{body_order}} {{script_total}} {{table}} {{now}}"),
          {
            type: "for_each",
            tableId: LOG,
            limit: 5,
            actions: [tell("{{note}} {{record_url}}")],
          },
        ]),
        own,
      ),
    ).toEqual([]);
    expect(
      unknownTextKeys(
        parts({ type: "row_created" }, [
          {
            type: "for_each",
            tableId: LOG,
            limit: 5,
            actions: [mail("{{note}} {{title}}")],
          },
        ]),
        own,
      ),
    ).toEqual([]);
  });

  it("takes what a call was answered where the automation makes one", () => {
    const told = tell("{{http_status}} {{response}} {{response_items_0_id}}");
    const call: AutomationStep = {
      type: "call_webhook",
      url: `${HOOK}/{{response_id}}`,
    };
    expect(
      unknownTextKeys(parts({ type: "row_created" }, [call, told]), own),
    ).toEqual([]);
    expect(
      unknownTextKeys(parts({ type: "row_created" }, [told]), own),
    ).toHaveLength(3);
    expect(
      unknownTextKeys(
        parts({ type: "row_created" }, [call, tell("{{responses}}")]),
        own,
      ),
    ).toHaveLength(1);
    expect(responseKeysNamed([call, told, tell("{{title}}")]).sort()).toEqual([
      "http_status",
      "response",
      "response_id",
      "response_items_0_id",
    ]);
    // Its fields, whichever text writes them, and not its text alone.
    expect(writesAnswerFields([call])).toBe(true);
    expect(writesAnswerFields([tell("{{http_status}} {{response}}")])).toBe(
      false,
    );
  });

  it("takes a day by how far it is, whatever starts the run", () => {
    const text = tell(
      "{{today}} {{today_plus_14}} {{ today_minus_7 }} {{today_plus_9999}}",
    );
    const schedule = {
      type: "schedule",
      every: "day",
      at: "09:00",
      timeZone: "UTC",
    } as const;
    for (const trigger of [{ type: "row_created" } as const, schedule]) {
      expect(unknownTextKeys(parts(trigger, [text]), own)).toEqual([]);
    }
    const wrong = [
      "today_plus_0",
      "today_plus_014",
      "today_plus_10000",
      "today_plus",
      "today_plus_x",
      "today_14",
      "Today",
      "tomorrow",
    ];
    expect(
      unknownTextKeys(
        parts({ type: "row_created" }, [
          tell(wrong.map((key) => `{{${key}}}`).join(" ")),
        ]),
        own,
      ),
    ).toEqual(wrong);
  });

  it("takes the link that completes a row where a step makes one", () => {
    const link: AutomationStep = { type: "make_link", viewId: OTHER };
    const texts = (...actions: AutomationAction[]) =>
      unknownTextKeys(parts({ type: "row_created" }, actions), own);
    expect(texts(link, mail("{{form_link}}"))).toEqual([]);
    expect(
      texts({
        type: "for_each",
        tableId: LOG,
        limit: 5,
        actions: [link, mail("{{form_link}} {{note}}")],
      }),
    ).toEqual([]);
    expect(texts(mail("{{form_link}}"))).toEqual(["form_link"]);
  });

  it("takes the dashboard a step reads", () => {
    const read: AutomationStep = {
      type: "read_dashboard",
      dashboardId: OTHER,
    };
    const texts = (...actions: AutomationAction[]) =>
      unknownTextKeys(parts({ type: "row_created" }, actions), own);
    expect(texts(read, mail("{{dashboard_text}}"))).toEqual([]);
    expect(texts(mail("{{dashboard_text}}"))).toEqual(["dashboard_text"]);
  });

  it("names the fields that its choices on a dashboard were made on", () => {
    const field = (tableId: string, column: string) => ({ tableId, column });
    const read = (...fields: Array<ReturnType<typeof field>>) =>
      parts({ type: "row_created" }, [
        {
          type: "read_dashboard",
          dashboardId: OTHER,
          filters: { stage: { choice: { values: ["title"] }, fields } },
        },
      ]);
    const known = (tableId: string) =>
      tableId === LOG
        ? { live: new Set(["stage"]), trashed: new Set<string>() }
        : own(tableId);
    const chosen = read(field(OWN, "title"), field(LOG, "stage"));
    expect(automationTables(chosen)).toEqual([OWN, LOG]);
    expect(automationFieldsGone(chosen, known).fields).toBe(false);
    expect(automationFieldsGone(read(field(LOG, "gone")), known).fields).toBe(
      true,
    );
    expect(forgetFieldInAutomation(chosen, LOG, "title")).toBeNull();
    const next = forgetFieldInAutomation(chosen, OWN, "title");
    // The choice is no field, though it be named as one.
    expect(next?.actions).toEqual(
      read(field(OWN, REMOVED_FIELD), field(LOG, "stage")).actions,
    );
    expect(automationFieldsGone({ ...chosen, ...next }, known).fields).toBe(
      true,
    );
  });

  it("takes the row made before it, and not what ended with a loop's rows", () => {
    const make: AutomationStep = {
      type: "create_record",
      tableId: LOG,
      values: {},
    };
    const about = mail("{{created_record_id}}");
    const loop = (...actions: AutomationStep[]): AutomationAction => ({
      type: "for_each",
      tableId: LOG,
      limit: 5,
      actions,
    });
    const branch = (
      then: AutomationStep[],
      otherwise?: AutomationStep[],
    ): AutomationAction => ({
      type: "branch",
      when: is("title", "x"),
      then, // NOSONAR: a stored JSON key holding steps, never a function
      ...(otherwise ? { otherwise } : {}),
    });
    const texts = (...actions: AutomationAction[]) =>
      unknownTextKeys(parts({ type: "row_created" }, actions), own);
    const none = ["created_record_id"];
    expect(texts(make, about)).toEqual([]);
    expect(texts(about, make)).toEqual(none);
    expect(texts(loop(make, about))).toEqual([]);
    expect(texts(loop(make), about)).toEqual(none);
    expect(texts(make, loop(about), about)).toEqual([]);
    // Either side of a condition may have made it.
    expect(texts(branch([make]), about)).toEqual([]);
    expect(texts(branch([about], [make]), about)).toEqual(none);
    expect(texts(branch([make], [about]))).toEqual(none);
  });

  it("reads no text set aside, and takes nothing it would give", () => {
    const make: AutomationStep = {
      type: "create_record",
      tableId: LOG,
      values: {},
    };
    const about = mail("{{created_record_id}}");
    const texts = (...actions: AutomationAction[]) =>
      unknownTextKeys(parts({ type: "row_created" }, actions), own);
    expect(texts({ ...make, aside: true }, about)).toEqual([
      "created_record_id",
    ]);
    expect(texts({ ...make, aside: true }, { ...about, aside: true })).toEqual(
      [],
    );
    // Read apart from the others, it takes what any of them gives.
    const among = [{ ...make, aside: true as const }, about];
    const alone = parts({ type: "row_created" }, [about]);
    expect(unknownTextKeys(alone, own)).toEqual(["created_record_id"]);
    expect(unknownTextKeys(alone, own, among)).toEqual([]);
    const script = { type: "run_script", code: "return 1;" } as const;
    const total = parts({ type: "row_created" }, [tell("{{script_total}}")]);
    expect(unknownTextKeys(total, own)).toEqual(["script_total"]);
    expect(unknownTextKeys(total, own, [{ ...script, aside: true }])).toEqual(
      [],
    );
  });

  it("takes the row an action makes where one makes a row", () => {
    const make: AutomationStep = {
      type: "create_record",
      tableId: LOG,
      values: {},
    };
    const about = mail("{{created_record_id}} {{created_record_url}}");
    const texts = (...actions: AutomationAction[]) =>
      unknownTextKeys(parts({ type: "row_created" }, actions), own);
    expect(texts(make, about)).toEqual([]);
    expect(texts(about)).toEqual(["created_record_id", "created_record_url"]);
    expect(texts(make, mail("{{created_record_title}}"))).toEqual([
      "created_record_title",
    ]);
  });

  it("reads a call's address, where no braces of another system may stay", () => {
    const call = (url: string, body?: string): AutomationStep => ({
      type: "call_webhook",
      url,
      ...(body === undefined ? {} : { body }),
    });
    const of = (step: AutomationStep) =>
      unknownTextKeys(parts({ type: "row_created" }, [step]), own);
    expect(of(call(`${HOOK}/{{title}}?at={{now}}`))).toEqual([]);
    expect(of(call(HOOK, "{{#each rows}} {{secret.KEY}}"))).toEqual([]);
    expect(of(call(`${HOOK}/{{gone}}?key={{secret.KEY}}`))).toEqual([
      "gone",
      "secret.KEY",
    ]);
  });

  it("names a row's values where the trigger has no row to read them from", () => {
    const texts = [tell("{{title}} {{record_id}} {{record_url}} {{table}}")];
    const schedule = {
      type: "schedule",
      every: "day",
      at: "09:00",
      timeZone: "UTC",
    } as const;
    for (const trigger of [schedule, { type: "webhook" } as const]) {
      expect(unknownTextKeys(parts(trigger, texts), own)).toEqual([
        "title",
        "record_id",
        "record_url",
      ]);
      const loop = {
        type: "for_each",
        tableId: LOG,
        limit: 5,
        actions: [tell("{{title}} {{note}}")],
      } as const;
      expect(
        unknownTextKeys(
          parts(trigger, [{ ...loop, actions: [...loop.actions] }]),
          own,
        ),
      ).toEqual(["title"]);
    }
    // Deleted, a row keeps its id and its values, and has no address.
    expect(unknownTextKeys(parts({ type: "row_deleted" }, texts), own)).toEqual(
      ["record_url"],
    );
  });

  it("gives what a comment says to the one it starts, a loop included, and to no other", () => {
    const step = tell("{{comment_text}} {{comment_by}} {{comment_field}}");
    const loop = {
      type: "for_each",
      tableId: LOG,
      limit: 5,
      actions: [step],
    } as const;
    const texts = [step, { ...loop, actions: [...loop.actions] }];
    for (const on of ["added", "resolved"] as const) {
      expect(
        unknownTextKeys(parts({ type: "commented", on }, texts), own),
      ).toEqual([]);
    }
    expect(unknownTextKeys(parts({ type: "row_created" }, texts), own)).toEqual(
      ["comment_text", "comment_by", "comment_field"],
    );
  });

  it("names what nothing gives, a field's label included", () => {
    expect(
      unknownTextKeys(
        parts({ type: "row_created" }, [
          mail("{{titel}} {{Full name}} {{body_order}} {{script_total}}"),
          {
            type: "branch",
            when: is("title", "A"),
            then: [{ type: "notify", users: [OWN], message: "{{note}}" }], // NOSONAR: a stored JSON key holding steps, never a function
          },
        ]),
        own,
      ),
    ).toEqual(["titel", "Full name", "body_order", "script_total", "note"]);
  });

  it("leaves another system's braces in what is posted to it", () => {
    const post = (body: string): AutomationAction => ({
      type: "call_webhook",
      url: HOOK,
      body,
    });
    expect(
      unknownTextKeys(
        parts({ type: "row_created" }, [post("{{ user.name }} {{title}}")]),
        own,
      ),
    ).toEqual([]);
    expect(
      unknownTextKeys(parts({ type: "row_created" }, [post("{{titel}}")]), own),
    ).toEqual(["titel"]);
    expect(
      unknownTextKeys(
        parts({ type: "row_created" }, [
          {
            type: "call_webhook",
            url: HOOK,
            headers: { Authorization: "Bearer {{secret.TOKEN}}" },
          },
        ]),
        own,
      ),
    ).toEqual([]);
  });

  it("leaves a table it does not know to the run", () => {
    expect(
      unknownTextKeys(
        parts({ type: "row_created" }, [
          {
            type: "for_each",
            tableId: OTHER,
            limit: 5,
            actions: [mail("{{anything}}")],
          },
        ]),
        own,
      ),
    ).toEqual([]);
  });
});
