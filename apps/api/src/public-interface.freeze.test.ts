/**
 * Holds the public interfaces to what 1.0 promises (ADR 0200): the REST API
 * and the administration API with their refusals, the filters they read,
 * the webhooks and the other calls the instance signs, the MCP tools, the
 * operator commands and how they end, the environment variables, and the
 * services and volumes of the Compose files a release carries. Each is
 * written as facts, one a line, in `public-interface.freeze.txt`.
 *
 * Held elsewhere: SCIM, whose names are its standard's, by `scim/`'s tests;
 * the files of a release, by `scripts/release-archive.test.mjs`; the
 * snapshots of before, by `packages/core/src/snapshot.test.ts` and, as a
 * published version wrote one, `data/published-snapshot.integration.test.ts`.
 *
 * A fact that goes is a break: from 1.0.0 on, a major version's alone, after
 * six months of deprecation. A new one is an addition, which any version may
 * bring. After a change made on purpose, write the file again and read its
 * diff, where no line may go without that reason:
 *   FREEZE_WRITE=1 pnpm --filter @tableurdb/api exec vitest run src/public-interface.freeze.test.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  apiReadSchema,
  apiWriteSchema,
  CLOCK_MOMENTS,
  CLOCK_WINDOWS,
  DATE_MODES,
  ERRORS,
  FIELD_TYPES,
  type FilterKind,
  filterInputSchema,
  filterOperatorsFor,
  INSTANCE_EVENT_TYPES,
  takesApiWrites,
  WEBHOOK_EVENTS,
  WITHIN_MODES,
} from "@tableurdb/core";
import type { McpServer } from "@modelcontextprotocol/server";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { registerAdminApi } from "./admin-api.js";
import { main, USAGE } from "./cli-commands.js";
import {
  COLLECTED_ACTIONS,
  type CollectorPayload,
  siemEvent,
} from "./integrations/siem.js";
import { registerPublicApiTools } from "./mcp/tools.js";
import { type NotifyPayload, webhookBody } from "./notify/providers/webhook.js";
import { signedHeaders } from "./outbound/index.js";
import { API_ERROR, buildOpenApi } from "./public-api/openapi.js";
import type { WebhookPayload } from "./webhooks.js";

const FILE = join(import.meta.dirname, "public-interface.freeze.txt");
const ROOT = join(import.meta.dirname, "../../..");

type Json = Record<string, unknown>;
type Document = {
  paths: Record<string, Record<string, Json>>;
  components: Record<string, Record<string, Json>>;
};

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What a reference names, or the value itself. */
function follow(document: Document, value: unknown): Json {
  if (!isObject(value)) return {};
  if (typeof value.$ref !== "string") return value;
  const [kind = "", name = ""] = value.$ref.split("/").slice(2);
  return document.components[kind]?.[name] ?? {};
}

/** A schema's facts: each value it holds, by its path, with its type. */
function* schemaFacts(
  document: Document,
  schema: unknown,
  at: string,
): Generator<string> {
  const known = follow(document, schema);
  const kinds = Array.isArray(known.anyOf) ? known.anyOf : [known];
  const types = kinds.flatMap((kind: Json) => [kind.type ?? "any"].flat());
  const read = [...new Set(types.map(String))].join("|");
  const format = typeof known.format === "string" ? ` ${known.format}` : "";
  yield `${at}: ${read}${format}`;
  for (const value of Array.isArray(known.enum) ? known.enum : [])
    yield `${at} = ${String(value)}`;
  if (known.items) yield* schemaFacts(document, known.items, `${at}[]`);
  const required = (known.required ?? []) as string[];
  for (const [name, inner] of Object.entries(
    isObject(known.properties) ? known.properties : {},
  )) {
    const asked = required.includes(name) ? "" : "?";
    yield* schemaFacts(document, inner, `${at}.${name}${asked}`);
  }
}

/** A body's facts, of a request (JSON, or a file's form) or of an answer. */
function bodyFacts(document: Document, told: unknown, at: string) {
  const { content } = follow(document, told);
  if (!isObject(content)) return [];
  const body = content["application/json"] ?? content["multipart/form-data"];
  return isObject(body) ? [...schemaFacts(document, body.schema, at)] : [];
}

