import { createPrivateKey, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { Agent, request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import { connect as connectHttp2 } from "node:http2";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { issueAuthority, issueServer } from "./certificate.js";
import { createListener } from "./listener.js";

const authority = issueAuthority({
  commonName: "TableurDB test",
  names: ["localhost"],
});
const issued = issueServer({
  names: ["localhost"],
  authority: {
    cert: authority.cert,
    key: createPrivateKey(authority.key),
    publicKey: new X509Certificate(authority.cert).publicKey,
    commonName: "TableurDB test",
  },
});

const leftovers: (() => void)[] = [];
afterEach(() => {
  for (const end of leftovers.splice(0)) end();
});

/** A listener, and the time it takes to close once told to. */
async function listening(
  handler: Parameters<typeof createListener>[1],
  waits: Parameters<typeof createListener>[2],
) {
  const server = createListener(
    { key: issued.key, cert: issued.cert + authority.cert },
    handler,
    waits,
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      const told = performance.now();
      await new Promise((resolve) => server.close(resolve));
      return performance.now() - told;
    },
  };
}

/**
 * The network between a client and the listener. Once `lost`, nothing goes
 * either way any more, and neither end is told that the other has left: a
 * computer asleep, or out of reach.
 */
async function network(to: number) {
  const links: [Socket, Socket][] = [];
  const relay = createServer({ allowHalfOpen: true }, (near) => {
    const far = connect({ port: to, host: "127.0.0.1", allowHalfOpen: true });
    for (const end of [near, far]) end.on("error", () => undefined);
    near.pipe(far);
    far.pipe(near);
    links.push([near, far]);
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const end = () => {
    for (const link of links) for (const socket of link) socket.destroy();
    relay.close();
  };
  leftovers.push(end);
  return {
    port: (relay.address() as AddressInfo).port,
    lost: () => {
      for (const [near, far] of links) {
        near.unpipe(far);
        far.unpipe(near);
      }
    },
  };
}

/** What a client reads of an answer, and whether it came whole. */
type Read = Promise<{ body: string; whole: boolean }>;

const clients: Record<string, (port: number) => { ask: () => Read }> = {
  "HTTP/2": (port) => {
    const session = connectHttp2(`https://localhost:${String(port)}`, {
      ca: authority.cert,
    });
    session.on("error", () => undefined);
    leftovers.push(() => {
      session.destroy();
    });
    return {
      ask: () =>
        new Promise((resolve) => {
          const stream = session.request({ ":path": "/" });
          let body = "";
          let whole = false;
          stream.setEncoding("utf8");
          stream.on("data", (part: string) => (body += part));
          stream.on("end", () => (whole = !stream.aborted));
          stream.on("error", () => undefined);
          stream.on("close", () => {
            resolve({ body, whole: whole && stream.rstCode === 0 });
          });
        }),
    };
  },
  "HTTP/1.1": (port) => {
    const agent = new Agent({ keepAlive: true, ca: authority.cert });
    leftovers.push(() => {
      agent.destroy();
    });
    return {
      ask: () =>
        new Promise((resolve) => {
          const asked = httpsRequest({ host: "localhost", port, agent });
          asked.on("error", () => {
            resolve({ body: "", whole: false });
          });
          asked.on("response", (answer: IncomingMessage) => {
            let body = "";
            answer.setEncoding("utf8");
            answer.on("data", (part: string) => (body += part));
            answer.on("error", () => undefined);
            answer.on("close", () => {
              resolve({ body, whole: answer.complete });
            });
          });
          asked.end();
        }),
    };
  },
};

describe.each(Object.keys(clients))(
  "a listener that closes, over %s",
  (protocol) => {
    const client = (port: number) => {
      const made = clients[protocol]?.(port);
      if (!made) throw new Error(protocol);
      return made;
    };

    it("waits for no computer that has stopped answering", async () => {
      const server = await listening(
        (_request, response) => {
          response.end("read");
        },
        { goodbyeMs: 100 },
      );
      const line = await network(server.port);
      const page = client(line.port);
      expect(await page.ask()).toEqual({ body: "read", whole: true });
      line.lost();
      expect(await server.close()).toBeLessThan(5_000);
    });

    it("lets what is under way end, longer than a goodbye", async () => {
      let asked: () => void = () => undefined;
      const begun = new Promise<void>((resolve) => (asked = resolve));
      const server = await listening(
        (_request, response) => {
          response.write("first, ");
          asked();
          setTimeout(() => response.end("then the rest"), 600);
        },
        { goodbyeMs: 50 },
      );
      const read = client(server.port).ask();
      await begun;
      await server.close();
      expect(await read).toEqual({
        body: "first, then the rest",
        whole: true,
      });
    });

    it("cuts an answer that never ends, once it was given its time", async () => {
      let asked: () => void = () => undefined;
      const begun = new Promise<void>((resolve) => (asked = resolve));
      const server = await listening(
        (_request, response) => {
          const events = setInterval(() => response.write("event\n"), 20);
          response.on("close", () => {
            clearInterval(events);
          });
          asked();
        },
        { goodbyeMs: 50, underWayMs: 500 },
      );
      const read = client(server.port).ask();
      await begun;
      const took = await server.close();
      expect(took).toBeGreaterThan(450);
      expect(took).toBeLessThan(5_000);
      const { body, whole } = await read;
      expect(body).toContain("event\nevent\n");
      expect(whole).toBe(false);
    });
  },
);
