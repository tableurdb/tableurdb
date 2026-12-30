import type { AutomationAction, CallProof } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  automationProblems,
  headerRefusal,
  headersOfLines,
  isPostAddress,
  partControl,
  problemKey,
  type SecretDraft,
} from "./automation-problems";
import type { ProofSecret } from "./call-proof";

const TABLE = "01a20eab-d2d2-7a3f-8569-9dc74a139929";
const PERSON = "01a20eab-d23a-7cd5-994b-c3de30a07eb7";

describe("automationProblems", () => {
  it("finds nothing in an automation the server can keep", () => {
    const actions: AutomationAction[] = [
      { type: "update_record", values: { status: "Done" } },
      { type: "delete_record" },
      { type: "create_record", tableId: TABLE, values: {} },
      {
        type: "send_email",
        to: "{{email}}",
        subject: "New row",
        body: "",
      },
      { type: "call_webhook", url: " https://hooks.example.org/in " },
      {
        type: "send_slack",
        url: "https://hooks.example.org/s",
        message: "Hi",
      },
      { type: "notify", users: [PERSON], message: "Seen" },
      { type: "run_script", code: "return {};" },
    ];
    expect(automationProblems({ name: "Done", actions }, true)).toEqual([]);
  });

  it("names what an import of a file lacks, or the trigger it cannot take", () => {
    const file = (patch: object = {}): AutomationAction => ({
      type: "import_file",
      url: "webcal://calendar.example.org/team.ics",
      fields: [{ header: "Ref", column: "ref" }],
      key: "ref",
      addOptions: true,
      ...patch,
    });
    const lacks = (action: AutomationAction, type: "webhook" | "row_created") =>
      automationProblems(
        { name: "Follow", trigger: { type }, actions: [action] },
        true,
      ).map((problem) => problem.part);
    expect(lacks(file(), "webhook")).toEqual([]);
    expect(lacks(file(), "row_created")).toEqual(["clock"]);
    expect(
      lacks(file({ url: "https://", fields: [], key: "" }), "webhook"),
    ).toEqual(["fileUrl", "columns", "key"]);
  });

  it("names the form a link lacks, and the row it needs", () => {
    const lacks = (type: "webhook" | "row_created", viewId: string) =>
      automationProblems(
        {
          name: "Ask",
          trigger: { type },
          actions: [{ type: "make_link", viewId }],
        },
        true,
      ).map(({ at, part }) => `${at}:${part}`);
    expect(lacks("row_created", PERSON)).toEqual([]);
    expect(lacks("row_created", "")).toEqual(["a0:form"]);
    expect(lacks("webhook", PERSON)).toEqual(["a0:row"]);
  });

  it("names the dashboard it lacks, and needs no row to read one", () => {
    const lacks = (dashboardId: string) =>
      automationProblems(
        {
          name: "Tell",
          trigger: { type: "webhook" },
          actions: [{ type: "read_dashboard", dashboardId }],
        },
        true,
      ).map(({ at, part }) => `${at}:${part}`);
    expect(lacks(PERSON)).toEqual([]);
    expect(lacks("")).toEqual(["a0:dashboard"]);
  });

  it("names what a call or an answer lacks, or what keeps an answer from its caller", () => {
    const answer = (status = 200): AutomationAction => ({
      type: "answer",
      status,
      body: "",
    });
    const call: AutomationAction = {
      type: "call_automation",
      automationId: "",
    };
    const seen: AutomationAction = {
      type: "notify",
      users: [PERSON],
      message: "Seen",
    };
    const file: AutomationAction = {
      type: "import_file",
      url: "https://files.example.org/stock.csv",
      fields: [{ header: "Ref", column: "ref" }],
      key: "ref",
      addOptions: true,
    };
    const lacks = (
      type: "webhook" | "row_created",
      ...actions: AutomationAction[]
    ) =>
      automationProblems(
        { name: "Told", trigger: { type }, actions },
        true,
      ).map(({ at, part }) => `${at}:${part}`);
    expect(lacks("webhook", seen, answer())).toEqual([]);
    expect(lacks("webhook", answer(302))).toEqual(["a0:status"]);
    expect(lacks("webhook", answer(Number.NaN))).toEqual(["a0:status"]);
    expect(lacks("row_created", answer())).toEqual(["a0:caller"]);
    expect(lacks("webhook", answer(), seen)).toEqual(["a0:last"]);
    expect(lacks("webhook", file, answer())).toEqual(["a1:slow"]);
    const wait: AutomationAction = {
      type: "wait",
      id: "44444444-4444-4444-8444-444444444444",
      amount: 1,
      unit: "days",
    };
    expect(lacks("webhook", wait, answer())).toEqual(["a1:waits"]);
    expect(lacks("webhook", wait, seen)).toEqual([]);
    expect(lacks("webhook", seen, wait)).toEqual(["a1:after"]);
    const until = (value: string): AutomationAction => ({
      ...wait,
      until: {
        conjunction: "and",
        conditions: [{ column: "state", op: "is", value }],
      },
    });
    expect(lacks("row_created", until("done"), seen)).toEqual([]);
    expect(lacks("row_created", until(""), seen)).toEqual(["a0:condition"]);
    expect(lacks("webhook", until("done"), seen)).toEqual(["a0:until"]);
    expect(lacks("row_created", call)).toEqual(["a0:called"]);
    expect(lacks("webhook", call)).toEqual(["a0:row"]);
  });

  it("names each missing part where the editor shows it, nested steps included", () => {
    const actions: AutomationAction[] = [
      { type: "update_record", values: {} },
      { type: "send_email", to: " ", subject: "", body: "" },
      {
        type: "branch",
        when: { conjunction: "and", conditions: [] },
        then: [{ type: "call_webhook", url: "https://" }], // NOSONAR: a stored JSON key holding steps, never a function
        otherwise: [{ type: "send_teams", url: "https://x", message: "" }],
      },
      {
        type: "for_each",
        tableId: TABLE,
        limit: 10,
        actions: [{ type: "notify", users: [], message: " " }],
      },
      { type: "run_script", code: "return {};" },
    ];
    expect(automationProblems({ name: "  ", actions }, false)).toEqual([
      { at: "", part: "name" },
      { at: "a0", part: "values" },
      { at: "a1", part: "to" },
      { at: "a1", part: "subject" },
      { at: "a2", part: "condition" },
      { at: "a2.then0", part: "url" },
      { at: "a2.otherwise0", part: "message" },
      { at: "a3.each0", part: "users" },
      { at: "a3.each0", part: "message" },
      { at: "a4", part: "code" },
    ]);
  });
});

