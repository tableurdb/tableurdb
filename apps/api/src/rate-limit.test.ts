import type { LimitValues, SettableLimitId } from "@tableurdb/core";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registry } from "./observability.js";
import { patience } from "./patience.js";
import {
  buildFile,
  countedAddress,
  credentialCalls,
  RATE_LIMITS,
  rateBucket,
  probe,
  registerRateLimit,
  tooManyAnswers,
  tooManyShareCalls,
} from "./rate-limit.js";

describe("rateBucket", () => {
  it("puts credential checks and public shares in tight buckets", () => {
    expect(rateBucket("POST", "/trpc/auth.login?batch=1")).toBe("auth");
    expect(
      rateBucket("POST", "/trpc/session.current,auth.totp.verify?batch=1"),
    ).toBe("auth");
    for (const procedure of [
      "auth.changePassword",
      "auth.requestPasswordReset",
      "auth.resetLink",
      "auth.resetPassword",
      "auth.confirmSignup",
      "auth.email.send",
      "auth.email.verify",
    ]) {
      expect(rateBucket("POST", `/trpc/${procedure}`)).toBe("auth");
    }
    // A proof a signed-in person gives is held by the account's lock, not
    // by the address: setting up an account must not use up the sign-ins.
    for (const procedure of [
      "auth.totp.confirm",
      "auth.email.begin",
      "auth.email.disable",
      "auth.address.begin",
      "auth.address.confirm",
      "auth.webauthn.registerBegin",
      "auth.webauthn.remove",
      "admin.stepUp",
    ]) {
      expect(rateBucket("POST", `/trpc/${procedure}`)).toBe("app");
      expect(credentialCalls(`/trpc/${procedure}`)).toBe(1);
    }
    // An application's secret is checked there (ADR 0094).
    expect(rateBucket("GET", "/auth/oidc/start")).toBe("signOn");
    expect(rateBucket("GET", "/auth/oidc/callback?code=a&state=b")).toBe(
      "signOn",
    );
    expect(rateBucket("GET", "/auth/saml/start")).toBe("signOn");
    expect(rateBucket("GET", "/auth/github/callback?code=a&state=b")).toBe(
      "signOn",
    );
    expect(rateBucket("POST", "/auth/saml/acs")).toBe("signOn");
    expect(RATE_LIMITS.signOn).toBeGreaterThan(RATE_LIMITS.auth);
    expect(rateBucket("POST", "/oauth/token")).toBe("oauth");
    expect(rateBucket("POST", "/oauth/revoke")).toBe("oauth");
    expect(RATE_LIMITS.oauth).toBeGreaterThan(RATE_LIMITS.auth);
    expect(RATE_LIMITS.oauth).toBeLessThan(RATE_LIMITS.api);
    expect(rateBucket("GET", "/oauth/authorize?client_id=x")).toBe("app");

    expect(rateBucket("GET", "/trpc/share.rows?input=x")).toBe("share");
    // An answer to a public form writes a row: fewer than a page's reads,
    // whatever is asked beside it.
    expect(rateBucket("POST", "/trpc/share.submit")).toBe("formAnswer");
    expect(rateBucket("POST", "/trpc/share.rows,share.submit?batch=1")).toBe(
      "formAnswer",
    );
    expect(rateBucket("GET", "/trpc/share.open,share.linkRows?batch=1")).toBe(
      "share",
    );
    expect(RATE_LIMITS.formAnswer).toBeLessThan(RATE_LIMITS.share);
    // A sign-up's link only names its address: opened as a share is.
    expect(
      rateBucket("GET", "/trpc/auth.instance,auth.signupLink?batch=1"),
    ).toBe("share");
    expect(rateBucket("POST", "/hooks/automations/tdbhook_x")).toBe("share");
    expect(rateBucket("GET", "/ical/tdbcal_x.ics")).toBe("share");
    expect(rateBucket("POST", "/api/attachments?tableId=x")).toBe("upload");
    // A file for a public form: people without an account, a tighter limit.
    expect(rateBucket("POST", "/api/shares/tok/attachments?field=f")).toBe(
      "formUpload",
    );
    expect(RATE_LIMITS.formUpload).toBeLessThan(RATE_LIMITS.upload);
    expect(rateBucket("POST", "/api/import/preview?baseId=x")).toBe("upload");
    // A base's file is an upload too: it was counted with the app's calls.
    expect(rateBucket("POST", "/api/snapshot/upload")).toBe("upload");
    expect(rateBucket("GET", "/api/snapshot/x/download")).toBe("app");
    expect(rateBucket("GET", "/api/export/x?format=csv")).toBe("app");
    expect(rateBucket("GET", "/api/v1/tables/x/records")).toBe("api");
    // The administration API counts with the others (ADR 0086).
    expect(rateBucket("PATCH", "/api/v1/admin/settings")).toBe("api");
    expect(rateBucket("GET", "/api/v1/admin/openapi.json")).toBe("api");
    expect(rateBucket("POST", "/mcp")).toBe("api");
    expect(rateBucket("POST", "/api/client-errors")).toBe("report");
    expect(rateBucket("PATCH", "/scim/v2/Users/x")).toBe("api");
  });

  it("leaves ordinary app traffic and look-alike names in the wide bucket", () => {
    expect(rateBucket("GET", "/trpc/rows.read?input=x")).toBe("app");
    expect(rateBucket("GET", "/trpc/catalog.shares?input=x")).toBe("app");
    expect(rateBucket("GET", "/trpc/auth.tokens")).toBe("app");
    expect(rateBucket("GET", "/api/attachments/attabc")).toBe("app");
    expect(rateBucket("GET", "/api/shares/tok/attachments")).toBe("app");
    expect(rateBucket("POST", "/api/client-errors/x")).toBe("app");
  });
});

