import { createPrivateKey, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { get as httpGet } from "node:http";
import { connect as connectHttp2, constants } from "node:http2";
import { get as httpsGet, request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { type ConnectionOptions, connect } from "node:tls";
import { ceilingOf } from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cutIdleUpload } from "../upload-slots.js";
import { issueAuthority, issueServer } from "./certificate.js";
import {
  createListener,
  listeningText,
  plainResponse,
  serveCertificate,
} from "./listener.js";

describe("plainResponse", () => {
  it("redirects to the same host and path over HTTPS", () => {
    expect(
      plainResponse("GET /bases/1?view=2 HTTP/1.1\r\nHost: grid.lan:3000"),
    ).toContain("Location: https://grid.lan:3000/bases/1?view=2\r\n");
    expect(plainResponse("GET / HTTP/1.1\r\nhost: [::1]:3000")).toContain(
      "Location: https://[::1]:3000/\r\n",
    );
  });

  it("refuses a request that names no valid host or target", () => {
    for (const head of [
      "GET / HTTP/1.1",
      "GET / HTTP/1.1\r\nHost: evil.example/x",
      "GET / HTTP/1.1\r\nHost: a b",
      "GET http://other/ HTTP/1.1\r\nHost: grid.lan",
    ]) {
      expect(plainResponse(head), head).toMatch(/^HTTP\/1\.1 400 /);
    }
  });
});

describe("listeningText", () => {
  it("says the port speaks HTTPS, which the framework does not know", () => {
    expect(listeningText("http://127.0.0.1:4000")).toBe(
      "Server listening at https://127.0.0.1:4000",
    );
    expect(listeningText("http://[::1]:4000")).toBe(
      "Server listening at https://[::1]:4000",
    );
  });

  it("leaves an address that says https as it is", () => {
    expect(listeningText("https://10.0.0.5:4000")).toBe(
      "Server listening at https://10.0.0.5:4000",
    );
  });
});

describe("one port, HTTPS only", () => {
  const authority = issueAuthority({
    commonName: "TableurDB test",
    names: ["localhost", "127.0.0.1"],
  });
  const ca = new X509Certificate(authority.cert);
  const issued = issueServer({
    names: ["localhost", "127.0.0.1"],
    authority: {
      cert: authority.cert,
      key: createPrivateKey(authority.key),
      publicKey: ca.publicKey,
      commonName: "TableurDB test",
    },
  });
  const chain = { key: issued.key, cert: issued.cert + authority.cert };
  const server = createListener(chain, (request, response) => {
    response.end(`secure, over HTTP/${request.httpVersion}`);
  });
  let port = 0;

  beforeAll(async () => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
  });

  it("answers plain HTTP with a redirect and nothing else", async () => {
    const response = await new Promise<{
      status?: number;
      location?: string;
      body: string;
    }>((resolve, reject) => {
      httpGet(`http://127.0.0.1:${String(port)}/login?next=%2F`, (answer) => {
        let body = "";
        answer.on("data", (chunk: Buffer) => (body += chunk.toString()));
        answer.on("end", () => {
          resolve({
            status: answer.statusCode,
            location: answer.headers.location,
            body,
          });
        });
      }).on("error", reject);
    });
    expect(response).toEqual({
      status: 308,
      location: `https://127.0.0.1:${String(port)}/login?next=%2F`,
      body: "",
    });
  });

  it("serves HTTPS on the same port, trusted through the authority", async () => {
    const body = await new Promise<string>((resolve, reject) => {
      httpsGet(
        {
          host: "127.0.0.1",
          port,
          path: "/",
          ca: authority.cert,
          servername: "localhost",
        },
        (answer) => {
          let text = "";
          answer.on("data", (chunk: Buffer) => (text += chunk.toString()));
          answer.on("end", () => resolve(text));
        },
      ).on("error", reject);
    });
    expect(body).toBe("secure, over HTTP/1.1");
  });

  /** An HTTP/2 connection to a listener, trusted through the authority. */
  const connected = async (to: number) => {
    const session = connectHttp2(`https://localhost:${String(to)}`, {
      ca: authority.cert,
    });
    await once(session, "remoteSettings");
    return session;
  };

  it("speaks HTTP/2 on the same port to a client that offers it", async () => {
    const session = await connected(port);
    const stream = session.request({ ":path": "/" });
    let body = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => (body += chunk));
    await once(stream, "end");
    expect(body).toBe("secure, over HTTP/2.0");
    expect(session.alpnProtocol).toBe("h2");
    // What the connection may hold at once: the rest wait their turn.
    expect(session.remoteSettings.maxConcurrentStreams).toBe(
      ceilingOf("connections.requests_at_once"),
    );
    session.close();
  });

  it("answers the other requests of a connection that holds a heavy answer", async () => {
    const heavy = createListener(chain, (request, response) => {
      response.end(
        request.url === "/heavy" ? Buffer.alloc(24 * 1024 * 1024) : "small",
      );
    });
    heavy.listen(0, "127.0.0.1");
    await once(heavy, "listening");
    const session = await connected((heavy.address() as AddressInfo).port);
    try {
      // Asked for and not read, as on a line that brings it slowly.
      const held = session.request({ ":path": "/heavy" });
      await once(held, "response");
      for (let asked = 0; asked < 3; asked += 1) {
        const stream = session.request({ ":path": "/small" });
        let body = "";
        stream.setEncoding("utf8");
        stream.on("data", (chunk: string) => (body += chunk));
        await once(stream, "end");
        expect(body).toBe("small");
      }
    } finally {
      session.destroy();
      heavy.close();
    }
  });

  describe("a request not received whole in time", () => {
    const RECEIVED_MS = 150;
    // Answers what it received, well after the time a request is given.
    const patient = createListener(
      chain,
      (request, response) => {
        const answer = (text: string): void => {
          setTimeout(() => response.end(text), 2 * RECEIVED_MS);
        };
        // As the application does: a request with no body is not read.
        if (request.method === "GET") {
          answer("received nothing");
          return;
        }
        // Received, and left unread while its answer is made.
        if (request.url === "/unread") {
          answer("left unread");
          return;
        }
        // A file: held to its silence, not to the time a request is given.
        if (request.url === "/file") cutIdleUpload(request, response, 1_000);
        let received = "";
        request.setEncoding("utf8");
        request.on("data", (chunk: string) => (received += chunk));
        request.on("end", () => {
          answer(`received ${received}`);
        });
      },
      { receivedMs: RECEIVED_MS },
    );
    let at = 0;

    beforeAll(async () => {
      patient.listen(0, "127.0.0.1");
      await once(patient, "listening");
      at = (patient.address() as AddressInfo).port;
    });
    afterAll(() => {
      patient.close();
    });

    type Sent = {
      write: (part: string) => unknown;
      end: (part?: string) => unknown;
      /** Its status and body, or "cut" when the request was reset. */
      answer: Promise<string>;
    };

    /** One way to send a request, and how to close it. */
    const protocols: Record<
      string,
      () => Promise<{
        send: (path: string, method?: string) => Sent;
        close: () => void;
      }>
    > = {
      "HTTP/2": async () => {
        const session = await connected(at);
        return {
          send: (path, method = "POST") => {
            const stream = session.request(
              { ":path": path, ":method": method },
              { endStream: method === "GET" },
            );
            let status = 0;
            let body = "";
            stream.setEncoding("utf8");
            stream.on("response", (headers) => {
              status = Number(headers[":status"]);
            });
            stream.on("data", (chunk: string) => (body += chunk));
            stream.on("error", () => undefined);
            const answer = new Promise<string>((resolve) => {
              stream.on("close", () => {
                resolve(
                  stream.rstCode === constants.NGHTTP2_CANCEL
                    ? "cut"
                    : `${String(status)} ${body}`,
                );
              });
            });
            return {
              write: (part) => stream.write(part),
              end: (part) => stream.end(part),
              answer,
            };
          },
          close: () => {
            session.close();
          },
        };
      },
      // A connection for each request, as a client without HTTP/2 has.
      "HTTP/1.1": () =>
        Promise.resolve({
          send: (path, method = "POST") => {
            const request = httpsRequest({
              host: "127.0.0.1",
              port: at,
              path,
              method,
              ca: authority.cert,
              servername: "localhost",
              agent: false,
            });
            const answer = new Promise<string>((resolve) => {
              request.on("error", () => {
                resolve("cut");
              });
              request.on("response", (response) => {
                let body = "";
                response.setEncoding("utf8");
                response.on("data", (chunk: string) => (body += chunk));
                response.on("end", () => {
                  resolve(`${String(response.statusCode)} ${body}`);
                });
              });
            });
            if (method === "GET") request.end();
            return {
              write: (part) => request.write(part),
              end: (part) => request.end(part),
              answer,
            };
          },
          close: () => undefined,
        }),
    };

    it("counts by itself: HTTP/1.1's own clock, which lets no request off, is off", () => {
      expect(patient).toMatchObject({ requestTimeout: 0 });
    });

    describe.each(Object.keys(protocols))("over %s", (protocol) => {
      const cut = protocol === "HTTP/2" ? "cut" : "408 ";

      it("is cut, and nothing else is", async () => {
        const client = await protocols[protocol]?.();
        if (!client) throw new Error(protocol);
        try {
          // A body that starts and never ends.
          const stalled = client.send("/");
          stalled.write("half");
          const sent = Date.now();
          expect(await stalled.answer).toBe(cut);
          expect(Date.now() - sent).toBeGreaterThanOrEqual(RECEIVED_MS - 20);
          // What was received in time, whatever its answer takes: a whole
          // body, one its handler does not read, a request with none.
          const whole = client.send("/");
          whole.end("whole");
          const unread = client.send("/unread");
          unread.end("whole");
          const bare = client.send("/", "GET");
          expect(
            await Promise.all([whole.answer, unread.answer, bare.answer]),
          ).toEqual([
            "200 received whole",
            "200 left unread",
            "200 received nothing",
          ]);
        } finally {
          client.close();
        }
      });

      it("leaves a file being sent to its own rule", async () => {
        const client = await protocols[protocol]?.();
        if (!client) throw new Error(protocol);
        try {
          // Steadily, for three times what a request is given.
          const file = client.send("/file");
          for (let part = 0; part < 6; part += 1) {
            file.write("part ");
            await new Promise((resolve) =>
              setTimeout(resolve, RECEIVED_MS / 2),
            );
          }
          file.end("end");
          expect(await file.answer).toBe(
            "200 received part part part part part part end",
          );
          // The same pace without that leave is cut.
          const other = client.send("/");
          other.write("part ");
          await new Promise((resolve) => setTimeout(resolve, RECEIVED_MS / 2));
          other.write("part ");
          expect(await other.answer).toBe(cut);
        } finally {
          client.close();
        }
      });
    });
  });

  it("closes an HTTP/2 connection that carries nothing, and keeps one that does", async () => {
    const brief = createListener(
      chain,
      (_request, response) => {
        response.end("secure");
      },
      { idleMs: 150 },
    );
    brief.listen(0, "127.0.0.1");
    await once(brief, "listening");
    try {
      const session = await connected((brief.address() as AddressInfo).port);
      const opened = Date.now();
      // Requests keep it: each one starts the wait again.
      for (let asked = 0; asked < 3; asked += 1) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        const stream = session.request({ ":path": "/" });
        stream.resume();
        await once(stream, "end");
      }
      expect(session.closed).toBe(false);
      await once(session, "close");
      expect(Date.now() - opened).toBeGreaterThanOrEqual(240 + 150 - 20);
    } finally {
      brief.close();
    }
  });

  /** The suite a TLS 1.2 handshake settles on, or why it failed. */
  const settled = (options: ConnectionOptions) =>
    new Promise<string>((resolve) => {
      const socket = connect(
        {
          host: "127.0.0.1",
          port,
          ca: authority.cert,
          servername: "localhost",
          maxVersion: "TLSv1.2",
          ...options,
        },
        () => {
          resolve(socket.getCipher().name);
          socket.end();
        },
      );
      socket.on("error", (error: NodeJS.ErrnoException) => {
        resolve(`refused: ${error.code ?? ""}`);
      });
    });
  const CBC = "ECDHE-ECDSA-AES128-SHA256:ECDHE-ECDSA-AES256-SHA";

  it("offers over TLS 1.2 only suites that authenticate what they encrypt", async () => {
    expect(await settled({ ciphers: CBC })).toMatch(/^refused: /);
    expect(await settled({ ciphers: "ECDHE-ECDSA-AES128-GCM-SHA256" })).toBe(
      "ECDHE-ECDSA-AES128-GCM-SHA256",
    );
  });

  it("keeps them with a new certificate", async () => {
    serveCertificate(server, chain);
    expect(await settled({ ciphers: CBC })).toMatch(/^refused: /);
    expect(await settled({ ciphers: "ECDHE-ECDSA-CHACHA20-POLY1305" })).toBe(
      "ECDHE-ECDSA-CHACHA20-POLY1305",
    );
  });
});
