/**
 * The administration API (ADR 0086), under /api/v1/admin: what an
 * operator's script asks of Administration, with a token made for it
 * (`tdba_…`) and for the scopes that token names. A token gives no proof,
 * so it does nothing the proof guards on screen: it makes no
 * administrator, gives no role on a base, and changes none of the settings
 * that decide who gets in. What it does goes through the functions
 * Administration's own pages call.
 */
import { declaredRoute } from "./access/routes.js";
import {
  invalidInputFromZod,
  API_SETTING_KEYS,
  apiSettingsPatchSchema,
  AppError,
  instanceSettingsPatchSchema,
  instanceSettingsSchema,
  labelSchema,
  publicError,
  type PublicError,
  trimEndRun,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { createAccount, listUsers } from "./admin.js";
import { listPendingInvitations } from "./admin-control.js";
import { welcomeAccount } from "./auth/account-welcome.js";
import {
  ADMIN_SCOPES,
  type AdminScope,
  type AdminTokenActor,
  adminTokenActor,
} from "./auth/admin-tokens.js";
import type { Env } from "./env.js";
import { saveInstanceSettings } from "./instance-settings.js";
import { API_ERROR, NOT_NOW, TOO_LONG } from "./public-api/openapi.js";
import { readSettings } from "./settings.js";
import { publicFailure } from "./data/pg-error.js";
import { isFault, logFault } from "./http.js";

type Deps = {
  db: Database;
  env: Env;
  /** Ends the live connections of an account signed out. */
  closeUser: (userId: string) => void;
};

/** A list's filters, as an address carries them: every value is text. */
const flag = z.enum(["true", "false"]).transform((value) => value === "true");
const accountsQuerySchema = z
  .object({
    search: z.string().trim().max(100).optional(),
    status: z.enum(["active", "disabled", "locked"]).optional(),
    admin: flag.optional(),
    mfa: flag.optional(),
    origin: z.enum(["local", "sso", "scim", "program"]).optional(),
    sort: z.enum(["name", "email", "created", "lastSeen"]).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
    offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

/**
 * A new account: an address and a name, and nothing else. It is no
 * administrator and has no role on a base: both are given on screen, by
 * whoever gives the proof.
 */
const newAccountSchema = z
  .object({
    email: z.email().max(254),
    displayName: labelSchema.describe(
      "One line of text that holds a letter or a digit",
    ),
  })
  .strict();

function errorBody(body: PublicError) {
  return {
    error: body.message,
    code: body.code,
    ...(body.detail === undefined ? {} : { detail: body.detail }),
  };
}

/** What a request sent, read by its schema: a mismatch is the caller's. */
function read<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
): z.infer<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalidInputFromZod(parsed.error);
  return parsed.data;
}

async function run(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: Deps,
  scope: AdminScope,
  body: (actor: AdminTokenActor) => Promise<unknown>,
) {
  let result: unknown;
  try {
    const actor = await adminTokenActor(deps.db, request.headers.authorization);
    if (!actor) {
      return await reply
        .code(401)
        .send(errorBody(publicError(new AppError("unauthenticated"))));
    }
    if (!actor.scopes.includes(scope)) {
      throw new AppError("admin_token_scope", scope);
    }
    result = await body(actor);
  } catch (error) {
    const told = publicFailure(error);
    const status = told?.status ?? 500;
    if (isFault(status, told?.code)) {
      logFault(request, error, "administration api request failed");
    }
    return reply.code(status).send(errorBody(publicError(told)));
  }
  return reply.send(result);
}

export function registerAdminApi(app: FastifyInstance, deps: Deps): void {
  // The document needs no token: it says what a token is for.
  app.get(
    "/api/v1/admin/openapi.json",
    declaredRoute({ exception: "administrationApi" }),
    (_request, reply) => reply.send(adminOpenApi(deps.env.PUBLIC_URL)),
  );

  app.get(
    "/api/v1/admin/accounts",
    declaredRoute({ exception: "administrationApi" }),
    (request, reply) =>
      run(request, reply, deps, "accounts", async () => {
        const query = read(accountsQuerySchema, request.query);
        const { users, total } = await listUsers(deps.db, query);
        return { accounts: users, total };
      }),
  );

  app.post(
    "/api/v1/admin/accounts",
    declaredRoute({ exception: "administrationApi" }),
    (request, reply) =>
      run(request, reply, deps, "accounts", async (actor) => {
        const input = read(newAccountSchema, request.body);
        const created = await createAccount(
          deps.db,
          actor.maker.id,
          { ...input, admin: false, memberships: [] },
          // A token gives no proof: it makes no administrator.
          { adminEmails: deps.env.ADMIN_EMAILS, givesAdmin: false },
          "admin_token",
        );
        request.log.info(
          { actor: actor.maker.id, token: actor.tokenId, target: created.id },
          "account created with an administration token",
        );
        const welcome = await welcomeAccount(
          { db: deps.db, env: deps.env, log: request.log },
          created.id,
          actor.maker,
        );
        return { id: created.id, ...welcome };
      }),
  );

  app.get(
    "/api/v1/admin/invitations",
    declaredRoute({ exception: "administrationApi" }),
    (request, reply) =>
      run(request, reply, deps, "invitations", async () => ({
        invitations: await listPendingInvitations(deps.db),
      })),
  );

  app.get(
    "/api/v1/admin/settings",
    declaredRoute({ exception: "administrationApi" }),
    (request, reply) =>
      run(request, reply, deps, "settings", () => readSettings(deps.db)),
  );

  app.patch(
    "/api/v1/admin/settings",
    declaredRoute({ exception: "administrationApi" }),
    (request, reply) =>
      run(request, reply, deps, "settings", async (actor) => {
        // A setting that is changed on screen only is named, so that the
        // caller is not left to guess which key was one too many.
        const sent: unknown = request.body;
        if (typeof sent === "object" && sent !== null) {
          const screenOnly = Object.keys(sent).find(
            (key) =>
              key in instanceSettingsPatchSchema.shape &&
              !(API_SETTING_KEYS as readonly string[]).includes(key),
          );
          if (screenOnly) throw new AppError("admin_token_setting", screenOnly);
        }
        const patch = read(apiSettingsPatchSchema, sent);
        const saved = await saveInstanceSettings(
          deps,
          { id: actor.maker.id, ip: request.ip, method: "admin_token" },
          patch,
        );
        request.log.info(
          {
            actor: actor.maker.id,
            token: actor.tokenId,
            keys: Object.keys(patch),
          },
          "instance settings changed with an administration token",
        );
        return saved;
      }),
  );
}

/**
 * A schema as OpenAPI 3.1 takes it: JSON Schema, without its own header.
 * A pattern written with Unicode's classes (`\p{L}`) is left out, which
 * many languages cannot read: a Python client could make no account. What it
 * asks is said in words, and the server holds to it.
 */
function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, {
    io: "input",
    override: ({ jsonSchema: described }) => {
      if (described.pattern?.includes("\\p{")) delete described.pattern;
    },
  }) as Record<string, unknown>;
  return rest;
}

