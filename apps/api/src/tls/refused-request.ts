/**
 * What a request the server could not read is answered over HTTP/1.1: an
 * address and headers longer than it reads (431), a request cut short of
 * its first lines (408), or one that is not HTTP (400).
 *
 * Such a request is refused while it is still being sent. A connection
 * closed there and then is reset by what comes next, and the reset takes
 * the answer with it: a client sees a cut connection, a proxy says the
 * instance is down. The answer is sent, then what the client still had to
 * say is read and left, for a time.
 */
import type { Socket } from "node:net";
import { ceilingOf } from "@tableurdb/core";

/** How long a refused request may go on arriving before it is cut. */
const LEFT_MS = ceilingOf("timeout.refused_request_ms");

type Refusal = { status: number; error: string; message: string };

/** What a request is refused with; nothing when no request was at fault. */
function refusalOf(code = ""): Refusal | undefined {
  switch (code) {
    case "HPE_HEADER_OVERFLOW":
      return {
        status: 431,
        error: "Request Header Fields Too Large",
        message: "Exceeded maximum allowed HTTP header size",
      };
    case "ERR_HTTP_REQUEST_TIMEOUT":
      return {
        status: 408,
        error: "Request Timeout",
        message: "Client Timeout",
      };
    default:
      // The parser's own codes, for what it reads as no request.
      return code.startsWith("HPE_")
        ? { status: 400, error: "Bad Request", message: "Client Error" }
        : undefined;
  }
}

function answerTo({ status, error, message }: Refusal): string {
  const body = JSON.stringify({ error, message, statusCode: status });
  return [
    `HTTP/1.1 ${String(status)} ${error}`,
    "Content-Type: application/json",
    `Content-Length: ${String(body.length)}`,
    "Connection: close",
    "",
    body,
  ].join("\r\n");
}

/** Listens to a server's `clientError`, told again of each part that comes. */
export function refuseRequest(
  error: NodeJS.ErrnoException,
  socket: Socket,
  leftMs = LEFT_MS,
): void {
  if (socket.destroyed) return;
  const refusal = refusalOf(error.code);
  // The connection itself is at fault: lost, or its client starts its TLS
  // session over and over. It is cut there and then.
  if (!refusal) {
    socket.destroy();
    return;
  }
  // Answered already: what still comes is left.
  if (socket.writableEnded) return;
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  socket.end(answerTo(refusal));
  const late = setTimeout(() => socket.destroy(), leftMs);
  socket.once("close", () => {
    clearTimeout(late);
  });
}