describe("buildFile", () => {
  it("names the files of the app's build, asked for and not sent", () => {
    expect(buildFile("GET", "/assets/index-DGojldg-.js")).toBe(true);
    expect(buildFile("HEAD", "/assets/index-Y0Qq8lP4.css?x=1")).toBe(true);
    // Nothing is written there, and no other path is the build's.
    expect(buildFile("POST", "/assets/index-DGojldg-.js")).toBe(false);
    expect(buildFile("GET", "/trpc/rows.read?input=/assets/x.js")).toBe(false);
    expect(buildFile("GET", "/api/attachments/attabc")).toBe(false);
    expect(buildFile("GET", "/assetsx/index.js")).toBe(false);
    expect(buildFile("GET", "/")).toBe(false);
  });
});

describe("tooManyShareCalls", () => {
  const batch = (count: number) =>
    `/trpc/${Array.from({ length: count }, () => "share.rows").join(",")}?batch=1`;

  it("lets a public page send what it needs", () => {
    expect(tooManyShareCalls(batch(10))).toBe(false);
    expect(tooManyShareCalls("/trpc/rows.read,rows.read?batch=1")).toBe(false);
  });

  it("refuses a request that names more than any page does", () => {
    expect(tooManyShareCalls(batch(11))).toBe(true);
    expect(tooManyShareCalls(batch(100))).toBe(true);
  });
});

describe("tooManyAnswers", () => {
  it("takes one answer to a form a request, beside what its page reads", () => {
    expect(tooManyAnswers("/trpc/share.submit?batch=1")).toBe(false);
    expect(tooManyAnswers("/trpc/share.open,share.submit?batch=1")).toBe(false);
    expect(tooManyAnswers("/trpc/share.submit,share.submit?batch=1")).toBe(
      true,
    );
    expect(tooManyAnswers("/trpc/share.submit%2Cshare.submit?batch=1")).toBe(
      true,
    );
  });
});

describe("credentialCalls", () => {
  it("counts the calls of a request that check a credential", () => {
    expect(credentialCalls("/trpc/rows.read?input=x")).toBe(0);
    expect(credentialCalls("/trpc/session.current,auth.login?batch=1")).toBe(1);
    expect(credentialCalls("/trpc/auth.login,auth.login,auth.login")).toBe(3);
    expect(credentialCalls("/trpc/auth.login%2Cauth.totp.verify?batch=1")).toBe(
      2,
    );
    expect(credentialCalls("/api/v1/tables/x/records")).toBe(0);
  });
});