const json = (schema: unknown) => ({
  content: { "application/json": { schema } },
});

/** A refusal, which every route answers alike. */
const refused = (description: string) => ({
  description,
  ...json({ $ref: "#/components/schemas/ApiError" }),
});

const REFUSALS = {
  "400": refused("What was sent is not what the request takes."),
  "401": refused(
    "No token, a token of another kind, one that expired or was revoked, or one whose maker is no longer an active administrator.",
  ),
  "403": refused("The token does not have the scope the request asks."),
  "429": refused("Too many requests from this address this minute."),
  ...TOO_LONG,
  ...NOT_NOW,
};

const TEXT = { type: "string" };
const FLAG = { type: "boolean" };
const INSTANT = { type: "string", format: "date-time" };
const PERHAPS = { type: ["string", "null"], format: "date-time" };

/**
 * What the lists hold. Keys of a closed set (a role, an origin) are told in
 * words: a program written from an `enum` would refuse one added later.
 */
const ACCOUNT = {
  id: { type: "string", format: "uuid" },
  email: TEXT,
  displayName: TEXT,
  isAdmin: FLAG,
  isSupport: FLAG,
  isAuditor: FLAG,
  instanceRoles: { type: "array", items: TEXT },
  disabledAt: PERHAPS,
  disabledReason: {
    type: ["string", "null"],
    description: "Why it is disabled, when the instance did it",
  },
  createdAt: INSTANT,
  hasPassword: FLAG,
  signOn: { ...FLAG, description: "Bound to an identity provider's account" },
  mfa: { ...FLAG, description: "Has a second factor" },
  lastSeen: { ...PERHAPS, description: "Its last sign-in" },
  bases: {
    type: "integer",
    description: "How many bases its roles and its groups' reach",
  },
  lock: {
    type: ["object", "null"],
    required: ["until"],
    properties: {
      until: {
        ...PERHAPS,
        description: "null: until an administrator unlocks it",
      },
    },
    description: "Set while failed sign-ins keep it locked",
  },
  provisioned: { ...FLAG, description: "Managed by SCIM" },
  deprovisioned: { ...FLAG, description: "Removed by SCIM" },
  origin: { ...TEXT, description: "local, sso, scim or program" },
};

