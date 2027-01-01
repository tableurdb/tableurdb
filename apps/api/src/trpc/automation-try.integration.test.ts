/**
 * A trial of an automation: it reads and evaluates, and neither writes,
 * sends, calls, nor keeps a run in the history.
 */
import { randomBytes } from "node:crypto";
import type { AutomationAction } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { fakeSmtp } from "../mail.test-helpers.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
} from "./caller.test-helpers.js";

/** What a call is answered: a trial must make none but those that only read. */
const calls = vi.hoisted(() =>
  vi.fn((_call: { url: string; method: string; body?: string }) =>
    Promise.resolve({
      status: 200,
      headers: {},
      body: "",
    }),
  ),
);

vi.mock("../outbound/index.js", async (original) => {
  const real = await original<typeof import("../outbound/index.js")>();
  const resolve = async () => [{ address: "203.0.113.10", family: 4 }];
  return {
    ...real,
    requestOutbound: calls,
    assertOutboundTarget: (
      target: string,
      options: Parameters<typeof real.assertOutboundTarget>[1],
    ) => real.assertOutboundTarget(target, { ...options, resolve }),
  };
});

type Draft = Parameters<
  ReturnType<
    ReturnType<ReturnType<typeof browserFactory>>["call"]
  >["automations"]["try"]
>[0];

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