describe("probe", () => {
  it("names the probes, with or without a query", () => {
    expect(probe("/health")).toBe(true);
    expect(probe("/readyz?full=1")).toBe(true);
  });

  it("names nothing else", () => {
    expect(probe("/healthy")).toBe(false);
    expect(probe("/api/v1/health")).toBe(false);
  });
});

describe("registerRateLimit", () => {
  async function app() {
    const server = Fastify();
    await registerRateLimit(server);
    server.post("/trpc/:calls", () => ({ reached: true }));
    return server;
  }

  it("takes a request that names one credential check, among other calls", async () => {
    const server = await app();
    const response = await server.inject({
      method: "POST",
      url: "/trpc/session.current,auth.login?batch=1",
    });
    expect(response.statusCode).toBe(200);
    await server.close();
  });

  it("refuses a request that names several: each would be a guess counted once", async () => {
    const server = await app();
    const response = await server.inject({
      method: "POST",
      url: "/trpc/auth.login,auth.login?batch=1",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "request_rejected" });
    await server.close();
  });

  it("does not count the app's own files: a first page asks for a hundred", async () => {
    const server = Fastify();
    await registerRateLimit(server);
    server.get("/assets/:file", () => "a script");
    server.get("/trpc/:calls", () => ({ reached: true }));
    // More of them than the bucket holds of anything else, from one
    // address: a few dozen people behind it, opening the app after an
    // upgrade gave every file a new name.
    let refused = 0;
    for (let sent = 0; sent <= RATE_LIMITS.app; sent += 1) {
      const response = await server.inject({
        method: "GET",
        url: `/assets/chunk-${String(sent)}.js`,
      });
      if (response.statusCode !== 200) refused += 1;
    }
    expect(refused).toBe(0);
    // What the pages then ask of the server is taken as before.
    const call = await server.inject({ method: "GET", url: "/trpc/rows.read" });
    expect(call.statusCode).toBe(200);
    await server.close();
  });

  it("counts every other request of the app, and refuses one too many", async () => {
    const server = Fastify();
    await registerRateLimit(server);
    server.get("/trpc/:calls", () => ({ reached: true }));
    for (let sent = 0; sent < RATE_LIMITS.app; sent += 1) {
      await server.inject({ method: "GET", url: "/trpc/rows.read" });
    }
    const over = await server.inject({ method: "GET", url: "/trpc/rows.read" });
    expect(over.statusCode).toBe(429);
    // Refused by its own code, with the seconds left of the minute: what
    // each door then makes of it, `rate-limited.integration.test.ts`.
    expect(over.json()).toMatchObject({ code: "rate_limited" });
    const wait = Number(over.headers["retry-after"]);
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(60);
    await server.close();
  });
});

describe("a limit Administration set", () => {
  async function server(values: () => Promise<LimitValues>) {
    const app = Fastify();
    await registerRateLimit(app, {
      store: undefined,
      patience: patience(),
      prune: async () => undefined,
      values,
    });
    app.post("/api/client-errors", () => ({ ok: true }));
    await app.ready();
    return app;
  }
  const send = (app: Awaited<ReturnType<typeof server>>) =>
    app.inject({ method: "POST", url: "/api/client-errors" });

  it("is the one a request is held to", async () => {
    const app = await server(async () => ({ "rate.report": 5 }));
    for (let sent = 0; sent < 5; sent += 1) {
      expect((await send(app)).statusCode).toBe(200);
    }
    expect((await send(app)).statusCode).toBe(429);
    await app.close();
  });

  it("counts each request it refuses under its own name, and none it takes", async () => {
    const limited = async (limit: SettableLimitId) => {
      const counter = registry.getSingleMetric(
        "tableurdb_requests_limited_total",
      );
      const values = (await counter?.get())?.values ?? [];
      return values.find((value) => value.labels.limit === limit)?.value ?? 0;
    };
    const app = await server(async () => ({ "rate.report": 2 }));
    const before = await limited("rate.report");
    const appBefore = await limited("rate.app");
    for (let sent = 0; sent < 2; sent += 1) {
      expect((await send(app)).statusCode).toBe(200);
    }
    expect(await limited("rate.report")).toBe(before);
    expect((await send(app)).statusCode).toBe(429);
    expect((await send(app)).statusCode).toBe(429);
    expect(await limited("rate.report")).toBe(before + 2);
    expect(await limited("rate.app")).toBe(appBefore);
    await app.close();
  });

  it("leaves the limit as shipped when the settings cannot be read", async () => {
    const app = await server(async () => {
      throw new Error("settings unreadable");
    });
    for (let sent = 0; sent < RATE_LIMITS.report; sent += 1) {
      expect((await send(app)).statusCode).toBe(200);
    }
    expect((await send(app)).statusCode).toBe(429);
    await app.close();
  });
});