const INVITATION = {
  id: { type: "string", format: "uuid" },
  baseId: { type: "string", format: "uuid" },
  baseName: TEXT,
  email: TEXT,
  role: {
    type: ["string", "null"],
    description: "null: a role made here, which `madeName` names",
  },
  madeName: { type: ["string", "null"] },
  invitedByName: { type: ["string", "null"] },
  createdAt: INSTANT,
  expiresAt: INSTANT,
};

/** An answer whose every part is always there. */
const answer = (properties: Record<string, unknown>) => ({
  type: "object",
  required: Object.keys(properties),
  properties,
});

type Described = { type?: string; const?: unknown; anyOf?: Described[] };

/**
 * What a value reads as, without the bounds and the lists a write is held
 * to: a program written from them would refuse what a later version widens.
 */
function readAs(schema: Described): { type: string | string[] } {
  const kinds = (schema.anyOf ?? [schema]).map((one) =>
    Number.isInteger(one.const) ? "integer" : (one.type ?? "string"),
  );
  const [type = "string", ...more] = new Set(
    kinds.filter((kind) => kind !== "null"),
  );
  if (kinds.includes("null")) more.push("null");
  return { type: more.length === 0 ? type : [type, ...more] };
}

/**
 * The settings as they are answered: those this API changes, which are the
 * ones it promises (ADR 0200). The others come beside them, as
 * Administration holds them, and may change with it.
 */
function settingsAnswer(): Record<string, unknown> {
  const { properties } = jsonSchema(instanceSettingsSchema) as {
    properties: Record<string, Described>;
  };
  const promised = API_SETTING_KEYS.map((key) => [
    key,
    readAs(properties[key] ?? {}),
  ]);
  return {
    ...answer(Object.fromEntries(promised) as Record<string, unknown>),
    description:
      "The settings a token may change are described. The others are there to be read, under the names Administration keeps them by, which a minor version may change.",
  };
}

/**
 * The API's own description (OpenAPI 3.1): each request, the scope it
 * asks, and what it takes, written from the schemas the requests are read
 * with, so that the document cannot say otherwise than the server does.
 */
