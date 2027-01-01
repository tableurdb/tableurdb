import type { ServerResponse } from "node:http";
import { Duplex, Readable } from "node:stream";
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
 * them all, and public forms together leave accounts half of them: whoever
 * has a few links holds up no one's work.
 */
export type UploadSlots = {
  /**
   * A slot, or undefined when none is left for this holder; give it back
   * once. `visitor`: whoever has a public form's link sends the file.
   */
  take(holder: string, visitor?: boolean): (() => void) | undefined;
  /** Slots taken now. */
  readonly busy: number;
};

export function uploadSlots(
  ceiling: number,
  // Two at least: someone sends a file in one tab while another still goes.
  perHolder: number = Math.min(ceiling, Math.max(2, Math.floor(ceiling / 4))),
  forVisitors: number = Math.max(1, Math.floor(ceiling / 2)),
): UploadSlots {
  let busy = 0;
  let visitors = 0;
  const held = new Map<string, number>();
  return {
    take(holder, visitor = false) {
      const own = held.get(holder) ?? 0;
      if (busy >= ceiling || own >= perHolder) return undefined;
      if (visitor && visitors >= forVisitors) return undefined;
      busy += 1;
      if (visitor) visitors += 1;
      held.set(holder, own + 1);
      let given = false;
      return () => {
        if (given) return;
        given = true;
        busy -= 1;
        if (visitor) visitors -= 1;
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
 * other: a form that has closed says nothing more, not even that. Past its
 * limit a file is given up there and then, whatever is still to come.
 */
export async function sentFile(
  request: FastifyRequest,
  limits: { fileSize: number; files?: number; fields?: number },
): Promise<MultipartFile | undefined> {
  // Any other body has been read already, and is refused as what it is.
  if (request.isMultipart() && request.raw.destroyed) {
    throw new AppError("request_closed");
  }
  const sent = await request.file({ limits });
  if (!sent) return undefined;
  const { file } = sent;
  const giveUp = () => {
    const { RequestFileTooLargeError } = request.server.multipartErrors;
    file.destroy(new RequestFileTooLargeError());
  };
  if (file.truncated) giveUp();
  else file.once("limit", giveUp);
  return sent;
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

/**
 * The least an upload sends in each such time, some 1 KiB a second: slower
 * than any line that brings a file, so that a byte now and then does not
 * hold a slot for as long as its sender likes.
 */
const UPLOAD_PACE = { bytes: 64 * 1024, everyMs: 60_000 };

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
 * Cuts an upload that stops sending, or sends too little to bring a file,
 * which gives its slot back. Returns what to call once the body has
 * arrived: what follows (storing the file) sends nothing and must not count
 * as silence.
 */
export function cutIdleUpload(
  request: { socket: unknown; stream?: unknown },
  response: Pick<ServerResponse, "writableEnded">,
  idleMs: number = UPLOAD_IDLE_MS,
  pace: { bytes: number; everyMs: number } = UPLOAD_PACE,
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
  let came = 0;
  if (request instanceof Readable) {
    // Once something reads it: a listener put before would set it flowing,
    // and lose what it carries until then.
    request.once("resume", () => {
      request.on("data", (chunk: Buffer) => {
        came += chunk.length;
      });
    });
  }
  const paced = setInterval(() => {
    if (came < pace.bytes) line.destroy();
    came = 0;
  }, pace.everyMs);
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(paced);
    line.off("timeout", onIdle);
    // Once answered, the server's keep-alive owns this timer.
    if (!response.writableEnded) line.setTimeout(0);
  };
}
