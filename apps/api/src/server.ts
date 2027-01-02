import { declaredRoute, declareRoutes, doorTo } from "./access/routes.js";
import { registerActingRequests } from "./acting-requests.js";
import { budgetFor } from "./read-budget.js";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import { migrationNames, type Database } from "@tableurdb/db";
import {
  AppError,
  ERRORS,
  limitIn,
  mapTileOrigin,
  ceilingOf,
  returnPath,
  signInPage,
} from "@tableurdb/core";
import { TRPCError } from "@trpc/server";
import { fastifyTRPCPlugin } from "@trpc/server/adapters/fastify";
import {
  metricsAllowed,
  registry,
  requestAnswered,
  requestStarted,
} from "./observability.js";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { sql } from "kysely";
import type { Http2SecureServer } from "node:http2";
import type {
  createServer as createHttpsServer,
  Server as HttpsServer,
} from "node:https";
import type { Bus } from "./realtime/bus.js";
import { registerAttachmentRoutes } from "./attachments.js";
import { uploadSlots } from "./upload-slots.js";
import { registerClientErrors } from "./client-errors.js";
import { registerLogoRoute } from "./instance-logo.js";
import { readExtensions, registerExtensionFiles } from "./extensions.js";
import { registerCompression } from "./compression.js";
import { registerTextGuard } from "./text-guard.js";
import { authorizeGrid, gridChannelRights } from "./auth/access.js";
import { passkeysEligible } from "./auth/relying-party.js";
import { rateBucket, registerRateLimit } from "./rate-limit.js";
import { patience } from "./patience.js";
import { pruneRateWindows, rateStoreIn } from "./rate-store.js";
import { notify, type NotificationInput } from "./notifications.js";
import { metricsBearer } from "./notify/metrics-token.js";
import { registerWebsocketGauge, websocketRefused } from "./observability.js";
import { migrationsCurrent, readinessProbe } from "./readiness.js";
import { registerDataTransferRoutes } from "./data-transfer.js";
import { registerMcp } from "./mcp/http.js";
import { registerAdminApi } from "./admin-api.js";
import { registerRestApi } from "./rest-api.js";
import { calendarFeedDocument } from "./data/calendar-feeds.js";
import { shareEmbedOriginsForToken } from "./data/sharing.js";
import { callWebhookAutomation } from "./automations.js";
import { logUrl, routeNames } from "./log-url.js";
import { failureReporter } from "./notify/failure-reports.js";
import { logDestination, processLog } from "./process-log.js";
import { trustProxy } from "./trust-proxy.js";
import { registerOauth } from "./oauth/routes.js";
import { registerScim } from "./scim/routes.js";
import { registerEnterpriseAuth } from "./auth/enterprise.js";
import {
  findSessionUser,
  hashSessionToken,
  isSessionToken,
  SESSION_COOKIE,
  sessionIdentities,
} from "./auth/session.js";
import { SettingRefused, type Env } from "./env.js";
import type { FileStore } from "./files/index.js";
import {
  acceptFormBodies,
  applyApiSecurityHeaders,
  failureOf,
  foreignSessionWrite,
  logFailure,
  publicErrorBody,
  refuseAsUnknownAddress,
  refuseBeforeHooks,
  replyFromError,
  sayWhenToRetry,
  unservedProcedureBody,
  unservedProcedureMethod,
  logFault,
} from "./http.js";
import type { Context } from "./trpc/context.js";
import { describeTRPCError, procedureStatus } from "./trpc/map-error.js";
import { appRouter } from "./trpc/router.js";
import { AUTOMATION_RUN_ASKS, taskGroups } from "./queue/tasks.js";
import { startQueue } from "./queue/worker.js";
import { setSourcePools, SourcePools } from "./sources/pools.js";
import type { SourceSettings } from "./sources/types.js";
import {
  keepServed,
  refreshTls,
  TLS_CHECK_MS,
  type TlsState,
} from "./tls/authority.js";
import { serializeError } from "./logged-error.js";
import { createListener, serveCertificate } from "./tls/listener.js";
import { proxyInClear } from "./tls/plain-proxy.js";
import { refuseRequest } from "./tls/refused-request.js";
import { RENEW_MS, seatFor, SocketSeats } from "./socket-seats.js";
import { readGateSettings } from "./settings.js";
import { registerWebApp } from "./web-app.js";
import { resolveSmtp } from "./integrations/smtp.js";
import { sendCallAnswer } from "./call-answer.js";
import { keepSentBytes } from "./sent-bytes.js";
import { GridHub, type HeldMessage, SOCKET_OPTIONS } from "./ws.js";

