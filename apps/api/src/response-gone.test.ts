import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  request,
  type ServerResponse,
} from "node:http";
import {
  connect,
  createServer as createHttp2Server,
  type Http2ServerRequest,
  type Http2ServerResponse,
} from "node:http2";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { onceGone, responseGone } from "./response-gone.js";

type Answer = ServerResponse | Http2ServerResponse;

/** Serves one request, gives its response, and what makes its client leave. */
async function asked(protocol: "HTTP/1.1" | "HTTP/2") {
  let given: (response: Answer) => void = () => undefined;
  const response = new Promise<Answer>((resolve) => (given = resolve));
  if (protocol === "HTTP/1.1") {
    const server = createServer((_: IncomingMessage, answer) => given(answer));
    await once(server.listen(0, "127.0.0.1"), "listening");
    const { port } = server.address() as AddressInfo;
    const sent = request({ host: "127.0.0.1", port });
    sent.on("error", () => undefined);
    sent.end();
    return {
      response: await response,
      leave: () => void sent.destroy(),
      end: () => void server.close(),
    };
  }
  const server = createHttp2Server((_: Http2ServerRequest, answer) =>
    given(answer),
  );
  await once(server.listen(0, "127.0.0.1"), "listening");
  const { port } = server.address() as AddressInfo;
  const session = connect(`http://127.0.0.1:${String(port)}`);
  const sent = session.request({ ":path": "/" });
  sent.on("error", () => undefined);
  sent.end();
  return {
    response: await response,
    leave: () => void sent.destroy(),
    end: () => {
      session.close();
      server.close();
    },
  };
}

describe.each(["HTTP/1.1", "HTTP/2"] as const)(
  "a response over %s",
  (protocol) => {
    it("tells at once whoever asks after its client has left", async () => {
      const { response, leave, end } = await asked(protocol);
      expect(responseGone(response)).toBe(false);
      const closed = once(response, "close");
      leave();
      await closed;
      expect(responseGone(response)).toBe(true);
      let told = 0;
      onceGone(response, () => (told += 1));
      expect(told).toBe(1);
      end();
    });

    it("tells whoever asked before, once, and not while its client waits", async () => {
      const { response, leave, end } = await asked(protocol);
      let told = 0;
      onceGone(response, () => (told += 1));
      expect(told).toBe(0);
      const closed = once(response, "close");
      leave();
      await closed;
      expect(told).toBe(1);
      end();
    });
  },
);

it("holds one made in-process for present", () => {
  expect(responseGone({})).toBe(false);
});
