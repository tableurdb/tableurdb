"use strict";

const assert = require("node:assert/strict");
const { createHmac, randomBytes } = require("node:crypto");
const { test } = require("node:test");
const { TableurDb } = require("../nodes/TableurDb/TableurDb.node.js");
const {
  TableurDbTrigger,
} = require("../nodes/TableurDbTrigger/TableurDbTrigger.node.js");

const ORIGIN = "https://grid.example.org";
const TABLE = "01a287d8-c129-7455-9dde-b9e4274281bf";

/**
 * What n8n hands a node when it runs it: parameters per item, the
 * credential, and a request helper, here answering from `answers` in order.
 */
function running(parameters, answers, items = [{ json: {} }]) {
  const calls = [];
  const context = {
    getInputData: () => items,
    getNodeParameter: (name, _index, fallback) =>
      name in parameters ? parameters[name] : fallback,
    getCredentials: async () => ({ instanceUrl: `${ORIGIN}/` }),
    continueOnFail: () => parameters.continueOnFail === true,
    helpers: {
      async httpRequestWithAuthentication(credential, options) {
        calls.push({ credential, ...options });
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
  return { context, calls };
}

const run = (parameters, answers, items) => {
  const { context, calls } = running(parameters, answers, items);
  return new TableurDb().execute
    .call(context)
    .then(([out]) => ({ out, calls }));
};

test("get many reads one page of the asked size", async () => {
  const { out, calls } = await run(
    {
      operation: "getAll",
      table: TABLE,
      returnAll: false,
      limit: 2,
      listOptions: { sort: "-title", search: " " },
    },
    [{ records: [{ id: "a" }, { id: "b" }], next: "cursor" }],
  );
  assert.deepEqual(
    out.map((item) => item.json.id),
    ["a", "b"],
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].credential, "tableurDbOAuth2Api");
  assert.equal(calls[0].url, `${ORIGIN}/api/v1/tables/${TABLE}/records`);
  assert.deepEqual(calls[0].qs, { sort: "-title", limit: 2 });
});

test("what an expression gives as a number or an object is asked for, and the rest refused", async () => {
  const asked = async (listOptions) => {
    const { calls } = await run(
      {
        operation: "getAll",
        table: TABLE,
        returnAll: false,
        limit: 5,
        listOptions,
      },
      [{ records: [], next: null }],
    );
    return calls[0].qs;
  };
  const filter = {
    conjunction: "and",
    conditions: [{ column: "code", op: "is", value: "1042" }],
  };
  assert.deepEqual(await asked({ search: 1042, filter }), {
    search: "1042",
    filter: JSON.stringify(filter),
    limit: 5,
  });
  // An option left blank asks for nothing.
  assert.deepEqual(await asked({ sort: "", view: " " }), { limit: 5 });
  for (const [options, said] of [
    [{ filter: [filter] }, "Filter takes a text, not a list."],
    [{ search: true }, "Search takes a text, not a boolean."],
    [{ search: Number.NaN }, "Search takes a text, not a number."],
    [{ view: { id: "v1" } }, "View ID takes a text, not an object."],
    // What an item lacks would have every record read in place of its own.
    ...[
      [{ filter: undefined }, "Filter"],
      [{ search: null }, "Search"],
    ].map(([options, name]) => [
      options,
      `${name} was given no value. Check its expression, or take the option out.`,
    ]),
  ]) {
    await assert.rejects(asked(options), { message: said });
  }
});

test("return all follows next until the last page", async () => {
  const { out, calls } = await run(
    { operation: "getAll", table: TABLE, returnAll: true, listOptions: {} },
    [
      { records: [{ id: "a" }], next: "n1" },
      { records: [{ id: "b" }], next: null },
    ],
  );
  assert.deepEqual(
    out.map((item) => item.json.id),
    ["a", "b"],
  );
  assert.deepEqual(
    calls.map((call) => call.qs),
    [{ limit: 1000 }, { limit: 1000, after: "n1" }],
  );
});

test("create sends one record and answers it as stored", async () => {
  const { out, calls } = await run(
    {
      operation: "create",
      table: TABLE,
      fields: '{"title":"Kettle"}',
      writeOptions: { typecast: true },
    },
    [{ records: [{ id: "r1" }] }, { id: "r1", fields: { title: "Kettle" } }],
  );
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, {
    records: [{ fields: { title: "Kettle" } }],
    typecast: true,
  });
  assert.equal(calls[1].method, "GET");
  assert.equal(calls[1].url, `${ORIGIN}/api/v1/tables/${TABLE}/records/r1`);
  assert.deepEqual(out[0].json, { id: "r1", fields: { title: "Kettle" } });
});

test("update changes the fields given, of the record named", async () => {
  const { calls } = await run(
    {
      operation: "update",
      table: TABLE,
      recordId: " r1 ",
      fields: { amount: 3 },
    },
    [{ records: [{ id: "r1" }] }, { id: "r1" }],
  );
  assert.equal(calls[0].method, "PATCH");
  assert.deepEqual(calls[0].body, {
    records: [{ id: "r1", fields: { amount: 3 } }],
  });
});

test("create or update sends the key field, and answers the record as stored", async () => {
  const { out, calls } = await run(
    {
      operation: "upsert",
      table: TABLE,
      keyField: " code ",
      fields: { code: "A1", amount: 3 },
      writeOptions: { typecast: true },
    },
    [
      { records: [{ id: "r1", created: false }] },
      { id: "r1", fields: { code: "A1", amount: 3 } },
    ],
  );
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, `${ORIGIN}/api/v1/tables/${TABLE}/records/by-key`);
  assert.deepEqual(calls[0].body, {
    key: "code",
    records: [{ fields: { code: "A1", amount: 3 } }],
    typecast: true,
  });
  assert.equal(calls[1].url, `${ORIGIN}/api/v1/tables/${TABLE}/records/r1`);
  assert.deepEqual(out[0].json, {
    id: "r1",
    fields: { code: "A1", amount: 3 },
  });
  await assert.rejects(
    run({ operation: "upsert", table: TABLE, keyField: " ", fields: {} }, []),
    /Give the key field/,
  );
});

