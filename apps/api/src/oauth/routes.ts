/**
 * What an application talks to (ADR 0094, 0098, 0276): where it learns whom
 * to ask for access to the MCP endpoint, where it finds the addresses of
 * the grant, where it exchanges a code or a refresh token, and where it
 * gives a grant back. Consent lives in the app (session and tRPC); these
 * take form bodies from the application itself.
 */
import { declaredRoute } from "../access/routes.js";
import { findLiveOauthClient } from "./clients.js";
import type { Database } from "@tableurdb/db";
import {
  AppError,
  applicationHost,
  isRegisteredRedirect,
  PRODUCT_NAME,
  trimEndRun,
} from "@tableurdb/core";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  CLIENT_REFUSED,
  exchangeAuthorizationCode,
  refreshAccessToken,
  revokeGrantToken,
  type TokenResponse,
} from "./flow.js";
import { isCodeChallenge } from "./pkce.js";
import { readGateSettings } from "../settings.js";

const FORM_KEYS = [
  "grant_type",
  "client_id",
  "client_secret",
  "code",
  "redirect_uri",
  "code_verifier",
  "refresh_token",
  "token",
  "resource",
] as const;

type FormKey = (typeof FORM_KEYS)[number];
type Form = Partial<Record<FormKey, string>>;

