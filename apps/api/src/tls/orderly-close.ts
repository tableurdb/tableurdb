/**
 * How the listener closes. Node tells each HTTP/2 connection to go, and
 * waits for the other end of every socket: a computer asleep, or gone from
 * the network, never answers, and the process was forced out after its
 * twenty seconds, its queue never told to stop. What is under way is given
 * a time to end, and a socket another one to say goodbye; then it is cut.
 */
import type { Http2SecureServer } from "node:http2";
import type { ServerResponse } from "node:http";
import type { Socket } from "node:net";

/** Once nothing is under way: enough for a line across the world. */
const GOODBYE_MS = 1_000;
/**
 * For an answer that goes on, a long download or a stream of events. Less
 * than the twenty seconds the process gives itself: what follows the
 * listener (the queue, the last traces, the database) is to end as well.
 */
const UNDER_WAY_MS = 10_000;

export function closeInOrder(
  server: Http2SecureServer,
  waits: { goodbyeMs?: number; underWayMs?: number } = {},
): void {
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const cut = (): void => {
    for (const socket of sockets) socket.destroy();
  };

  let underWay = 0;
  let quiet = (): void => undefined;
  server.prependListener("request", (_request, response: ServerResponse) => {
    underWay += 1;
    response.once("close", () => {
      underWay -= 1;
      if (underWay === 0) quiet();
    });
  });

  const close = server.close.bind(server);
  server.close = (done) => {
    setTimeout(cut, waits.underWayMs ?? UNDER_WAY_MS).unref();
    quiet = () => {
      setTimeout(cut, waits.goodbyeMs ?? GOODBYE_MS).unref();
    };
    if (underWay === 0) quiet();
    return close(done);
  };
}
