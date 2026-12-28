import { createServer, type Server } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { S3Store } from "../files/s3.js";
import { HostList } from "../host-list.js";
import { downloadOutbound } from "./download.js";
import {
  closeLocalHttps,
  HOST,
  localHttps,
  loopbackLookup,
} from "./local-https.test-helpers.js";
import { goesThroughProxy, OutboundAgent, useOutboundProxy } from "./proxy.js";
import { outboundFailureText } from "./redact.js";
import { requestOutbound } from "./request.js";
import { assertOutboundTarget, type OutboundResolve } from "./target.js";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A name this side of the proxy knows nothing of, as a closed network has. */
const unknown: OutboundResolve = () =>
  Promise.reject(
    Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
  );
const unknownLookup: typeof loopbackLookup = (_host, _options, callback) => {
  callback(Object.assign(new Error("not found"), { code: "ENOTFOUND" }), "", 0);
};

const proxies: Server[] = [];
const open: Socket[] = [];

type Asked = { target: string | undefined; authorization: string | undefined };

/** A proxy that carries every tunnel to one local port, or answers `status`. */
async function localProxy(
  port: number,
  status = 200,
): Promise<{ url: URL; asked: Asked[] }> {
  const asked: Asked[] = [];
  const server = createServer((_request, response) => {
    response.writeHead(405).end();
  });
  server.on("connect", (request, client: Socket) => {
    open.push(client);
    asked.push({
      target: request.url,
      authorization: request.headers["proxy-authorization"],
    });
    if (status !== 200) {
      client.end(`HTTP/1.1 ${String(status)} No\r\n\r\n`);
      return;
    }
    const target = connect(port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection established\r\n\r\n");
      client.pipe(target).pipe(client);
    });
    open.push(target);
    target.on("error", () => client.destroy());
    client.on("error", () => target.destroy());
  });
  proxies.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port: at } = server.address() as AddressInfo;
  return { url: new URL(`http://127.0.0.1:${String(at)}`), asked };
}

const named = (url: URL, except = "") =>
  useOutboundProxy({
    url,
    except: new HostList("TABLEURDB_OUTBOUND_PROXY_EXCEPT", except),
  });

afterEach(() => {
  useOutboundProxy(null);
  for (const socket of open.splice(0)) socket.destroy();
  for (const server of proxies.splice(0)) server.close();
  closeLocalHttps();
  vi.useRealTimers();
});

describe("which calls go through the operator's proxy", () => {
  it("is none without one", () => {
    expect(goesThroughProxy("hooks.example.org")).toBe(false);
  });

  it("is every call but to what stands on this side of it", () => {
    named(
      new URL("http://proxy.example:3128"),
      "sso.example.org, *.corp.example",
    );
    expect(goesThroughProxy("hooks.example.org")).toBe(true);
    expect(goesThroughProxy("203.0.113.10")).toBe(true);
    // Left out by the operator.
    expect(goesThroughProxy("sso.example.org")).toBe(false);
    expect(goesThroughProxy("SSO.example.org")).toBe(false);
    expect(goesThroughProxy("files.corp.example")).toBe(false);
    expect(goesThroughProxy("files.corp.example.")).toBe(false);
    // A service of the stack, a private address, this machine.
    expect(goesThroughProxy("rustfs")).toBe(false);
    expect(goesThroughProxy("rustfs.")).toBe(false);
    expect(goesThroughProxy("10.1.2.3")).toBe(false);
    expect(goesThroughProxy("[fd12::1]")).toBe(false);
    expect(goesThroughProxy("169.254.169.254")).toBe(false);
  });
});