describe("a mail's copy and the address its answers go to", () => {
  const lacks = (more: { cc?: string; replyTo?: string }) =>
    automationProblems(
      {
        name: "Tell",
        actions: [
          {
            type: "send_email",
            to: "ada@example.org",
            subject: "x",
            body: "",
            ...more,
          },
        ],
      },
      true,
    ).map((problem) => problemKey(problem.at, problem.part));

  it("are left out, or addresses, or what a row will put in", () => {
    expect(lacks({})).toEqual([]);
    expect(
      lacks({ cc: "bo@example.org, {{owner}}", replyTo: "{{owner}}" }),
    ).toEqual([]);
    expect(lacks({ cc: "Bo", replyTo: "sales" })).toEqual([
      "a0:cc",
      "a0:replyTo",
    ]);
  });

  it("name one address alone for the answers", () => {
    expect(lacks({ replyTo: "a@example.org, b@example.org" })).toEqual([
      "a0:replyTo",
    ]);
  });
});

describe("a mail's recipients", () => {
  const lacks = (to: string) =>
    automationProblems(
      {
        name: "Tell",
        actions: [{ type: "send_email", to, subject: "x", body: "" }],
      },
      true,
    ).map((problem) => problemKey(problem.at, problem.part));

  it("are addresses, or what a row will put in", () => {
    for (const to of [
      "ada@example.org",
      "ada@example.org, ben@example.org; {{email}}",
      "{{name}}@example.org",
      "{{file_url invoice}}",
    ]) {
      expect(lacks(to)).toEqual([]);
    }
  });

  it("are said to lack one when a word among them is no address", () => {
    for (const to of [" ", "ada", "ada@example.org, desk", "{{email}} desk"]) {
      expect(lacks(to)).toEqual(["a0:to"]);
    }
  });
});

