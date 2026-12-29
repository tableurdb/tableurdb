import { Agent } from "node:https";
import { connect as tlsConnect, type ConnectionOptions } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "@tableurdb/core";
import {
  closeLocalHttps,
  HOST,
  localHttps,
  pinAgent,
  privateAddress,
  publicLookup,
  resolvePublic,
} from "./local-https.test-helpers.js";
import {
  outboundFailureText,
  redactSecrets,
  secretsOut,
  secretStrings,
} from "./redact.js";
import {
  OUTBOUND_TIMEOUT_MS,
  lookupAddresses,
  outboundLookup,
  requestOutbound,
} from "./request.js";

afterEach(closeLocalHttps);

function callTo(
  port: number,
  ca: string,
  path: string,
  extras: Partial<Parameters<typeof requestOutbound>[0]> = {},
) {
  return requestOutbound({
    url: `https://${HOST}:${String(port)}${path}`,
    method: "GET",
    maxBytes: 1_024,
    resolve: resolvePublic,
    lookup: publicLookup,
    agent: pinAgent(port, ca),
    ca,
    ...extras,
  });
}

describe("outboundLookup blocks what the socket would reach", () => {
  it("refuses a name that resolves to a private address at connect time", async () => {
    const error = await new Promise<unknown>((resolve) => {
      outboundLookup(false)("localhost", { all: true }, (failure) =>
        resolve(failure),
      );
    });
    expect(error).toBeInstanceOf(Error);
    expect(outboundFailureText(error)).toBe("Blocked target");
  });

  it("tells a secret whose key is gone from a network that failed", () => {
    expect(outboundFailureText(new AppError("sealed_unreadable"))).toBe(
      "Sealed with a lost key",
    );
    expect(outboundFailureText(new AppError("internal_error"))).toBe(
      "Network error",
    );
  });
});