describe("a call through the proxy", () => {
  it("asks for the target by its name, speaks TLS with it, and keeps the tunnel", async () => {
    const { port, ca } = await localHttps((request, response) => {
      response.end(`${String(request.method)} ${String(request.headers.host)}`);
    });
    const { url, asked } = await localProxy(port);
    url.username = "grid";
    url.password = "p%40ss word";
    named(url);
    const call = {
      url: `https://${HOST}/a-secret-path`,
      method: "GET" as const,
      maxBytes: 1_000,
      ca,
      resolve: unknown,
      lookup: unknownLookup,
    };
    expect(await requestOutbound(call)).toMatchObject({
      status: 200,
      body: `GET ${HOST}`,
    });
    expect((await requestOutbound(call)).status).toBe(200);
    // Once for the two calls, and nothing of the address but the name.
    expect(asked).toEqual([
      {
        target: `${HOST}:443`,
        authorization: `Basic ${Buffer.from("grid:p@ss word").toString("base64")}`,
      },
    ]);
  });

  it("verifies the target's certificate inside the tunnel", async () => {
    const { port } = await localHttps((_request, response) => response.end());
    named((await localProxy(port)).url);
    const failed = await requestOutbound({
      url: `https://${HOST}/`,
      method: "GET",
      maxBytes: 10,
      resolve: unknown,
      lookup: unknownLookup,
    }).catch((error: unknown) => error);
    expect(outboundFailureText(failed)).toBe("TLS error");
  });

  it("says what the proxy answered, or that nobody reached it", async () => {
    const call = {
      url: `https://${HOST}/`,
      method: "GET" as const,
      maxBytes: 10,
      resolve: unknown,
      lookup: unknownLookup,
    };
    const { url } = await localProxy(1, 407);
    named(url);
    expect(
      outboundFailureText(
        await requestOutbound(call).catch((error: unknown) => error),
      ),
    ).toBe("HTTP 407 (proxy)");
    // A port nobody listens on any more.
    const gone = await localProxy(1);
    await new Promise((resolve) => proxies.pop()?.close(resolve));
    named(gone.url);
    expect(
      outboundFailureText(
        await requestOutbound(call).catch((error: unknown) => error),
      ),
    ).toBe("Proxy unreachable");
  });

  it("gives up a proxy that never answers, within the call's own time", async () => {
    const silent = createServer();
    silent.on("connect", (_request, client: Socket) => open.push(client));
    proxies.push(silent);
    await new Promise<void>((resolve) =>
      silent.listen(0, "127.0.0.1", resolve),
    );
    const { port } = silent.address() as AddressInfo;
    named(new URL(`http://127.0.0.1:${String(port)}`));
    const failed = await requestOutbound({
      url: `https://${HOST}/`,
      method: "GET",
      maxBytes: 10,
      timeoutMs: 300,
      resolve: unknown,
      lookup: unknownLookup,
    }).catch((error: unknown) => error);
    expect(outboundFailureText(failed)).toBe("Timeout");
  });

  it("goes straight to a host left out", async () => {
    const { port, ca } = await localHttps((_request, response) =>
      response.end("straight"),
    );
    const { url, asked } = await localProxy(port);
    named(url, HOST);
    const answer = await requestOutbound({
      url: `https://${HOST}:${String(port)}/`,
      method: "GET",
      maxBytes: 100,
      ca,
      resolve: () => Promise.resolve([{ address: "203.0.113.10", family: 4 }]),
      lookup: loopbackLookup,
    });
    expect(answer.body).toBe("straight");
    expect(asked).toEqual([]);
  });

  it("carries a download, and the calls of the object store's client", async () => {
    const stored: string[] = [];
    const { port, ca } = await localHttps((request, response) => {
      stored.push(`${String(request.method)} ${String(request.url)}`);
      request.resume();
      request.on("end", () => response.end("a,b\n1,2\n"));
    });
    const { url, asked } = await localProxy(port);
    named(url);
    const folder = await mkdtemp(join(tmpdir(), "through-proxy-"));
    const path = join(folder, "file.csv");
    await downloadOutbound({
      url: `https://${HOST}/file.csv`,
      path,
      maxBytes: 1_000,
      timeoutMs: 5_000,
      ca,
      resolve: unknown,
      lookup: unknownLookup,
    });
    expect(await readFile(path, "utf8")).toBe("a,b\n1,2\n");
    const store = new S3Store({
      endpoint: `https://${HOST}`,
      region: "region-1",
      credentials: { accessKey: "example", secretKey: "example-secret" },
      bucket: "files",
      tlsCa: ca,
    });
    // Large enough for the client to ask the store to go on first.
    const key = "att00000000000000000000";
    await store.put(key, Buffer.alloc(3_000_000), "text/plain");
    expect(stored).toEqual([
      "GET /file.csv",
      expect.stringMatching(/^PUT \/files\/att0+/),
    ]);
    expect(asked.map((one) => one.target)).toEqual([
      `${HOST}:443`,
      `${HOST}:443`,
    ]);
  });
});