describe("an application's calls and people's sign-ins", () => {
  async function server() {
    const app = Fastify();
    await registerRateLimit(app);
    app.post("/oauth/token", () => ({ ok: true }));
    app.post("/trpc/auth.login", () => ({ ok: true }));
    await app.ready();
    return app;
  }

  it("lets a backend renew more grants than a person may sign in", async () => {
    const app = await server();
    try {
      for (let call = 0; call <= RATE_LIMITS.auth; call += 1) {
        const answer = await app.inject({
          method: "POST",
          url: "/oauth/token",
        });
        expect(answer.statusCode, `call ${String(call)}`).toBe(200);
      }
      // Those calls took nothing from the people behind the same address.
      const signIn = await app.inject({
        method: "POST",
        url: "/trpc/auth.login",
      });
      expect(signIn.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("still stops an address that goes past its own limit", async () => {
    const app = await server();
    try {
      for (let call = 0; call < RATE_LIMITS.oauth; call += 1) {
        await app.inject({ method: "POST", url: "/oauth/token" });
      }
      const past = await app.inject({ method: "POST", url: "/oauth/token" });
      expect(past.statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});

describe("the address a request is counted under", () => {
  it("is found for any address, and for none", () => {
    expect(countedAddress("203.0.113.7")).toBe("203.0.113.7");
    expect(countedAddress("2001:db8:1:2::1")).toBe("2001:db8:1:2::");
    expect(countedAddress("fe80::1%eth0")).toBe("fe80::");
    // What a proxy wrote that is no address is counted as it is.
    expect(countedAddress("unknown")).toBe("unknown");
    expect(countedAddress(undefined)).toBe("none");
    expect(countedAddress("")).toBe("none");
  });

  async function server() {
    const app = Fastify();
    await registerRateLimit(app);
    app.post("/trpc/auth.login", () => ({ ok: true }));
    await app.ready();
    const signIn = async (remoteAddress: string) =>
      (
        await app.inject({
          method: "POST",
          url: "/trpc/auth.login",
          remoteAddress,
        })
      ).statusCode;
    return { app, signIn };
  }

  it("is an IPv6 client's network: it may use another address each time", async () => {
    const { app, signIn } = await server();
    try {
      for (let sent = 1; sent <= RATE_LIMITS.auth; sent += 1) {
        expect(await signIn(`2001:db8:1:2::${sent.toString(16)}`)).toBe(200);
      }
      expect(await signIn("2001:db8:1:2:a:b:c:d")).toBe(429);
      expect(await signIn("2001:DB8:1:2::1")).toBe(429);
      // The network beside it is someone else.
      expect(await signIn("2001:db8:1:3::1")).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("is one IPv4 address, in either way of writing it", async () => {
    const { app, signIn } = await server();
    try {
      for (let sent = 1; sent <= RATE_LIMITS.auth; sent += 1) {
        const written = sent % 2 ? "203.0.113.7" : "::ffff:203.0.113.7";
        expect(await signIn(written)).toBe(200);
      }
      expect(await signIn("203.0.113.7")).toBe(429);
      expect(await signIn("::ffff:cb00:7107")).toBe(429);
      expect(await signIn("203.0.113.8")).toBe(200);
    } finally {
      await app.close();
    }
  });
});
