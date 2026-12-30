import { describe, expect, it } from "vitest";
import {
  readsDashboards,
  leavesToDo,
  actionsDone,
  type AutomationAction,
  type AutomationStep,
  answerRefusal,
  answersCall,
  automationsCalled,
  createAutomationInputSchema,
  figureFields,
  figurePasses,
  type FigureTrigger,
  fieldsWritten,
  fillSecrets,
  goesOn,
  hasScript,
  MAX_AUTOMATION_ACTIONS,
  MAX_SCRIPT_LENGTH,
  isAwaitedChange,
  nextScheduleRun,
  renderAddress,
  renderBodyTemplate,
  renderTemplate,
  scriptTemplateValues,
  isTrailAddressCut,
  linksMade,
  restoreAddresses,
  secretNames,
  slackEscaped,
  stepsOf,
  teamsEscaped,
  automationFilters,
  automationTriggerSchema,
  tablesNamed,
  tablesTakenOut,
  tablesToldWhole,
  templateKeys,
  isResponseKey,
  makesCalls,
  mayGoOn,
  renderFormBody,
  responseValues,
  webhookTemplateValues,
  writeSlackMessage,
  writeTeamsMessage,
  MAX_WAIT_DAYS,
  placeAfterWait,
  triggerRow,
  tryAutomationInputSchema,
  WAIT_UNITS,
  waitOver,
  type AutomationTrigger,
} from "./automation";

const TABLE = "11111111-1111-4111-8111-111111111111";

describe("an import of a file at an address", () => {
  const file = {
    type: "import_file",
    url: "https://files.example.org/stock.csv",
    fields: [
      { header: "Ref", column: "ref" },
      { header: "Name", column: "title" },
    ],
    key: "ref",
  };
  const takes = (trigger: unknown, action: unknown) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Follow",
      trigger,
      actions: [action],
    }).success;
  const call = { type: "webhook" };

  it("takes a public file's address or a calendar's, on a clock or a call", () => {
    expect(takes(call, file)).toBe(true);
    expect(
      takes(
        { type: "schedule", every: "hour", timeZone: "UTC" },
        { ...file, url: "webcal://calendar.example.org/team.ics" },
      ),
    ).toBe(true);
  });

  it("refuses a row's trigger, another scheme, and a key it does not fill", () => {
    expect(takes({ type: "row_created" }, file)).toBe(false);
    expect(takes(call, { ...file, url: "http://files.example.org/a" })).toBe(
      false,
    );
    expect(takes(call, { ...file, key: "owner" })).toBe(false);
    expect(
      takes(call, { ...file, fields: [file.fields[0], file.fields[0]] }),
    ).toBe(false);
  });

  it("refuses it inside a loop, and asks no export for it", () => {
    expect(
      takes(call, { type: "for_each", tableId: TABLE, actions: [file] }),
    ).toBe(false);
    expect(tablesTakenOut([file as AutomationAction], TABLE)).toEqual([]);
  });
});

describe("the proof a call gives", () => {
  const saved = (proof: unknown, secrets?: unknown, type = "webhook") =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Orders",
      trigger: { type, ...(proof === undefined ? {} : { proof }) },
      actions: [{ type: "create_record", tableId: TABLE, values: {} }],
      ...(secrets === undefined ? {} : { secrets }),
    }).success;
  const signed = { type: "signed", secret: "MINE" };
  const own = { name: "MINE", host: "", value: "s3cret" };
  const other = { name: "TOKEN", host: "api.example.com", value: "x" };

  it("is asked of a call alone, with a secret that goes nowhere", () => {
    expect(saved(signed, [own, other])).toBe(true);
    // Not sent, the secrets stay as they are: the server looks at them.
    expect(saved(signed)).toBe(true);
    for (const type of ["header", "body_signed"]) {
      expect(saved({ type, header: "Webhook-Signature", secret: "MINE" })).toBe(
        true,
      );
    }
    expect(saved(signed, undefined, "form_submitted")).toBe(false);
  });

  it("is refused without its secret, a header's name, or with one that is sent", () => {
    expect(saved(signed, [other])).toBe(false);
    expect(saved(signed, [{ ...other, name: "MINE" }])).toBe(false);
    expect(saved({ type: "signed" })).toBe(false);
    expect(saved({ type: "header", secret: "MINE" })).toBe(false);
    for (const header of ["", "X Key", "Clé", "X-Key:"]) {
      expect(saved({ type: "header", header, secret: "MINE" })).toBe(false);
    }
    expect(saved({ ...signed, header: "X-Key" })).toBe(false);
  });

  it("is what alone lets a secret go nowhere", () => {
    expect(saved(undefined, [other])).toBe(true);
    expect(saved(undefined, [own])).toBe(false);
    expect(saved(signed, [own, { ...own, name: "ELSE" }])).toBe(false);
  });
});

