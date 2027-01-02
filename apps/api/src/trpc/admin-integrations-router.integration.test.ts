/**
 * Where Administration sends the instance's trails, and how it tries an
 * identity provider before saving it: the syslog collector (ADR 0084,
 * 0105), the HTTPS collector (ADR 0056), the change trail's copy (ADR
 * 0120), and the OIDC and SAML tests (ADR 0053). The collectors and the
 * provider are the test's own, on the loopback; the names they are saved
 * under resolve, here, to an address of documentation.
 */
import { createPrivateKey, X509Certificate } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createPlainServer, type AddressInfo } from "node:net";
import { createServer, type Server } from "node:tls";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { shipTrail } from "../integrations/trail-shipping.js";
import {
  closeLocalHttps,
  HOST,
  localHttps,
  pinAgent,
} from "../outbound/local-https.test-helpers.js";
import { issueAuthority, issueServer } from "../tls/certificate.js";
import { expectSigned } from "../outbound/signed.test-helpers.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const dial = vi.hoisted(() => ({
  /** The agent that dials the test's HTTPS host, once it listens. */
  agent: undefined as import("node:https").Agent | undefined,
}));

/**
 * The outbound service, but for where it goes: DNS answers an address of
 * documentation for a name under `example.org` and nothing for any other,
 * and the socket, checked against that address, reaches the test's own
 * listener. Every rule on what may be reached is the service's own.
 */
vi.mock("../outbound/index.js", async (original) => {
  const actual = await original<typeof import("../outbound/index.js")>();
  const resolve: import("../outbound/index.js").OutboundResolve = (host) =>
    host.endsWith(".example.org")
      ? Promise.resolve([{ address: "203.0.113.10", family: 4 }])
      : Promise.reject(new Error(`no address for ${host}`));
  const agent = () => {
    if (!dial.agent) throw new Error("the test's HTTPS host is not up");
    return dial.agent;
  };
  const loopback: import("node:net").LookupFunction = (
    _hostname,
    options,
    callback,
  ) => {
    if (options.all) {
      callback(null, [{ address: "127.0.0.1", family: 4 }]);
      return;
    }
    callback(null, "127.0.0.1", 4);
  };
  return {
    ...actual,
    assertOutboundTarget: (
      target: string,
      options: Parameters<typeof actual.assertOutboundTarget>[1],
    ) =>
      actual.assertOutboundTarget(target, {
        ...options,
        resolve: options.resolve ?? resolve,
      }),
    outboundLookup: () => loopback,
    postOutbound: (
      url: string,
      body: string,
      headers: Record<string, string>,
      reach: import("../outbound/index.js").OutboundReach = {},
    ) =>
      actual.postOutbound(url, body, headers, {
        ...reach,
        resolve,
        agent: agent(),
      }),
    outboundFetch:
      (options: Parameters<typeof actual.outboundFetch>[0]): typeof fetch =>
      (input, init) =>
        actual.outboundFetch({
          ...options,
          through: { resolve, agent: agent() },
        })(input, init),
  };
});

const PASSWORD = "correct horse battery staple";
const SIEM_SECRET = "a-collector-signing-secret";
const SIEM_URL = `https://${HOST}/siem`;
const ISSUER = `https://${HOST}/idp`;

/** An authority, and a certificate it signed for `names`. */
function certificates(names: string[], days?: number) {
  const commonName = "TableurDB collector test";
  const authority = issueAuthority({ commonName, names });
  const leaf = issueServer({
    names,
    authority: {
      cert: authority.cert,
      key: createPrivateKey(authority.key),
      publicKey: new X509Certificate(authority.cert).publicKey,
      commonName,
    },
    ...(days === undefined ? {} : { days }),
  });
  return { authority: authority.cert, leaf };
}