test("delete names the record in the query", async () => {
  const { out, calls } = await run(
    { operation: "delete", table: TABLE, recordId: "r1" },
    [{ records: [{ id: "r1", deleted: true }] }],
  );
  assert.equal(calls[0].method, "DELETE");
  assert.deepEqual(calls[0].qs, { records: "r1" });
  assert.deepEqual(out[0].json, { id: "r1", deleted: true });
});

test("a record ID may be a number, and one that is missing or of another kind is said", async () => {
  const deleting = (recordId) =>
    run({ operation: "delete", table: TABLE, recordId }, [
      { records: [{ id: "12", deleted: true }] },
    ]);
  const { calls } = await deleting(12);
  assert.deepEqual(calls[0].qs, { records: "12" });
  await assert.rejects(deleting(" "), { message: "Give the record ID." });
  await assert.rejects(deleting(undefined), { message: "Give the record ID." });
  await assert.rejects(deleting(["r1"]), {
    message: "The record ID takes a text, not a list.",
  });
});

test("fields that are not an object, or no table, are refused before any call", async () => {
  for (const fields of ["[1]", "title", "null", 3]) {
    const { calls } = running({}, []);
    await assert.rejects(
      run({ operation: "create", table: TABLE, fields }, []),
      /Fields is a JSON object/,
    );
    assert.equal(calls.length, 0);
  }
  await assert.rejects(
    run({ operation: "getAll", table: " " }, []),
    /Give the table/,
  );
});

test("an instance URL with a path is refused before any call", async () => {
  const { context, calls } = running(
    { operation: "get", table: TABLE, recordId: "r1" },
    [],
  );
  context.getCredentials = async () => ({ instanceUrl: `${ORIGIN}/api` });
  await assert.rejects(new TableurDb().execute.call(context), /origin alone/);
  assert.equal(calls.length, 0);
});