function formOf(body: unknown): Form {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const raw = body as Record<string, unknown>;
  const out: Form = {};
  for (const key of FORM_KEYS) {
    const value = raw[key];
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** The ways a client proves itself here, as the metadata names them. */
const CLIENT_AUTH_METHODS = [
  "client_secret_basic",
  "client_secret_post",
  "none",
];

/** What the instance calls itself to an application: its address. */
export function issuerOf(publicUrl: string): string {
  return trimEndRun(publicUrl, "/");
}

/** Where the MCP endpoint says whom to ask for access to it (RFC 9728). */
const MCP_RESOURCE_PATH = "/.well-known/oauth-protected-resource/mcp";

/** What a call to the MCP endpoint without a token that works is answered. */
export function mcpChallenge(publicUrl: string, tokenGiven: boolean): string {
  return [
    'Bearer realm="tableurdb"',
    ...(tokenGiven ? ['error="invalid_token"'] : []),
    `resource_metadata="${issuerOf(publicUrl)}${MCP_RESOURCE_PATH}"`,
  ].join(", ");
}

/**
 * What an application reads to learn whom to ask for access to an address
 * of the instance (RFC 9728): the instance itself.
 */
export function protectedResourceMetadata(
  publicUrl: string,
  path: string,
  name: string | null,
) {
  const issuer = issuerOf(publicUrl);
  return {
    resource: `${issuer}${path}`,
    resource_name: name ?? PRODUCT_NAME,
    authorization_servers: [issuer],
    bearer_methods_supported: ["header"],
  };
}

/**
 * What an application reads to find its way (RFC 8414): the addresses of
 * the grant and what they take, all on the address people open. That an
 * application may introduce itself by an address is said whichever hosts
 * are allowed: one told otherwise stops there, on an error of its own,
 * while the page it opens names the host an administrator would allow.
 */
export function authorizationServerMetadata(publicUrl: string) {
  const issuer = issuerOf(publicUrl);
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: CLIENT_AUTH_METHODS,
    revocation_endpoint_auth_methods_supported: CLIENT_AUTH_METHODS,
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  };
}

/**
 * Whether an application asks for access to this instance: the address it
 * names (RFC 8707) is one of ours, whichever door. One token opens them all,
 * and none of another instance's.
 */
function ours(resource: string, issuer: string): boolean {
  return URL.canParse(resource) && new URL(resource).origin === issuer;
}

type ClientProof =
  | { clientId: string; clientSecret: string; header: boolean }
  /** A header that is no Basic one, or one that cannot be read. */
  | "unreadable"
  /** A secret in the header and another in the body. */
  | "twice";

/** One part of a Basic header: form-encoded, as RFC 6749 section 2.3.1 asks. */
function basicPart(value: string): string {
  return decodeURIComponent(value.replaceAll("+", " "));
}

/**
 * The client's id and secret, from the `Authorization: Basic` header or
 * from the form: one or the other, as a client that sent both would be
 * guessing which is read.
 */
export function clientProof(
  authorization: string | undefined,
  form: Form,
): ClientProof {
  if (authorization === undefined) {
    return {
      clientId: form.client_id ?? "",
      clientSecret: form.client_secret ?? "",
      header: false,
    };
  }
  if (form.client_secret !== undefined) return "twice";
  const [scheme, encoded, ...rest] = authorization.trim().split(/\s+/);
  if (scheme?.toLowerCase() !== "basic" || !encoded || rest.length > 0) {
    return "unreadable";
  }
  const pair = Buffer.from(encoded, "base64").toString("utf8");
  const colon = pair.indexOf(":");
  if (colon < 1) return "unreadable";
  try {
    return {
      clientId: basicPart(pair.slice(0, colon)),
      clientSecret: basicPart(pair.slice(colon + 1)),
      header: true,
    };
  } catch {
    // A percent sign that starts no escape.
    return "unreadable";
  }
}

function oauthError(
  reply: FastifyReply,
  status: number,
  error: string,
  description?: string,
) {
  return reply
    .code(status)
    .header("cache-control", "no-store")
    .send({
      error,
      ...(description ? { error_description: description } : {}),
    });
}

/** The client did not prove itself: 401, naming the scheme it may use. */
function clientRefused(reply: FastifyReply) {
  return oauthError(
    reply.header("www-authenticate", 'Basic realm="oauth"'),
    401,
    "invalid_client",
  );
}

function refusedClient(error: unknown): boolean {
  return (
    error instanceof AppError &&
    error.code === "invalid_input" &&
    error.detail === CLIENT_REFUSED
  );
}

/** What a request to authorize asks that is not given here (RFC 6749, 4.1.2.1). */
function notGiven(
  asked: URLSearchParams,
  issuer: string,
): { error: string; description: string } | null {
  if ((asked.get("response_type") ?? "code") !== "code") {
    return {
      error: "unsupported_response_type",
      description: "Only response_type=code is given.",
    };
  }
  if (
    (asked.get("code_challenge_method") ?? "S256") !== "S256" ||
    !isCodeChallenge(asked.get("code_challenge") ?? "")
  ) {
    return {
      error: "invalid_request",
      description: "A code_challenge made with S256 is asked.",
    };
  }
  if (asked.getAll("resource").some((resource) => !ours(resource, issuer))) {
    return {
      error: "invalid_target",
      description: "The resource is not an address of this instance.",
    };
  }
  return null;
}

/**
 * Where a request to authorize goes on: to the consent page, with the same
 * query. One that cannot be served goes back to the application instead, with
 * the reason, when an administrator registered the address it names. Else the
 * page is told the reason (`refused`), and allows nothing: nobody has signed
 * in here, and a stranger neither has the instance ask an application's host
 * who it is, nor learns whether one that introduces itself is in use.
 */
export async function authorizeAddress(
  db: Database,
  query: string,
  issuer: string,
): Promise<string> {
  const asked = new URLSearchParams(query);
  const refusal = notGiven(asked, issuer);
  // The application's own words, `state` among them, as it wrote them.
  const page = `/oauth/consent?${query}`;
  if (refusal === null) return page;
  const address = asked.get("redirect_uri") ?? "";
  const clientId = asked.get("client_id") ?? "";
  const client =
    applicationHost(clientId) === null
      ? await findLiveOauthClient(db, clientId)
      : null;
  if (!client || !isRegisteredRedirect(address, client.redirectUris)) {
    return `${page}&refused=${refusal.error}`;
  }
  const back = new URL(address);
  back.searchParams.set("iss", issuer);
  back.searchParams.set("error", refusal.error);
  back.searchParams.set("error_description", refusal.description);
  const state = asked.get("state");
  if (state) back.searchParams.set("state", state);
  return back.toString();
}

function tokenOk(reply: FastifyReply, body: TokenResponse) {
  return reply.code(200).header("cache-control", "no-store").send(body);
}

export function registerOauth(
  app: FastifyInstance,
  deps: { db: Database; publicUrl: string },
): void {
  const issuer = issuerOf(deps.publicUrl);
  const METADATA_KEPT = "public, max-age=3600";
  app.get(
    "/.well-known/oauth-authorization-server",
    declaredRoute({ exception: "application" }),
    (_request, reply) =>
      reply
        .header("cache-control", METADATA_KEPT)
        .send(authorizationServerMetadata(deps.publicUrl)),
  );

  for (const [url, path] of [
    [MCP_RESOURCE_PATH, "/mcp"],
    ["/.well-known/oauth-protected-resource", ""],
  ] as const) {
    app.get(
      url,
      declaredRoute({ exception: "application" }),
      async (_request, reply) => {
        const { instanceName } = await readGateSettings(deps.db);
        return reply
          .header("cache-control", METADATA_KEPT)
          .send(protectedResourceMetadata(deps.publicUrl, path, instanceName));
      },
    );
  }

  /**
   * Starts the browser grant: sends the person to the consent page with
   * the same query string. The SPA requires a session. What is asked for
   * and not given here is told to the application at once, before anyone is
   * asked to allow what could not follow.
   */
  app.get(
    "/oauth/authorize",
    declaredRoute({ exception: "application" }),
    async (request, reply) => {
      const [, ...query] = request.url.split("?");
      return reply.redirect(
        await authorizeAddress(deps.db, query.join("?"), issuer),
      );
    },
  );

  app.post(
    "/oauth/token",
    declaredRoute({ exception: "application" }),
    async (request: FastifyRequest, reply: FastifyReply) => {
      const form = formOf(request.body);
      const client = clientProof(request.headers.authorization, form);
      if (client === "twice") {
        return oauthError(
          reply,
          400,
          "invalid_request",
          "The client's secret goes in the header or in the body, not both.",
        );
      }
      if (client === "unreadable") return clientRefused(reply);
      if (form.resource !== undefined && !ours(form.resource, issuer)) {
        return oauthError(reply, 400, "invalid_target");
      }
      try {
        switch (form.grant_type) {
          case "authorization_code":
            return await tokenOk(
              reply,
              await exchangeAuthorizationCode(deps.db, {
                ...client,
                code: form.code ?? "",
                redirectUri: form.redirect_uri ?? "",
                codeVerifier: form.code_verifier ?? "",
              }),
            );
          case "refresh_token":
            return await tokenOk(
              reply,
              await refreshAccessToken(deps.db, {
                ...client,
                refreshToken: form.refresh_token ?? "",
              }),
            );
          default:
            return await oauthError(reply, 400, "unsupported_grant_type");
        }
      } catch (error) {
        if (refusedClient(error)) return clientRefused(reply);
        if (error instanceof AppError && error.code === "invalid_input") {
          return await oauthError(reply, 400, "invalid_grant");
        }
        throw error;
      }
    },
  );

  app.post(
    "/oauth/revoke",
    declaredRoute({ exception: "application" }),
    async (request: FastifyRequest, reply: FastifyReply) => {
      const form = formOf(request.body);
      const client = clientProof(request.headers.authorization, form);
      if (client === "twice") return oauthError(reply, 400, "invalid_request");
      if (client === "unreadable") return clientRefused(reply);
      try {
        await revokeGrantToken(deps.db, {
          ...client,
          token: form.token ?? form.refresh_token ?? "",
        });
      } catch (error) {
        if (refusedClient(error)) return clientRefused(reply);
        if (!(error instanceof AppError && error.code === "invalid_input")) {
          throw error;
        }
      }
      // RFC 7009: 200 for a token that is already gone, or unknown.
      return reply.code(200).header("cache-control", "no-store").send({});
    },
  );
}