describe("the headers of a call", () => {
  it("are kept by name, an empty line left out", () => {
    expect(
      headersOfLines([
        [" X-Team ", "blue"],
        ["", ""],
        ["X-Key", ""],
      ]),
    ).toEqual({
      headers: { "X-Team": "blue", "X-Key": "" },
      keys: ["X-Team", undefined, "X-Key"],
    });
  });

  it("lose none given twice or without a name, and each is refused where it stands", () => {
    const { headers, keys } = headersOfLines([
      ["X-Team", "blue"],
      ["", "alone"],
      ["X-Team", "red"],
      ["Content-Type", "text/csv"],
      ["x-team", "green"],
      ["X Team", "grey"],
    ]);
    const names = Object.keys(headers);
    expect(keys).toEqual(names);
    expect(names.map((_, index) => headerRefusal(names, index))).toEqual([
      null,
      "name",
      "twice",
      "reserved",
      "twice",
      "name",
    ]);
    expect(
      automationProblems(
        {
          name: "Call",
          actions: [
            { type: "delete_record" },
            {
              type: "call_webhook",
              url: "https://hooks.example.org/",
              headers,
            },
          ],
        },
        true,
      ),
    ).toEqual(
      [1, 2, 3, 4, 5].map((line) => ({
        at: `a1.h${String(line)}`,
        part: "header",
      })),
    );
  });
});

describe("an action about a row", () => {
  const actions: AutomationAction[] = [
    { type: "update_record", values: {} },
    { type: "notify", users: [PERSON], message: "Seen" },
    { type: "delete_record" },
  ];

  it("is said to need one when the trigger gives none", () => {
    expect(
      automationProblems(
        { name: "Nightly", trigger: { type: "webhook" }, actions },
        true,
      ),
    ).toEqual([
      { at: "a0", part: "row" },
      { at: "a2", part: "row" },
    ]);
  });

  it("keeps what it needs otherwise when the trigger gives one", () => {
    expect(
      automationProblems(
        { name: "Nightly", trigger: { type: "row_created" }, actions },
        true,
      ),
    ).toEqual([{ at: "a0", part: "values" }]);
  });
});

describe("a notification to the people a row names", () => {
  const tells = (step: {
    users: string[];
    columns?: string[];
  }): AutomationAction => ({ type: "notify", message: "Yours", ...step });
  const named = tells({ users: [], columns: ["owner"] });

  it("lacks nobody once a field of the row names them", () => {
    const problems = (action: AutomationAction) =>
      automationProblems(
        { name: "Tell", trigger: { type: "row_created" }, actions: [action] },
        true,
      );
    expect(problems(named)).toEqual([]);
    expect(problems(tells({ users: [PERSON], columns: ["owner"] }))).toEqual(
      [],
    );
    expect(problems(tells({ users: [] }))).toEqual([
      { at: "a0", part: "users" },
    ]);
  });

  it("is said to need a row where none started the run, outside a loop", () => {
    const loop: AutomationAction = {
      type: "for_each",
      tableId: TABLE,
      limit: 5,
      actions: [
        { type: "notify", users: [], columns: ["owner"], message: "m" },
      ],
    };
    const problems = (type: "schedule" | "webhook" | "row_deleted") =>
      automationProblems(
        {
          name: "Tell",
          trigger:
            type === "schedule"
              ? { type, every: "day", at: "08:00", timeZone: "UTC" }
              : { type },
          actions: [named, tells({ users: [PERSON] }), loop],
        },
        true,
      );
    expect(problems("schedule")).toEqual([{ at: "a0", part: "row" }]);
    expect(problems("webhook")).toEqual([{ at: "a0", part: "row" }]);
    // So is a mail that would carry a row's files.
    const mail = {
      type: "send_email" as const,
      to: "ada@example.org",
      subject: "s",
      body: "",
    };
    expect(
      automationProblems(
        {
          name: "Mail",
          trigger: { type: "webhook" },
          actions: [mail, { ...mail, attachments: ["papers"] }],
        },
        true,
      ),
    ).toEqual([{ at: "a1", part: "row" }]);
    // A deleted row still names its people, as the trail kept them.
    expect(problems("row_deleted")).toEqual([]);
  });
});

