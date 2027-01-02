// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Issa Sanogo
"use strict";

const { instanceOrigin } = require("../../lib/instance.js");

const CREDENTIAL = "tableurDbOAuth2Api";

/** Records a page asks for when every record is wanted: the API's most. */
const PAGE = 1000;

const RECORD_ID = {
  displayName: "Record ID",
  name: "recordId",
  type: "string",
  default: "",
  required: true,
  displayOptions: { show: { operation: ["get", "update", "delete"] } },
};

/**
 * Reads and writes the records of a table through TableurDB's REST API
 * (`/api/v1`), with the token the OAuth2 credential holds.
 */
class TableurDb {
  constructor() {
    this.description = {
      displayName: "TableurDB",
      name: "tableurDb",
      icon: "file:tableurdb.svg",
      group: ["transform"],
      version: 1,
      subtitle: '={{$parameter["operation"]}}',
      description: "Read and write the records of a TableurDB table",
      defaults: { name: "TableurDB" },
      usableAsTool: true,
      inputs: ["main"],
      outputs: ["main"],
      credentials: [{ name: CREDENTIAL, required: true }],
      properties: [
        {
          displayName: "Operation",
          name: "operation",
          type: "options",
          noDataExpression: true,
          options: [
            {
              name: "Create",
              value: "create",
              description: "Create a record",
              action: "Create a record",
            },
            {
              name: "Create or Update",
              value: "upsert",
              description:
                "Update the record that holds a key's value, or create it if none does (upsert)",
              action: "Create or update a record",
            },
            {
              name: "Delete",
              value: "delete",
              description: "Delete a record",
              action: "Delete a record",
            },
            {
              name: "Get",
              value: "get",
              description: "Get a record by its ID",
              action: "Get a record",
            },
            {
              name: "Get Many",
              value: "getAll",
              description: "List the records of a table",
              action: "Get many records",
            },
            {
              name: "Update",
              value: "update",
              description: "Change some fields of a record",
              action: "Update a record",
            },
          ],
          default: "getAll",
        },
        {
          displayName: "Base Name or ID",
          name: "base",
          type: "options",
          typeOptions: { loadOptionsMethod: "getBases" },
          default: "",
          required: true,
          description:
            'The base that holds the table. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
        },
        {
          displayName: "Table Name or ID",
          name: "table",
          type: "options",
          typeOptions: {
            loadOptionsMethod: "getTables",
            loadOptionsDependsOn: ["base"],
          },
          default: "",
          required: true,
          description:
            'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
        },
        RECORD_ID,
        {
          displayName: "Key Field",
          name: "keyField",
          type: "string",
          default: "",
          required: true,
          displayOptions: { show: { operation: ["upsert"] } },
          description:
            "The name of the field the record is found by, one that keeps each value once. Fields must give it a value.",
        },
        {
          displayName: "Fields",
          name: "fields",
          type: "json",
          default: "{}",
          required: true,
          displayOptions: {
            show: { operation: ["create", "update", "upsert"] },
          },
          description:
            'Field names and their values, such as {"title": "Call back", "amount": 12}. An update changes these fields only.',
        },
        {
          displayName: "Return All",
          name: "returnAll",
          type: "boolean",
          default: false,
          displayOptions: { show: { operation: ["getAll"] } },
          description:
            "Whether to return all results or only up to a given limit",
        },
        {
          displayName: "Limit",
          name: "limit",
          type: "number",
          typeOptions: { minValue: 1, maxValue: PAGE },
          default: 50,
          displayOptions: {
            show: { operation: ["getAll"], returnAll: [false] },
          },
          description: "Max number of results to return",
        },
        {
          displayName: "Options",
          name: "listOptions",
          type: "collection",
          placeholder: "Add option",
          default: {},
          displayOptions: { show: { operation: ["getAll"] } },
          options: [
            {
              displayName: "Fields",
              name: "fields",
              type: "string",
              default: "",
              description: "Fields to return, by name, separated by commas",
            },
            {
              displayName: "Filter",
              name: "filter",
              type: "string",
              default: "",
              description:
                "A filter in the API's language, as the base's API page describes it",
            },
            {
              displayName: "Search",
              name: "search",
              type: "string",
              default: "",
              description: "Words to find in the fields that hold text",
            },
            {
              displayName: "Sort",
              name: "sort",
              type: "string",
              default: "",
              placeholder: "-due,title",
              description:
                "Fields to sort by, separated by commas, a minus before one for descending",
            },
            {
              displayName: "View ID",
              name: "view",
              type: "string",
              default: "",
              description:
                "A view of the table: its filter and sort apply. The fields it hides come too, unless Fields names those you want",
            },
          ],
        },
        {
          displayName: "Options",
          name: "writeOptions",
          type: "collection",
          placeholder: "Add option",
          default: {},
          displayOptions: {
            show: { operation: ["create", "update", "upsert"] },
          },
          options: [
            {
              displayName: "Typecast",
              name: "typecast",
              type: "boolean",
              default: false,
              description:
                "Whether to read a text as the field's type: a date, a number, a choice, a person by name",
            },
          ],
        },
      ],
    };

    this.methods = {
      loadOptions: {
        async getBases() {
          const answer = await call(this, "GET", "/api/v1/bases");
          return listOf(answer, "bases").map((base) => ({
            name: base.name,
            value: base.id,
          }));
        },
        async getTables() {
          const baseId = this.getCurrentNodeParameter("base");
          if (typeof baseId !== "string" || baseId === "") return [];
          const answer = await call(
            this,
            "GET",
            `/api/v1/bases/${encodeURIComponent(baseId)}/tables`,
          );
          return listOf(answer, "tables").map((table) => ({
            name: table.name,
            value: table.id,
          }));
        },
      },
    };
  }