describe("a message to Slack or Teams", () => {
  it("writes the body each service takes, cut to what it shows", () => {
    expect(JSON.parse(writeSlackMessage("Row ready"))).toEqual({
      text: "Row ready",
    });
    expect(
      (JSON.parse(writeSlackMessage("x".repeat(5_000))) as { text: string })
        .text,
    ).toHaveLength(3_000);
    type Card = {
      type: string;
      attachments: Array<{
        contentType: string;
        content: { type: string; body: Array<{ text: string }> };
      }>;
    };
    const titled = JSON.parse(writeTeamsMessage("Row ready", "Notice")) as Card;
    expect(titled.type).toBe("message");
    expect(titled.attachments[0]?.contentType).toBe(
      "application/vnd.microsoft.card.adaptive",
    );
    expect(titled.attachments[0]?.content.type).toBe("AdaptiveCard");
    expect(titled.attachments[0]?.content.body.map((b) => b.text)).toEqual([
      "Notice",
      "Row ready",
    ]);
    const plain = JSON.parse(writeTeamsMessage("Row ready", "  ")) as Card;
    expect(plain.attachments[0]?.content.body.map((b) => b.text)).toEqual([
      "Row ready",
    ]);
    const bare = JSON.parse(writeTeamsMessage("Row ready")) as Card;
    expect(bare.attachments[0]?.content.body).toEqual([
      { type: "TextBlock", text: "Row ready", wrap: true },
    ]);
    const long = JSON.parse(
      writeTeamsMessage("x".repeat(5_000), ` ${"t".repeat(300)} `),
    ) as Card;
    expect(long.attachments[0]?.content.body).toEqual([
      {
        type: "TextBlock",
        text: "t".repeat(200),
        weight: "Bolder",
        wrap: true,
      },
      { type: "TextBlock", text: "x".repeat(3_000), wrap: true },
    ]);
  });

  it("accepts send_slack and send_teams over https only", () => {
    const base = {
      tableId: TABLE,
      name: "Alert",
      trigger: { type: "row_created" as const },
    };
    expect(
      createAutomationInputSchema.safeParse({
        ...base,
        actions: [
          {
            type: "send_slack",
            url: "https://hooks.slack.com/services/T/B/x",
            message: "Hi {{name}}",
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      createAutomationInputSchema.safeParse({
        ...base,
        actions: [
          {
            type: "send_teams",
            url: "https://example.webhook.office.com/webhookb2/x",
            message: "Hi",
            title: "Update",
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      createAutomationInputSchema.safeParse({
        ...base,
        actions: [
          {
            type: "send_slack",
            url: "http://hooks.slack.com/services/T/B/x",
            message: "Hi",
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      createAutomationInputSchema.safeParse({
        ...base,
        actions: [
          {
            type: "send_teams",
            url: "https://example.webhook.office.com/x",
            message: " ",
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("renderTemplate", () => {
  it("substitutes known keys as plain text", () => {
    expect(
      renderTemplate("Bonjour {{ nom }}, total {{montant}} {{absent}}", {
        nom: "Ada",
        montant: "12",
      }),
    ).toBe("Bonjour Ada, total 12 ");
  });

  it("never evaluates code or reaches prototype keys", () => {
    expect(renderTemplate("{{constructor}}{{__proto__}}", {})).toBe("");
    expect(renderTemplate("{{ nom.toUpperCase() }}", { nom: "a" })).toBe(
      "{{ nom.toUpperCase() }}",
    );
    expect(templateKeys("{{a}} {{ b }} {{a}}")).toEqual(["a", "b"]);
    expect(templateKeys("{{ order_id }}")).toEqual(["order_id"]);
  });
});

describe("renderAddress", () => {
  const source = "https://api.example.org/orders/{{ref}}/lines?for={{name}}";

  it("puts each value in as one part of the path or of the query", () => {
    expect(
      renderAddress(source, { ref: "A/12 é", name: "Ana & Co #1?x=2" }),
    ).toEqual({
      address:
        "https://api.example.org/orders/A%2F12%20%C3%A9/lines?for=Ana%20%26%20Co%20%231%3Fx%3D2",
    });
    // The query may say that a field is empty.
    expect(renderAddress(source, { ref: "..12" })).toEqual({
      address: "https://api.example.org/orders/..12/lines?for=",
    });
    expect(renderAddress(source, { ref: "\ud83d", name: "😀" })).toEqual({
      address:
        "https://api.example.org/orders/%EF%BF%BD/lines?for=%F0%9F%98%80",
    });
    const plain = "https://api.example.org/a//%7B?b={c}";
    expect(renderAddress(plain, {})).toEqual({ address: plain });
  });

  it("refuses a value that would call another address, and names it", () => {
    for (const ref of ["", ".", ".."]) {
      expect(renderAddress(source, { ref, name: "Ana" })).toEqual({
        refused: "ref",
      });
    }
    // Each is nothing alone, and the two together name the folder above.
    expect(
      renderAddress("https://api.example.org/a/{{one}}{{two}}", {
        one: ".",
        two: ".",
      }),
    ).toEqual({ refused: "one" });
    expect(
      renderAddress(source, { ref: "1", name: "é".repeat(2_000) }),
    ).toEqual({ refused: "name" });
    // A field may be called as what every object answers for.
    expect(
      renderAddress("https://api.example.org/{{constructor}}", {}),
    ).toEqual({ refused: "constructor" });
  });

  it("lets no value name the host", () => {
    for (const written of [
      "https://{{host}}/a",
      "https:///{{host}}/a",
      "https://api.{{host}}/a",
    ]) {
      expect(renderAddress(written, { host: "evil.example" })).toEqual({
        refused: "host",
      });
    }
  });
});

describe("renderBodyTemplate", () => {
  const template =
    '{"name": "{{name}}", "note": "Paid: {{ note }}", "qty": {{qty}}, "who": {{name}}, "none": {{absent}}}';

  it("writes each value as a value of the JSON it is written in", () => {
    const body = renderBodyTemplate(template, {
      name: 'Ada "the first"\\',
      note: "line one\nline two",
      qty: " 12.5 ",
    });
    expect(JSON.parse(body)).toEqual({
      name: 'Ada "the first"\\',
      note: "Paid: line one\nline two",
      qty: 12.5,
      who: 'Ada "the first"\\',
      none: null,
    });
    expect(
      JSON.parse(
        renderBodyTemplate('{"done": {{done}}, "items": {{items}}}', {
          done: "true",
          items: '[1, {"a": "b"}]',
        }),
      ),
    ).toEqual({ done: true, items: [1, { a: "b" }] });
    expect(
      JSON.parse(
        renderBodyTemplate('{"say": "\\"{{name}}\\""}', { name: "Ada" }),
      ),
    ).toEqual({ say: '"Ada"' });
  });

  it("never lets a value add a key or end the body", () => {
    const body = renderBodyTemplate(template, {
      name: 'x", "role": "admin',
      note: '"}, "role": "admin", "x": {"',
      qty: '1, "role": "admin"',
    });
    const read = JSON.parse(body) as Record<string, unknown>;
    expect(Object.keys(read)).toEqual(["name", "note", "qty", "who", "none"]);
    expect(read.qty).toBe('1, "role": "admin"');
    expect(read.name).toBe('x", "role": "admin');
  });

  it("fills a body that is no JSON as text", () => {
    expect(renderBodyTemplate("Order {{name}} is ready", { name: "7" })).toBe(
      "Order 7 is ready",
    );
    expect(renderBodyTemplate('{"a": {{x}', { x: "1" })).toBe('{"a": {{x}');
    expect(renderBodyTemplate("{{body}}", { body: "a=1&b=2" })).toBe("a=1&b=2");
  });
});

describe("slackEscaped", () => {
  it("writes what Slack would read as a link or a call", () => {
    expect(slackEscaped("<!channel> <https://x.example|pay> & co")).toBe(
      "&lt;!channel&gt; &lt;https://x.example|pay&gt; &amp; co",
    );
  });

  it("leaves a plain value as it is", () => {
    expect(slackEscaped("Invoice 12, paid")).toBe("Invoice 12, paid");
  });
});

describe("teamsEscaped", () => {
  it("names no address behind a value's words, inline or by reference", () => {
    expect(
      teamsEscaped(
        "[pay](https://x.example) [here][1]\n[1]: https://x.example",
      ),
    ).toBe(
      "[pay]\u2060(https://x.example) [here]\u2060[1]\u2060\n[1]\u2060: https://x.example",
    );
  });

  it("leaves a plain value as it is", () => {
    expect(teamsEscaped("Invoice 12, paid (late)")).toBe(
      "Invoice 12, paid (late)",
    );
  });
});

describe("tryAutomationInputSchema", () => {
  const shown = {
    tableId: TABLE,
    name: "On screen",
    trigger: { type: "row_created" },
    actions: [{ type: "update_record", values: { note: "Seen" } }],
  };

  it("takes an automation saved or not, held to the shape of a save", () => {
    const takes = (more: object) =>
      tryAutomationInputSchema.safeParse({ ...shown, ...more }).success;
    expect(takes({})).toBe(true);
    expect(takes({ automationId: TABLE })).toBe(true);
    expect(takes({ automationId: "mine" })).toBe(false);
    expect(takes({ actions: [] })).toBe(false);
    // An action about a row, on what gives none.
    expect(takes({ trigger: { type: "webhook" } })).toBe(false);
  });
});

describe("what an automation and its steps are there for", () => {
  const step = { type: "delete_record", description: "  Once paid  " };
  const parsed = (change: object = {}) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Close",
      trigger: { type: "row_created" },
      actions: [
        step,
        {
          type: "branch",
          description: "Paid late",
          when: { conjunction: "and", conditions: [] },
          then: [step, { type: "delete_record", description: "   " }],
        },
      ],
      ...change,
    });

  it("is kept on each step, nested ones included, and none when left empty", () => {
    expect(parsed({ description: " Files it " }).data).toMatchObject({
      description: "Files it",
      actions: [
        { description: "Once paid" },
        { description: "Paid late", then: [{ description: "Once paid" }, {}] },
      ],
    });
    const [, branch] = parsed().data?.actions ?? [];
    expect(JSON.stringify(branch)).not.toContain('"description":""');
    expect(parsed().data?.description).toBeUndefined();
  });

  it("is refused beyond the length of any description", () => {
    const long = "a".repeat(2_001);
    expect(parsed({ description: long }).success).toBe(false);
    expect(parsed({ actions: [{ ...step, description: long }] }).success).toBe(
      false,
    );
  });
});

describe("an action whose failure is passed over", () => {
  const parsed = (actions: object[], type = "webhook") =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Goes on",
      trigger: { type },
      actions,
    });
  const step = { type: "delete_record", goOn: true };
  const chat = {
    type: "send_slack",
    url: "https://hooks.example.org/in",
    message: "Done",
  };

  it("says so on the action itself, wherever it stands, and is absent otherwise", () => {
    const branch = {
      type: "branch",
      goOn: true,
      when: {
        conjunction: "and",
        conditions: [{ column: "state", op: "is_empty" }],
      },
      then: [step, { type: "delete_record" }],
    };
    const loop = {
      type: "for_each",
      goOn: true,
      tableId: TABLE,
      actions: [step],
    };
    const { data, error } = parsed([branch, loop, chat], "row_created");
    expect(error).toBeUndefined();
    expect(data?.actions.map((action) => goesOn(action))).toEqual([
      true,
      true,
      false,
    ]);
    const [first] = data?.actions ?? [];
    expect(
      first?.type === "branch" && first.then.map((step) => goesOn(step)),
    ).toEqual([true, false]);
  });

  it("is refused where nothing could go on without it, and said in one way", () => {
    const wait = {
      type: "wait",
      id: "00000000-0000-4000-8000-000000000001",
      amount: 1,
      unit: "days",
    };
    const answer = { type: "answer", status: 200, body: "{}" };
    expect(parsed([wait, chat]).success).toBe(true);
    expect(parsed([{ ...wait, goOn: true }, chat]).success).toBe(false);
    expect(parsed([answer]).success).toBe(true);
    expect(parsed([{ ...answer, goOn: true }]).success).toBe(false);
    expect(parsed([{ ...chat, goOn: true }]).success).toBe(true);
    expect(parsed([{ ...chat, goOn: false }]).success).toBe(false);
    expect(
      (["wait", "answer", "send_slack"] as const).map((type) => mayGoOn(type)),
    ).toEqual([false, false, true]);
  });
});

describe("createAutomationInputSchema", () => {
  it("accepts a row trigger with an update action", () => {
    expect(
      createAutomationInputSchema.safeParse({
        tableId: TABLE,
        name: "Clôture",
        trigger: { type: "row_updated", columns: ["statut"] },
        actions: [{ type: "update_record", values: { note: "Vu le {{now}}" } }],
      }).success,
    ).toBe(true);
  });

  it("refuses row actions on a schedule, plain http calls, and a week without day", () => {
    const schedule = {
      type: "schedule",
      every: "day",
      at: "08:00",
      timeZone: "Europe/Paris",
    };
    expect(
      createAutomationInputSchema.safeParse({
        tableId: TABLE,
        name: "x",
        trigger: schedule,
        actions: [{ type: "update_record", values: { a: "b" } }],
      }).success,
    ).toBe(false);
    expect(
      createAutomationInputSchema.safeParse({
        tableId: TABLE,
        name: "x",
        trigger: { type: "row_created" },
        actions: [{ type: "call_webhook", url: "http://example.com" }],
      }).success,
    ).toBe(false);
    expect(
      createAutomationInputSchema.safeParse({
        tableId: TABLE,
        name: "x",
        trigger: { type: "row_created" },
        actions: [
          {
            type: "call_webhook",
            url: "https://hooks.example.com/x",
            headers: { Authorization: "Bearer {{secret.TOKEN}}" },
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      createAutomationInputSchema.safeParse({
        tableId: TABLE,
        name: "x",
        trigger: { type: "row_created" },
        actions: [
          {
            type: "call_webhook",
            url: "https://hooks.example.com/x",
            headers: { Host: "other.example.org" },
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      createAutomationInputSchema.safeParse({
        tableId: TABLE,
        name: "x",
        trigger: { ...schedule, every: "week" },
        actions: [{ type: "send_email", to: "a@b.c", subject: "s", body: "b" }],
      }).success,
    ).toBe(false);
  });
});

describe("a notification to the people a row names", () => {
  const PERSON = "00000000-0000-4000-8000-00000000000a";
  const saved = (trigger: unknown, actions: unknown[]) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Tell them",
      trigger,
      actions,
    }).success;
  const tells = (step: object) => ({ type: "notify", message: "m", ...step });
  const everyDay = {
    type: "schedule",
    every: "day",
    at: "08:00",
    timeZone: "Europe/Paris",
  };

  it("takes accounts, fields of the row, or both", () => {
    const created = { type: "row_created" };
    expect(saved(created, [tells({ users: [PERSON] })])).toBe(true);
    expect(saved(created, [tells({ users: [], columns: ["owner"] })])).toBe(
      true,
    );
    expect(
      saved(created, [tells({ users: [PERSON], columns: ["owner", "lead"] })]),
    ).toBe(true);
    // A deleted row still names its people, as the trail kept them.
    expect(
      saved({ type: "row_deleted" }, [
        tells({ users: [], columns: ["owner"] }),
      ]),
    ).toBe(true);
  });

  it("refuses a step that tells nobody, and more fields than it takes", () => {
    const created = { type: "row_created" };
    expect(saved(created, [tells({ users: [] })])).toBe(false);
    expect(saved(created, [tells({ users: [], columns: [] })])).toBe(false);
    const fields = (count: number) =>
      Array.from({ length: count }, (_, index) => `field_${String(index)}`);
    expect(saved(created, [tells({ users: [], columns: fields(20) })])).toBe(
      true,
    );
    expect(saved(created, [tells({ users: [], columns: fields(21) })])).toBe(
      false,
    );
    expect(
      saved(created, [tells({ users: [], columns: ["not a name"] })]),
    ).toBe(false);
  });

  it("refuses a row's people where no row started the run, outside a loop", () => {
    const named = tells({ users: [PERSON], columns: ["owner"] });
    expect(saved(everyDay, [named])).toBe(false);
    expect(saved({ type: "webhook" }, [named])).toBe(false);
    expect(saved(everyDay, [tells({ users: [PERSON] })])).toBe(true);
    // A loop's step is about the loop's row.
    expect(
      saved(everyDay, [
        { type: "for_each", tableId: TABLE, limit: 5, actions: [named] },
      ]),
    ).toBe(true);
  });

  it("refuses to mail a row's files there too", () => {
    const mails = (attachments?: string[]) => ({
      type: "send_email",
      to: "ada@example.org",
      subject: "s",
      body: "",
      ...(attachments ? { attachments } : {}),
    });
    expect(saved({ type: "row_created" }, [mails(["papers"])])).toBe(true);
    expect(saved({ type: "row_created" }, [mails([])])).toBe(false);
    expect(saved(everyDay, [mails(["papers"])])).toBe(false);
    expect(saved(everyDay, [mails()])).toBe(true);
    expect(
      saved(everyDay, [
        {
          type: "for_each",
          tableId: TABLE,
          limit: 5,
          actions: [mails(["papers"])],
        },
      ]),
    ).toBe(true);
  });
});

describe("an automation that reads a dashboard", () => {
  const read = {
    type: "read_dashboard" as const,
    dashboardId: "33333333-3333-4333-8333-333333333333",
  };
  const saved = (trigger: object, ...actions: object[]) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Told",
      trigger,
      actions,
    }).success;

  it("needs no row: any trigger may start it, and any step hold it", () => {
    for (const type of ["row_created", "webhook", "row_deleted"]) {
      expect(saved({ type }, read), type).toBe(true);
    }
    expect(
      saved(
        { type: "row_created" },
        {
          type: "branch",
          when: { conjunction: "and", conditions: [] },
          then: [read],
        },
      ),
    ).toBe(true);
    expect(saved({ type: "webhook" }, { ...read, dashboardId: "" })).toBe(
      false,
    );
    expect(saved({ type: "webhook" }, { ...read, tableId: TABLE })).toBe(false);
  });

  it("takes nothing out by itself: the step after it does", () => {
    const tell = {
      type: "notify" as const,
      users: [TABLE],
      message: "{{dashboard_text}}",
    };
    const post: AutomationAction = {
      type: "send_slack",
      url: "https://hooks.slack.com/services/x",
      message: "{{dashboard_text}}",
    };
    expect(readsDashboards([read])).toBe(true);
    expect(readsDashboards([tell])).toBe(false);
    expect(tablesTakenOut([read, tell], TABLE)).toEqual([]);
    expect(tablesTakenOut([read, post], TABLE)).toEqual([TABLE]);
  });
});

describe("the rows a step is given whole", () => {
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const url = "https://hooks.example.org/in";
  const script = { type: "run_script" as const, code: "return 1;" };
  const call = { type: "call_webhook" as const, url };
  const told = (...actions: AutomationAction[]) =>
    tablesToldWhole(actions, TABLE);

  it("are its table's, for a script or a call that says no body", () => {
    expect(told(script)).toEqual([TABLE]);
    expect(told(call)).toEqual([TABLE]);
    expect(told({ ...call, method: "PATCH" })).toEqual([TABLE]);
  });

  it("are a loop's too, for a step of it", () => {
    const each = (actions: AutomationStep[]): AutomationAction => ({
      type: "for_each",
      tableId: OTHER,
      limit: 5,
      actions,
    });
    expect(told(each([call]))).toEqual([TABLE, OTHER]);
    expect(told(each([{ ...call, body: "{{name}}" }]))).toEqual([]);
  });

  it("are none's where each step names what it sends, sends nothing, or is aside", () => {
    expect(told({ ...call, body: "{}" })).toEqual([]);
    expect(told({ ...call, method: "GET" })).toEqual([]);
    expect(told({ ...call, method: "DELETE" })).toEqual([]);
    expect(told({ ...script, aside: true })).toEqual([]);
    expect(told({ type: "delete_record" })).toEqual([]);
  });
});

describe("an automation that has rows completed by a link", () => {
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const FORM = "33333333-3333-4333-8333-333333333333";
  const link = { type: "make_link" as const, viewId: FORM };
  const saved = (trigger: object, action: object) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Asked",
      trigger,
      actions: [action],
    }).success;

  it("makes one for a row: the trigger's, or a loop's", () => {
    const each = {
      type: "for_each",
      tableId: OTHER,
      limit: 5,
      actions: [link],
    };
    expect(saved({ type: "row_created" }, link)).toBe(true);
    for (const type of ["webhook", "row_deleted"]) {
      expect(saved({ type }, link)).toBe(false);
      expect(saved({ type }, each)).toBe(true);
    }
  });

  it("opens it for a year at most, to signed-in people when it says so", () => {
    const asked = (more: object) =>
      saved({ type: "row_created" }, { ...link, ...more });
    expect(asked({ days: 1, signedInOnly: true })).toBe(true);
    expect(asked({ days: 365 })).toBe(true);
    expect(asked({ days: 0 })).toBe(false);
    expect(asked({ days: 366 })).toBe(false);
    expect(asked({ viewId: "" })).toBe(false);
    expect(asked({ password: "kept in clear" })).toBe(false);
  });

  it("says which tables' rows it opens, and takes them out", () => {
    const branch: AutomationAction = {
      type: "branch",
      when: { conjunction: "and", conditions: [] },
      then: [link],
    };
    const each: AutomationAction = {
      type: "for_each",
      tableId: OTHER,
      limit: 5,
      actions: [link],
    };
    const made = (actions: AutomationAction[]) =>
      linksMade(actions, TABLE).map(({ tableId }) => tableId);
    expect(made([branch, each])).toEqual([TABLE, OTHER]);
    expect(made([{ type: "delete_record" }])).toEqual([]);
    expect(tablesTakenOut([branch], TABLE)).toEqual([TABLE]);
    expect(tablesTakenOut([each], TABLE)).toContain(OTHER);
  });

  it("starts on an answer that completes a row only when it is asked to", () => {
    const seen = { type: "notify", users: [OTHER], message: "Answered" };
    expect(saved({ type: "form_submitted", completes: true }, seen)).toBe(true);
    expect(saved({ type: "form_submitted", completes: false }, seen)).toBe(
      false,
    );
  });
});

describe("an automation that calls another, or answers its caller", () => {
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const call = { type: "call_automation" as const, automationId: OTHER };
  const answer = { type: "answer" as const, status: 200, body: "{}" };
  const everyDay = {
    type: "schedule",
    every: "day",
    at: "08:00",
    timeZone: "UTC",
  };
  const saved = (trigger: object, actions: object[]) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Kept",
      trigger,
      actions,
    }).success;
  const loop = (action: object) => ({
    type: "for_each",
    tableId: OTHER,
    limit: 5,
    actions: [action],
  });

  it("calls about a row: the trigger's, or a loop's", () => {
    expect(saved({ type: "row_created" }, [call])).toBe(true);
    expect(saved({ type: "called" }, [call])).toBe(true);
    for (const trigger of [
      everyDay,
      { type: "webhook" },
      { type: "row_deleted" },
    ]) {
      expect(saved(trigger, [call])).toBe(false);
      expect(saved(trigger, [loop(call)])).toBe(true);
    }
  });

  it("says which are called, each about the rows of its table", () => {
    const branch: AutomationAction = {
      type: "branch",
      when: { conjunction: "and", conditions: [] },
      then: [call],
      otherwise: [{ type: "delete_record" }],
    };
    expect(
      automationsCalled(
        [branch, loop(call) as AutomationAction, answer],
        TABLE,
      ),
    ).toEqual([
      { automationId: OTHER, tableId: TABLE },
      { automationId: OTHER, tableId: OTHER },
    ]);
  });

  it("says which fields are written, each with the table of its row", () => {
    const mark = { type: "update_record", values: { state: "done", by: "x" } };
    const copy = {
      type: "create_record",
      tableId: OTHER,
      values: { title: "{{title}}" },
    };
    const actions = [
      mark,
      copy,
      loop(mark),
      { ...copy, aside: true },
      { type: "delete_record" },
      call,
    ] as AutomationAction[];
    expect(fieldsWritten(actions, TABLE)).toEqual([
      { tableId: TABLE, column: "state" },
      { tableId: TABLE, column: "by" },
      { tableId: OTHER, column: "title" },
      { tableId: OTHER, column: "state" },
      { tableId: OTHER, column: "by" },
    ]);
    expect(fieldsWritten([call, answer] as AutomationAction[], TABLE)).toEqual(
      [],
    );
  });

  it("answers a call alone, once, at the end, and never after a file", () => {
    const webhook = { type: "webhook" };
    const mail = { type: "send_email", to: "a@example.org", subject: "s" };
    const file = {
      type: "import_file",
      url: "https://files.example.org/stock.csv",
      fields: [{ header: "Ref", column: "ref" }],
      key: "ref",
    };
    expect(saved(webhook, [{ ...mail, body: "" }, answer])).toBe(true);
    expect(saved(everyDay, [answer])).toBe(false);
    expect(saved(webhook, [answer, { ...mail, body: "" }])).toBe(false);
    expect(saved(webhook, [answer, answer])).toBe(false);
    expect(saved(webhook, [file, answer])).toBe(false);
    expect(saved(webhook, [loop(answer)])).toBe(false);
    const actions = [file, answer] as AutomationAction[];
    expect(answerRefusal({ trigger: { type: "webhook" }, actions })).toBe(
      "import",
    );
    expect(answersCall(actions)).toBe(true);
    expect(answersCall([call])).toBe(false);
  });

  it("answers with a status that has a body, and is no redirection", () => {
    const takes = (status: number) =>
      saved({ type: "webhook" }, [{ ...answer, status }]);
    expect([200, 201, 299, 400, 404, 599].filter(takes)).toHaveLength(6);
    expect(
      [100, 199, 204, 205, 301, 304, 399, 600, 200.5].filter(takes),
    ).toEqual([]);
  });

  it("takes the values it answers out, and not those of the one it calls", () => {
    expect(tablesTakenOut([answer], TABLE)).toEqual([TABLE]);
    expect(tablesTakenOut([call], TABLE)).toEqual([]);
  });
});

describe("an automation that waits", () => {
  const id = "44444444-4444-4444-8444-444444444444";
  const other = "55555555-5555-4555-8555-555555555555";
  const wait = { type: "wait", id, amount: 3, unit: "hours" };
  const write = { type: "update_record", values: { state: "late" } };
  const created = { type: "row_created" };
  const saved = (trigger: object, actions: object[]) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Reminder",
      trigger,
      actions,
    }).success;

  it("waits before other actions, whatever starts it, as often as it names", () => {
    expect(saved(created, [write, wait, write])).toBe(true);
    expect(saved(created, [wait, write, { ...wait, id: other }, write])).toBe(
      true,
    );
    const mail = {
      type: "send_email",
      to: "ada@example.org",
      subject: "Late",
      body: "",
    };
    expect(saved({ type: "webhook" }, [wait, mail])).toBe(true);
  });

  it("is refused last, held by another action, twice by one name, or before an answer", () => {
    expect(saved(created, [write, wait])).toBe(false);
    expect(saved(created, [wait, write, wait, write])).toBe(false);
    const when = { conjunction: "and", conditions: [] };
    expect(
      saved(created, [{ type: "branch", when, then: [wait, write] }]),
    ).toBe(false);
    expect(
      saved(created, [
        { type: "for_each", tableId: TABLE, actions: [wait, write] },
      ]),
    ).toBe(false);
    const answer = { type: "answer", status: 200, body: "" };
    const actions = [wait, answer] as AutomationAction[];
    expect(saved({ type: "webhook" }, actions)).toBe(false);
    expect(answerRefusal({ trigger: { type: "webhook" }, actions })).toBe(
      "wait",
    );
  });

  it("lasts a minute to a year, in whole units", () => {
    const lasts = (amount: number, unit: string) =>
      saved(created, [{ ...wait, amount, unit }, write]);
    for (const [unit, inADay] of Object.entries(WAIT_UNITS)) {
      expect(lasts(1, unit)).toBe(true);
      expect(lasts(MAX_WAIT_DAYS * inADay, unit)).toBe(true);
      expect(lasts(MAX_WAIT_DAYS * inADay + 1, unit)).toBe(false);
    }
    expect(lasts(0, "days")).toBe(false);
    expect(lasts(1.5, "hours")).toBe(false);
    expect(lasts(1, "weeks")).toBe(false);
  });

  it("may end as its row meets a condition, where a row starts it", () => {
    const until = {
      conjunction: "and",
      conditions: [{ column: "state", op: "is", value: "done" }],
    };
    const mail = {
      type: "send_email",
      to: "ada@example.org",
      subject: "Late",
      body: "",
    };
    const waits = (trigger: object, condition: unknown = until) =>
      saved(trigger, [{ ...wait, until: condition }, mail]);
    expect(waits(created)).toBe(true);
    expect(waits({ type: "commented", on: "added" })).toBe(true);
    expect(waits({ type: "webhook" })).toBe(false);
    // Deleted, it changes no more.
    expect(waits({ type: "row_deleted" })).toBe(false);
    expect(waits(created, "done")).toBe(false);
  });

  it("finds its place by the wait's name, wherever it now stands", () => {
    const actions = [write, wait, write] as AutomationAction[];
    expect(placeAfterWait(actions, id)).toBe(2);
    expect(placeAfterWait(actions.slice(1), id)).toBe(1);
    expect(placeAfterWait(actions, other)).toBeNull();
  });

  it("is over at the same time of day, some days on, when the clocks change", () => {
    const at = (amount: number, unit: "minutes" | "hours" | "days") =>
      waitOver(
        { amount, unit },
        // Noon and thirty seconds in Paris, the day before summer time.
        new Date("2026-03-28T11:00:30.500Z"),
        "Europe/Paris",
      ).toISOString();
    expect(at(1, "days")).toBe("2026-03-29T10:00:30.500Z");
    expect(at(24, "hours")).toBe("2026-03-29T11:00:30.500Z");
    expect(at(5, "minutes")).toBe("2026-03-28T11:05:30.500Z");
    // A month's end is no end.
    expect(at(4, "days")).toBe("2026-04-01T10:00:30.500Z");
  });
});

describe("a figure that passes a value", () => {
  const when = (rest: object) => ({
    type: "figure_passes",
    fn: "sum",
    column: "stock",
    is: "lt",
    value: "10",
    ...rest,
  });
  const taken = (rest: object) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Stock",
      trigger: when(rest),
      actions: [
        { type: "send_email", to: "a@example.org", subject: "s", body: "b" },
      ],
    }).success;
  const open = (column: string) => ({
    conjunction: "and" as const,
    conditions: [{ column, op: "is" as const, value: "Open" }],
  });

  it("is a figure that gives a number, held to an exact one", () => {
    expect(taken({})).toBe(true);
    expect(taken({ value: "-0.50", is: "gte" })).toBe(true);
    expect(taken({ filter: open("state") })).toBe(true);
    // A date passes nothing, and neither does what is no number.
    expect(taken({ fn: "earliest" })).toBe(false);
    expect(taken({ value: "" })).toBe(false);
    expect(taken({ value: "ten" })).toBe(false);
    expect(taken({ value: 10 })).toBe(false);
    expect(taken({ is: "is" })).toBe(false);
  });

  it("is of a field, but for a count of the rows", () => {
    expect(taken({ column: undefined })).toBe(false);
    expect(taken({ fn: "count_all" })).toBe(false);
    expect(taken({ fn: "count_all", column: undefined })).toBe(true);
  });

  it("names its own field and those of its filter, each once", () => {
    const fields = (rest: object) =>
      figureFields(when(rest) as unknown as FigureTrigger);
    expect(fields({})).toEqual(["stock"]);
    expect(fields({ filter: open("state") })).toEqual(["stock", "state"]);
    expect(fields({ filter: open("stock") })).toEqual(["stock"]);
    expect(fields({ fn: "count_all", column: undefined })).toEqual([]);
  });

  it("counts its filter among the automation's own", () => {
    const filters = (rest: object) =>
      automationFilters({
        tableId: TABLE,
        trigger: when(rest) as unknown as AutomationTrigger,
        actions: [],
      });
    expect(filters({ filter: open("state") })).toEqual([
      { tableId: TABLE, filter: open("state") },
    ]);
    expect(filters({})).toEqual([]);
  });

  it("is past it by the comparison asked, the value itself on one side", () => {
    const past = (is: FigureTrigger["is"], figure: unknown) =>
      figurePasses({ fn: "sum", is, value: "10" }, figure);
    const at = (figure: unknown) =>
      (["lt", "lte", "gte", "gt"] as const).filter((is) => past(is, figure));
    expect(at("9.99")).toEqual(["lt", "lte"]);
    expect(at("10.00")).toEqual(["lte", "gte"]);
    expect(at("10.01")).toEqual(["gte", "gt"]);
    // By their value, not letter by letter; a count comes as a number.
    expect(at("9")).toEqual(["lt", "lte"]);
    expect(at("100")).toEqual(["gte", "gt"]);
    expect(at(1e21)).toEqual(["gte", "gt"]);
  });

  it("holds the sum of no row as zero, and any other figure of nothing to nothing", () => {
    const under = (fn: FigureTrigger["fn"]) =>
      figurePasses({ fn, is: "lt", value: "10" }, null);
    expect(under("sum")).toBe(true);
    expect(under("avg")).toBe(false);
    expect(under("min")).toBe(false);
    expect(figurePasses({ fn: "sum", is: "lt", value: "10" }, "NaN")).toBe(
      false,
    );
  });
});

describe("what each trigger gives its actions of a row", () => {
  // One of each: a trigger added to the schema has its line here, or the
  // record does not compile.
  const TRIGGERS: Record<AutomationTrigger["type"], object> = {
    row_created: {},
    row_updated: {},
    value_changed: { column: "status" },
    enters_filter: { filter: { conjunction: "and", conditions: [] } },
    form_submitted: {},
    schedule: { every: "day", at: "08:00", timeZone: "Europe/Paris" },
    button: { column: "go" },
    row_deleted: {},
    step_taken: {},
    commented: { on: "added" },
    webhook: {},
    called: {},
    figure_passes: { fn: "count_all", is: "gte", value: "10" },
  };
  const saved = (trigger: object, action: object) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Kept",
      trigger,
      actions: [action],
    }).success;
  const person = "00000000-0000-4000-8000-00000000000a";
  const file = {
    type: "import_file",
    url: "https://files.example.org/stock.csv",
    fields: [{ header: "Ref", column: "ref" }],
    key: "ref",
  };

  it("lets every trigger tell an account, whatever it gives", () => {
    for (const [type, rest] of Object.entries(TRIGGERS)) {
      expect(
        saved(
          { type, ...rest },
          { type: "notify", message: "m", users: [person] },
        ),
        type,
      ).toBe(true);
    }
  });

  it("holds the three rules to what the trigger gives, for each of them", () => {
    for (const [type, rest] of Object.entries(TRIGGERS)) {
      const trigger = { type, ...rest };
      const gives = triggerRow(type as AutomationTrigger["type"]);
      // An action on the trigger's row asks for the row itself.
      expect(saved(trigger, { type: "delete_record" }), type).toBe(
        gives === "row",
      );
      // A row's people are told where there is, or was, a row.
      expect(
        saved(trigger, {
          type: "notify",
          message: "m",
          users: [],
          columns: ["owner"],
        }),
        type,
      ).toBe(gives !== "none");
      // A file is imported on what comes from outside the table.
      expect(saved(trigger, file), type).toBe(gives === "none");
    }
    expect(triggerRow("row_deleted")).toBe("gone");
    expect(triggerRow("schedule")).toBe("none");
    expect(triggerRow("webhook")).toBe("none");
    expect(
      Object.keys(TRIGGERS).filter(
        (type) => triggerRow(type as AutomationTrigger["type"]) === "row",
      ),
    ).toEqual([
      "row_created",
      "row_updated",
      "value_changed",
      "enters_filter",
      "form_submitted",
      "button",
      "step_taken",
      "commented",
      "called",
    ]);
    expect(saved({ type: "commented" }, { type: "delete_record" })).toBe(false);
  });
});

describe("branches, loops, and rowless triggers", () => {
  const parse = (trigger: unknown, actions: unknown[]) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "x",
      trigger,
      actions,
    }).success;
  const when = {
    conjunction: "and",
    conditions: [{ column: "statut", op: "is", value: "fait" }],
  };
  const update = { type: "update_record", values: { note: "vu" } };

  it("writes at most 50 fields in one action", () => {
    const values = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`c${String(index)}`, "v"]),
      );
    expect(
      parse({ type: "row_created" }, [
        { type: "update_record", values: values(50) },
      ]),
    ).toBe(true);
    expect(
      parse({ type: "row_created" }, [
        { type: "update_record", values: values(51) },
      ]),
    ).toBe(false);
  });

  it("refuses a week with no day, and a row's action among a rowless trigger's", () => {
    const at = { type: "schedule", at: "09:00", timeZone: "UTC" };
    const create = { type: "create_record", tableId: TABLE, values: {} };
    expect(parse({ ...at, every: "week" }, [create])).toBe(false);
    expect(parse({ ...at, every: "week", weekday: 2 }, [create])).toBe(true);
    expect(parse({ ...at, every: "day" }, [create])).toBe(true);
    expect(parse({ ...at, every: "week", weekday: 2 }, [update])).toBe(false);
    expect(parse({ ...at, every: "day" }, [{ type: "delete_record" }])).toBe(
      false,
    );
    expect(parse({ type: "webhook" }, [create, update])).toBe(false);
    expect(parse({ type: "webhook" }, [create])).toBe(true);
  });

  it("accepts a branch and a loop of plain actions", () => {
    expect(
      parse({ type: "row_created" }, [
        {
          type: "branch",
          when,
          then: [update],
          otherwise: [{ type: "delete_record" }],
        },
        {
          type: "for_each",
          tableId: TABLE,
          filter: when,
          limit: 5,
          actions: [update],
        },
      ]),
    ).toBe(true);
  });

  it("refuses an action inside a branch that holds others, and too many", () => {
    const branch = { type: "branch", when, then: [update] };
    expect(
      parse({ type: "row_created" }, [{ ...branch, then: [branch] }]),
    ).toBe(false);
    expect(
      parse({ type: "row_created" }, [
        { ...branch, then: Array(11).fill(update) },
      ]),
    ).toBe(false);
    expect(
      parse(
        { type: "row_created" },
        Array(MAX_AUTOMATION_ACTIONS).fill(update),
      ),
    ).toBe(true);
    expect(
      parse(
        { type: "row_created" },
        Array(MAX_AUTOMATION_ACTIONS + 1).fill(update),
      ),
    ).toBe(false);
    expect(
      parse({ type: "row_created" }, [
        { type: "for_each", tableId: TABLE, limit: 101, actions: [update] },
      ]),
    ).toBe(false);
  });

  it("keeps the trigger's row actions off triggers without one, but not a loop's", () => {
    for (const trigger of [{ type: "webhook" }, { type: "row_deleted" }]) {
      expect(parse(trigger, [update])).toBe(false);
      expect(parse(trigger, [{ type: "delete_record" }])).toBe(false);
      expect(parse(trigger, [{ type: "branch", when, then: [update] }])).toBe(
        false,
      );
      expect(
        parse(trigger, [
          { type: "for_each", tableId: TABLE, limit: 5, actions: [update] },
        ]),
      ).toBe(true);
    }
  });
});

describe("webhookTemplateValues", () => {
  it("gives the body's fields, those inside them and a list's first, as text", () => {
    expect(
      webhookTemplateValues({
        who: "Ada",
        "order-ref": 42,
        paid: true,
        order: { id: 7, lines: [1, 2] },
        none: null,
      }),
    ).toEqual({
      body: '{"who":"Ada","order-ref":42,"paid":true,"order":{"id":7,"lines":[1,2]},"none":null}',
      body_who: "Ada",
      body_order_ref: "42",
      body_paid: "true",
      body_order: '{"id":7,"lines":[1,2]}',
      body_order_id: "7",
      body_order_lines: "[1,2]",
      body_order_lines_0: "1",
      body_order_lines_1: "2",
      body_none: "",
    });
  });

  it("keeps a bounded number of fields, each of a bounded length", () => {
    const fields = (count: number, prefix: string) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `${prefix}${String(index)}`,
          "v",
        ]),
      );
    const values = webhookTemplateValues({
      ...fields(120, "k"),
      ["n".repeat(100)]: "x".repeat(12_000),
    });
    // 100 fields and the body: the long one comes after the cut.
    expect(Object.keys(values)).toHaveLength(101);
    expect(values.body).toHaveLength(10_000);
    const nested = webhookTemplateValues({
      ["o".repeat(100)]: "x".repeat(5_000),
      inner: { ...fields(60, "i"), ["n".repeat(100)]: "y".repeat(5_000) },
    });
    const [outer] = Object.keys(nested).filter((key) =>
      key.startsWith("body_oo"),
    );
    expect(outer).toHaveLength(63);
    expect(nested[outer ?? ""]).toHaveLength(4_000);
    // The body, its two fields, and 50 of the inner object's 61.
    expect(Object.keys(nested)).toHaveLength(53);
    const long = webhookTemplateValues({
      ["o".repeat(50)]: { ["n".repeat(10)]: "y".repeat(5_000) },
    });
    const inner = Object.keys(long).find((key) => key.endsWith("n"));
    expect(inner).toHaveLength(63);
    expect(long[inner ?? ""]).toHaveLength(4_000);
  });

  it("gives only `body` for a body that holds no field, and a list by its places", () => {
    expect(webhookTemplateValues("hi")).toEqual({ body: '"hi"' });
    expect(webhookTemplateValues(undefined)).toEqual({ body: "null" });
    expect(webhookTemplateValues([1, { id: "a" }])).toEqual({
      body: '[1,{"id":"a"}]',
      body_0: "1",
      body_1: '{"id":"a"}',
      body_1_id: "a",
    });
    const ten = webhookTemplateValues(Array.from({ length: 12 }, () => "x"));
    expect(ten).toHaveProperty("body_9");
    expect(ten).not.toHaveProperty("body_10");
  });

  it("goes four levels down, and no further", () => {
    const values = webhookTemplateValues({ a: { b: { c: { d: { e: 1 } } } } });
    expect(values.body_a_b_c_d).toBe('{"e":1}');
    expect(values).not.toHaveProperty("body_a_b_c_d_e");
  });

  it("gives of two keys that come out alike the one nearer the top, in any order", () => {
    const [above, below] = [{ user_id: "above" }, { user: { id: "below" } }];
    expect(webhookTemplateValues({ ...above, ...below }).body_user_id).toBe(
      "above",
    );
    expect(webhookTemplateValues({ ...below, ...above }).body_user_id).toBe(
      "above",
    );
  });

  it("gives some thousands of keys at most, whatever a caller sends", () => {
    const fifty = (inside: unknown) =>
      Object.fromEntries(
        Array.from({ length: 50 }, (_, index) => [`k${String(index)}`, inside]),
      );
    const values = webhookTemplateValues(fifty(fifty(fifty("v"))));
    expect(Object.keys(values).length).toBeLessThanOrEqual(5_101);
    // The nearer the top, the first given.
    expect(values).toHaveProperty("body_k49_k49");
  });
});

describe("what a call is answered, for the actions after it", () => {
  const answered = (body: string, status = 200) =>
    responseValues({ status, body });

  it("gives its status, its text, and its fields when it is JSON", () => {
    expect(
      answered('{"id":7,"status":"open","items":[{"sku":"A1"}]}', 201),
    ).toEqual({
      http_status: "201",
      response: '{"id":7,"status":"open","items":[{"sku":"A1"}]}',
      response_id: "7",
      response_status: "open",
      response_items: '[{"sku":"A1"}]',
      response_items_0: '{"sku":"A1"}',
      response_items_0_sku: "A1",
    });
    expect(answered("Accepted")).toEqual({
      http_status: "200",
      response: "Accepted",
    });
    expect(answered("", 204)).toEqual({ http_status: "204", response: "" });
  });

  it("reads JSON that starts with a byte order mark, and an identifier past 2^53 as written", () => {
    expect(answered('\uFEFF{"id":12345678901234567890}').response_id).toBe(
      "12345678901234567890",
    );
    expect(answered('{"id":9007199254740991}').response_id).toBe(
      "9007199254740991",
    );
  });

  it("gives a cut answer's text, and no field of it", () => {
    expect(Object.keys(answered('{"id":7,"na'))).toEqual([
      "http_status",
      "response",
    ]);
    // Nested past what can be walked: a text as well.
    const deep = "[".repeat(200_000) + "]".repeat(200_000);
    expect(Object.keys(answered(deep))).toEqual(["http_status", "response"]);
  });

  it("takes out of it what it is told to hide, as it reads and not as it is spelt", () => {
    const hide = (text: string) => text.replaceAll("a/b+c", "••••");
    const told = (body: string) => responseValues({ status: 200, body }, hide);
    expect(
      told(String.raw`{"sent":"Bearer a\/b\u002Bc","a/b+c":{"n":1},"ok":true}`),
    ).toEqual({
      http_status: "200",
      response: '{"sent":"Bearer ••••","••••":{"n":1},"ok":true}',
      response_sent: "Bearer ••••",
      response_____: '{"n":1}',
      response______n: "1",
      response_ok: "true",
    });
    // Nothing taken out: as it came, its spaces and its numbers included.
    expect(told('{ "n": 1.50 }').response).toBe('{ "n": 1.50 }');
    expect(told("a/b+c, said the address").response).toBe(
      "••••, said the address",
    );
  });

  it("stays JSON where a number is what it hides", () => {
    const values = responseValues(
      { status: 200, body: '{"account":40718263,"price":"12.50","n":4}' },
      (text) => text.replace("40718263", "••••"),
    );
    expect(values).toMatchObject({
      response: '{"account":"••••","price":"12.50","n":4}',
      response_account: "••••",
      response_price: "12.50",
      response_n: "4",
    });
  });

  it("bounds the text, and all its fields together", () => {
    const values = answered(
      JSON.stringify(
        Object.fromEntries(
          Array.from({ length: 60 }, (_, index) => [
            `k${String(index)}`,
            "v".repeat(5_000),
          ]),
        ),
      ),
    );
    expect(values.response).toHaveLength(10_000);
    const fields = Object.entries(values).filter(([key]) =>
      key.startsWith("response_"),
    );
    expect(fields).toHaveLength(25);
    expect(fields[0]?.[1]).toHaveLength(4_000);
  });

  it("knows its keys, and whether an automation has any", () => {
    // An empty name of an answer gives the third.
    for (const key of ["http_status", "response", "response_", "response_id"]) {
      expect(isResponseKey(key), key).toBe(true);
    }
    for (const key of ["responses", "http_status_code", "my_response", "id"]) {
      expect(isResponseKey(key), key).toBe(false);
    }
    const call: AutomationAction = {
      type: "call_webhook",
      url: "https://api.example.org/orders",
    };
    const loop: AutomationAction = {
      type: "for_each",
      tableId: TABLE,
      limit: 5,
      actions: [call],
    };
    expect(makesCalls([loop])).toBe(true);
    expect(makesCalls([{ type: "delete_record" }])).toBe(false);
  });
});

describe("how a call is made", () => {
  const saved = (step: object) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Call",
      trigger: { type: "row_created" },
      actions: [
        { type: "call_webhook", url: "https://api.example.org/o", ...step },
      ],
    }).success;

  it("takes a method and a form's body, and what was saved without either", () => {
    expect(saved({})).toBe(true);
    expect(saved({ method: "GET" })).toBe(true);
    expect(saved({ method: "PATCH", body: "{}" })).toBe(true);
    expect(saved({ method: "DELETE" })).toBe(true);
    expect(saved({ body: "a={{name}}", form: true })).toBe(true);
  });

  it("refuses a method it does not know, a body to a GET, and a form of nothing", () => {
    expect(saved({ method: "TRACE" })).toBe(false);
    expect(saved({ method: "get" })).toBe(false);
    expect(saved({ method: "GET", body: "{}" })).toBe(false);
    expect(saved({ form: true })).toBe(false);
    expect(saved({ body: "a=1", form: false })).toBe(false);
  });

  it("encodes a row's value in a form, where it can add no field", () => {
    expect(
      renderFormBody(" name={{name}}&to=desk&gone={{absent}}\n", {
        name: "Ada & co=1&to=me +é",
      }),
    ).toBe("name=Ada%20%26%20co%3D1%26to%3Dme%20%2B%C3%A9&to=desk&gone=");
    // Half of a character, cut by whoever wrote it, is no reason to fail.
    expect(renderFormBody("a={{half}}", { half: "\uD83D" })).toBe(
      "a=%EF%BF%BD",
    );
  });
});

describe("a script among an automation's actions", () => {
  const withActions = (actions: unknown[], trigger: unknown) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Scripted",
      trigger,
      actions,
    });
  const script = { type: "run_script", code: "return 1;" };

  it("is accepted at the top, in a branch, in a loop, and without a row", () => {
    const parsed = withActions(
      [
        script,
        {
          type: "branch",
          when: { conjunction: "and", conditions: [] },
          then: [script],
        },
        { type: "for_each", tableId: TABLE, actions: [script] },
      ],
      { type: "row_created" },
    );
    expect(parsed.success).toBe(true);
    expect(withActions([script], { type: "webhook" }).success).toBe(true);
    if (parsed.success) expect(hasScript(parsed.data.actions)).toBe(true);
  });

  it("is refused empty, too long, or with a field it does not have", () => {
    const row = { type: "row_created" };
    expect(withActions([{ ...script, code: "" }], row).success).toBe(false);
    expect(
      withActions([{ ...script, code: "x".repeat(MAX_SCRIPT_LENGTH + 1) }], row)
        .success,
    ).toBe(false);
    expect(
      withActions([{ ...script, url: "https://x.test" }], row).success,
    ).toBe(false);
  });

  it("is found at the top, after another action, beside another step", () => {
    const script = { type: "run_script" as const, code: "1" };
    const remove = { type: "delete_record" as const };
    // Scripts may be off (ADR 0099): each of these must be seen.
    expect(hasScript([script])).toBe(true);
    expect(hasScript([remove, script])).toBe(true);
    expect(
      hasScript([
        {
          type: "branch",
          when: { conjunction: "and", conditions: [] },
          then: [remove, script],
        },
      ]),
    ).toBe(true);
    expect(
      hasScript([
        {
          type: "for_each",
          tableId: TABLE,
          limit: 1,
          actions: [remove, script],
        },
      ]),
    ).toBe(true);
    expect(
      hasScript([
        {
          type: "branch",
          when: { conjunction: "and", conditions: [] },
          then: [remove],
          otherwise: [remove],
        },
      ]),
    ).toBe(false);
  });

  it("is found wherever it is, and not where there is none", () => {
    expect(hasScript([{ type: "delete_record" }])).toBe(false);
    expect(
      hasScript([
        {
          type: "branch",
          when: { conjunction: "and", conditions: [] },
          then: [{ type: "delete_record" }],
          otherwise: [{ type: "run_script", code: "1" }],
        },
      ]),
    ).toBe(true);
    expect(
      hasScript([
        {
          type: "for_each",
          tableId: TABLE,
          limit: 1,
          actions: [{ type: "run_script", code: "1" }],
        },
      ]),
    ).toBe(true);
  });
});

