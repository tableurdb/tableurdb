import { createPrivateKey, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { Agent, request as httpRequest, type IncomingMessage } from "node:http";
import type { Http2SecureServer } from "node:http2";
import { get as httpsGet } from "node:https";
import { connect, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { issueAuthority, issueServer } from "./certificate.js";
import { createListener } from "./listener.js";
import { proxyInClear, type PlainProxy } from "./plain-proxy.js";

const authority = issueAuthority({
  commonName: "TableurDB test",
  names: ["localhost", "127.0.0.1"],
});
const issued = issueServer({
  names: ["localhost", "127.0.0.1"],
  authority: {
    cert: authority.cert,
    key: createPrivateKey(authority.key),
    publicKey: new X509Certificate(authority.cert).publicKey,
    commonName: "TableurDB test",
  },
});

const open: Array<{ close: () => void }> = [];
afterEach(() => {
  for (const one of open.splice(0)) one.close();
});

/** A listener that says what it received, and from where it may in clear. */
async function listening(
  declares: (address?: string) => boolean,
  settled?: PlainProxy,
) {
  const told: string[] = [];
  const received: string[] = [];
  const server: Http2SecureServer = createListener(
    { key: issued.key, cert: issued.cert + authority.cert },
    (request, response) => {
      let length = 0;
      request.on("data", (chunk: Buffer) => (length += chunk.length));
      request.on("end", () => {
        received.push(
          `${request.method} ${request.url} ${length} bytes, HTTP/${request.httpVersion}`,
        );
        response.end("served");
      });
    },
    { receivedMs: 200 },
    settled ?? {
      declares,
      redirected: (why, address) => told.push(`${why} ${address ?? ""}`),
    },
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  open.push(server);
  return {
    server,
    port: (server.address() as AddressInfo).port,
    told,
    received,
  };
}

/** What a proxy on this machine is answered for one request in clear. */
async function forwarded(
  port: number,
  input: { proto?: string; body?: Buffer; agent?: Agent } = {},
) {
  const request = httpRequest({
    host: "127.0.0.1",
    port,
    path: "/login?next=%2F",
    method: input.body ? "POST" : "GET",
    agent: input.agent,
    headers: {
      host: "grid.example.org",
      ...(input.proto === undefined
        ? {}
        : { "x-forwarded-proto": input.proto }),
    },
  });
  request.end(input.body);
  const [answer] = (await once(request, "response")) as [IncomingMessage];
  let body = "";
  for await (const chunk of answer) body += String(chunk);
  return {
    status: answer.statusCode,
    location: answer.headers.location,
    body,
  };
}

/** All that comes back on a connection once `sent` was written to it. */
async function exchanged(port: number, sent: string): Promise<string> {
  const socket: Socket = connect(port, "127.0.0.1");
  socket.write(sent);
  let text = "";
  for await (const chunk of socket) text += String(chunk);
  return text;
}

const redirected = {
  status: 308,
  location: "https://grid.example.org/login?next=%2F",
  body: "",
};
const UPGRADE = [
  "GET /ws HTTP/1.1",
  "Host: grid.example.org",
  "Connection: Upgrade",
  "Upgrade: websocket",
].join("\r\n");

describe("a declared proxy in clear", () => {
  it("is served what people asked it over HTTPS, a large body included", async () => {
    const { port, told, received } = await listening(() => true);
    const served = { status: 200, location: undefined, body: "served" };
    expect(await forwarded(port, { proto: "https" })).toEqual(served);
    const body = Buffer.alloc(3_000_000, "a");
    expect(await forwarded(port, { proto: "HTTPS", body })).toEqual(served);
    expect(received).toEqual([
      "GET /login?next=%2F 0 bytes, HTTP/1.1",
      "POST /login?next=%2F 3000000 bytes, HTTP/1.1",
    ]);
    expect(told).toEqual([]);
  });

  it("is redirected when it does not say so, or says otherwise", async () => {
    const { port, told } = await listening(() => true);
    for (const proto of [undefined, "http", "", "https, http", "wss"])
      expect(await forwarded(port, { proto }), String(proto)).toEqual(
        redirected,
      );
    expect(told).toEqual(Array(5).fill("unsaid 127.0.0.1"));
  });

  it("leaves HTTPS on the same port as it was", async () => {
    const { port, received } = await listening(() => true);
    const asked = httpsGet({
      host: "127.0.0.1",
      port,
      ca: authority.cert,
      servername: "localhost",
    });
    const [answer] = (await once(asked, "response")) as [IncomingMessage];
    let body = "";
    for await (const chunk of answer) body += String(chunk);
    expect(body).toBe("served");
    expect(received).toEqual(["GET / 0 bytes, HTTP/1.1"]);
  });

  it("has its sockets taken, when they were asked over HTTPS", async () => {
    const { server, port, told, received } = await listening(() => true);
    server.on("upgrade", (request: IncomingMessage, socket: Socket) => {
      received.push(`socket ${request.url ?? ""}`);
      socket.end("taken");
    });
    for (const proto of ["https", "wss"])
      expect(
        await exchanged(
          port,
          `${UPGRADE}\r\nX-Forwarded-Proto: ${proto}\r\n\r\n`,
        ),
        proto,
      ).toBe("taken");
    expect(received).toEqual(["socket /ws", "socket /ws"]);
    expect(await exchanged(port, `${UPGRADE}\r\n\r\n`)).toMatch(
      /^HTTP\/1\.1 308 .*\r\nLocation: https:\/\/grid\.example\.org\/ws\r\n/,
    );
    expect(told).toEqual(["unsaid 127.0.0.1"]);
  });

  it("has a request that never ends cut, as over HTTPS", async () => {
    const { port } = await listening(() => true);
    expect(
      await exchanged(
        port,
        "POST / HTTP/1.1\r\nHost: grid.example.org\r\nX-Forwarded-Proto: https\r\nContent-Length: 10\r\n\r\nhalf",
      ),
    ).toMatch(/^HTTP\/1\.1 408 /);
  });

  it("keeps no connection at rest open once the listener closes", async () => {
    const { server, port } = await listening(() => true);
    const agent = new Agent({ keepAlive: true });
    open.push({ close: () => agent.destroy() });
    await forwarded(port, { proto: "https", agent });
    expect(Object.values(agent.freeSockets).flat()).toHaveLength(1);
    const closed = once(server, "close");
    server.close();
    (
      server as unknown as { closeIdleConnections: () => void }
    ).closeIdleConnections();
    await closed;
  });
});

describe("anyone else in clear", () => {
  it("is redirected, whatever they say", async () => {
    const seen: Array<string | undefined> = [];
    const { port, told, received } = await listening((address) => {
      seen.push(address);
      return false;
    });
    // Someone who typed http:// is no proxy to tell of.
    expect(await forwarded(port)).toEqual(redirected);
    expect(told).toEqual([]);
    expect(await forwarded(port, { proto: "https" })).toEqual(redirected);
    expect(told).toEqual(["undeclared 127.0.0.1"]);
    expect(received).toEqual([]);
    expect(seen).toEqual(["127.0.0.1", "127.0.0.1"]);
  });
});

describe("the proxies the settings let forward in clear", () => {
  const settled = async (on: boolean, declared: readonly string[]) => {
    const log: string[] = [];
    const proxy = proxyInClear(
      { PROXY_ALLOW_PLAINTEXT: on, TRUSTED_PROXIES: declared },
      (address, message) => log.push(`${address ?? ""} ${message}`),
    );
    return { log, ...(await listening(() => false, proxy)) };
  };

  it("are those declared, where the option is on", async () => {
    const { port, log } = await settled(true, ["127.0.0.1"]);
    expect(await forwarded(port, { proto: "https" })).toMatchObject({
      status: 200,
    });
    expect(log).toEqual([]);
    expect(await forwarded(port)).toEqual(redirected);
    expect(log).toEqual([expect.stringContaining("X-Forwarded-Proto: https")]);
  });

  it("are none where it is off, and one that does is told which setting it lacks, once", async () => {
    for (const declared of [[], ["127.0.0.1"]]) {
      const { port, log, received } = await settled(false, declared);
      // A browser that typed the port's own address is no proxy.
      expect(await forwarded(port)).toEqual(redirected);
      expect(log).toEqual([]);
      for (let time = 0; time < 3; time++) {
        expect(await forwarded(port, { proto: "https" })).toEqual(redirected);
      }
      expect(log).toEqual([
        expect.stringMatching(
          /^127\.0\.0\.1 .*TABLEURDB_PROXY_ALLOW_PLAINTEXT=true/,
        ),
      ]);
      expect(received).toEqual([]);
    }
  });
});