describe("an automation's conditions", () => {
  const region = (value: string) => ({
    conjunction: "and" as const,
    conditions: [{ column: "region", op: "is" as const, value }],
  });
  const update: AutomationAction = {
    type: "update_record",
    values: { status: "Done" },
  };

  it("takes a condition with its value, and a loop over every row", () => {
    const actions: AutomationAction[] = [
      { type: "branch", when: region("North"), then: [update] }, // NOSONAR: a stored JSON key holding steps, never a function
      { type: "for_each", tableId: TABLE, limit: 5, actions: [update] },
      {
        type: "for_each",
        tableId: TABLE,
        limit: 5,
        filter: region("South"),
        actions: [update],
      },
    ];
    const trigger = { type: "enters_filter" as const, filter: region("East") };
    expect(automationProblems({ name: "Due", trigger, actions }, true)).toEqual(
      [],
    );
  });

  it("names a condition left without its value, which would let every row through", () => {
    const actions: AutomationAction[] = [
      { type: "branch", when: region(""), then: [update] }, // NOSONAR: a stored JSON key holding steps, never a function
      {
        type: "for_each",
        tableId: TABLE,
        limit: 5,
        filter: { conjunction: "or", conditions: [] },
        actions: [update],
      },
    ];
    const trigger = {
      type: "enters_filter" as const,
      filter: { conjunction: "and" as const, conditions: [] },
    };
    expect(automationProblems({ name: "Due", trigger, actions }, true)).toEqual(
      [
        { at: "t", part: "condition" },
        { at: "a0", part: "condition" },
        { at: "a1", part: "condition" },
      ],
    );
  });
});

describe("the figure an automation watches", () => {
  const lacks = (rest: object) =>
    automationProblems(
      {
        name: "Stock",
        trigger: {
          type: "figure_passes",
          fn: "sum",
          column: "stock",
          is: "lt",
          value: "10",
          ...rest,
        },
        actions: [{ type: "notify", message: "{{figure}}", users: [TABLE] }],
      },
      true,
    );

  it("lacks nothing with its value, of every row or of some", () => {
    expect(lacks({})).toEqual([]);
    expect(lacks({ value: "-0.5" })).toEqual([]);
    const conditions = [{ column: "state", op: "is", value: "Open" }];
    expect(lacks({ filter: { conjunction: "and", conditions } })).toEqual([]);
  });

  it("lacks the value it is to pass, and that of a condition", () => {
    expect(lacks({ value: "" })).toEqual([{ at: "t", part: "figureValue" }]);
    const conditions = [{ column: "state", op: "is", value: "" }];
    expect(lacks({ filter: { conjunction: "and", conditions } })).toEqual([
      { at: "t", part: "condition" },
    ]);
  });
});

describe("an action set aside", () => {
  const note = { type: "update_record", values: { note: "x" } } as const;
  const script = { type: "run_script", code: "return 1" } as const;
  const problems = (...actions: AutomationAction[]) =>
    automationProblems(
      { name: "Aside", trigger: { type: "row_created" }, actions },
      false,
    );

  it("needs another beside it", () => {
    expect(problems({ ...note, aside: true }, note)).toEqual([]);
    expect(
      problems({ ...note, aside: true }, { ...note, aside: true }),
    ).toEqual([{ at: "a0", part: "aside" }]);
  });

  it("needs another that does something, and says so on the first aside", () => {
    const always = {
      conjunction: "and" as const,
      conditions: [{ column: "note", op: "is" as const, value: "x" }],
    };
    const wait = {
      type: "wait",
      id: "00000000-0000-4000-8000-000000000002",
      amount: 1,
      unit: "days",
    } as const;
    const inside = {
      type: "branch",
      when: always,
      then: [{ ...note, aside: true }],
    } as const satisfies AutomationAction;
    expect(problems(inside)).toEqual([{ at: "a0.then0", part: "aside" }]);
    expect(problems(wait, inside)).toEqual([{ at: "a1.then0", part: "aside" }]);
    expect(
      problems({
        type: "for_each",
        tableId: "00000000-0000-4000-8000-000000000001",
        limit: 5,
        actions: [{ ...note, aside: true }],
      }),
    ).toEqual([{ at: "a0.each0", part: "aside" }]);
    expect(problems({ ...inside, otherwise: [note] })).toEqual([]);
    // A wait that nothing follows says it itself, where none is aside.
    expect(problems(wait)).toEqual([{ at: "a0", part: "after" }]);
  });

  it("holds a script the instance does not run, but nothing half written", () => {
    const loop = {
      type: "for_each",
      tableId: "00000000-0000-4000-8000-000000000001",
      limit: 5,
    } as const;
    expect(problems(note, script)).toEqual([{ at: "a1", part: "code" }]);
    expect(problems(note, { ...script, aside: true })).toEqual([]);
    expect(problems({ ...loop, actions: [script] })).toEqual([
      { at: "a0.each0", part: "code" },
    ]);
    expect(
      problems(
        note,
        { ...loop, actions: [{ ...script, aside: true }] },
        { ...loop, actions: [script], aside: true },
      ),
    ).toEqual([]);
    expect(problems(note, { ...note, values: {}, aside: true })).toEqual([
      { at: "a1", part: "values" },
    ]);
  });
});