describe("a trial of an automation", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let env: Env;
  let owner: ReturnType<ReturnType<typeof browserFactory>>;
  let baseId = "";
  let serial = 0;

  beforeAll(async () => {
    const created = await createTestDatabase("automation_try");
    db = created.db;
    close = created.close;
    smtp = await fakeSmtp();
    env = {
      AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
      PUBLIC_URL: "https://grid.example.org",
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: smtp.port,
      SMTP_FROM: "grid@example.org",
    } as unknown as Env;
    const hub = {
      closeUser: () => 0,
      closeAllBut: () => 0,
      closeSession: () => 0,
    };
    owner = browserFactory({ db: () => db, env, hub })();
    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: PASSWORD,
    });
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Trials" })).id;
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await close?.();
  });

  it("leaves every row as it is, sends no mail, calls no address, and keeps no run", async () => {
    const { id: tableId } = await owner.call().catalog.createTable({
      baseId,
      name: "Samples",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "state", label: "State", fieldType: "text" },
      ],
    });
    const { id: rowId } = await owner.call().rows.insert({
      tableId,
      values: { title: "Write the report", state: "open" },
    });
    const marking = {
      tableId,
      name: "Mark checked",
      enabled: false,
      trigger: { type: "row_created" as const },
      actions: [
        { type: "update_record", values: { state: "checked" } },
        {
          type: "send_email",
          to: "ada@example.org",
          subject: "Checked",
          body: "Done",
        },
        {
          type: "call_webhook",
          url: "https://hooks.example.org/in",
          body: "{}",
          headers: { "X-Title": "{{title}}" },
        },
      ],
    } satisfies Draft;
    const { id } = await owner.call().automations.create(marking);
    const tried = { ...marking, automationId: id };
    const trial = await owner.call().automations.try(tried);
    expect(trial).toMatchObject({ status: "success", more: 0 });
    expect(trial.steps.map((step) => step.type)).toEqual([
      "1.update_record",
      "2.send_email",
      "3.call_webhook",
    ]);
    expect(
      (await owner.call().rows.read({ tableId, limit: 10 })).rows.find(
        (row) => row.id === rowId,
      )?.state,
    ).toBe("open");
    expect(
      (await owner.call().automations.runs({ automationId: id })).runs,
    ).toEqual([]);
    expect(smtp.received).toEqual([]);
    expect(calls).not.toHaveBeenCalled();

    // What the real call would refuse, the trial says.
    await owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values: { title: "Łódź" } }],
    });
    const refused = await owner.call().automations.try(tried);
    expect(refused.status).toBe("failed");
    expect(refused.steps.map((step) => step.ok)).toEqual([true, true, false]);
    expect(refused.error).toContain("header");
  });

  it("plays every kind of step without writing, sending, calling or telling", async () => {
    const { id: ownerId } = await db
      .selectFrom("users")
      .select("id")
      .where("email", "=", `owner-${suffix}@example.org`)
      .executeTakeFirstOrThrow();
    const { id: tableId } = await owner.call().catalog.createTable({
      baseId,
      name: "Every kind",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "state", label: "State", fieldType: "text" },
      ],
    });
    await owner.call().rows.insertMany({
      tableId,
      rows: [
        { title: "First", state: "open" },
        { title: "Second", state: "open" },
      ],
    });
    const write = { type: "update_record", values: { state: "changed" } };
    // One of each kind, or the record does not compile: a kind added to
    // the schema is played here, or says below which test holds its trial.
    const KINDS: Record<AutomationAction["type"], object | string> = {
      update_record: write,
      create_record: {
        type: "create_record",
        tableId,
        values: { title: "Made" },
      },
      delete_record: { type: "delete_record" },
      send_email: {
        type: "send_email",
        to: "ada@example.org",
        subject: "Tried",
        body: "{{title}}",
      },
      call_webhook: {
        type: "call_webhook",
        url: "https://hooks.example.org/in",
      },
      send_slack: {
        type: "send_slack",
        url: "https://hooks.example.org/chat",
        message: "{{title}}",
      },
      send_teams: {
        type: "send_teams",
        url: "https://hooks.example.org/team",
        message: "{{title}}",
      },
      notify: { type: "notify", users: [ownerId], message: "{{title}}" },
      branch: {
        type: "branch",
        when: {
          conjunction: "and",
          conditions: [{ column: "state", op: "is", value: "open" }],
        },
        then: [write, { type: "delete_record" }],
      },
      for_each: {
        type: "for_each",
        tableId,
        actions: [write, { type: "delete_record" }],
      },
      run_script: "the scripts' tests below",
      import_file: "automation-import.integration.test.ts",
      make_link: "automation-links.integration.test.ts",
      read_dashboard: "automation-dashboards.integration.test.ts",
      call_automation: "automation-calls.integration.test.ts",
      answer: "automation-calls.integration.test.ts",
      wait: "automation-waits.integration.test.ts",
    };
    const played = Object.values(KINDS).filter(
      (step): step is object => typeof step === "object",
    );
    const before = await db
      .selectFrom("notifications")
      .select("id")
      .where("userId", "=", ownerId)
      .execute();
    calls.mockClear();
    const every = {
      tableId,
      name: "Every kind",
      enabled: false,
      trigger: { type: "row_created" as const },
      actions: played as never,
    };
    const { id } = await owner.call().automations.create(every);
    const trial = await owner
      .call()
      .automations.try({ ...every, automationId: id });
    expect(trial.steps.filter((step) => !step.ok)).toEqual([]);
    expect(trial).toMatchObject({ status: "success", more: 0 });
    // Each kind was reached, those a branch and a loop hold included.
    expect(trial.steps.length).toBeGreaterThanOrEqual(played.length);

    const { rows } = await owner.call().rows.read({ tableId, limit: 10 });
    expect(rows.map((row) => [row.title, row.state]).sort()).toEqual([
      ["First", "open"],
      ["Second", "open"],
    ]);
    expect(smtp.received).toEqual([]);
    expect(calls).not.toHaveBeenCalled();
    expect(
      await db
        .selectFrom("notifications")
        .select("id")
        .where("userId", "=", ownerId)
        .execute(),
    ).toEqual(before);
    expect(
      (await owner.call().automations.runs({ automationId: id })).runs,
    ).toEqual([]);
  });

  /** A table of its own, holding these rows. */
  async function orders(rows: Array<Record<string, string>>) {
    serial += 1;
    const { id: tableId } = await owner.call().catalog.createTable({
      baseId,
      name: `Orders ${String(serial)}`,
      columns: [
        { name: "title", label: "What", fieldType: "text" },
        { name: "email", label: "Mail", fieldType: "text" },
        { name: "paid", label: "Paid", fieldType: "boolean" },
        { name: "due", label: "Due day", fieldType: "date" },
      ],
    });
    if (rows.length > 0) await owner.call().rows.insertMany({ tableId, rows });
    return tableId;
  }
  const trying = (
    tableId: string,
    actions: Draft["actions"],
    more: Partial<Draft> = {},
  ) =>
    owner.call().automations.try({
      tableId,
      name: "On screen",
      trigger: { type: "row_created" },
      actions,
      ...more,
    });

  it("says on which row, and what each step would have written, sent, called and told", async () => {
    const { id: ownerId } = await db
      .selectFrom("users")
      .select("id")
      .where("email", "=", `owner-${suffix}@example.org`)
      .executeTakeFirstOrThrow();
    const { id: outsider } = await db
      .insertInto("users")
      .values({
        email: `outsider-${suffix}@example.org`,
        displayName: "Otto Outsider",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const tableId = await orders([
      { title: "Two lamps", email: "ada@example.org" },
    ]);
    const other = await orders([]);
    const trial = await trying(
      tableId,
      [
        {
          type: "update_record",
          values: { paid: "true", due: "2027-03-01", email: "" },
        },
        {
          type: "create_record",
          tableId: other,
          values: { title: "Copy of {{title}}" },
        },
        {
          type: "send_email",
          to: "{{email}}, desk@example.org",
          subject: "About {{title}}",
          body: "It is {{title}}.",
        },
        {
          type: "call_webhook",
          url: "https://hooks.example.org/in",
          body: '{"what":"{{title}}"}',
          headers: { Authorization: "Bearer {{secret.KEY}}" },
        },
        {
          type: "send_slack",
          url: "https://chat.example.org/services/channel-key",
          message: "{{title}} & more",
        },
        {
          type: "notify",
          users: [ownerId, outsider],
          message: "{{title}} came",
        },
      ],
      {
        secrets: [
          { name: "KEY", host: "hooks.example.org", value: "made-up-key" },
        ],
      },
    );
    const { rows } = await owner.call().rows.read({ tableId, limit: 1 });
    expect(trial).toMatchObject({
      status: "success",
      row: { id: rows[0]?.id, title: "Two lamps", meets: true },
    });
    expect(trial.steps.map((step) => step.would)).toEqual([
      {
        values: [
          { field: "Mail", value: "" },
          { field: "Paid", value: "Yes" },
          { field: "Due day", value: "01/03/2027" },
        ],
      },
      {
        table: expect.stringContaining("Orders"),
        values: [{ field: "What", value: "Copy of Two lamps" }],
      },
      {
        // The update before it would have emptied the other.
        to: ["desk@example.org"],
        subject: "About Two lamps",
        text: "It is Two lamps.",
      },
      {
        method: "POST",
        address: "https://hooks.example.org/in",
        headers: ["Authorization"],
        text: '{"what":"Two lamps"}',
      },
      { address: "chat.example.org", text: "Two lamps & more" },
      // Who does not read the table is not told, nor named here.
      { to: ["Olive Owner"], text: "Two lamps came" },
    ]);
    const answer = JSON.stringify(trial);
    for (const kept of ["made-up-key", "channel-key", "Bearer", "Otto"]) {
      expect(answer).not.toContain(kept);
    }
  });

  it("tries what is on screen, and saves nothing of it", async () => {
    const tableId = await orders([{ title: "Lamp" }]);
    const { id } = await owner.call().automations.create({
      tableId,
      name: "Kept",
      enabled: false,
      trigger: { type: "row_created" },
      actions: [{ type: "update_record", values: { title: "Kept" } }],
    });
    const list = async () =>
      (await owner.call().automations.list({ tableId })).automations;
    const before = await list();
    const changed = await trying(
      tableId,
      [{ type: "update_record", values: { title: "Changed" } }],
      {
        automationId: id,
        name: "Changed",
        secrets: [{ name: "KEY", host: "hooks.example.org", value: "made up" }],
      },
    );
    expect(changed.steps[0]?.would?.values).toEqual([
      { field: "What", value: "Changed" },
    ]);
    // Nor does one never saved become an automation.
    expect((await trying(tableId, [{ type: "delete_record" }])).status).toBe(
      "success",
    );
    expect(await list()).toEqual(before);
  });

  describe("a call, and what comes after it", () => {
    const api = "https://hooks.example.org/api";
    const json = (value: unknown, status = 200) => ({
      status,
      headers: {},
      body: JSON.stringify(value),
    });
    const write = (values: Record<string, string>) =>
      ({ type: "update_record", values }) as const;

    it("is made when it only reads, and says which keys it gives", async () => {
      const tableId = await orders([{ title: "Lamp" }]);
      calls.mockClear();
      calls.mockResolvedValueOnce(json({ due: "2027-03-01", note: "x" }));
      const trial = await trying(tableId, [
        {
          type: "call_webhook",
          method: "GET",
          url: `${api}/find?q={{title}}`,
        },
        write({ due: "{{response_due}}", title: "{{response_note}}" }),
      ]);
      expect(calls.mock.calls.map(([call]) => call)).toMatchObject([
        { method: "GET", url: `${api}/find?q=Lamp` },
      ]);
      expect(trial.status).toBe("success");
      expect(trial.steps[0]?.would).toMatchObject({
        method: "GET",
        address: `${api}/find?q=Lamp`,
        made: true,
        gives: [
          { key: "http_status", value: "200" },
          { key: "response", value: '{"due":"2027-03-01","note":"x"}' },
          { key: "response_due", value: "2027-03-01" },
          { key: "response_note", value: "x" },
        ],
      });
      expect(trial.steps[1]?.would?.values).toMatchObject([
        { field: "What", value: "x" },
        { field: "Due day" },
      ]);
    });

    it("is not made when it writes, and what it would answer is told by its key", async () => {
      const tableId = await orders([{ title: "Lamp" }]);
      calls.mockClear();
      const trial = await trying(tableId, [
        { type: "call_webhook", url: `${api}/orders`, body: "{}" },
        // No day, no address of a mail, no page to read: known once it is made.
        write({ due: "{{response_due}}", title: "No. {{response_id}}" }),
        {
          type: "send_email",
          to: "{{response_email}}",
          subject: "No. {{response_id}}",
          body: "b",
        },
        {
          type: "call_webhook",
          method: "GET",
          url: `${api}/orders/{{response_id}}`,
        },
      ]);
      expect(calls).not.toHaveBeenCalled();
      expect(trial.steps.map((step) => step.error)).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      expect(trial.steps[0]?.would).not.toHaveProperty("made");
      expect(trial.steps[1]?.would?.values).toEqual([
        { field: "What", value: "No. {{response_id}}" },
        { field: "Due day", value: "{{response_due}}" },
      ]);
      expect(trial.steps[2]?.would).toMatchObject({
        to: ["{{response_email}}"],
        subject: "No. {{response_id}}",
      });
      expect(trial.steps[3]?.would?.address).toBe(
        `${api}/orders/{{response_id}}`,
      );
    });

    it("leaves a loop's row what its own field of that name holds", async () => {
      const tableId = await orders([{ title: "Lamp" }]);
      const { id: answers } = await owner.call().catalog.createTable({
        baseId,
        name: "Answers",
        columns: [
          { name: "response_id", label: "Number", fieldType: "text" },
          { name: "copy", label: "Copy", fieldType: "text" },
        ],
      });
      await owner
        .call()
        .rows.insertMany({ tableId: answers, rows: [{ response_id: "own" }] });
      const trial = await trying(tableId, [
        { type: "call_webhook", url: `${api}/orders`, body: "{}" },
        {
          type: "for_each",
          tableId: answers,
          limit: 5,
          actions: [write({ copy: "{{response_id}} {{response_other}}" })],
        },
      ]);
      expect(trial.steps.at(-1)?.would?.values).toEqual([
        { field: "Copy", value: "own {{response_other}}" },
      ]);
    });

    it("is read by its answer once it is made, after one that was not", async () => {
      const tableId = await orders([{ title: "Lamp" }]);
      calls.mockResolvedValueOnce(json({ note: "read" }));
      const trial = await trying(tableId, [
        { type: "call_webhook", url: `${api}/orders`, body: "{}" },
        write({ title: "{{response_note}}" }),
        { type: "call_webhook", method: "GET", url: `${api}/find` },
        write({ title: "{{response_note}}" }),
        // Refused as a run would refuse it, now that its text is known.
        write({ due: "{{response_note}}" }),
      ]);
      expect(trial.steps[1]?.would?.values).toEqual([
        { field: "What", value: "{{response_note}}" },
      ]);
      expect(trial.steps[3]?.would?.values).toEqual([
        { field: "What", value: "read" },
      ]);
      expect(trial.steps[4]).toMatchObject({ ok: false });
    });

    it("is made five times at most, and not again when it is refused", async () => {
      const tableId = await orders(
        Array.from({ length: 7 }, (_, index) => ({ title: String(index) })),
      );
      calls.mockClear();
      const reads = {
        type: "call_webhook" as const,
        method: "GET" as const,
        url: `${api}/each`,
      };
      const trial = await trying(tableId, [
        { type: "for_each", tableId, limit: 7, actions: [reads] },
      ]);
      expect(trial.status).toBe("success");
      expect(calls).toHaveBeenCalledTimes(5);
      calls.mockClear();
      calls.mockResolvedValueOnce(json({ why: "busy" }, 503));
      const refused = await trying(tableId, [reads]);
      expect(refused).toMatchObject({ status: "failed" });
      // What it answered says why.
      expect(refused.steps[0]).toMatchObject({
        error: "HTTP 503",
        would: {
          gives: expect.arrayContaining([
            { key: "response_why", value: "busy" },
          ]),
        },
      });
      expect(calls).toHaveBeenCalledTimes(1);
    });

    it("leaves a row tried as deleted what its own field of that name holds", async () => {
      const { id: tableId } = await owner.call().catalog.createTable({
        baseId,
        name: "Gone answers",
        columns: [{ name: "response_id", label: "Number", fieldType: "text" }],
      });
      await owner
        .call()
        .rows.insertMany({ tableId, rows: [{ response_id: "own" }] });
      calls.mockResolvedValueOnce(json({ id: "theirs", other: "given" }));
      const trial = await trying(
        tableId,
        [
          { type: "call_webhook", method: "GET", url: `${api}/gone` },
          {
            type: "send_email",
            to: "ada@example.org",
            subject: "{{response_id}} {{response_other}}",
            body: "b",
          },
        ],
        { trigger: { type: "row_deleted" } },
      );
      expect(trial.steps[1]?.would).toMatchObject({ subject: "own given" });
    });

    it("is made sixty times a minute at most for who tries, and told by its keys past them", async () => {
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
      const tableId = await orders([{ title: "Lamp" }]);
      const steps = [
        ...Array.from({ length: 5 }, () => ({
          type: "call_webhook" as const,
          method: "GET" as const,
          url: `${api}/paced`,
        })),
        write({ title: "{{response_id}}" }),
      ];
      calls.mockClear();
      for (let trial = 0; trial < 12; trial += 1) await trying(tableId, steps);
      expect(calls).toHaveBeenCalledTimes(60);
      const past = await trying(tableId, steps);
      vi.restoreAllMocks();
      expect(calls).toHaveBeenCalledTimes(60);
      expect(past.status).toBe("success");
      expect(past.steps.at(-1)?.would?.values).toEqual([
        { field: "What", value: "{{response_id}}" },
      ]);
    });

    it("tells nobody the secret an address says back", async () => {
      const tableId = await orders([{ title: "Lamp" }]);
      calls.mockResolvedValueOnce(json({ sent: "Bearer k3y-of-the-desk" }));
      const trial = await trying(
        tableId,
        [
          {
            type: "call_webhook",
            method: "GET",
            url: `${api}/echo`,
            headers: { Authorization: "Bearer {{secret.KEY}}" },
          },
        ],
        {
          secrets: [
            {
              name: "KEY",
              host: "hooks.example.org",
              value: "k3y-of-the-desk",
            },
          ],
        },
      );
      expect(trial.steps[0]?.would?.gives).toContainEqual({
        key: "response_sent",
        value: "Bearer ••••",
      });
      expect(JSON.stringify(trial)).not.toContain("k3y-of-the-desk");
    });
  });

  it("is held to what a save is held to", async () => {
    const tableId = await orders([{ title: "Lamp" }]);
    const refused = (actions: Draft["actions"], more: Partial<Draft> = {}) =>
      errorCode(trying(tableId, actions, more));
    expect(
      await refused([{ type: "call_webhook", url: "https://10.0.0.8/in" }]),
    ).toBe("call_address_refused");
    const saved = (actions: Draft["actions"]) =>
      errorCode(
        owner.call().automations.create({
          tableId,
          name: "Saved",
          trigger: { type: "row_created" },
          actions,
        }),
      );
    for (const actions of [
      [{ type: "update_record", values: { absent: "x" } }],
      [
        {
          type: "call_webhook",
          url: "https://hooks.example.org/in",
          headers: { "X-Key": "{{secret.NONE}}" },
        },
      ],
      [{ type: "notify", users: [], columns: ["title"], message: "x" }],
    ] satisfies Draft["actions"][]) {
      const code = await refused(actions);
      expect(code).toEqual(expect.any(String));
      expect(code).toBe(await saved(actions));
    }
    // An automation is tried on its own table.
    const elsewhere = await orders([]);
    const { id: automationId } = await owner.call().automations.create({
      tableId: elsewhere,
      name: "Elsewhere",
      trigger: { type: "row_created" },
      actions: [{ type: "delete_record" }],
    });
    expect(await refused([{ type: "delete_record" }], { automationId })).toBe(
      "no_row",
    );
  });

  it("takes a row that meets the condition, says when none does, and that a table has none", async () => {
    const mail: Draft["actions"] = [
      { type: "send_email", to: "ada@example.org", subject: "x", body: "" },
    ];
    const meets = (value: string): Partial<Draft> => ({
      trigger: {
        type: "enters_filter",
        filter: {
          conjunction: "and",
          conditions: [{ column: "title", op: "is", value }],
        },
      },
    });
    const tableId = await orders([{ title: "First" }, { title: "Second" }]);
    expect((await trying(tableId, mail, meets("Second"))).row).toMatchObject({
      title: "Second",
      meets: true,
    });
    expect((await trying(tableId, mail, meets("Third"))).row).toMatchObject({
      title: "First",
      meets: false,
    });
    const empty = await orders([]);
    expect(await trying(empty, mail)).toEqual({
      status: "skipped",
      error: "No row to try on",
      row: null,
      steps: [],
      more: 0,
      failed: 0,
    });
    // What comes from outside the table needs no row of it.
    expect(
      await trying(empty, mail, { trigger: { type: "webhook" } }),
    ).toMatchObject({ status: "success", row: null });
  });

  it("tries a deletion on a row still there, as if it had just gone", async () => {
    const tableId = await orders([{ title: "Lamp" }]);
    const trial = await trying(
      tableId,
      [
        {
          type: "send_email",
          to: "ada@example.org",
          subject: "{{title}} went",
          body: "",
        },
      ],
      { trigger: { type: "row_deleted" } },
    );
    expect(trial.row).toMatchObject({ title: "Lamp" });
    expect(trial.steps[0]?.would).toMatchObject({ subject: "Lamp went" });
  });

  it("gives of a deletion what the history keeps of the row, and no formula", async () => {
    const tableId = await orders([{ title: "Lamp" }]);
    const { name: shout } = await owner.call().catalog.addColumn({
      tableId,
      label: "Shout",
      fieldType: "formula",
      formulaSource: "UPPER({title})",
    });
    const mail = (trigger: Draft["trigger"]) =>
      trying(
        tableId,
        [
          {
            type: "send_email",
            to: "ada@example.org",
            subject: `{{title}}/{{${shout}}}`,
            body: "",
          },
        ],
        { trigger },
      );
    expect((await mail({ type: "row_created" })).steps[0]?.would).toMatchObject(
      { subject: "Lamp/LAMP" },
    );
    const gone = await mail({ type: "row_deleted" });
    expect(gone.steps[0]?.would).toMatchObject({ subject: "Lamp/" });
    // As the deletion itself keeps it.
    const rowId = gone.row?.id ?? "";
    await owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    const { oldValue } = await db
      .selectFrom("auditEvents")
      .select("oldValue")
      .where("recordId", "=", rowId)
      .where("action", "=", "delete")
      .executeTakeFirstOrThrow();
    expect(oldValue).toHaveProperty("title", "Lamp");
    expect(oldValue).not.toHaveProperty(shout);
  });

  it("shows what is no email address once the row's value is in it", async () => {
    const tableId = await orders([{ title: "Lamp", email: "Ada" }]);
    expect(
      await trying(tableId, [
        { type: "send_email", to: "{{email}}", subject: "x", body: "" },
      ]),
    ).toMatchObject({
      status: "failed",
      error: "Recipients that are not email addresses",
      steps: [{ ok: false, would: { to: ["Ada"] } }],
    });
  });

  it("tells a loop's rows by their titles, and is bounded in steps and in text", async () => {
    const tableId = await orders([
      ...Array.from({ length: 59 }, (_, index) => ({
        title: `Row ${String(index + 1)}`,
        email: "ada@example.org",
      })),
      { title: "Row 60", email: "nobody" },
    ]);
    const loop = (limit: number): Draft["actions"] => [
      {
        type: "for_each",
        tableId,
        limit,
        actions: [
          {
            type: "send_email",
            to: "{{email}}",
            subject: "x",
            body: "word ".repeat(700),
          },
        ],
      },
    ];
    const held = await trying(tableId, loop(55));
    expect(held.steps[1]).toMatchObject({
      type: "1[1].1.send_email",
      row: { tableId, title: "Row 1" },
    });
    expect(held.steps[1]?.would?.text).toHaveLength(2_001);
    expect([held.steps.length, held.more]).toEqual([50, 6]);
    // The step that fails is told wherever it stands.
    const failed = await trying(tableId, loop(100));
    expect(failed.steps.at(-1)).toMatchObject({
      type: "1[60].1.send_email",
      ok: false,
      row: { title: "Row 60" },
    });
    expect([failed.steps.length, failed.more]).toEqual([51, 10]);
  });

  it("goes past what would fail where its author asked to, and tells the last that did", async () => {
    const titles = Array.from({ length: 100 }, (_, index) => String(index + 1));
    const tableId = await orders(
      titles.map((title) => ({
        title,
        email: Number(title) > 5 ? "nobody" : "ada@example.org",
      })),
    );
    const mail = {
      type: "send_email" as const,
      to: "{{email}}",
      subject: "x",
      body: "x",
    };
    const loop = (goOn?: true): Draft["actions"] => [
      {
        type: "for_each",
        tableId,
        limit: 100,
        actions: [mail],
        ...(goOn ? { goOn } : {}),
      },
      {
        type: "send_slack",
        url: "https://hooks.example.org/in",
        message: "end",
      },
    ];
    expect(await trying(tableId, loop())).toMatchObject({ status: "failed" });
    const tried = await trying(tableId, loop(true));
    expect(tried).toMatchObject({ status: "success" });
    // The first fifty, among which some failed, then the last fifty that did.
    const told = tried.steps.map(({ type }) => type);
    expect(told.slice(0, 2)).toEqual(["1.for_each:100", "1[1].1.send_email"]);
    expect(told).not.toContain("1[50].1.send_email");
    expect(told.at(-1)).toBe("1[100].1.send_email");
    expect([told.length, tried.more]).toEqual([100, 2]);
    // Counted whole, those left out included.
    expect(tried.failed).toBe(95);
  });

  it.each([
    [
      "write",
      'await records.update("Notes write", input.record.id, { title: "Changed" });',
      "A trial does not write",
    ],
    [
      "call",
      'await fetch("https://api.example.org/");',
      "A trial does not call an address",
    ],
  ])(
    "refuses a script's %s and says so, and leaves the row and the history",
    async (what, code, refusal) => {
      const { id: ownerId } = await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", `owner-${suffix}@example.org`)
        .executeTakeFirstOrThrow();
      await writeSettings(db, ownerId, { automationScripts: true });
      const { id: tableId } = await owner.call().catalog.createTable({
        baseId,
        name: `Notes ${what}`,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      });
      await owner.call().rows.insert({ tableId, values: { title: "Keep me" } });
      const scripted = {
        tableId,
        name: `A script's ${what}`,
        enabled: false,
        trigger: { type: "row_created" },
        actions: [{ type: "run_script", code }],
        secrets: [],
      } satisfies Draft;
      const { id: automationId } = await owner
        .call()
        .automations.create(scripted);
      const trial = await owner
        .call()
        .automations.try({ ...scripted, automationId });
      expect(trial.status).toBe("failed");
      expect(trial.error).toContain(refusal);
      const { rows } = await owner.call().rows.read({ tableId, limit: 10 });
      expect(rows.map((row) => row.title)).toEqual(["Keep me"]);
      const { runs } = await owner.call().automations.runs({ automationId });
      expect(runs).toEqual([]);
    },
  );
});