describe("requestOutbound security", () => {
  it("refuses private and reserved targets before connecting", async () => {
    for (const target of [
      "https://10.0.0.1/",
      "https://localhost/",
      "https://[::1]/",
      "https://169.254.169.254/latest/meta-data/",
      "http://example.org/",
      "https://user:pass@example.org/",
      "https://service.internal/",
    ]) {
      await expect(
        requestOutbound({
          url: target,
          method: "GET",
          maxBytes: 1_000,
        }),
        target,
      ).rejects.toMatchObject({ code: "invalid_outbound_target" });
    }
  });

  it("blocks DNS rebinding: public at assert, private at connect", async () => {
    await expect(
      requestOutbound({
        url: `https://${HOST}/hook`,
        method: "POST",
        body: "{}",
        maxBytes: 1_000,
        resolve: resolvePublic,
        lookup: lookupAddresses([{ address: "10.0.0.1", family: 4 }], false),
      }),
    ).rejects.toMatchObject({ code: "EBLOCKED" });
  });

  it("hands a socket a call opened into a private network to no call that refuses one", async () => {
    const address = privateAddress();
    const { port, ca } = await localHttps(
      (_request, response) => {
        response.writeHead(200);
        response.end("ok");
      },
      [HOST],
      address,
    );
    const call = (allowPrivate: boolean) =>
      requestOutbound({
        url: `https://${HOST}:${String(port)}/ok`,
        method: "GET",
        maxBytes: 1_024,
        ca,
        allowPrivate,
        resolve: resolvePublic,
        // Asked only when a socket is made.
        lookup: lookupAddresses([{ address, family: 4 }], allowPrivate),
      });
    // Kept open for the next call that allows it.
    await expect(call(true)).resolves.toMatchObject({ status: 200 });
    await expect(call(true)).resolves.toMatchObject({ status: 200 });
    await expect(call(false)).rejects.toMatchObject({ code: "EBLOCKED" });
  });

  it("blocks DNS rebinding to IPv6 loopback at connect time", async () => {
    await expect(
      requestOutbound({
        url: `https://${HOST}/hook`,
        method: "GET",
        maxBytes: 1_000,
        resolve: resolvePublic,
        lookup: lookupAddresses([{ address: "::1", family: 6 }], false),
      }),
    ).rejects.toMatchObject({ code: "EBLOCKED" });
  });

  it("does not follow a redirect to another origin", async () => {
    const { port, ca } = await localHttps((_request, response) => {
      response.writeHead(302, {
        Location: "https://attacker.example/steal",
      });
      response.end("moved");
    });
    const answer = await callTo(port, ca, "/start");
    expect(answer.status).toBe(302);
    expect(answer.body).toBe("moved");
  });

  it("follows one redirect on the same origin, then stops", async () => {
    let hits = 0;
    const { port, ca } = await localHttps((request, response) => {
      hits += 1;
      if (request.url === "/start") {
        response.writeHead(302, { Location: "/final" });
        response.end("go");
        return;
      }
      if (request.url === "/final") {
        response.writeHead(302, { Location: "/again" });
        response.end("second");
        return;
      }
      response.writeHead(200);
      response.end("too far");
    });
    const answer = await callTo(port, ca, "/start");
    expect(answer.status).toBe(302);
    expect(answer.body).toBe("second");
    expect(hits).toBe(2);

    // Nor the first, for a caller to whom the address says who speaks.
    const told = await callTo(port, ca, "/start", { followRedirect: false });
    expect(told.status).toBe(302);
    expect(told.body).toBe("go");
    expect(hits).toBe(3);
  });

  it("does not turn a POST into a GET: a 302 answers as the failure it is", async () => {
    let hits = 0;
    const { port, ca } = await localHttps((request, response) => {
      hits += 1;
      if (request.url === "/hook") {
        response.writeHead(302, { Location: "/landing" });
        response.end("moved");
        return;
      }
      response.writeHead(200);
      response.end("a page, not the delivery");
    });
    const answer = await callTo(port, ca, "/hook", {
      method: "POST",
      body: '{"event":"x"}',
    });
    expect(answer.status).toBe(302);
    expect(hits).toBe(1);
  });

  it("follows a 307 on the same origin with the method and the body", async () => {
    const seen: Array<{ method?: string; url?: string; body: string }> = [];
    const { port, ca } = await localHttps((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      request.on("end", () => {
        seen.push({ method: request.method, url: request.url, body });
        if (request.url === "/hook") {
          response.writeHead(307, { Location: "/hook/v2" });
          response.end();
          return;
        }
        response.writeHead(204);
        response.end();
      });
    });
    const answer = await callTo(port, ca, "/hook", {
      method: "POST",
      body: '{"event":"x"}',
    });
    expect(answer.status).toBe(204);
    expect(seen).toEqual([
      { method: "POST", url: "/hook", body: '{"event":"x"}' },
      { method: "POST", url: "/hook/v2", body: '{"event":"x"}' },
    ]);
  });

  it("sends an accented header the same, with a body or without", async () => {
    const seen: unknown[] = [];
    const { port, ca } = await localHttps((request, response) => {
      seen.push(request.headers["x-team"]);
      request.resume();
      response.writeHead(204).end();
    });
    const headers = { "x-team": "Équipe été" };
    await callTo(port, ca, "/hook", { method: "GET", headers });
    await callTo(port, ca, "/hook", { method: "POST", headers, body: "é" });
    expect(seen).toEqual(["Équipe été", "Équipe été"]);
  });

  it("refuses a same-origin redirect whose path resolves to a blocked host", async () => {
    // Location is absolute to metadata; same-origin check fails first.
    const { port, ca } = await localHttps((_request, response) => {
      response.writeHead(302, {
        Location: "https://169.254.169.254/latest",
      });
      response.end("no");
    });
    const answer = await callTo(port, ca, "/start");
    expect(answer.status).toBe(302);
  });

  it("refuses an answer larger than maxBytes", async () => {
    const { port, ca } = await localHttps((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("x".repeat(2_000));
    });
    await expect(callTo(port, ca, "/", { maxBytes: 100 })).rejects.toThrow(
      "Answer too large",
    );
  });

  it("cuts a longer answer where asked, and keeps its status", async () => {
    const { port, ca } = await localHttps((_request, response) => {
      response.writeHead(500, { "content-type": "text/plain" });
      response.end("y".repeat(5_000));
    });
    const answer = await callTo(port, ca, "/", {
      maxBytes: 100,
      tooLarge: "cut",
    });
    expect(answer.status).toBe(500);
    expect(answer.body).toBe("y".repeat(100));
    expect(answer.cut).toBe(true);
    const whole = await callTo(port, ca, "/", {
      maxBytes: 5_000,
      tooLarge: "cut",
    });
    expect(whole.cut).toBeUndefined();
    const bare = await callTo(port, ca, "/", { maxBytes: 0, tooLarge: "cut" });
    expect(bare).toMatchObject({ status: 500, body: "" });
  });

  it("times out a slow answer", async () => {
    const { port, ca } = await localHttps((_request, _response) => {
      // Never ends: the client must cut it.
    });
    const started = Date.now();
    await expect(callTo(port, ca, "/", { timeoutMs: 200 })).rejects.toThrow(
      "Timeout",
    );
    expect(Date.now() - started).toBeLessThan(OUTBOUND_TIMEOUT_MS);
  });

  it("counts a slow lookup in the call's time", async () => {
    const started = Date.now();
    await expect(
      requestOutbound({
        url: `https://${HOST}/`,
        method: "GET",
        maxBytes: 1_024,
        // A name server that never answers.
        resolve: () => new Promise(() => undefined),
        timeoutMs: 200,
      }),
    ).rejects.toThrow("Timeout");
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("gives a redirect what is left of the call's time, not a time of its own", async () => {
    const { port, ca } = await localHttps((request, response) => {
      // Each answer takes most of the call's time: two of them are over it.
      setTimeout(() => {
        if (request.url === "/start") {
          response.writeHead(307, { Location: "/final" });
          response.end();
          return;
        }
        response.writeHead(200);
        response.end("arrived");
      }, 300);
    });
    await expect(
      callTo(port, ca, "/start", { timeoutMs: 450 }),
    ).rejects.toThrow("Timeout");
    // Its twin, with time for both: the redirect is followed.
    expect((await callTo(port, ca, "/start", { timeoutMs: 2_000 })).body).toBe(
      "arrived",
    );
  });

  it("reaches an address by the address its certificate names", async () => {
    const { port, ca } = await localHttps(
      (_request, response) => {
        response.writeHead(200);
        response.end("ok");
      },
      ["127.0.0.1"],
    );
    // The socket is opened with the request's TLS options, as Node's own
    // is: given an address as its name, it refuses before it connects.
    const agent = new Agent({ ca, maxCachedSessions: 0 });
    agent.createConnection = ({ path: _path, ...options }) =>
      tlsConnect({ ...options, host: "127.0.0.1", port } as ConnectionOptions);
    const answer = await requestOutbound({
      url: `https://203.0.113.10:${String(port)}/ok`,
      method: "POST",
      body: "{}",
      maxBytes: 1_024,
      agent,
      ca,
    });
    expect(answer).toMatchObject({ status: 200, body: "ok" });
  });

  it("returns a successful answer under the limit", async () => {
    const { port, ca } = await localHttps((_request, response) => {
      response.writeHead(200, { "x-test": "ok" });
      response.end('{"ok":true}');
    });
    const answer = await callTo(port, ca, "/ok", {
      method: "POST",
      body: "{}",
    });
    expect(answer).toMatchObject({
      status: 200,
      body: '{"ok":true}',
      headers: expect.objectContaining({ "x-test": "ok" }),
    });
  });
});

describe("secrets kept out of what is stored", () => {
  it("collects long strings as secrets and redacts them", () => {
    const secrets = secretStrings({
      token: "super-secret-token",
      nested: { key: "abcdefgh" },
      short: "abc",
    });
    expect(secrets).toEqual(
      expect.arrayContaining(["super-secret-token", "abcdefgh"]),
    );
    expect(secrets).not.toContain("abc");
    expect(
      redactSecrets("got super-secret-token back", ["super-secret-token"]),
    ).toBe("got •••• back");
    // One that starts another does not leave the other's end.
    expect(
      redactSecrets("got token-one-and-two", [
        "token-one",
        "token-one-and-two",
      ]),
    ).toBe("got ••••");
  });

  it.each([
    ["as it is", 'k/3+y"-desk'],
    ["in JSON", String.raw`k/3+y\"-desk`],
    ["in JSON, its slashes marked", String.raw`k\/3+y\"-desk`],
    ["in an address", "k%2F3%2By%22-desk"],
    ["in an address, in lower case", "k%2f3%2by%22-desk"],
    ["in an address, its slashes left", "k/3%2By%22-desk"],
  ])("takes a secret out of an answer that writes it %s", (_how, written) => {
    const out = secretsOut(['k/3+y"-desk', "1234"]);
    expect(out(`sent: ${written}, at 12345`)).toBe("sent: ••••, at 12345");
    // A short one goes where it is all there is.
    expect(out("1234")).toBe("••••");
  });

  it("names failures without quoting an address", () => {
    expect(outboundFailureText(new AppError("invalid_outbound_target"))).toBe(
      "Blocked target",
    );
    expect(outboundFailureText(new Error("Timeout"))).toBe("Timeout");
    expect(outboundFailureText(new Error("Answer too large"))).toBe(
      "Answer too large",
    );
    expect(
      outboundFailureText(
        Object.assign(new Error("x"), { code: "ECONNREFUSED" }),
      ),
    ).toBe("Connection refused");
    expect(outboundFailureText(new Error("socket hang up at 10.0.0.3"))).toBe(
      "Network error",
    );
  });
});