describe("the secrets of an automation's scripts", () => {
  it("takes a name, a host and a value, or a value already kept", () => {
    expect(
      automationProblems(
        {
          name: "Sync",
          actions: [{ type: "run_script", code: "return {};" }],
          secrets: [
            {
              name: "API_TOKEN",
              host: "api.example.org",
              value: "s",
              kept: false,
            },
            { name: "OTHER", host: "Hooks.Example.org", value: "", kept: true },
          ],
        },
        true,
      ),
    ).toEqual([]);
  });

  it("names a part the server would refuse, a name given twice included", () => {
    expect(
      automationProblems(
        {
          name: "Sync",
          actions: [{ type: "run_script", code: "return {};" }],
          secrets: [
            {
              name: "1TOKEN",
              host: "api.example.org",
              value: "s",
              kept: false,
            },
            {
              name: "TOKEN",
              host: "https://api.example.org/",
              value: "",
              kept: false,
            },
            { name: "TOKEN", host: "api.example.org", value: "s", kept: false },
          ],
        },
        true,
      ),
    ).toEqual([
      { at: "s0", part: "secretName" },
      { at: "s1", part: "secretHost" },
      { at: "s1", part: "secretValue" },
      { at: "s2", part: "secretName" },
    ]);
  });
});

describe("the proof a call gives", () => {
  const lacks = (
    proof: CallProof,
    proofSecret?: ProofSecret,
    secrets: SecretDraft[] = [],
  ) =>
    automationProblems(
      {
        name: "Orders",
        trigger: { type: "webhook", proof },
        actions: [{ type: "create_record", tableId: TABLE, values: {} }],
        secrets,
        ...(proofSecret && { proofSecret }),
      },
      true,
    );
  const signed: CallProof = { type: "signed", secret: "CALL_PROOF" };

  it("lacks nothing with its secret, typed or kept", () => {
    expect(lacks(signed, { value: "s3cret", kept: false })).toEqual([]);
    expect(lacks(signed, { value: "", kept: true })).toEqual([]);
  });

  it("lacks a secret, or the name of a header", () => {
    const secret = [{ at: "t", part: "proofSecret" }];
    expect(lacks(signed)).toEqual(secret);
    expect(lacks(signed, { value: " ", kept: false })).toEqual(secret);
    expect(
      lacks(
        { type: "header", header: "X Key", secret: "CALL_PROOF" },
        { value: "", kept: true },
      ),
    ).toEqual([{ at: "t", part: "proofHeader" }]);
  });

  it("leaves its secret's name to it, and asks a host of the others", () => {
    const secret = { host: "", value: "x", kept: false };
    expect(
      lacks(signed, { value: "", kept: true }, [
        { ...secret, name: "CALL_PROOF", host: "api.example.com" },
        { ...secret, name: "TOKEN" },
      ]),
    ).toEqual([
      { at: "s0", part: "secretName" },
      { at: "s1", part: "secretHost" },
    ]);
  });
});

describe("isPostAddress", () => {
  it("takes an HTTPS address with a host", () => {
    expect(isPostAddress("https://hooks.example.org/a?b=1")).toBe(true);
  });

  it("refuses what the server could not read or would not post to", () => {
    for (const url of [
      "",
      "https://",
      "https:// space.example.org",
      "http://example.org",
      "example.org",
      "ftp://example.org",
    ]) {
      expect(isPostAddress(url), url).toBe(false);
    }
  });
});

describe("the ids of a part", () => {
  it("are one per place, and the name's has none", () => {
    expect(problemKey("", "name")).toBe("name");
    expect(problemKey("a2.then0", "url")).toBe("a2.then0:url");
    expect(partControl("", "name")).toBe("automation-name");
    expect(partControl("a2.then0", "url")).toBe("automation-a2-then0-url");
  });
});