function documentFacts(document: Document, api: string): string[] {
  return Object.entries(document.paths).flatMap(([path, operations]) =>
    // Beside its operations, a path may name a server of its own.
    Object.entries(operations).flatMap(([method, operation]) => {
      if (method === "servers") return [];
      const at = `${api} ${method.toUpperCase()} ${path}`;
      const parameters = (operation.parameters ?? []) as unknown[];
      const responses = operation.responses as Record<string, unknown>;
      return [
        ...parameters.flatMap((one) => {
          const { name, in: where, required, schema } = follow(document, one);
          const asked = required === true ? "" : "?";
          const label = `${at} ${String(where)} ${String(name)}${asked}`;
          return [...schemaFacts(document, schema, label)];
        }),
        ...bodyFacts(document, operation.requestBody, `${at} takes`),
        ...Object.entries(responses).flatMap(([status, answer]) => [
          `${at} answers ${status}`,
          // Refusals all read alike: told once, by `refusalFacts`.
          ...(status === "200"
            ? bodyFacts(document, answer, `${at} gives`)
            : []),
        ]),
      ];
    }),
  );
}

const column = {
  name: "f_title",
  label: "Title",
  fieldType: "text",
  kind: "text",
  config: {},
  description: null,
  access: "write",
  insertable: true,
  required: false,
  isUnique: true,
};

const files = {
  ...column,
  name: "f_files",
  label: "Files",
  fieldType: "attachment",
  kind: "files",
  isUnique: false,
};

/** The API's document for a base that holds one table, files among its fields. */
const REST = buildOpenApi(
  { id: "{base}", name: "Base" },
  [
    {
      id: "{table}",
      name: "Table",
      columns: [column as never, files as never],
    },
  ],
  "https://grid.example.org",
) as unknown as Document;

async function administrationFacts(): Promise<string[]> {
  const app = Fastify();
  const env = { PUBLIC_URL: "https://grid.example.org" };
  registerAdminApi(app, { env } as unknown as Parameters<
    typeof registerAdminApi
  >[1]);
  const answer = await app.inject("/api/v1/admin/openapi.json");
  await app.close();
  return documentFacts(answer.json<Document>(), "administration");
}

/** What every refusal holds, and the code and status of each. */
function refusalFacts(): string[] {
  return [
    ...schemaFacts(REST, API_ERROR, "refusal"),
    ...Object.entries(ERRORS).map(
      ([code, [status]]) => `refusal ${code} ${String(status)}`,
    ),
  ];
}

/** Every key a webhook may send: the compiler holds the list to the type. */
const WEBHOOK_BODY: Required<WebhookPayload> = {
  id: "",
  event: "",
  occurredAt: "",
  table: { id: "", name: "" },
  rowId: "",
  changed: [""],
  source: "",
  count: 1,
  step: { from: "", to: "", transition: "" },
  comment: { id: "", replyTo: "", field: "", text: "", by: "" },
  row: { id: "", status: "", fields: {} },
};

function* keysOf(value: Json, at: string): Generator<string> {
  for (const [name, inner] of Object.entries(value)) {
    yield `${at}.${name}`;
    if (isObject(inner)) yield* keysOf(inner, `${at}.${name}`);
  }
}

function webhookFacts(): string[] {
  const headers = signedHeaders({ secret: "whsec_AAAA", id: "", body: "" });
  return [
    ...WEBHOOK_EVENTS.map((event) => `webhook event ${event}`),
    ...Object.keys(headers).map((name) => `webhook header ${name}`),
    ...keysOf(WEBHOOK_BODY, "webhook body"),
  ];
}

/** What an event of the instance, and one of the sign-in trail, holds. */
const CHANNEL_EVENT: Required<NotifyPayload> = {
  id: "",
  type: "",
  at: "",
  subject: "",
  fields: {},
  page: "",
  endedAt: "",
};
const COLLECTED_EVENT: CollectorPayload = {
  id: null,
  action: "login_failure",
  userId: null,
  actorId: null,
  method: null,
  detail: null,
  ip: null,
  occurredAt: "",
};