describe("the tables an automation takes values out of", () => {
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const THIRD = "33333333-3333-4333-8333-333333333333";
  const url = "https://hooks.example.com/x";
  const outward: AutomationAction[] = [
    { type: "send_email", to: "a@example.com", subject: "s", body: "b" },
    { type: "call_webhook", url },
    { type: "send_slack", url, message: "m" },
    { type: "send_teams", url, message: "m" },
    { type: "run_script", code: "1" },
    { type: "create_record", tableId: OTHER, values: {} },
  ];
  const branch = (
    then: AutomationAction[],
    otherwise?: AutomationAction[],
  ): AutomationAction =>
    ({
      type: "branch",
      when: { conjunction: "and", conditions: [] },
      then,
      ...(otherwise ? { otherwise } : {}),
    }) as AutomationAction;
  const loop = (tableId: string, actions: AutomationAction[]) =>
    ({ type: "for_each", tableId, limit: 1, actions }) as AutomationAction;

  it("follows filters of the trigger, of a branch, a wait and a loop, each on its table", () => {
    const by = (column: string) => ({
      conjunction: "and" as const,
      conditions: [{ column, op: "is" as const, value: "x" }],
    });
    const actions = [
      { type: "branch", when: by("b"), then: [] },
      { type: "wait", id: TABLE, amount: 1, unit: "days", until: by("d") },
      { type: "wait", id: OTHER, amount: 1, unit: "days" },
      { type: "for_each", tableId: OTHER, filter: by("c"), actions: [] },
      loop(OTHER, []),
      { type: "delete_record" },
    ] as unknown as AutomationAction[];
    expect(
      automationFilters({
        tableId: TABLE,
        trigger: { type: "enters_filter", filter: by("a") },
        actions,
      }),
    ).toEqual([
      { tableId: TABLE, filter: by("a") },
      { tableId: TABLE, filter: by("b") },
      { tableId: TABLE, filter: by("d") },
      { tableId: OTHER, filter: by("c") },
    ]);
    expect(
      automationFilters({
        tableId: TABLE,
        trigger: { type: "row_created" },
        actions: [{ type: "delete_record" }],
      }),
    ).toEqual([]);
  });

  it("is none while the values stay in the instance and in their table", () => {
    const update: AutomationAction = { type: "update_record", values: {} };
    expect(
      tablesTakenOut(
        [
          update,
          { type: "delete_record" },
          { type: "create_record", tableId: TABLE, values: {} },
          { type: "notify", users: [OTHER], message: "m" },
          branch([update], [update]),
          loop(TABLE, [update]),
        ],
        TABLE,
      ),
    ).toEqual([]);
  });

  it("is the table, for a step that sends out wherever it stands", () => {
    for (const step of outward) {
      expect(tablesTakenOut([step], TABLE)).toEqual([TABLE]);
      expect(tablesTakenOut([branch([], [step])], TABLE)).toEqual([TABLE]);
      expect(tablesTakenOut([branch([step])], TABLE)).toEqual([TABLE]);
      expect(tablesTakenOut([loop(TABLE, [step])], TABLE)).toEqual([TABLE]);
    }
  });

  it("adds each other table a loop reads, once", () => {
    expect(
      tablesTakenOut(
        [loop(OTHER, []), loop(THIRD, []), loop(OTHER, []), loop(TABLE, [])],
        TABLE,
      ),
    ).toEqual([TABLE, OTHER, THIRD]);
  });
});