/** A refusal as n8n hands it on: its own words, the answer under `cause`. */
const refused = () =>
  Object.assign(new Error("Bad request - please check your parameters"), {
    description: "Request failed with status code 409",
    cause: {
      response: {
        status: 409,
        data: {
          error: "Value already used in another row: Code",
          code: "value_duplicate",
          detail: "Code",
          record: 0,
        },
      },
    },
  });

test("a refusal is told in the instance's words, with its code", async () => {
  await assert.rejects(
    run({ operation: "create", table: TABLE, fields: { code: "a" } }, [
      refused(),
    ]),
    {
      message: "Value already used in another row: Code",
      description: "value_duplicate",
    },
  );
});

test("continue on fail gives the refusal and its code for the item", async () => {
  const { out } = await run(
    {
      operation: "create",
      table: TABLE,
      fields: { code: "a" },
      continueOnFail: true,
    },
    [refused()],
  );
  assert.deepEqual(out[0].json, {
    error: "value_duplicate",
    message: "Value already used in another row: Code",
  });
});

test("an answer that is not the instance's keeps the error as it came", async () => {
  const lost = Object.assign(new Error("Bad gateway"), {
    cause: { response: { status: 502, data: "<html>" } },
  });
  const { out } = await run(
    { operation: "get", table: TABLE, recordId: "r1", continueOnFail: true },
    [lost],
  );
  assert.deepEqual(out[0].json, { error: "Bad gateway" });
  await assert.rejects(
    run({ operation: "get", table: TABLE, recordId: "r1" }, [
      new Error("connect ECONNREFUSED"),
    ]),
    /ECONNREFUSED/,
  );
});

const KEY = randomBytes(32);

/** What n8n hands the trigger for one delivery, and what it answers. */
function delivery({
  events = ["insert"],
  event = "insert",
  key = KEY,
  at = Date.now(),
} = {}) {
  const body = JSON.stringify({
    id: "d1",
    event,
    table: { id: TABLE },
    row: null,
  });
  const timestamp = String(Math.floor(at / 1000));
  const mac = createHmac("sha256", key)
    .update(`d1.${timestamp}.${body}`)
    .digest("base64");
  const answered = {};
  const context = {
    getRequestObject: () => ({
      rawBody: Buffer.from(body),
      headers: {
        "webhook-id": "d1",
        "webhook-timestamp": timestamp,
        "webhook-signature": `v1,${mac}`,
      },
    }),
    getResponseObject: () => ({
      status(code) {
        answered.status = code;
        return this;
      },
      json(value) {
        answered.json = value;
        return this;
      },
    }),
    getCredentials: async () => ({ secret: `whsec_${KEY.toString("base64")}` }),
    getBodyData: () => JSON.parse(body),
    getNodeParameter: () => events,
    helpers: { returnJsonArray: (value) => [{ json: value }] },
  };
  return new TableurDbTrigger().webhook
    .call(context)
    .then((result) => ({ result, answered }));
}

test("a signed delivery of a chosen event starts the workflow", async () => {
  const { result, answered } = await delivery();
  assert.equal(result.workflowData[0][0].json.event, "insert");
  assert.equal(answered.status, undefined);
});

test("a signed delivery of another event is answered and starts nothing", async () => {
  const { result } = await delivery({ event: "update" });
  assert.equal(result.workflowData, undefined);
  assert.deepEqual(result.webhookResponse, { received: true });
});

test("a delivery signed with another secret is answered 401 and starts nothing", async () => {
  const { result, answered } = await delivery({ key: randomBytes(32) });
  assert.equal(answered.status, 401);
  assert.equal(result.noWebhookResponse, true);
  assert.equal(result.workflowData, undefined);
});

test("an old delivery is answered 401", async () => {
  const { answered } = await delivery({ at: Date.now() - 10 * 60_000 });
  assert.equal(answered.status, 401);
});