/** Messages a page may send before its session is looked up. */
const MAX_EARLY_MESSAGES = ceilingOf("sockets.early_messages");
/** The most a call to an automation's address may say: 64 KiB. */
const CALL_BODY_BYTES = 65_536;

/** What administrators are shown of the certificate served. */
export type TlsInfo = {
  mode: TlsState["mode"];
  server: TlsState["server"];
  authority: Omit<NonNullable<TlsState["authority"]>, "cert"> | null;
  /**
   * Whether `PUBLIC_URL` can be a WebAuthn RP ID (hostname or localhost).
   * An IP-only origin keeps HTTPS and TOTP; passkeys stay off (ADR 0029).
   */
  passkeysEligible: boolean;
};

function tlsInfo(state: TlsState, publicUrl: string): TlsInfo {
  const { cert: _cert, ...authority } = state.authority ?? { cert: "" };
  return {
    mode: state.mode,
    server: state.server,
    authority: state.authority ? (authority as TlsInfo["authority"]) : null,
    passkeysEligible: passkeysEligible(publicUrl),
  };
}

/** Whether a socket closed while something was awaited for it. */
function closedMeanwhile(socket: {
  readyState: number;
  OPEN: number;
}): boolean {
  return socket.readyState !== socket.OPEN;
}

export async function createApp(deps: {
  env: Env;
  files: FileStore;
  db: Database;
  bus: Bus;
  /** The built web app; `apps/web/dist` unless told otherwise. */
  webRoot?: string;
  /**
   * The certificate to serve (ADR 0029). The started server always has
   * one; tests that only inject requests leave it out.
   */
  tls?: TlsState;
  /** The listener's clocks, for tests that cannot wait as long as they do. */
  waits?: Parameters<typeof createListener>[2];
}) {
  const first = deps.tls;
  let tls = first;
  let secure: Http2SecureServer | undefined;
  const routes = routeNames(Object.keys(appRouter._def.procedures));
  // Where each request came from, read as it arrives: over HTTP/2, nothing
  // says it any more once the answer has left.
  const addresses = new WeakMap<FastifyRequest, string>();
  const app = Fastify({
    ...(first
      ? {
          // HTTPS only, HTTP/2 where the client offers it; plain HTTP on
          // the same port gets a redirect, unless it comes from a proxy
          // the operator lets forward in clear (ADR 0199). The app is typed by the HTTP/1.1
          // shapes: over HTTP/2 Node hands the handler the same ones, and
          // the few places that reach past them tell the two apart
          // (`http.ts`, `upload-slots.ts`).
          serverFactory: (handler: Parameters<typeof createHttpsServer>[1]) => {
            secure = createListener(
              first,
              handler as unknown as Parameters<typeof createListener>[1],
              deps.waits,
              proxyInClear(deps.env, (address, message) => {
                app.log.warn({ address }, message);
              }),
            );
            return secure as unknown as HttpsServer;
          },
        }
      : {}),
    trustProxy: trustProxy(deps.env.TRUSTED_PROXIES),
    // tRPC batches queries into one path, `a.b,a.b,…`: past Fastify's 100
    // characters a page of five widgets was answered 414. The web client
    // keeps a whole URL under 6,000 characters.
    routerOptions: { maxParamLength: 6_000 },
    clientErrorHandler: (error, socket) => {
      refuseRequest(error, socket);
    },
    frameworkErrors: (error, _request, reply) => {
      refuseBeforeHooks(error, reply, tls?.mode === "operator");
    },
    logger: {
      // A second copy of each line, for Administration (ADR 0087). The
      // stream still writes the container's output, which a collector reads.
      stream: logDestination(),
      redact: [
        "req.headers.cookie",
        "req.headers.authorization",
        "res.headers['set-cookie']",
      ],
      // Addresses can hold secrets (a share's, a feed's, a webhook's) and
      // tRPC inputs: logs keep the path, masked where it is a secret.
      serializers: {
        req: (request: FastifyRequest) => ({
          method: request.method,
          url: logUrl(request.url),
          host: request.host,
          remoteAddress: request.ip,
        }),
        // A refusal says which request it was on the line that says so: the
        // ring keeps that line, and not the one the request came in with.
        res: ({
          statusCode,
          request,
        }: {
          statusCode: number;
          request?: FastifyRequest;
        }) => ({
          statusCode,
          ...(request && statusCode >= 400
            ? {
                request: {
                  method: request.method,
                  url: routes.of(request.url, request.routeOptions.url),
                  remoteAddress: addresses.get(request) ?? request.ip,
                },
              }
            : {}),
        }),
        // An error's kind, code and frames: never its message or what it
        // carried (an address, a row). Every `{ err }` goes through here.
        err: serializeError,
      },
    },
  });
  // What the log keeps as an error, the operator's error store is told
  // (ADR 0202). Set first, closed last: a failure while closing is told too.
  const failures = failureReporter({
    db: deps.db,
    key: deps.env.AUTH_ENCRYPTION_KEY,
    warn: (error, message) => {
      app.log.warn({ err: error }, message);
    },
  });
  const deaf = processLog.onFailure((line) => {
    failures.report(line);
  });
  app.addHook("onReady", () => failures.learn());
  app.addHook("onClose", async () => {
    deaf();
    await failures.close();
  });
  app.addHook("onRoute", ({ url }) => {
    routes.learn(url);
  });
  // Every route says what it asks; one that does not stops the start.
  declareRoutes(app);
  const sourceHosts = deps.env.SOURCES_ALLOWED_HOSTS;
  const sources: SourceSettings = {
    allows: (host) => sourceHosts.holds(host),
    allowedHosts: sourceHosts.entries,
    allowPlaintext: deps.env.SOURCES_ALLOW_PLAINTEXT,
  };
  if (sources.allowPlaintext) {
    app.log.warn(
      "TABLEURDB_SOURCES_ALLOW_PLAINTEXT is on: sources connect without TLS. For development only.",
    );
  }
  // Reads of exposed tables open one pool per source, closed with the app.
  const pools = new SourcePools({
    db: deps.db,
    key: deps.env.AUTH_ENCRYPTION_KEY,
    settings: sources,
    log: (error, message) => {
      app.log.error({ err: error }, message);
    },
  });
  setSourcePools(pools);
  app.addHook("onClose", async () => {
    setSourcePools(undefined);
    await pools.close();
  });
  const hub = new GridHub(
    deps.bus,
    (userId, channel) => authorizeGrid(deps.db, userId, channel),
    (level, error, message) => {
      if (level === "warn") {
        app.log.warn(message);
        return;
      }
      app.log.error({ err: error }, message);
    },
    (tokenHashes) => sessionIdentities(deps.db, tokenHashes),
    (wanted) => gridChannelRights(deps.db, wanted),
  );
  registerWebsocketGauge(() => hub.connections());
  const stopHeartbeat = hub.startHeartbeat();
  app.addHook("onClose", () => {
    stopHeartbeat();
  });
  const seats = new SocketSeats(deps.db);
  const renewing = setInterval(() => {
    seats.renew().catch((error: unknown) => {
      app.log.warn({ err: error }, "socket seats not renewed");
    });
  }, RENEW_MS);
  renewing.unref();
  app.addHook("onClose", async () => {
    clearInterval(renewing);
    await seats.close().catch((error: unknown) => {
      app.log.warn({ err: error }, "socket seats not given back");
    });
  });

  acceptFormBodies(app);
  const queue = await startQueue({
    connectionString: deps.env.DATABASE_URL,
    groups: taskGroups({
      db: deps.db,
      bus: deps.bus,
      env: deps.env,
      files: deps.files,
      log: (error, message) => {
        app.log.error({ err: error }, message);
      },
      info: (fields, message) => {
        app.log.info(fields, message);
      },
      certificateExpires: () => tls?.server.expires ?? null,
    }),
    log: app.log.child({ component: "queue" }),
  });
  // Told as the stop begins, not once the last answer has left: a job under
  // way goes back on the queue meanwhile, and no other is taken.
  let stopped: Promise<void> | undefined;
  app.addHook("preClose", (done) => {
    stopped = queue.stop();
    stopped.catch(() => undefined);
    done();
  });
  app.addHook("onClose", async () => {
    await stopped;
  });
  await registerCompression(app);
  // One wait for all that is asked of PostgreSQL ahead of a request.
  const heard = patience();
  await registerRateLimit(app, {
    store: rateStoreIn(deps.db, {
      warn: (error) => {
        app.log.warn({ err: error }, "requests not counted");
      },
      patience: heard,
    }),
    patience: heard,
    prune: (timeWindow) => pruneRateWindows(deps.db, timeWindow),
    values: async () => (await readGateSettings(deps.db)).limits,
  });
  await app.register(cookie);
  app.addHook("onRequest", (request, _reply, done) => {
    done();
  });
  await app.register(websocket, SOCKET_OPTIONS);
  // Uploads read at once, whatever they are: each is written to local
  // disk as it arrives.
  const uploads = uploadSlots(deps.env.UPLOAD_CONCURRENCY);
  await registerAttachmentRoutes(app, {
    db: deps.db,
    files: deps.files,
    encryptionKey: deps.env.AUTH_ENCRYPTION_KEY,
    envMaxBytes: deps.env.ATTACHMENT_MAX_BYTES,
    uploads,
  });
  registerLogoRoute(app, { db: deps.db });
  // The operator's extensions, read once: a folder added later is taken
  // at the next start.
  const extensions = await readExtensions(deps.env.EXTENSIONS_DIR);
  if (extensions.unread) {
    app.log.warn(
      "the folder EXTENSIONS_DIR names cannot be read: no extension is installed (docs/integrations/extensions.md)",
    );
  }
  for (const { folder, reason } of extensions.refused) {
    app.log.warn(
      { folder, reason },
      "a folder of EXTENSIONS_DIR is not an extension and is left out (docs/integrations/extensions.md)",
    );
  }
  registerExtensionFiles(app, {
    extensions,
    publicUrl: deps.env.PUBLIC_URL,
  });

  // HSTS only for a certificate browsers trust on their own: with the
  // instance's authority not yet installed, it would lock people out.
  app.addHook("onRequest", async (request, reply) => {
    addresses.set(request, request.ip);
    applyApiSecurityHeaders(reply, tls?.mode === "operator");
    requestStarted(request, request.method, logUrl(request.url));
  });
  // A write or a socket that carries a session comes from the app's own
  // pages, or is refused before anything reads it.
  app.addHook("onRequest", async (request, reply) => {
    if (
      foreignSessionWrite(request, {
        sessionCookie: SESSION_COOKIE,
        publicUrl: deps.env.PUBLIC_URL,
        exempt: ["/auth/saml/acs"],
      })
    ) {
      request.log.warn("a session's write from another origin refused");
      return reply.code(403).send(publicErrorBody(403));
    }
  });
  app.addHook("onRequest", async (request, reply) => {
    if (unservedProcedureMethod(request)) {
      return reply
        .code(405)
        .header("allow", "GET, POST")
        .send(publicErrorBody(405));
    }
    if (unservedProcedureBody(request)) {
      return reply.code(415).send(publicErrorBody(415));
    }
  });
  app.addHook("onSend", async (_request, reply, payload) => {
    sayWhenToRetry(reply, payload);
  });
  registerActingRequests(app, deps.db);
  registerTextGuard(app);
  // Requests by route pattern, never by path: ids would explode the series.
  app.addHook("onResponse", async (request, reply) => {
    requestAnswered(request, {
      method: request.method,
      route: request.routeOptions.url ?? "unmatched",
      status: reply.statusCode,
      seconds: reply.elapsedTime / 1000,
    });
  });
  // Prometheus text for the operator's token only (ADR 0018); without a
  // token, there is nothing here.
  app.get(
    "/metrics",
    declaredRoute({ exception: "operator" }),
    async (request, reply) => {
      const token = await metricsBearer(deps.db, deps.env);
      if (!metricsAllowed(token, request.headers.authorization)) {
        return reply.code(token ? 401 : 404).send();
      }
      return reply
        .header("content-type", registry.contentType)
        .header("cache-control", "no-store")
        .send(await registry.metrics());
    },
  );

  // A webhook automation's address: its token is its secret, beside which
  // some ask a proof of who calls (ADR 0288). A body of 64 KiB at most, read
  // as the app reads any (JSON, a form, text), whose fields a run takes as
  // `{{body_<field>}}`; any other answer is the same 404, whatever the body.
  // One that answers its caller runs in the request (ADR 0249).
  void app.register((scope, _options, done) => {
    keepSentBytes(scope, CALL_BODY_BYTES);
    scope.post<{ Params: { token: string } }>(
      "/hooks/automations/:token",
      {
        ...declaredRoute({ exception: "inboundHook", ...AUTOMATION_RUN_ASKS }),
        bodyLimit: CALL_BODY_BYTES,
        errorHandler: (error, _request, reply) => {
          refuseAsUnknownAddress(error, reply);
        },
      },
      async (request, reply) => {
        const key = deps.env.AUTH_ENCRYPTION_KEY;
        const answer = await callWebhookAutomation(
          deps.db,
          request.params.token,
          request.body,
          async () => ({
            db: deps.db,
            bus: deps.bus,
            smtp: (await resolveSmtp(deps.db, deps.env)).config,
            files: deps.files,
            webOrigin: deps.env.PUBLIC_URL,
            log: (error, message) => logFault(request, error, message),
            key,
            rowsFixed: deps.env,
          }),
          {
            headers: request.headers,
            bytes: request.sentBytes ?? Buffer.alloc(0),
            key,
            log: (error, message) => logFault(request, error, message),
          },
        );
        return sendCallAnswer(reply, answer);
      },
    );
    done();
  });

  // A private calendar feed (iCal): its address is its secret, and a
  // feed that cannot be read answers 404 whatever the reason.
  app.get<{ Params: { token: string } }>(
    "/ical/:token",
    declaredRoute({ exception: "feed", asks: ["data.export"] }),
    async (request, reply) => {
      const budget = budgetFor(reply.raw);
      const document = await budget.during(() =>
        calendarFeedDocument(
          deps.db,
          request.params.token.replace(/\.ics$/, ""),
          deps.env.PUBLIC_URL,
          new Date(),
          budget,
        ),
      );
      if (!document) {
        return reply.code(404).header("cache-control", "no-store").send();
      }
      return reply
        .header("content-type", "text/calendar; charset=utf-8")
        .header("referrer-policy", "no-referrer")
        .send(document);
    },
  );

  if (tls) {
    const keep = (served: TlsState) =>
      keepServed(deps.env.TLS_DIR, served).catch((error: unknown) => {
        app.log.warn({ err: error }, "TLS: the certificate served not kept");
      });
    await keep(tls);
    const timer = setInterval(() => {
      if (!tls) return;
      void refreshTls(deps.env, tls, (message) => app.log.warn(message))
        .then((next) => {
          if (next === tls) return;
          tls = next;
          if (secure) serveCertificate(secure, next);
          void keep(next);
          app.log.info(
            {
              fingerprint: next.server.fingerprint,
              expires: next.server.expires,
            },
            "TLS certificate renewed",
          );
        })
        .catch((error: unknown) => {
          // A refusal names the setting at fault and no value: the one
          // thing its operator needs, since the one before stays served.
          app.log.error(
            error instanceof SettingRefused
              ? { reason: error.message }
              : { err: error },
            "TLS certificate check failed",
          );
        });
    }, TLS_CHECK_MS);
    timer.unref();
    app.addHook("onClose", () => {
      clearInterval(timer);
    });
    // The authority people install, before they can sign in: public.
    app.get(
      "/tls/authority.crt",
      declaredRoute({ exception: "operator" }),
      (_request, reply) => {
        const authority = tls?.authority;
        if (!authority) {
          return reply.code(404).send(publicErrorBody(404));
        }
        return reply
          .type("application/x-x509-ca-cert")
          .header(
            "Content-Disposition",
            'attachment; filename="tableurdb-authority.crt"',
          )
          .send(authority.cert);
      },
    );
  }

  app.setErrorHandler((thrown: unknown, request, reply) => {
    // A refusal the server named (an AppError) keeps its code and its
    // status; so does one Fastify raised, and a client that left. Anything
    // else is a fault.
    const error = failureOf(thrown, reply.raw);
    const { status, body } = replyFromError(error);
    logFailure(request, {
      error,
      status,
      message: "request failed",
      ...(error instanceof AppError ? { context: { code: error.code } } : {}),
    });
    if (reply.sent) {
      return;
    }
    // A sign-on is a page the browser is on: it is told on the sign-in
    // page, not shown a body of JSON.
    if (
      status === 429 &&
      rateBucket(request.method, request.url) === "signOn" &&
      !request.url.startsWith("/auth/oidc/backchannel-logout")
    ) {
      const { next } = request.query as { next?: unknown };
      void reply.redirect(
        signInPage({ refused: "rate_limited" }, returnPath(next)),
        303,
      );
      return;
    }
    reply.code(status).send(body);
  });

  registerClientErrors(app, { publicUrl: deps.env.PUBLIC_URL });
  registerDataTransferRoutes(app, {
    db: deps.db,
    bus: deps.bus,
    files: deps.files,
    uploads,
    rowsFixed: deps.env,
  });
  registerEnterpriseAuth(app, {
    env: deps.env,
    db: deps.db,
    closeSession: (tokenHash) => hub.closeSession(tokenHash),
  });
  const programs = {
    db: deps.db,
    bus: deps.bus,
    publicUrl: deps.env.PUBLIC_URL,
    keys: deps.env.AUTH_ENCRYPTION_KEY,
    notify: async (items: NotificationInput[]): Promise<void> => {
      await notify(
        {
          db: deps.db,
          bus: deps.bus,
          smtp: (await resolveSmtp(deps.db, deps.env)).config,
          webOrigin: deps.env.PUBLIC_URL,
          log: (error, message) => {
            app.log.error({ err: error }, message);
          },
          keys: deps.env.AUTH_ENCRYPTION_KEY,
        },
        items,
      );
    },
  };
  registerRestApi(app, programs);
  registerMcp(app, programs);
  registerScim(app, {
    db: deps.db,
    publicUrl: deps.env.PUBLIC_URL,
    adminEmails: deps.env.ADMIN_EMAILS,
  });
  registerOauth(app, { db: deps.db, publicUrl: deps.env.PUBLIC_URL });
  registerAdminApi(app, {
    db: deps.db,
    env: deps.env,
    closeUser: (userId) => hub.closeUser(userId),
  });

  app.get("/health", declaredRoute({ exception: "operator" }), () => ({
    ok: true,
  }));
  app.get("/healthz", declaredRoute({ exception: "operator" }), () => ({
    ok: true,
  }));
  // Up is not ready: a balancer or a monitor asks whether the database
  // answers, and gets 503 while it does not. `/ready` stays that check.
  // `/readyz` also requires every migration this process knows.
  const ping = () => sql`select 1`.execute(deps.db);
  const listening = () => deps.bus.listening();
  const ready = readinessProbe({ ping, listening });
  const readyWithMigrations = readinessProbe({
    ping,
    listening,
    migrations: async () => {
      const expected = await migrationNames();
      const applied = await sql<{ name: string }>`
        select name from schema_migrations
      `.execute(deps.db);
      return migrationsCurrent(
        applied.rows.map((row) => row.name),
        expected,
      );
    },
  });
  const sendReady = async (
    probe: () => Promise<{ ok: boolean }>,
    reply: FastifyReply,
  ) => {
    const state = await probe();
    return reply
      .code(state.ok ? 200 : 503)
      .header("cache-control", "no-store")
      .send(state);
  };
  app.get(
    "/ready",
    declaredRoute({ exception: "operator" }),
    async (_request, reply) => sendReady(ready, reply),
  );
  app.get(
    "/readyz",
    declaredRoute({ exception: "operator" }),
    async (_request, reply) => sendReady(readyWithMigrations, reply),
  );

  app.get(
    "/ws",
    { websocket: true, ...declaredRoute({ exception: "socket" }) },
    (socket, request) => {
      // The page subscribes as soon as the link opens, before its session is
      // looked up. A message no handler takes is lost: what it sends
      // meanwhile is held, within a bound (ADR 0049).
      const early: HeldMessage[] = [];
      const hold = (raw: unknown) => {
        if (early.length >= MAX_EARLY_MESSAGES) {
          socket.close(1008, "Too many messages");
          return;
        }
        early.push({ raw, at: performance.now() });
      };
      socket.on("message", hold);
      const sessionToken = request.cookies[SESSION_COOKIE];
      void Promise.all([
        findSessionUser(deps.db, sessionToken),
        readGateSettings(deps.db),
      ])
        .then(async ([user, settings]) => {
          if (!user || !isSessionToken(sessionToken)) {
            socket.off("message", hold);
            request.log.warn("access denied");
            socket.close(4401, "Unauthorized");
            return;
          }
          if (socket.readyState !== socket.OPEN) return;
          // One tab is one socket: an account holds what Administration
          // allows across every process (ADR 0132), the page's first
          // messages held meanwhile.
          const userId = user.actingAs?.id ?? user.id;
          const allowed = limitIn("sockets.per_account", settings.limits);
          const seat = await seatFor(seats, userId, allowed, (error) => {
            request.log.warn({ err: error }, "socket not counted");
          });
          socket.off("message", hold);
          if (seat === "full") {
            websocketRefused("too_many_sockets");
            request.log.warn("too many sockets for one account");
            socket.close(1013, "Too many connections");
            return;
          }
          if (seat === "taken") {
            const leave = () => {
              seats.leave(userId).catch((error: unknown) => {
                request.log.warn({ err: error }, "socket seat not given back");
              });
            };
            // Closed while its seat was counted: given back at once.
            if (closedMeanwhile(socket)) {
              leave();
              return;
            }
            socket.once("close", leave);
          }
          hub.add(
            socket,
            userId,
            user.actingAs?.displayName || user.displayName,
            early,
            hashSessionToken(sessionToken),
            allowed,
          );
        })
        .catch((error: unknown) => {
          socket.off("message", hold);
          logFault(request, error, "websocket session lookup failed");
          socket.close(1011, "Internal error");
        });
    },
  );

  await app.register(async (procedures) => {
    doorTo(procedures, { exception: "procedures" });
    await procedures.register(fastifyTRPCPlugin, {
      prefix: "/trpc",
      trpcOptions: {
        router: appRouter,
        // A page sends its calls together; the web client stops at 50 a
        // request (`apps/web/lib/trpc.ts`). Nothing sends more.
        maxBatchSize: 100,
        // A read whose input is too long for an address comes in a body.
        // A change stays refused by its address.
        allowMethodOverride: true,
        responseMeta: procedureStatus,
        onError({
          error,
          path,
          type,
          ctx,
        }: {
          error: unknown;
          path: string | undefined;
          type: string;
          ctx: Context | undefined;
        }) {
          if (!ctx) return;
          const code =
            error instanceof TRPCError
              ? describeTRPCError(error).code
              : "internal_error";
          logFailure(ctx.req, {
            // The failure itself, not the envelope tRPC puts it in.
            error: error instanceof TRPCError ? (error.cause ?? error) : error,
            status: ERRORS[code][0],
            message: "trpc failed",
            context: { path, type, code },
          });
        },
        createContext: ({
          req,
          res,
        }: {
          req: FastifyRequest;
          res: FastifyReply;
        }): Context => ({
          db: deps.db,
          bus: deps.bus,
          req,
          res,
          readBudget: budgetFor(res.raw),
          env: deps.env,
          files: deps.files,
          hub,
          sources,
          extensions,
          tls: () => (tls ? tlsInfo(tls, deps.env.PUBLIC_URL) : null),
        }),
      },
    });
  });

  await registerWebApp(app, deps.webRoot, {
    shareEmbedOrigins: (token) => shareEmbedOriginsForToken(deps.db, token),
    tileOrigin: async () =>
      mapTileOrigin(await heard.hear(() => readGateSettings(deps.db))),
  });

  return app;
}