/** The other calls the instance signs: a channel's, and a collector's. */
function signedCallFacts(): string[] {
  const sent = (body: string) => JSON.parse(body) as Json;
  return [
    ...INSTANCE_EVENT_TYPES.map((type) => `channel event ${type}`),
    ...keysOf(sent(webhookBody(CHANNEL_EVENT)), "channel body"),
    ...COLLECTED_ACTIONS.map((action) => `collector action ${action}`),
    ...keysOf(sent(siemEvent(COLLECTED_EVENT).body), "collector body"),
  ];
}

/** Every kind of field a filter reads: the compiler holds the list. */
const FILTER_KINDS: Record<FilterKind, true> = {
  text: true,
  number: true,
  boolean: true,
  date: true,
  datetime: true,
  options: true,
  users: true,
  user: true,
  files: true,
  links: true,
  array: true,
};

/**
 * The filters a program writes: to the API, where one travels as a text no
 * schema describes, they are told in words (`filterNote`).
 */
function filterFacts(): string[] {
  const condition = { column: "f_due", op: "is_empty" };
  const taken = {
    "a group joined by and": { conjunction: "and", conditions: [condition] },
    "a group joined by or": { conjunction: "or", conditions: [condition] },
    "a group in a group": {
      conjunction: "and",
      conditions: [{ conjunction: "or", conditions: [condition] }],
    },
    "a day counted from today": {
      conjunction: "and",
      conditions: [{ ...condition, value: { mode: "days_ago", days: 7 } }],
    },
    "a day of its own": {
      conjunction: "and",
      conditions: [
        { ...condition, value: { mode: "exact", date: "2026-12-31" } },
      ],
    },
  };
  return [
    ...Object.entries(taken)
      .filter(([, filter]) => filterInputSchema.safeParse(filter).success)
      .map(([what]) => `filter takes ${what}`),
    ...(Object.keys(FILTER_KINDS) as FilterKind[]).flatMap((kind) =>
      filterOperatorsFor(kind).map((op) => `filter ${kind} ${op}`),
    ),
    ...DATE_MODES.map((mode) => `filter day ${mode}`),
    ...WITHIN_MODES.map((mode) => `filter is_within ${mode}`),
    ...CLOCK_MOMENTS.map((mode) => `filter moment ${mode}`),
    ...CLOCK_WINDOWS.map((mode) => `filter is_within ${mode}`),
  ];
}

/** How the API reads and writes the values of each type of field. */
function valueFacts(): string[] {
  return FIELD_TYPES.flatMap((fieldType) => {
    const field = { fieldType, kind: "text", external: false } as Parameters<
      typeof apiReadSchema
    >[0];
    const writes = takesApiWrites({ fieldType, relation: null });
    return [
      ...schemaFacts(REST, apiReadSchema(field), `value ${fieldType} reads`),
      ...(writes
        ? schemaFacts(REST, apiWriteSchema(field), `value ${fieldType} writes`)
        : []),
    ];
  });
}

function toolFacts(): string[] {
  const facts: string[] = [];
  const server = {
    registerTool: (name: string, tool: { inputSchema: z.ZodType }) => {
      const takes = z.toJSONSchema(tool.inputSchema, { io: "input" });
      facts.push(...schemaFacts(REST, takes, `tool ${name}`));
    },
  };
  registerPublicApiTools(
    server as unknown as McpServer,
    {} as Parameters<typeof registerPublicApiTools>[1],
    {} as Parameters<typeof registerPublicApiTools>[2],
  );
  return facts;
}

/** Each command, and each option it takes. */
function commandFacts(): string[] {
  return USAGE.split("\n")
    .filter((line) => line.startsWith("  tableurdb "))
    .flatMap((line) => {
      const name = /^ {2}(tableurdb(?: [a-z][a-z-]*)+)/.exec(line)?.[1] ?? line;
      const options = line.match(/\[?--[a-z-]+(?: <[^>]+>+)?\]?/g) ?? [];
      return [
        `command ${name}`,
        ...options.map((option) => `command ${name} ${option}`),
      ];
    });
}