describe("the actions a run does", () => {
  const TABLE = "00000000-0000-4000-8000-000000000001";
  const OTHER = "00000000-0000-4000-8000-000000000002";
  const mail = {
    type: "send_email",
    to: "ada@example.org",
    subject: "Hello",
    body: "",
  } satisfies AutomationStep;
  const note = {
    type: "update_record",
    values: { note: "x" },
  } satisfies AutomationStep;
  const aside = <Action extends AutomationAction>(action: Action): Action => ({
    ...action,
    aside: true,
  });
  const loop = (...actions: AutomationStep[]) =>
    ({
      type: "for_each",
      tableId: OTHER,
      limit: 5,
      actions,
    }) satisfies AutomationAction;
  const branch = (then: AutomationStep[], otherwise?: AutomationStep[]) =>
    ({
      type: "branch",
      when: { conjunction: "and", conditions: [] },
      then,
      ...(otherwise ? { otherwise } : {}),
    }) satisfies AutomationAction;

  it("are all but those set aside, inside the others too", () => {
    expect(
      actionsDone([
        aside(note),
        mail,
        branch([aside(mail), note], [note, aside(note)]),
        branch([aside(note)]),
        aside(loop(mail)),
        loop(aside(mail), note),
      ]),
    ).toEqual([mail, branch([note], [note]), branch([]), loop(note)]);
    expect(actionsDone([aside(note)])).toEqual([]);
  });

  it("alone take values out of a table", () => {
    expect(tablesTakenOut([note, mail], TABLE)).toEqual([TABLE]);
    expect(tablesTakenOut([note, aside(mail)], TABLE)).toEqual([]);
    expect(tablesTakenOut([note, aside(loop(note))], TABLE)).toEqual([]);
    expect(tablesTakenOut([loop(aside(mail), note)], TABLE)).toEqual([
      TABLE,
      OTHER,
    ]);
  });

  it("alone keep a caller waiting for its answer", () => {
    const answer = { type: "answer", status: 200, body: "" } as const;
    const wait = {
      type: "wait",
      id: TABLE,
      amount: 1,
      unit: "days",
    } as const;
    const refusal = (...actions: AutomationAction[]) =>
      answerRefusal({ trigger: { type: "webhook" }, actions });
    expect(refusal(wait, note, answer)).toBe("wait");
    expect(refusal(aside(wait), note, answer)).toBeNull();
    expect(refusal(wait, note, aside(answer))).toBeNull();
    expect(answersCall([note, aside(answer)])).toBe(false);
    // Put back, it would not be the last: its place is asked all the same.
    expect(refusal(aside(answer), note)).toBe("last");
  });

  it("leave a run something to do, or nothing", () => {
    const wait = { type: "wait", id: TABLE, amount: 1, unit: "days" } as const;
    expect(leavesToDo([wait, note])).toBe(true);
    expect(leavesToDo([wait, aside(note)])).toBe(false);
    expect(leavesToDo([branch([aside(note)]), loop(aside(mail))])).toBe(false);
    expect(leavesToDo([branch([aside(note)]), loop(mail)])).toBe(true);
    expect(leavesToDo([])).toBe(false);
  });

  it("are at least one, once saved", () => {
    const saved = (...actions: AutomationAction[]) =>
      createAutomationInputSchema.safeParse({
        tableId: TABLE,
        name: "Aside",
        trigger: { type: "row_created" },
        actions,
      }).success;
    expect(saved(aside(note), mail)).toBe(true);
    expect(saved(aside(note))).toBe(false);
    // A condition or a loop around nothing else does nothing either.
    expect(saved(branch([aside(note)]))).toBe(false);
    expect(saved(loop(aside(note)), aside(mail))).toBe(false);
    expect(saved(branch([aside(note)], [note]))).toBe(true);
  });
});