describe("the check of a target the proxy would reach", () => {
  const check = (host: string, resolve: OutboundResolve, direct = false) =>
    assertOutboundTarget(`https://${host}/`, {
      allowPrivate: false,
      resolve,
      direct,
    }).then(
      () => "taken",
      () => "refused",
    );
  const at = (address: string) => () =>
    Promise.resolve([{ address, family: 4 }]);

  it("refuses a name this side knows as private, and leaves the rest to the proxy", async () => {
    named(new URL("http://proxy.example:3128"));
    expect(await check("wiki.example.org", at("10.0.0.5"))).toBe("refused");
    expect(await check("meta.example.org", at("169.254.169.254"))).toBe(
      "refused",
    );
    expect(await check("10.0.0.5", unknown)).toBe("refused");
    expect(await check("localhost", unknown)).toBe("refused");
    expect(await check("db.internal", unknown)).toBe("refused");
    // The dot that may end a name changes nothing of what it names.
    for (const name of ["localhost.", "app.localhost.", "db.internal."]) {
      expect(await check(name, unknown), name).toBe("refused");
    }
    expect(await check("one.example.org", at("203.0.113.10"))).toBe("taken");
    expect(await check("two.example.org", unknown)).toBe("taken");
    // A connection that never takes the proxy is told as without one.
    expect(await check("three.example.org", unknown, true)).toBe("refused");
    useOutboundProxy(null);
    expect(await check("four.example.org", unknown)).toBe("refused");
  });

  it("does not wait for a lookup nobody answers, nor ask it again at once", async () => {
    named(new URL("http://proxy.example:3128"));
    vi.useFakeTimers();
    const silent = vi.fn<OutboundResolve>(() => new Promise(() => undefined));
    const first = check("slow.example.org", silent);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await first).toBe("taken");
    expect(await check("slow.example.org", silent)).toBe("taken");
    expect(silent).toHaveBeenCalledOnce();
    // Later it is asked again: the name may have come to be known here.
    vi.setSystemTime(Date.now() + 61_000);
    expect(await check("slow.example.org", at("10.0.0.5"))).toBe("refused");
  });

  it("holds at the connection too, for a name that came to be private", async () => {
    const { port } = await localHttps((_request, response) => response.end());
    const { url, asked } = await localProxy(port);
    named(url);
    const failed = await requestOutbound({
      url: "https://rebound.example.org/",
      method: "GET",
      maxBytes: 10,
      resolve: at("203.0.113.10"),
      lookup: (_host, _options, callback) => {
        callback(Object.assign(new Error("no"), { code: "EBLOCKED" }), "", 0);
      },
    }).catch((error: unknown) => error);
    expect(outboundFailureText(failed)).toBe("Blocked target");
    expect(asked).toEqual([]);
  });
});

it("leaves an agent with no proxy as Node's own", async () => {
  const { port, ca } = await localHttps((_request, response) =>
    response.end("ok"),
  );
  const agent = new OutboundAgent({ ca, lookup: loopbackLookup });
  const answer = await requestOutbound({
    url: `https://${HOST}:${String(port)}/`,
    method: "GET",
    maxBytes: 10,
    agent,
    lookup: loopbackLookup,
    resolve: () => Promise.resolve([{ address: "203.0.113.10", family: 4 }]),
  });
  agent.destroy();
  expect(answer.body).toBe("ok");
});