  async execute() {
    const items = this.getInputData();
    const out = [];
    for (let index = 0; index < items.length; index += 1) {
      try {
        for (const record of await runOne(this, index)) {
          out.push({ json: record, pairedItem: { item: index } });
        }
      } catch (error) {
        if (!this.continueOnFail()) throw error;
        out.push({
          json: failedItem(error),
          pairedItem: { item: index },
        });
      }
    }
    return [out];
  }
}

async function runOne(node, index) {
  const operation = node.getNodeParameter("operation", index);
  const table = idParameter(node, "table", index);
  const records = `/api/v1/tables/${encodeURIComponent(table)}/records`;
  if (operation === "getAll") {
    return await listRecords(node, index, records);
  }
  if (operation === "get") {
    const id = idParameter(node, "recordId", index);
    return [await call(node, "GET", `${records}/${encodeURIComponent(id)}`)];
  }
  if (operation === "delete") {
    const id = idParameter(node, "recordId", index);
    const answer = await call(node, "DELETE", records, { qs: { records: id } });
    return listOf(answer, "records");
  }
  const fields = fieldsOf(node.getNodeParameter("fields", index));
  const typecast = node.getNodeParameter("writeOptions", index, {}).typecast;
  const write = typecast === true ? { typecast: true } : {};
  if (operation === "create") {
    const answer = await call(node, "POST", records, {
      body: { records: [{ fields }], ...write },
    });
    return await readBack(node, records, listOf(answer, "records"));
  }
  if (operation === "update") {
    const id = idParameter(node, "recordId", index);
    const answer = await call(node, "PATCH", records, {
      body: { records: [{ id, fields }], ...write },
    });
    return await readBack(node, records, listOf(answer, "records"));
  }
  if (operation === "upsert") {
    const key = idParameter(node, "keyField", index);
    const answer = await call(node, "POST", `${records}/by-key`, {
      body: { key, records: [{ fields }], ...write },
    });
    return await readBack(node, records, listOf(answer, "records"));
  }
  throw new Error(`Unknown operation: ${operation}`);
}