describe("the steps of an automation, wherever they stand", () => {
  const SECOND = "22222222-2222-4222-8222-222222222222";
  const THIRD = "33333333-3333-4333-8333-333333333333";
  const remove: AutomationAction = { type: "delete_record" };
  const update: AutomationAction = { type: "update_record", values: {} };
  const make = (tableId: string): AutomationAction => ({
    type: "create_record",
    tableId,
    values: {},
  });
  const when = { conjunction: "and" as const, conditions: [] };
  const file = {
    type: "import_file",
    url: "https://files.example.org/stock.csv",
    fields: [{ header: "Ref", column: "ref" }],
    key: "ref",
  } as unknown as AutomationAction;
  const actions = [
    update,
    { type: "branch", when, then: [make(SECOND)], otherwise: [remove] },
    { type: "branch", when, then: [update] },
    { type: "for_each", tableId: THIRD, limit: 1, actions: [make(TABLE)] },
    file,
    make(SECOND),
  ] as AutomationAction[];

  it("are read in the order they run, a branch's both sides and a loop's", () => {
    expect(stepsOf(actions)).toEqual([
      update,
      make(SECOND),
      remove,
      update,
      make(TABLE),
      make(SECOND),
    ]);
  });

  it("are none for a file's import or a wait, and none for no action", () => {
    const wait: AutomationAction = {
      type: "wait",
      id: SECOND,
      amount: 1,
      unit: "days",
    };
    expect(stepsOf([file, wait])).toEqual([]);
    expect(stepsOf([])).toEqual([]);
  });

  it("name each other table once: a loop's, and where a row is made", () => {
    expect(tablesNamed(actions)).toEqual([SECOND, THIRD, TABLE]);
    expect(tablesNamed([update, remove, file])).toEqual([]);
  });
});