/** A syslog collector over TLS on the loopback, and what it was sent. */
async function syslogCollector(leaf: { key: string; cert: string }) {
  const frames: string[] = [];
  const server: Server = createServer(leaf, (socket) => {
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("end", () => {
      frames.push(Buffer.concat(chunks).toString("utf8"));
      socket.end();
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  /** Each frame's JSON message. */
  const messages = () =>
    frames.map(
      (frame) =>
        JSON.parse(frame.slice(frame.indexOf("{"))) as Record<string, unknown>,
    );
  return { port, frames, messages, close: () => server.close() };
}

/** A port on the loopback where nothing listens. */
async function closedPort(): Promise<number> {
  const server = createPlainServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("collectors and identity providers, in Administration", () => {
  const bench = adminBench("admin_integrations", PASSWORD);
  const member = bench.browser();
  const auditor = bench.browser();
  const tls = certificates(["localhost", "logs.example.org"]);
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin: TestBrowser;
  let adminId = "";
  /** The collector an administrator saves. */
  let saved: Awaited<ReturnType<typeof syslogCollector>>;
  /** The collector the environment names. */
  let operator: Awaited<ReturnType<typeof syslogCollector>>;
  let away = 0;
  const posts: Array<{
    path: string;
    headers: IncomingMessage["headers"];
    body: string;
  }> = [];
  let siemAnswer = 204;
  /** Discovery documents by path: the provider's own, and two it refuses. */
  const discovery = new Map<string, object>([
    [
      "/idp/.well-known/openid-configuration",
      {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
      },
    ],
    [
      "/shared/.well-known/openid-configuration",
      {
        issuer: "https://idp.example.org/",
        authorization_endpoint: "https://idp.example.org/authorize",
        token_endpoint: "https://idp.example.org/token",
      },
    ],
    [
      "/partial/.well-known/openid-configuration",
      { issuer: `https://${HOST}/partial` },
    ],
  ]);
  /** Settings of `detail` changed by the administrator, on the sign-in trail. */
  const settingsChanged = async (detail: string) =>
    Number(
      (
        await db
          .selectFrom("authEvents")
          .select((eb) => eb.fn.countAll<string>().as("count"))
          .where("action", "=", "settings_changed")
          .where("detail", "=", detail)
          .where("actorId", "=", adminId)
          .executeTakeFirstOrThrow()
      ).count,
    );

  function answer(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const path = request.url ?? "";
      if (request.method === "POST" && path.startsWith("/siem")) {
        posts.push({
          path,
          headers: request.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        response.writeHead(siemAnswer).end();
        return;
      }
      const document = discovery.get(path);
      if (!document) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(document));
    });
  }

  beforeAll(async () => {
    ({ db, close, admin, adminId } = await bench.start());
    await signUpProved(member, db, bench.account("member"));
    const auditorId = await signUpProved(auditor, db, bench.account("auditor"));
    await enrollTotp(auditor);
    await giveInstanceRole(db, auditorId, "auditor");
    saved = await syslogCollector(tls.leaf);
    operator = await syslogCollector(tls.leaf);
    away = await closedPort();
    const https = await localHttps(answer);
    dial.agent = pinAgent(https.port, https.ca);
  }, 120_000);

  afterAll(async () => {
    saved.close();
    operator.close();
    closeLocalHttps();
    await close?.();
  });

  describe("the syslog collector", () => {
    it("is saved once it took an event sent with what was typed, its authority kept and never shown", async () => {
      expect(await admin.call().admin.syslog.get()).toEqual({
        configured: false,
        saved: false,
        updatedAt: null,
      });
      const before = await settingsChanged("syslog");
      const shown = {
        configured: true,
        source: "administration",
        host: "logs.example.org",
        port: saved.port,
        ownAuthority: true,
        saved: true,
        updatedAt: expect.any(String),
      };
      expect(
        await admin.call().admin.syslog.update({
          host: "Logs.Example.org",
          port: saved.port,
          ca: tls.authority,
        }),
      ).toEqual(shown);
      expect(await admin.call().admin.syslog.get()).toEqual(shown);
      expect(saved.messages()).toEqual([
        expect.objectContaining({
          source: "tableurdb",
          action: "settings_changed",
          actorId: adminId,
          detail: "syslog",
        }),
      ]);
      expect(await settingsChanged("syslog")).toBe(before + 1);
      // Left out, the authority saved is the one the event is verified by.
      expect(
        await admin
          .call()
          .admin.syslog.update({ host: "logs.example.org", port: saved.port }),
      ).toEqual(shown);
      expect(saved.frames).toHaveLength(2);
    });

    it("refuses a collector it may not reach, or one that does not take the event, and keeps the one saved", async () => {
      for (const host of [
        "127.0.0.1",
        "localhost",
        "10.1.2.3",
        "logs.example.net",
      ]) {
        expect(
          await errorCode(
            admin.call().admin.syslog.update({
              host,
              port: saved.port,
              ca: tls.authority,
            }),
          ),
        ).toBe("invalid_syslog_target");
      }
      expect(
        await errorCode(
          admin.call().admin.syslog.update({
            host: "logs.example.org",
            port: away,
            ca: tls.authority,
          }),
        ),
      ).toBe("syslog_unreachable");
      // Without the authority, nothing vouches for the collector's certificate.
      expect(
        await errorCode(
          admin.call().admin.syslog.update({
            host: "logs.example.org",
            port: saved.port,
            ca: null,
          }),
        ),
      ).toBe("syslog_unreachable");
      expect(
        await errorCode(
          admin
            .call()
            .admin.syslog.update({ host: "logs example", port: 6514 }),
        ),
      ).toBe("BAD_REQUEST");
      expect(await admin.call().admin.syslog.get()).toMatchObject({
        host: "logs.example.org",
        port: saved.port,
        ownAuthority: true,
      });
    });

    it("sends one event to the collector in force when asked to try it", async () => {
      const sent = saved.frames.length;
      expect(await admin.call().admin.syslog.test()).toEqual({ ok: true });
      expect(saved.frames).toHaveLength(sent + 1);
      expect(saved.messages().at(-1)).toMatchObject({
        action: "settings_changed",
        actorId: adminId,
        detail: "syslog",
      });
    });

    it("gives way to the collector the environment names, which only its operator changes", async () => {
      bench.env.SYSLOG = {
        host: "localhost",
        port: operator.port,
        ca: tls.authority,
      };
      try {
        expect(await admin.call().admin.syslog.get()).toEqual({
          configured: true,
          source: "environment",
          updatedAt: null,
          host: "localhost",
          port: operator.port,
          ownAuthority: true,
          saved: true,
        });
        expect(
          await errorCode(
            admin.call().admin.syslog.update({
              host: "logs.example.org",
              port: saved.port,
            }),
          ),
        ).toBe("set_by_environment");
        const sent = saved.frames.length;
        expect(await admin.call().admin.syslog.test()).toEqual({ ok: true });
        expect(operator.frames).toHaveLength(1);
        expect(saved.frames).toHaveLength(sent);
      } finally {
        delete bench.env.SYSLOG;
      }
    });

    it("forgets the collector saved, after which a test has nowhere to go", async () => {
      const before = await settingsChanged("syslog");
      expect(await admin.call().admin.syslog.clear()).toEqual({ ok: true });
      expect(await admin.call().admin.syslog.get()).toEqual({
        configured: false,
        saved: false,
        updatedAt: null,
      });
      expect(await errorCode(admin.call().admin.syslog.test())).toBe(
        "not_found",
      );
      expect(await settingsChanged("syslog")).toBe(before + 1);
    });
  });

  describe("the HTTPS collector", () => {
    it("refuses an address it may not reach, or a first save without its secret, and saves nothing", async () => {
      const none = {
        configured: false,
        url: null,
        hasSecret: false,
        updatedAt: null,
      };
      expect(await admin.call().admin.siem.get()).toEqual(none);
      for (const url of [
        "https://127.0.0.1/siem",
        "https://10.1.2.3/siem",
        `http://${HOST}/siem`,
        "https://siem.example.net/siem",
      ]) {
        expect(
          await errorCode(
            admin.call().admin.siem.update({ url, secret: SIEM_SECRET }),
          ),
        ).toBe("invalid_webhook");
      }
      expect(
        await errorCode(admin.call().admin.siem.update({ url: SIEM_URL })),
      ).toBe("invalid_webhook");
      expect(
        await errorCode(
          admin.call().admin.siem.update({ url: SIEM_URL, secret: "short" }),
        ),
      ).toBe("BAD_REQUEST");
      expect(await admin.call().admin.siem.get()).toEqual(none);
    });

    it("is saved with its secret sealed, which no read gives back", async () => {
      const before = await settingsChanged("siem");
      const shown = await admin.call().admin.siem.update({
        url: SIEM_URL,
        secret: SIEM_SECRET,
      });
      expect(shown).toEqual({
        configured: true,
        url: SIEM_URL,
        hasSecret: true,
        updatedAt: expect.any(String),
      });
      const read = await admin.call().admin.siem.get();
      expect(read).toEqual(shown);
      expect(JSON.stringify(read)).not.toContain(SIEM_SECRET);
      expect(await settingsChanged("siem")).toBe(before + 1);
    });

    it("sends a test event signed with the secret saved, which a new address without one keeps", async () => {
      expect(await admin.call().admin.siem.test()).toEqual({ ok: true });
      const [first] = posts.splice(0);
      expect(first?.path).toBe("/siem");
      expect(JSON.parse(first?.body ?? "{}")).toEqual({
        source: "tableurdb",
        id: null,
        action: "settings_changed",
        userId: null,
        actorId: adminId,
        method: "admin",
        detail: "siem",
        ip: null,
        occurredAt: expect.any(String),
      });
      if (!first) throw new Error("nothing was sent");
      expectSigned(first, SIEM_SECRET);
      await admin.call().admin.siem.update({ url: `${SIEM_URL}/events` });
      await admin.call().admin.siem.test();
      const [moved] = posts.splice(0);
      expect(moved?.path).toBe("/siem/events");
      if (!moved) throw new Error("nothing was sent");
      expectSigned(moved, SIEM_SECRET);
    });

    it("says when the collector refuses the test event", async () => {
      siemAnswer = 500;
      try {
        expect(await errorCode(admin.call().admin.siem.test())).toBe(
          "invalid_delivery",
        );
      } finally {
        siemAnswer = 204;
        posts.length = 0;
      }
    });

    it("forgets the collector, after which there is nothing to test", async () => {
      const before = await settingsChanged("siem");
      expect(await admin.call().admin.siem.clear()).toEqual({ ok: true });
      expect(await admin.call().admin.siem.get()).toMatchObject({
        configured: false,
        url: null,
      });
      expect(await errorCode(admin.call().admin.siem.test())).toBe(
        "invalid_webhook",
      );
      expect(posts).toEqual([]);
      expect(await settingsChanged("siem")).toBe(before + 1);
    });
  });

  describe("the change trail's copy", () => {
    const status = () => admin.call().admin.trailShipping.status();
    const ship = () =>
      shipTrail({
        db,
        key: bench.env.AUTH_ENCRYPTION_KEY,
        env: bench.env,
      });

    it("says it is off with nowhere to go, then how far it went once a collector is named and it is on", async () => {
      expect(await status()).toMatchObject({
        on: false,
        collector: false,
        indexed: true,
        batch: 0,
        shippedAt: null,
        failedAt: null,
      });
      bench.env.SYSLOG = {
        host: "localhost",
        port: operator.port,
        ca: tls.authority,
      };
      try {
        expect(await status()).toMatchObject({ on: false, collector: true });
        await admin.call().admin.updateSettings({ trailToCollector: true });
        // The horizon is the cluster's: a run goes as far as it may.
        let shown = await status();
        for (let tries = 0; tries < 100 && shown.waiting !== 0; tries += 1) {
          await ship();
          shown = await status();
          if (shown.waiting !== 0) {
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }
        expect(shown).toMatchObject({
          on: true,
          collector: true,
          waiting: 0,
          waitingMore: false,
          failedAt: null,
          shippedAt: expect.any(String),
        });
        expect(shown.batch).toBeGreaterThan(0);
        expect(
          operator.frames.some((frame) =>
            frame.includes(" tableurdb - trail - "),
          ),
        ).toBe(true);
        await admin.call().catalog.createBase({ name: "Waiting" });
        expect((await status()).waiting).toBeGreaterThan(0);
        // The collector away: the run fails, and the copy says when.
        bench.env.SYSLOG = { ...bench.env.SYSLOG, port: away };
        let refused: unknown;
        for (let tries = 0; tries < 100 && refused === undefined; tries += 1) {
          refused = await ship().then(
            () => undefined,
            (error: unknown) => error,
          );
          if (refused === undefined) {
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }
        expect(refused).toMatchObject({ code: "invalid_delivery" });
        expect(await status()).toMatchObject({
          failedAt: expect.any(String),
        });
      } finally {
        delete bench.env.SYSLOG;
      }
    });
  });

  describe("an identity provider, tried before it is saved", () => {
    it("proves an OIDC provider by its discovery document, and saves nothing", async () => {
      expect(await admin.call().admin.oidc.test({ issuer: ISSUER })).toEqual({
        ok: true,
      });
      expect(await admin.call().admin.oidc.get()).toMatchObject({
        configured: false,
        source: "none",
        ready: false,
      });
    });

    it("refuses an OIDC provider that names another issuer, lacks its endpoints, has no document, or is not HTTPS", async () => {
      for (const [issuer, code] of [
        [`https://${HOST}/shared`, "oidc_other_issuer"],
        [`https://${HOST}/partial`, "oidc_no_discovery"],
        [`https://${HOST}/missing`, "oidc_no_discovery"],
        [`http://${HOST}/idp`, "invalid_oidc"],
      ] as const) {
        expect(await errorCode(admin.call().admin.oidc.test({ issuer }))).toBe(
          code,
        );
      }
      expect(
        await errorCode(admin.call().admin.oidc.test({ issuer: "idp" })),
      ).toBe("BAD_REQUEST");
    });

    it("never asks this machine or a cloud's metadata for a provider's document", async () => {
      for (const issuer of [
        "https://127.0.0.1/idp",
        "https://localhost/idp",
        "https://169.254.169.254/idp",
      ]) {
        expect(await errorCode(admin.call().admin.oidc.test({ issuer }))).toBe(
          "invalid_outbound_target",
        );
      }
    });

    it("reads a SAML provider's certificates, a rotation's two included, and saves nothing", async () => {
      const { authority } = certificates(["idp.example.org"]);
      expect(
        await admin.call().admin.saml.test({ idpCert: authority }),
      ).toEqual({ ok: true });
      expect(
        await admin
          .call()
          .admin.saml.test({ idpCert: `${authority}\n${authority}` }),
      ).toEqual({ ok: true });
      expect(await admin.call().admin.saml.get()).toMatchObject({
        configured: false,
        source: "none",
        ready: false,
      });
    });

    it("refuses a SAML certificate that is unreadable, cut, expired, or of another kind", async () => {
      const { authority, leaf } = certificates(["idp.example.org"], -1);
      for (const idpCert of [
        "not a certificate",
        `${authority}\n-----BEGIN CERTIFICATE-----\nMII`,
        leaf.cert,
        `${authority}\n-----BEGIN PUBLIC KEY-----\nMII\n-----END PUBLIC KEY-----`,
      ]) {
        expect(await errorCode(admin.call().admin.saml.test({ idpCert }))).toBe(
          "invalid_saml_certificate",
        );
      }
      expect(
        await errorCode(admin.call().admin.saml.test({ idpCert: "  " })),
      ).toBe("BAD_REQUEST");
    });
  });

  /** A connection, and what an administrator saves of it, one way or another. */
  type Connection = {
    get: () => Promise<{ updatedAt: string | null }>;
    save: (
      way: number,
      opened?: string | null,
    ) => Promise<{ updatedAt: string | null }>;
    clear: () => Promise<unknown>;
  };
  const connections: Record<string, () => Connection> = {
    syslog: () => {
      const { get, update, clear } = admin.call().admin.syslog;
      const host = "logs.example.org";
      // The same authority once, twice, or three times over.
      const ca = (way: number) => Array(way).fill(tls.authority).join("\n");
      return {
        get,
        clear,
        save: (way, opened) =>
          update({ host, port: saved.port, ca: ca(way), opened }),
      };
    },
    siem: () => {
      const { get, update, clear } = admin.call().admin.siem;
      return {
        get,
        clear,
        save: (way, opened) =>
          update({ url: `${SIEM_URL}/${way}`, secret: SIEM_SECRET, opened }),
      };
    },
    oidc: () => {
      const { get, update, clear } = admin.call().admin.oidc;
      const provider = { issuer: ISSUER, clientId: "grid" };
      return {
        get,
        clear,
        save: (way, opened) =>
          update({ ...provider, clientSecret: `made-up-${way}`, opened }),
      };
    },
    saml: () => {
      const { get, update, clear } = admin.call().admin.saml;
      const entryPoint = "https://idp.example.org/sso";
      const idpCert = tls.authority;
      return {
        get,
        clear,
        save: (way, opened) =>
          update({ entryPoint, issuer: `grid-${way}`, idpCert, opened }),
      };
    },
  };

  it.each(Object.entries(connections))(
    "keeps the %s someone else saved since a page was opened",
    async (_, connection) => {
      const { get, save, clear } = connection();
      const { updatedAt: first } = await get();
      expect(first).toBeNull();
      expect(await errorCode(save(1, first))).toBe("ok");
      const theirs = await get();
      expect(await errorCode(save(2, first))).toBe("saved_meanwhile");
      expect(await get()).toEqual(theirs);
      // Its answer lost, the first is sent again as it was, and answers by
      // what the next one names it.
      const { updatedAt: now } = await save(1, first);
      expect(await get()).toMatchObject({ updatedAt: now });
      const sent = await Promise.all([
        errorCode(save(2, now)),
        errorCode(save(3, now)),
      ]);
      expect([...sent].sort()).toEqual(["ok", "saved_meanwhile"]);
      // Over whatever is kept, by who was told of it.
      expect(await errorCode(save(1))).toBe("ok");
      await clear();
    },
  );

  describe("who may", () => {
    it("lets an auditor read where events go, and neither change nor try anything", async () => {
      expect(await auditor.call().admin.syslog.get()).toMatchObject({
        configured: false,
      });
      expect(await auditor.call().admin.siem.get()).toMatchObject({
        configured: false,
      });
      expect(await auditor.call().admin.trailShipping.status()).toMatchObject({
        on: true,
      });
      const refused = [
        () =>
          auditor
            .call()
            .admin.syslog.update({ host: "logs.example.org", port: 6514 }),
        () => auditor.call().admin.syslog.test(),
        () => auditor.call().admin.syslog.clear(),
        () =>
          auditor
            .call()
            .admin.siem.update({ url: SIEM_URL, secret: SIEM_SECRET }),
        () => auditor.call().admin.siem.test(),
        () => auditor.call().admin.siem.clear(),
        () => auditor.call().admin.oidc.test({ issuer: ISSUER }),
        () => auditor.call().admin.saml.test({ idpCert: tls.authority }),
        () =>
          auditor.call().admin.github.update({
            clientId: "Iv1.madeup",
            clientSecret: "made-up",
            organization: null,
          }),
        () => auditor.call().admin.github.clear(),
      ];
      for (const call of refused) {
        expect(await errorCode(call())).toBe("access_denied");
      }
      expect(await admin.call().admin.siem.get()).toMatchObject({
        configured: false,
      });
      expect(posts).toEqual([]);
    });

    it("answers someone who is not an administrator nothing", async () => {
      const refused = [
        () => member.call().admin.syslog.get(),
        () =>
          member
            .call()
            .admin.syslog.update({ host: "logs.example.org", port: 6514 }),
        () => member.call().admin.syslog.test(),
        () => member.call().admin.syslog.clear(),
        () => member.call().admin.siem.get(),
        () =>
          member
            .call()
            .admin.siem.update({ url: SIEM_URL, secret: SIEM_SECRET }),
        () => member.call().admin.siem.test(),
        () => member.call().admin.siem.clear(),
        () => member.call().admin.trailShipping.status(),
        () => member.call().admin.oidc.test({ issuer: ISSUER }),
        () => member.call().admin.saml.test({ idpCert: tls.authority }),
        () => member.call().admin.github.get(),
        () =>
          member.call().admin.github.update({
            clientId: "Iv1.madeup",
            clientSecret: "made-up",
            organization: null,
          }),
        () => member.call().admin.github.clear(),
      ];
      for (const call of refused) {
        expect(await errorCode(call())).toBe("access_denied");
      }
      expect(await admin.call().admin.siem.get()).toMatchObject({
        configured: false,
      });
      expect(posts).toEqual([]);
    });
  });
});