function adminOpenApi(publicUrl: string): Record<string, unknown> {
  const filters = jsonSchema(accountsQuerySchema).properties as Record<
    string,
    unknown
  >;
  const asks = (scope: AdminScope) => ({
    security: [{ token: [] }],
    "x-scope": scope,
  });
  return {
    openapi: "3.1.0",
    info: {
      title: "TableurDB administration API",
      version: "1",
      description: [
        "What an operator's script asks of Administration. A request carries a token made in Administration (`Authorization: Bearer tdba_…`), for the scopes chosen when it was made:",
        ...ADMIN_SCOPES.map((scope) => `- \`${scope}\``),
        "A token works while the administrator who made it is one, and what it does is on the trails under their name. It makes no administrator, gives no role on a base, and changes none of the settings that decide who gets in: those are done on screen.",
      ].join("\n"),
    },
    servers: [{ url: `${trimEndRun(publicUrl, "/")}/api/v1/admin` }],
    components: {
      securitySchemes: { token: { type: "http", scheme: "bearer" } },
      schemas: {
        ApiError: API_ERROR,
        Account: answer(ACCOUNT),
        Invitation: answer(INVITATION),
        AccountCreation: jsonSchema(newAccountSchema),
        Settings: settingsAnswer(),
        SettingsPatch: jsonSchema(apiSettingsPatchSchema),
      },
    },
    paths: {
      "/accounts": {
        get: {
          operationId: "listAccounts",
          summary: "List the accounts, a page at a time",
          ...asks("accounts"),
          parameters: Object.entries(filters).map(([name, schema]) => ({
            name,
            in: "query",
            required: false,
            schema,
          })),
          responses: {
            "200": {
              description:
                "A page of accounts and how many match. Never a secret.",
              ...json(
                answer({
                  accounts: {
                    type: "array",
                    items: { $ref: "#/components/schemas/Account" },
                  },
                  total: { type: "integer" },
                }),
              ),
            },
            ...REFUSALS,
          },
        },
        post: {
          operationId: "createAccount",
          summary: "Make an account, which sets its own password",
          description:
            "The account is no administrator and has no role on a base. Where mail is set up, a link that sets its first password is mailed to its address (`sent: true`); where it is not, or where the mail does not go, the link comes back in the answer, once (`sent: false`, with `reason` when the mail failed).",
          ...asks("accounts"),
          requestBody: {
            required: true,
            ...json({ $ref: "#/components/schemas/AccountCreation" }),
          },
          responses: {
            "200": {
              description: "The account's id, and where its first link went.",
              ...json({
                type: "object",
                required: ["id", "sent"],
                properties: {
                  id: { type: "string", format: "uuid" },
                  sent: { type: "boolean" },
                  to: { type: "string" },
                  link: { type: "string" },
                  expiresAt: { type: "string", format: "date-time" },
                  reason: {
                    type: "string",
                    enum: [
                      "smtp_unreachable",
                      "smtp_tls",
                      "smtp_account",
                      "invalid_smtp",
                    ],
                  },
                },
              }),
            },
            ...REFUSALS,
            "409": refused("An account has this address already."),
          },
        },
      },
      "/invitations": {
        get: {
          operationId: "listInvitations",
          summary: "List the invitations that wait for an answer",
          ...asks("invitations"),
          responses: {
            "200": {
              description: "The two hundred most recent, with their base.",
              ...json(
                answer({
                  invitations: {
                    type: "array",
                    items: { $ref: "#/components/schemas/Invitation" },
                  },
                }),
              ),
            },
            ...REFUSALS,
          },
        },
      },
      "/settings": {
        get: {
          operationId: "getSettings",
          summary: "Read the instance's settings",
          ...asks("settings"),
          responses: {
            "200": {
              description: "Every setting. Never a secret.",
              ...json({ $ref: "#/components/schemas/Settings" }),
            },
            ...REFUSALS,
          },
        },
        patch: {
          operationId: "updateSettings",
          summary: "Change the settings an operator's script has cause to",
          description: `Only these: ${API_SETTING_KEYS.map((key) => `\`${key}\``).join(", ")}. Any other key is refused. A setting the instance's environment holds is refused too (409).`,
          ...asks("settings"),
          requestBody: {
            required: true,
            ...json({ $ref: "#/components/schemas/SettingsPatch" }),
          },
          responses: {
            "200": {
              description: "Every setting, as it is now.",
              ...json({ $ref: "#/components/schemas/Settings" }),
            },
            ...REFUSALS,
            "409": refused("The instance's environment holds this setting."),
          },
        },
      },
    },
  };
}
