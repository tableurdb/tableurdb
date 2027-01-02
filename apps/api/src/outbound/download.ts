/**
 * A file read from an address a person typed (ADR 0188), written to disk
 * as it arrives. Each request is a GET through the outbound service's
 * rules (ADR 0125): HTTPS, the address checked, the socket's DNS pinned,
 * the certificate verified. It carries no header of the instance's but
 * what any reader sends, so a redirect is followed wherever it leads,
 * three at most, each address checked again: the host it leads to
 * receives nothing the person did not put in the address. Nothing past
 * `maxBytes` is written; the whole download stops at its deadline, and a
 * pause longer than the outbound timeout ends it.
 */
import { createWriteStream } from "node:fs";
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AppError, ceilingOf } from "@tableurdb/core";
import { OutboundAgent } from "./proxy.js";
import {
  before,
  OUTBOUND_TIMEOUT_MS,
  outboundLookup,
  type OutboundReach,
} from "./request.js";
import { assertOutboundTarget, hostName, redirectTarget } from "./target.js";

/** The redirects a download follows before it gives up. */
export const DOWNLOAD_REDIRECTS = ceilingOf("import.link_redirects");

/** A file is read once: its connection is not kept. */
const AGENT = new OutboundAgent({ keepAlive: false });

const REDIRECT: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

export type DownloadCall = OutboundReach & {
  url: string;
  /** Where the file is written: it must not exist yet. */
  path: string;
  /** The most of the file that is written: past it, the download fails. */
  maxBytes: number;
  /** The whole download's time, redirects included. */
  timeoutMs: number;
  /** The longest pause between two parts of an answer. */
  idleMs?: number;
};

export type Downloaded = {
  /** The address the file came from, once its redirects are followed. */
  url: string;
  size: number;
  /** The type its server says, without its parameters, in lower case. */
  contentType: string | undefined;
  /** The name its server gives the file (`Content-Disposition`). */
  filename: string | undefined;
};

/**
 * The name a `Content-Disposition` header gives its file: the extended
 * form (RFC 6266, `filename*=UTF-8''…`) before the plain one.
 */
export function dispositionFilename(
  header: string | undefined,
): string | undefined {
  if (!header) return undefined;
  const extended = /filename\*\s*=\s*([\w-]*)'[^']*'([^;\s]+)/i.exec(header);
  if (extended?.[2] && /^utf-8$/i.test(extended[1] ?? "")) {
    try {
      const name = decodeURIComponent(extended[2]);
      if (name) return name;
    } catch {
      // A name badly encoded is no name: the plain one may still serve.
    }
  }
  const plain = /filename\s*=\s*("((?:[^"\\]|\\.)*)"|[^;\s][^;]*)/i.exec(
    header,
  );
  const name = plain?.[2] ?? plain?.[1];
  return name ? name.replace(/\\(.)/g, "$1").trim() || undefined : undefined;
}

function headerOf(response: IncomingMessage, name: string): string | undefined {
  const value: unknown = response.headers[name];
  if (typeof value === "string") return value;
  return Array.isArray(value) && typeof value[0] === "string"
    ? value[0]
    : undefined;
}

/** One GET, answered once its headers have come. */
function get(
  url: URL,
  call: DownloadCall,
  deadline: number,
): Promise<{ response: IncomingMessage; stop: (error: Error) => void }> {
  return new Promise((resolve, reject) => {
    const left = deadline - Date.now();
    if (left <= 0) {
      reject(new Error("Timeout"));
      return;
    }
    const allowPrivate = call.allowPrivate === true;
    const outgoing = httpsRequest(url, {
      method: "GET",
      lookup: call.lookup ?? outboundLookup(allowPrivate),
      agent: call.agent ?? AGENT,
      ca: call.ca,
      timeout: call.idleMs ?? OUTBOUND_TIMEOUT_MS,
      ...(isIP(hostName(url)) === 0 ? { servername: url.hostname } : {}),
      headers: { accept: "*/*", "user-agent": "TableurDB-Import/1" },
    });
    const stop = (error: Error) => outgoing.destroy(error);
    const timer = setTimeout(() => {
      const late = new Error("Timeout");
      reject(late);
      stop(late);
    }, left);
    outgoing.on("close", () => clearTimeout(timer));
    outgoing.on("timeout", () => stop(new Error("Timeout")));
    outgoing.on("error", reject);
    outgoing.on("response", (response) => resolve({ response, stop }));
    outgoing.end();
  });
}

/**
 * Reads `call.url` into `call.path`. Fails with `invalid_outbound_target`
 * when an address is refused, `download_unreadable` when no file comes (an
 * answer that is not a success, whose status is its cause's code, as
 * `HTTP_404`; a redirect too many; the time out), and
 * `download_too_large` past `maxBytes`, leaving what was written for the
 * caller to remove.
 */
export async function downloadOutbound(
  call: DownloadCall,
): Promise<Downloaded> {
  const deadline = Date.now() + call.timeoutMs;
  const allowPrivate = call.allowPrivate === true;
  let target = call.url;
  for (let hop = 0; ; hop += 1) {
    // A refused address says so; the deadline met during a lookup is a
    // download that did not come.
    const url = await before(deadline, () =>
      assertOutboundTarget(target, { allowPrivate, resolve: call.resolve }),
    ).catch((error: unknown) => {
      if (error instanceof AppError) throw error;
      throw new AppError("download_unreadable", { cause: error });
    });
    const { response, stop } = await get(url, call, deadline).catch(
      (error: unknown) => {
        throw new AppError("download_unreadable", { cause: error });
      },
    );
    const status = response.statusCode ?? 0;
    const location = headerOf(response, "location");
    if (REDIRECT.has(status) && location && location.length < 2_000) {
      response.resume();
      stop(new Error("Redirected"));
      if (hop >= DOWNLOAD_REDIRECTS || !URL.canParse(location, url)) {
        throw new AppError("download_unreadable");
      }
      target = redirectTarget(url, location);
      continue;
    }
    if (status < 200 || status >= 300) {
      const refused = Object.assign(new Error("Refused"), {
        code: `HTTP_${String(status)}`,
      });
      response.resume();
      stop(refused);
      throw new AppError("download_unreadable", { cause: refused });
    }
    let size = 0;
    const counted = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > call.maxBytes) done(new AppError("download_too_large"));
        else done(null, chunk);
      },
    });
    try {
      await pipeline(
        response,
        counted,
        createWriteStream(call.path, { flags: "wx", mode: 0o600 }),
      );
    } catch (error) {
      stop(error instanceof Error ? error : new Error("Stopped"));
      if (error instanceof AppError) throw error;
      throw new AppError("download_unreadable", { cause: error });
    }
    const type = headerOf(response, "content-type");
    return {
      url: url.href,
      size,
      contentType: type?.split(";")[0]?.trim().toLowerCase() || undefined,
      filename: dispositionFilename(headerOf(response, "content-disposition")),
    };
  }
}