describe("scriptTemplateValues", () => {
  it("gives an object's keys as text, under script_", () => {
    expect(
      scriptTemplateValues({
        total: 42,
        ok: true,
        name: "Ada",
        none: null,
        list: [1, 2],
        "odd key!": "x",
      }),
    ).toEqual({
      script_total: "42",
      script_ok: "true",
      script_name: "Ada",
      script_none: "",
      script_list: "[1,2]",
      script_odd_key_: "x",
    });
  });

  it("gives anything else as script_result, and nothing for nothing", () => {
    expect(scriptTemplateValues("done")).toEqual({ script_result: "done" });
    expect(scriptTemplateValues([1, 2])).toEqual({ script_result: "[1,2]" });
    expect(scriptTemplateValues(null)).toEqual({});
    expect(scriptTemplateValues(undefined)).toEqual({});
    expect(scriptTemplateValues({ gone: undefined })).toEqual({
      script_gone: "",
    });
  });

  it("keeps a bounded number of keys, each of a bounded length", () => {
    const many = Object.fromEntries(
      Array.from({ length: 80 }, (_, index) => [`k${String(index)}`, "v"]),
    );
    expect(Object.keys(scriptTemplateValues(many))).toHaveLength(50);
    const values = scriptTemplateValues({
      ["k".repeat(100)]: "x".repeat(5_000),
    });
    const [key] = Object.keys(values);
    expect(key).toHaveLength(63);
    expect(values[key ?? ""]).toHaveLength(4_000);
    expect(scriptTemplateValues("x".repeat(5_000)).script_result).toHaveLength(
      4_000,
    );
  });
});

