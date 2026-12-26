import { createPrivateKey, X509Certificate } from "node:crypto";
import { once } from "node:events";
import {
  type AddressInfo,
  connect as connectPlain,
  type Socket,
} from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { CLIENT_RENEG_LIMIT, connect } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { issueAuthority, issueServer } from "./certificate.js";
import { createListener } from "./listener.js";
import { refuseRequest } from "./refused-request.js";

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

const open: Array<() => void> = [];
afterEach(() => {
  for (const close of open.splice(0)) close();
});

async function listening(leftMs?: number): Promise<number> {
  const server = createListener(
    { key: issued.key, cert: issued.cert + authority.cert },
    (_request, response) => {
      response.end("served");
    },
    {},
    { declares: () => true },
  );
  server.on("clientError", (error: Error, socket: Socket) => {
    refuseRequest(error, socket, leftMs);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  open.push(() => {
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

/**
 * A connection as a browser's, over HTTPS, or a proxy's, in clear. One that
 * holds on goes on writing once the server has said its last word.
 */
const connections = {
  "over HTTPS": (port: number, holdsOn = false) =>
    connect({
      host: "127.0.0.1",
      port,
      ca: authority.cert,
      servername: "localhost",
      // Node's own option, which its types leave out.
      ...{ allowHalfOpen: holdsOn },
    }),
  "in clear, from a proxy": (port: number, holdsOn = false) =>
    connectPlain({ host: "127.0.0.1", port, allowHalfOpen: holdsOn }),
};
const LONG = `GET /?filter=${"0".repeat(20_000)}`;

describe.each(Object.entries(connections))(
  "a request the server cannot read, %s",
  (_name, connected) => {
    it("is answered, though its client writes on before it reads", async () => {
      const client = connected(await listening());
      open.push(() => client.destroy());
      client.write(LONG);
      // Refused by now; what follows would reset a connection closed.
      await pause(50);
      client.write("0".repeat(100_000));
      await pause(50);
      client.write(" HTTP/1.1\r\nHost: grid.example.org\r\n\r\n");
      await pause(50);
      let answer = "";
      for await (const chunk of client) answer += String(chunk);
      expect(answer).toMatch(
        /^HTTP\/1\.1 431 Request Header Fields Too Large\r\n/,
      );
      expect(answer).toContain("\r\nConnection: close\r\n");
      expect(answer.match(/HTTP\/1\.1 /g)).toHaveLength(1);
      expect(JSON.parse(answer.split("\r\n\r\n")[1] ?? "")).toEqual({
        error: "Request Header Fields Too Large",
        message: "Exceeded maximum allowed HTTP header size",
        statusCode: 431,
      });
    });

    it("is cut when it never ends", async () => {
      const client = connected(await listening(100), true);
      open.push(() => client.destroy());
      // Cut, its next word fails: an error, then the end.
      client.on("error", () => undefined);
      let answer = "";
      client.on("data", (chunk: Buffer) => {
        answer += String(chunk);
      });
      const closed = new Promise((resolve) => client.on("close", resolve));
      client.write(LONG);
      const more = setInterval(() => client.write("0".repeat(100)), 10);
      open.push(() => {
        clearInterval(more);
      });
      await closed;
      expect(answer).toMatch(/^HTTP\/1\.1 431 /);
    });

    it("is told it is not HTTP, and one that is, is served", async () => {
      const port = await listening();
      const said = async (text: string): Promise<string> => {
        const client = connected(port);
        open.push(() => client.destroy());
        client.write(text);
        let answer = "";
        for await (const chunk of client) answer += String(chunk);
        return answer;
      };
      expect(await said("not http at all\r\n\r\n")).toMatch(
        /^HTTP\/1\.1 400 Bad Request\r\n/,
      );
      expect(
        await said(
          "GET / HTTP/1.1\r\nHost: grid.example.org\r\nX-Forwarded-Proto: https\r\nConnection: close\r\n\r\n",
        ),
      ).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    });
  },
);

it("cuts at once a connection that starts its TLS session over and over", async () => {
  const client = connect({
    host: "127.0.0.1",
    port: await listening(),
    ca: authority.cert,
    servername: "localhost",
    // The last version that lets a client ask for it.
    maxVersion: "TLSv1.2",
  });
  open.push(() => client.destroy());
  await once(client, "secureConnect");
  client.resume();
  let times = 0;
  const again = () => {
    client.renegotiate({}, (error) => {
      if (error || client.destroyed) return;
      times += 1;
      // Past any limit: a connection held to none ends here.
      if (times < 4 * CLIENT_RENEG_LIMIT) again();
      else client.destroy();
    });
  };
  again();
  await once(client, "close");
  expect(times).toBe(CLIENT_RENEG_LIMIT);
});