/**
 * How a command ends, for the script that runs it: one of each kind, none
 * of which reaches a database (port 9 takes no connection).
 */
async function exitFacts(): Promise<string[]> {
  vi.stubEnv("DATABASE_URL", "postgres://grid@127.0.0.1:9/grid");
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, "write").mockReturnValue(true);
  }
  const ends: Record<string, string[]> = {
    "that did what it was asked": ["version"],
    "that failed": ["install-token"],
    "that is none of these": ["nothing"],
    "given an option it does not take": ["version", "--nothing"],
    "given less than it needs": ["storage", "migrate"],
  };
  const facts: string[] = [];
  for (const [what, argv] of Object.entries(ends)) {
    facts.push(`command ${what} exits ${String(await main(argv))}`);
  }
  return facts;
}

/** The Compose files a release carries (`scripts/release-archive.sh`). */
const COMPOSE_FILES = [
  "compose.yml",
  "compose.managed.yml",
  "compose.ca.yml",
  "compose.extensions.yml",
  "compose.proxy.yml",
  "compose.s3.yml",
  "compose.secrets.yml",
  "compose.tls.yml",
];

/** Told to the build of an image, which no operator runs. */
const OF_THE_BUILD = new Set([
  "TABLEURDB_VERSION",
  "TABLEURDB_COMMIT",
  "TABLEURDB_CREATED",
]);

const docker = (file: string) =>
  readFileSync(join(ROOT, "docker", file), "utf8");

/** The scripts an operator runs, with what each reads from its caller. */
const SCRIPTS = ["backup.sh", "restore.sh", "restore-native.sh"];

function scriptFacts(): string[] {
  return SCRIPTS.flatMap((file) => {
    const script = readFileSync(join(ROOT, "scripts", file), "utf8");
    const read = script.matchAll(/\$\{([A-Z][A-Z0-9_]+):?[-?]/g);
    return [...new Set([...read].map(([, name = ""]) => name))].map(
      (name) => `script ${file} reads ${name}`,
    );
  });
}

/** The variables an operator sets, and the parts of the stack they run. */
function installationFacts(): string[] {
  const named = [
    ...docker(".env.example").matchAll(/^#? ?([A-Z][A-Z0-9_]+)=/gm),
    ...COMPOSE_FILES.flatMap((file) => [
      ...docker(file).matchAll(/\$\{([A-Z][A-Z0-9_]+)/g),
    ]),
  ].map(([, name = ""]) => name);
  const variables = [...new Set(named)]
    .filter((name) => !OF_THE_BUILD.has(name))
    .map((name) => `variable ${name}`);
  const parts = COMPOSE_FILES.flatMap((file) => {
    let part = "";
    return docker(file)
      .split("\n")
      .flatMap((line) => {
        part = /^([a-z]+):/.exec(line)?.[1] ?? part;
        const name = /^ {2}([a-z][a-z0-9_-]*):/.exec(line)?.[1];
        return name && ["services", "volumes"].includes(part)
          ? `${file} ${part} ${name}`
          : [];
      });
  });
  return [...variables, ...parts];
}

describe("the public interfaces", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("keep every fact they were published with", async () => {
    const now = [
      ...documentFacts(REST, "rest"),
      ...(await administrationFacts()),
      ...valueFacts(),
      ...filterFacts(),
      ...toolFacts(),
      ...refusalFacts(),
      ...webhookFacts(),
      ...signedCallFacts(),
      ...commandFacts(),
      ...(await exitFacts()),
      ...installationFacts(),
      ...scriptFacts(),
    ];
    if (process.env.FREEZE_WRITE) {
      writeFileSync(FILE, `${now.join("\n")}\n`);
      return;
    }
    const published = readFileSync(FILE, "utf8").trimEnd().split("\n");
    const gone = published.filter((fact) => !now.includes(fact));
    const added = now.filter((fact) => !published.includes(fact));
    expect(
      { gone, added },
      "a public interface changed: see the top of this file",
    ).toEqual({ gone: [], added: [] });
  });
});
