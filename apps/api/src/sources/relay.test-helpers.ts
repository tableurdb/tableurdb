import { connect, createServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";

type Target = { host: string; port: number };

type Relay = {
  port: number;
  /** Passes nothing on any more, its connections left open. */
  freeze: () => void;
  thaw: () => void;
  /** Leads who connects from now on to another server. */
  leadTo: (target: Target) => void;
  /** Keeps back what a connection sends once it says `text`. */
  keepBack: (text: string) => void;
  /** How many connections are open from TableurDB's side. */
  reached: () => number;
  /** Tells the server what was kept back, its sender gone or not. */
  tellAtLast: () => void;
  close: () => Promise<void>;
};

/**
 * A relay between TableurDB and a client's database that can stop passing
 * anything on while its connections stay open: a server, or the network to
 * it, that stops answering without closing anything. `greeting` changes
 * in place what the server says first, as a proxy that speaks for it does.
 */
export async function startRelay(
  first: Target,
  greeting?: (said: Buffer) => void,
): Promise<Relay> {
  const sockets = new Set<Socket>();
  let target = first;
  let frozen = false;
  let unsaid: string | undefined;
  const kept = new Map<Socket, Buffer[]>();
  const reached = new Set<Socket>();
  const server = createServer((near) => {
    reached.add(near);
    near.on("close", () => reached.delete(near));
    const far = connect(target.port, target.host);
    const pass = (from: Socket, to: Socket) => {
      sockets.add(from);
      from.on("data", (chunk: Buffer) => {
        const held = kept.get(to);
        if (held) held.push(chunk);
        else if (unsaid !== undefined && chunk.includes(unsaid)) {
          kept.set(to, [chunk]);
        } else if (!frozen) to.write(chunk);
      });
      from.on("error", () => {
        if (!kept.has(to)) to.destroy();
      });
      from.on("close", () => {
        sockets.delete(from);
        if (!kept.has(to)) to.destroy();
      });
    };
    if (greeting) far.once("data", greeting);
    pass(near, far);
    pass(far, near);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    freeze: () => {
      frozen = true;
    },
    thaw: () => {
      frozen = false;
    },
    reached: () => reached.size,
    leadTo: (next) => {
      target = next;
    },
    keepBack: (text) => {
      unsaid = text;
    },
    tellAtLast: () => {
      unsaid = undefined;
      for (const [to, chunks] of kept) {
        kept.delete(to);
        for (const chunk of chunks) to.write(chunk);
      }
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** What a promise came to within `ms`, or "hung". */
export function settledWithin(
  promise: Promise<unknown>,
  ms: number,
): Promise<unknown> {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve("hung"), ms).unref()),
  ]);
}