/** One page, or every page through `next` when every record is wanted. */
async function listRecords(node, index, path) {
  const returnAll = node.getNodeParameter("returnAll", index) === true;
  const options = node.getNodeParameter("listOptions", index, {});
  const query = {};
  for (const [key, name] of LIST_OPTIONS) {
    if (!(key in options)) continue;
    const value = options[key];
    // Left blank by hand, it is an empty text: an expression gave this.
    if (value === undefined || value === null) {
      throw new Error(
        `${name} was given no value. Check its expression, or take the option out.`,
      );
    }
    const given = textGiven(
      key === "filter" && isObject(value) ? JSON.stringify(value) : value,
      name,
    );
    if (given !== "") query[key] = given;
  }
  query.limit = returnAll
    ? PAGE
    : wholeNumber(node.getNodeParameter("limit", index));
  const found = [];
  let after;
  do {
    const page = await call(node, "GET", path, {
      qs: after === undefined ? query : { ...query, after },
    });
    found.push(...listOf(page, "records"));
    after = returnAll && typeof page.next === "string" ? page.next : undefined;
  } while (after !== undefined);
  return found;
}

/** The records as stored, after a write that answers their ids. */
async function readBack(node, path, written) {
  const records = [];
  for (const { id } of written) {
    records.push(await call(node, "GET", `${path}/${encodeURIComponent(id)}`));
  }
  return records;
}

async function call(node, method, path, extra = {}) {
  const credentials = await node.getCredentials(CREDENTIAL);
  const origin = instanceOrigin(credentials.instanceUrl);
  try {
    return await node.helpers.httpRequestWithAuthentication.call(
      node,
      CREDENTIAL,
      {
        method,
        url: `${origin}${path}`,
        json: true,
        headers: { accept: "application/json" },
        ...extra,
      },
    );
  } catch (error) {
    throw inItsWords(error);
  }
}

const PARAMETER_WORDS = { recordId: "record ID", keyField: "key field" };

function idParameter(node, name, index) {
  const words = PARAMETER_WORDS[name] ?? name;
  const text = textGiven(node.getNodeParameter(name, index), `The ${words}`);
  if (text === "") throw new Error(`Give the ${words}.`);
  return text;
}

/** What a list of records may be asked with, and the name each goes by. */
const LIST_OPTIONS = Object.entries({
  fields: "Fields",
  filter: "Filter",
  search: "Search",
  sort: "Sort",
  view: "View ID",
});

/**
 * A value as the request writes it, empty for none. An expression may give
 * another kind than a text: a number is its text, and what has none is
 * refused. Left out, it would give every record in place of those asked for.
 */
function textGiven(value, name) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value.trim();
  if (Number.isFinite(value)) return String(value);
  throw new Error(`${name} takes a text, not ${nounOf(value)}.`);
}

function nounOf(value) {
  if (Array.isArray(value)) return "a list";
  return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function wholeNumber(value) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(number) || number < 1 || number > PAGE) {
    throw new Error(`Limit is a whole number from 1 to ${PAGE}.`);
  }
  return number;
}

function fieldsOf(value) {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new Error("Fields is a JSON object of field names and values.", {
        cause: error,
      });
    }
  }
  if (!isObject(parsed)) {
    throw new Error("Fields is a JSON object of field names and values.");
  }
  return parsed;
}

function listOf(answer, key) {
  const list = answer && typeof answer === "object" ? answer[key] : undefined;
  if (!Array.isArray(list)) {
    throw new Error(`The instance answered no ${key}.`);
  }
  return list;
}

/**
 * What the instance said when it refused: a sentence, and its code. n8n
 * wraps the answer in an error of its own, whose message is one of a few
 * general ones, and keeps it under `cause`.
 */
function refusalOf(error) {
  const said = error?.cause?.response?.data;
  if (
    !said ||
    typeof said !== "object" ||
    typeof said.error !== "string" ||
    typeof said.code !== "string"
  ) {
    return null;
  }
  return { code: said.code, sentence: said.error };
}

/** The same error, with what the instance said for its message. */
function inItsWords(error) {
  const refusal = refusalOf(error);
  if (refusal !== null) {
    error.message = refusal.sentence;
    error.description = refusal.code;
  }
  return error;
}

/**
 * What an item that failed gives, when the workflow goes on: `error` alone,
 * or with `message` and nothing else, as n8n sends to a node's error output
 * the items of those two shapes.
 */
function failedItem(error) {
  const refusal = refusalOf(error);
  if (refusal !== null) {
    return { error: refusal.code, message: refusal.sentence };
  }
  return { error: error instanceof Error ? error.message : String(error) };
}

module.exports = { TableurDb };