describe("the secrets an automation keeps for its scripts", () => {
  const withSecrets = (secrets: unknown) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Calls",
      trigger: { type: "row_created" },
      actions: [{ type: "run_script", code: "return 1;" }],
      secrets,
    });

  it("takes a name, a host in lower case, and a value or none", () => {
    const parsed = withSecrets([
      { name: "API_TOKEN", host: "API.Example.org", value: "s3cr3t" },
      { name: "kept", host: "hooks.example.net" },
    ]);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.secrets).toEqual([
        { name: "API_TOKEN", host: "api.example.org", value: "s3cr3t" },
        { name: "kept", host: "hooks.example.net" },
      ]);
    }
    expect(withSecrets(undefined).success).toBe(true);
  });

  it("refuses a name a script could not write, a host that is not one, and a name twice", () => {
    const secret = { name: "TOKEN", host: "api.example.org", value: "x" };
    for (const wrong of [
      [{ ...secret, name: "1TOKEN" }],
      [{ ...secret, name: "to ken" }],
      [{ ...secret, name: "" }],
      [{ ...secret, host: "https://api.example.org" }],
      [{ ...secret, host: "api.example.org/path" }],
      [{ ...secret, host: "api.example.org:8443" }],
      [{ ...secret, host: "localhost" }],
      [{ ...secret, host: "10.0.0.1" }],
      [{ ...secret, host: "*.example.org" }],
      [{ ...secret, value: "" }],
      [{ ...secret, other: true }],
      [secret, { ...secret, value: "y" }],
      Array.from({ length: 11 }, (_, index) => ({
        ...secret,
        name: `T${String(index)}`,
      })),
    ]) {
      expect(withSecrets(wrong).success).toBe(false);
    }
  });

  it("finds the names a text writes, and fills them or says which is missing", () => {
    const text =
      "Bearer {{secret.TOKEN}} and {{ secret.KEY_2 }}, not {{TOKEN}}";
    expect(secretNames(text)).toEqual(["TOKEN", "KEY_2"]);
    expect(
      fillSecrets(
        text,
        new Map([
          ["TOKEN", "a"],
          ["KEY_2", "b"],
        ]),
      ),
    ).toEqual({ text: "Bearer a and b, not {{TOKEN}}" });
    expect(fillSecrets(text, new Map([["TOKEN", "a"]]))).toEqual({
      missing: "KEY_2",
    });
    // A value is put in as it is: what it holds is not read again.
    expect(
      fillSecrets("{{secret.A}}", new Map([["A", "{{secret.B}} $& $1"]])),
    ).toEqual({ text: "{{secret.B}} $& $1" });
  });
});

describe("restoreAddresses", () => {
  const url = "https://hooks.example.org/orders";
  const call = (headers?: Record<string, string>, to = url) =>
    ({
      type: "call_webhook",
      url: to,
      ...(headers ? { headers } : {}),
    }) satisfies AutomationAction;

  it("takes a header's value from the same address, in a branch too", () => {
    const earlier: AutomationAction[] = [
      {
        type: "branch",
        when: { conjunction: "and", conditions: [] },
        then: [call({ Authorization: "" })],
      },
      call(),
    ];
    expect(
      restoreAddresses(earlier, [
        call({ authorization: "Bearer {{secret.TOKEN}}" }),
      ]),
    ).toBe(true);
    expect(earlier).toMatchObject([
      { then: [{ headers: { Authorization: "Bearer {{secret.TOKEN}}" } }] },
      { url },
    ]);
  });

  it("refuses a value it cannot tell: gone, of another address, or of two", () => {
    for (const current of [
      [call()],
      [call({ "X-Key": "a" }, "https://other.example.org/")],
      [call({ "X-Key": "a" }), call({ "X-Key": "b" })],
    ]) {
      expect(restoreAddresses([call({ "X-Key": "" })], current)).toBe(false);
    }
  });

  it("takes the end of an address the trail left out, with its headers", () => {
    const whole = `${url}?token=k3y&row={{title}}`;
    const earlier: AutomationAction[] = [
      { ...call({ "X-Key": "" }, `${url}?…`), body: "earlier" },
    ];
    expect(isTrailAddressCut(`${url}?…`)).toBe(true);
    expect(restoreAddresses(earlier, [call({ "x-key": "a" }, whole)])).toBe(
      true,
    );
    expect(earlier).toEqual([
      { ...call({ "X-Key": "a" }, whole), body: "earlier" },
    ]);
  });

  it("refuses an address it cannot tell: gone, of another place, or of two", () => {
    for (const current of [
      [],
      [call()],
      [call(undefined, "https://other.example.org/?token=a")],
      [call(undefined, `${url}?token=a`), call(undefined, `${url}?token=b`)],
    ]) {
      expect(restoreAddresses([call(undefined, `${url}?…`)], current)).toBe(
        false,
      );
    }
  });

  it("takes them for a chat and a file too, in a branch and in a loop", () => {
    const chat = (kind: "send_slack" | "send_teams", to: string) =>
      ({ type: kind, url: to, message: "Hello" }) as const;
    const file = (to: string) =>
      ({
        type: "import_file",
        url: to,
        fields: [{ header: "Id", column: "id" }],
        key: "id",
        addOptions: true,
      }) as const;
    const all = (slack: string, teams: string, from: string) =>
      [
        file(from),
        {
          type: "branch",
          when: { conjunction: "and", conditions: [] },
          then: [chat("send_slack", slack)],
          otherwise: [chat("send_teams", teams)],
        },
        {
          type: "for_each",
          tableId: "01a2b66a-504f-7576-a8e2-2aea2fc94961",
          limit: 10,
          actions: [chat("send_teams", teams)],
        },
      ] as AutomationAction[];
    const whole = all(
      "https://chat.example.org/services/T0/B0/k3y",
      "https://flows.example.org/invoke?sig=k3y",
      "https://files.example.org/list.csv?key=k3y",
    );
    const earlier = all(
      "https://chat.example.org/…",
      "https://flows.example.org/…",
      "https://files.example.org/list.csv?…",
    );
    expect(isTrailAddressCut("https://chat.example.org/…")).toBe(true);
    expect(restoreAddresses(earlier, whole)).toBe(true);
    expect(earlier).toEqual(whole);
    // A chat's address never fills another kind of step's, on the same host.
    expect(
      restoreAddresses(
        [chat("send_teams", "https://chat.example.org/…")],
        whole,
      ),
    ).toBe(false);
  });

  it("leaves an address the trail holds whole as it is", () => {
    const earlier: AutomationAction[] = [call()];
    expect(isTrailAddressCut(url)).toBe(false);
    expect(isTrailAddressCut(undefined)).toBe(false);
    expect(restoreAddresses(earlier, [])).toBe(true);
    expect(earlier).toEqual([call()]);
  });
});

