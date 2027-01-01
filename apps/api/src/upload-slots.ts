import type { ServerResponse } from "node:http";
import { Duplex } from "node:stream";
import type { MultipartFile } from "@fastify/multipart";
import { AppError } from "@tableurdb/core";
import type { FastifyRequest } from "fastify";
import { stopReceptionClock } from "./tls/listener.js";

/**
 * Uploads read at once by one process: an attachment, a file to import,
 * a base snapshot. Each is written to local disk as it arrives; past the
 * ceiling, one more is refused at once rather than queued, so a burst of
 * large files cannot fill the disk or hold every request open. One holder
 * (an account, a public form) gets a share of them, so that it cannot take
 * them all.
 */
export type UploadSlots = {
  /** A slot, or undefined when none is left; give it back once. */
  take(holder: string): (() => void) | undefined;
  /** Slots taken now. */
  readonly busy: number;
};

export function uploadSlots(
  ceiling: number,
  // Two at least: someone sends a file in one tab while another still goes.
  perHolder: number = Math.min(ceiling, Math.max(2, Math.floor(ceiling / 4))),
): UploadSlots {
  let busy = 0;
  const held = new Map<string, number>();
  return {
    take(holder) {
      const own = held.get(holder) ?? 0;
      if (busy >= ceiling || own >= perHolder) return undefined;
      busy += 1;
      held.set(holder, own + 1);
      let given = false;
      return () => {
        if (given) return;
        given = true;
        busy -= 1;
        const left = (held.get(holder) ?? 1) - 1;
        if (left > 0) held.set(holder, left);
        else held.delete(holder);
      };
    },
    get busy() {
      return busy;
    },
  };
}

/**
 * The file a request sends, read as it arrives, or nothing when its form
 * holds none. One whose sender has left already is cut on the way like any
 * other: a request that has closed says nothing more, not even that.
 */
export async function sentFile(
  request: FastifyRequest,
  limits: { fileSize: number; files?: number; fields?: number },
): Promise<MultipartFile | undefined> {
  if (request.raw.destroyed) throw new AppError("request_closed");
  return request.file({ limits });
}

/**
 * The status an upload that could not be read is refused with: 415 when it
 * is no upload at all (not `multipart/form-data`), 413 when it stopped at a
 * limit, 400 when its form is malformed or cut on the way, and 500 when
 * this machine's own disk would not hold it, which is no fault of the file.
 */
export function uploadRefusal(error: unknown): 400 | 413 | 415 | 500 {
  if (typeof error !== "object" || error === null) return 400;
  if ("code" in error && error.code === "FST_INVALID_MULTIPART_CONTENT_TYPE") {
    return 415;
  }
  if ("statusCode" in error && error.statusCode === 413) return 413;
  return "syscall" in error && DISK_CALLS.has(error.syscall) ? 500 : 400;
}

/** What writing a file to this machine's disk asks of the system. */
const DISK_CALLS = new Set<unknown>(["open", "write", "writev", "close"]);

/** How long an upload may send nothing before it is cut. */
const UPLOAD_IDLE_MS = 15_000;

/** What carries one upload: a connection, or one HTTP/2 request of it. */
type Line = {
  setTimeout: (ms: number) => unknown;
  on: (event: "timeout", listener: () => void) => unknown;
  off: (event: "timeout", listener: () => void) => unknown;
  destroy: () => unknown;
};

/** A connection, or an HTTP/2 stream: both keep a clock of their silence. */
function isLine(value: unknown): value is Line {
  return (
    value instanceof Duplex &&
    typeof (value as { setTimeout?: unknown }).setTimeout === "function"
  );
}

/**
 * The line an upload arrives on. Over HTTP/1.1 it is the connection, which
 * carries nothing else meanwhile. Over HTTP/2 it is the request's own
 * stream: its connection carries the page's other requests, and a clock
 * set on it would count their silence, and cut them with the upload.
 */
function lineOf(request: { socket: unknown; stream?: unknown }): Line | null {
  if (isLine(request.stream)) return request.stream;
  return isLine(request.socket) ? request.socket : null;
}

/**
 * Cuts an upload that stops sending, which gives its slot back. Returns
 * what to call once the body has arrived: what follows (storing the file)
 * sends nothing and must not count as silence.
 */
export function cutIdleUpload(
  request: { socket: unknown; stream?: unknown },
  response: Pick<ServerResponse, "writableEnded">,
  idleMs: number = UPLOAD_IDLE_MS,
): () => void {
  // Held to its silence from here on, not to the time a request is given:
  // a large file on a slow line takes longer, and is still coming.
  stopReceptionClock(request);
  const line = lineOf(request);
  // A request made in-process has no connection to watch.
  if (!line) return () => undefined;
  const onIdle = () => {
    line.destroy();
  };
  line.setTimeout(idleMs);
  line.on("timeout", onIdle);
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    line.off("timeout", onIdle);
    // Once answered, the server's keep-alive owns this timer.
    if (!response.writableEnded) line.setTimeout(0);
  };
}