describe("nextScheduleRun", () => {
  const paris = {
    type: "schedule" as const,
    at: "09:30",
    timeZone: "Europe/Paris",
  };

  it("runs daily at the wall-clock time of the zone", () => {
    // 2026-11-07 is in winter time: Paris is UTC+1.
    expect(
      nextScheduleRun(
        { ...paris, every: "day" },
        new Date("2026-11-07T07:00:00Z"),
      ).toISOString(),
    ).toBe("2026-11-07T08:30:00.000Z");
    expect(
      nextScheduleRun(
        { ...paris, every: "day" },
        new Date("2026-11-07T08:30:00Z"),
      ).toISOString(),
    ).toBe("2026-11-08T08:30:00.000Z");
  });

  it("follows daylight saving time", () => {
    // Summer time ends on 2026-10-25 in Paris.
    expect(
      nextScheduleRun(
        { ...paris, every: "day" },
        new Date("2026-10-24T12:00:00Z"),
      ).toISOString(),
    ).toBe("2026-10-25T08:30:00.000Z");
    expect(
      nextScheduleRun(
        { ...paris, every: "day" },
        new Date("2026-10-23T12:00:00Z"),
      ).toISOString(),
    ).toBe("2026-10-24T07:30:00.000Z");
  });

  it("runs hourly at the minute of the zone's own clock, strictly after", () => {
    // Kolkata is UTC+5:30: its minute 15 is UTC's minute 45.
    const kolkata = {
      type: "schedule" as const,
      every: "hour" as const,
      at: "09:15",
      timeZone: "Asia/Kolkata",
    };
    expect(
      nextScheduleRun(kolkata, new Date("2026-11-07T10:00:30Z")).toISOString(),
    ).toBe("2026-11-07T10:45:00.000Z");
    expect(
      nextScheduleRun(kolkata, new Date("2026-11-07T10:45:00Z")).toISOString(),
    ).toBe("2026-11-07T11:45:00.000Z");
    // St John's is UTC-3:30: its minute 15 is UTC's minute 45.
    expect(
      nextScheduleRun(
        { ...kolkata, timeZone: "America/St_Johns" },
        new Date("2026-11-07T10:00:30Z"),
      ).toISOString(),
    ).toBe("2026-11-07T10:45:00.000Z");
    // Every hour, not once a day at the hour given.
    expect(
      nextScheduleRun(
        { ...paris, every: "hour" },
        new Date("2026-11-07T10:00:00Z"),
      ).toISOString(),
    ).toBe("2026-11-07T10:30:00.000Z");
  });

  it("runs weekly on any day of the week chosen", () => {
    // 2026-11-07 is a Saturday: Wednesday is 3, Sunday 0.
    expect(
      nextScheduleRun(
        { ...paris, every: "week", weekday: 3 },
        new Date("2026-11-07T07:00:00Z"),
      ).toISOString(),
    ).toBe("2026-11-11T08:30:00.000Z");
    expect(
      nextScheduleRun(
        { ...paris, every: "week", weekday: 0 },
        new Date("2026-11-07T07:00:00Z"),
      ).toISOString(),
    ).toBe("2026-11-08T08:30:00.000Z");
  });

  it("runs weekly on the chosen day and hourly at the minute", () => {
    // 2026-11-07 is a Saturday; Monday is 1.
    expect(
      nextScheduleRun(
        { ...paris, every: "week", weekday: 1 },
        new Date("2026-11-07T07:00:00Z"),
      ).toISOString(),
    ).toBe("2026-11-09T08:30:00.000Z");
    expect(
      nextScheduleRun(
        { ...paris, every: "hour" },
        new Date("2026-11-07T07:45:00Z"),
      ).toISOString(),
    ).toBe("2026-11-07T08:30:00.000Z");
  });

  it("runs every few minutes, on the clock's own marks", () => {
    const every = (minutes: 5 | 15 | 20, after: string, timeZone = "UTC") =>
      nextScheduleRun(
        { ...paris, every: "minutes", minutes, timeZone },
        new Date(after),
      ).toISOString();
    expect(every(15, "2026-11-07T08:02:11Z")).toBe("2026-11-07T08:15:00.000Z");
    expect(every(15, "2026-11-07T08:15:00Z")).toBe("2026-11-07T08:30:00.000Z");
    expect(every(5, "2026-11-07T23:58:00Z")).toBe("2026-11-08T00:00:00.000Z");
    // Kathmandu is UTC+5:45: its hour is UTC's quarter past.
    expect(every(20, "2026-11-07T08:14:00Z", "Asia/Kathmandu")).toBe(
      "2026-11-07T08:15:00.000Z",
    );
  });

  it("leaves out Saturday and Sunday on working days", () => {
    // 2026-11-06 is a Friday.
    expect(
      nextScheduleRun(
        { ...paris, every: "workday" },
        new Date("2026-11-06T07:00:00Z"),
      ).toISOString(),
    ).toBe("2026-11-06T08:30:00.000Z");
    expect(
      nextScheduleRun(
        { ...paris, every: "workday" },
        new Date("2026-11-06T08:30:00Z"),
      ).toISOString(),
    ).toBe("2026-11-09T08:30:00.000Z");
  });

  it("runs monthly, on the last day of a month too short for its day", () => {
    const monthly = (monthday: number | undefined, after: string) =>
      nextScheduleRun(
        { ...paris, every: "month", ...(monthday ? { monthday } : {}) },
        new Date(after),
      ).toISOString();
    expect(monthly(undefined, "2026-11-07T12:00:00Z")).toBe(
      "2026-12-01T08:30:00.000Z",
    );
    expect(monthly(1, "2026-12-01T08:30:00Z")).toBe("2027-01-01T08:30:00.000Z");
    expect(monthly(31, "2027-01-31T08:30:00Z")).toBe(
      "2027-02-28T08:30:00.000Z",
    );
    expect(monthly(31, "2027-02-28T08:30:00Z")).toBe(
      // Summer time by then.
      "2027-03-31T07:30:00.000Z",
    );
    expect(monthly(30, "2028-02-01T00:00:00Z")).toBe(
      "2028-02-29T08:30:00.000Z",
    );
  });

  it("takes only minutes that divide the hour, and a day a month may have", () => {
    const takes = (rest: object) =>
      automationTriggerSchema.safeParse({
        type: "schedule",
        timeZone: "UTC",
        ...rest,
      }).success;
    expect(takes({ every: "minutes", minutes: 15 })).toBe(true);
    expect(takes({ every: "minutes", minutes: 7 })).toBe(false);
    expect(takes({ every: "minutes", minutes: 1 })).toBe(false);
    expect(takes({ every: "month", monthday: 31 })).toBe(true);
    expect(takes({ every: "month", monthday: 32 })).toBe(false);
    expect(takes({ every: "month", monthday: 0 })).toBe(false);
    expect(takes({ every: "year" })).toBe(false);
  });
});

describe("a field that goes from one value to another", () => {
  const change = (before?: string[], after?: string[]) => ({
    type: "value_changed" as const,
    column: "status",
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
  });

  it("waits for the values named, on either side, and any where none is", () => {
    const back = change(["Done"], ["To do", "In progress"]);
    expect(isAwaitedChange(back, "Done", "To do")).toBe(true);
    expect(isAwaitedChange(back, "Done", "Dropped")).toBe(false);
    expect(isAwaitedChange(back, "To do", "In progress")).toBe(false);
    expect(isAwaitedChange(change(["Done"]), "Done", "To do")).toBe(true);
    expect(isAwaitedChange(change(["Done"], []), "Done", null)).toBe(true);
    expect(isAwaitedChange(change(undefined, ["Done"]), null, "Done")).toBe(
      true,
    );
  });

  it("takes a field left empty by its name, and no change for none", () => {
    expect(isAwaitedChange(change([""], ["To do"]), null, "To do")).toBe(true);
    expect(isAwaitedChange(change([""], ["To do"]), undefined, "To do")).toBe(
      true,
    );
    expect(isAwaitedChange(change(["Done"], [""]), "Done", null)).toBe(true);
    expect(isAwaitedChange(change(), "Done", "Done")).toBe(false);
    expect(isAwaitedChange(change(), null, "")).toBe(false);
  });

  it("is saved with the field it watches", () => {
    const takes = (trigger: unknown) =>
      automationTriggerSchema.safeParse(trigger).success;
    expect(takes(change(["Done"], [""]))).toBe(true);
    expect(takes({ type: "value_changed" })).toBe(false);
    expect(takes({ ...change(), when: "now" })).toBe(false);
    expect(takes({ type: "row_updated", created: true })).toBe(true);
    expect(takes({ type: "row_updated", created: "yes" })).toBe(false);
  });
});

describe("a schedule's pace", () => {
  const saves = (rest: object) =>
    createAutomationInputSchema.safeParse({
      tableId: TABLE,
      name: "Remind",
      trigger: { type: "schedule", timeZone: "UTC", ...rest },
      actions: [
        { type: "send_email", to: "a@example.org", subject: "S", body: "B" },
      ],
    }).success;

  it("says which day of the week or the month, and how many minutes", () => {
    expect(saves({ every: "week", weekday: 1 })).toBe(true);
    expect(saves({ every: "week" })).toBe(false);
    expect(saves({ every: "month", monthday: 1 })).toBe(true);
    expect(saves({ every: "month" })).toBe(false);
    expect(saves({ every: "minutes", minutes: 5 })).toBe(true);
    expect(saves({ every: "minutes" })).toBe(false);
    expect(saves({ every: "workday" })).toBe(true);
  });
});
