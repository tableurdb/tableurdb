/**
 * What the object store is given to answer, send and take: deadlines short
 * enough here to be waited for. Where nothing is silent, `s3.test.ts` keeps
 * the product's own.
 */
import type { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { AppError } from "@tableurdb/core";
import { describe, expect, it, vi } from "vitest";
import type { S3Store } from "./s3.js";
import { KEY, serviceAt } from "./s3.test-helpers.js";

/** The store's deadlines in these tests, for `timeout.object_store_ms` and `_connect_ms`. */
const { SILENCE, REACH } = vi.hoisted(() => ({ SILENCE: 1000, REACH: 300 }));

vi.mock("@tableurdb/core", async (actual) => {
  const core = await actual<typeof import("@tableurdb/core")>();
  return {
    ...core,
    ceilingOf: (key: Parameters<typeof core.ceilingOf>[0]) =>
      key === "timeout.object_store_ms"
        ? SILENCE
        : key === "timeout.object_store_connect_ms"
          ? REACH
          : core.ceilingOf(key),
  };
});

/** `count` pieces of 32 KiB, one every `everyMs`, then the end. */
function trickle(response: ServerResponse, count: number, everyMs: number) {
  response.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-length": String(count * 32_768),
  });
  let sent = 0;
  const timer = setInterval(() => {
    response.write(Buffer.alloc(32_768, sent));
    sent += 1;
    if (sent === count) {
      clearInterval(timer);
      response.end();
    }
  }, everyMs);
  response.on("close", () => {
    clearInterval(timer);
  });
}

/** The public code of a failure, or its kind when it has none. */
function codeOf(error: unknown): string {
  return error instanceof AppError ? error.code : (error as Error).name;
}

async function bodyOf(store: S3Store): Promise<Readable> {
  const file = await store.open(KEY);
  if (!file) throw new Error("the store answered no file");
  return file.body;
}

async function bytesOf(
  body: Readable,
  pauseMs = 0,
): Promise<{ bytes: number } | { failed: string; bytes: number }> {
  let bytes = 0;
  try {
    for await (const chunk of body) {
      bytes += (chunk as Buffer).length;
      if (pauseMs) await delay(pauseMs);
    }
    return { bytes };
  } catch (error) {
    return { failed: codeOf(error), bytes };
  }
}

// The store may keep a call waiting SILENCE ms: a transfer that takes
// longer is fine while the store keeps up.
describe("S3Store transfers", () => {
  it("reads a file the store takes longer than the deadline to send, while it keeps sending", async () => {
    const service = await serviceAt((_request, response) => {
      trickle(response, 30, 50);
    });
    try {
      const started = Date.now();
      expect(await bytesOf(await bodyOf(service.store))).toEqual({
        bytes: 30 * 32_768,
      });
      expect(Date.now() - started).toBeGreaterThan(SILENCE);
    } finally {
      await service.close();
    }
  });

  it("lets a reader take longer than the deadline: the store is not waited on then", async () => {
    const service = await serviceAt((_request, response) => {
      // More than the sockets on both sides hold, sent at once.
      trickle(response, 512, 0);
    });
    try {
      const started = Date.now();
      expect(await bytesOf(await bodyOf(service.store), 8)).toEqual({
        bytes: 512 * 32_768,
      });
      expect(Date.now() - started).toBeGreaterThan(SILENCE);
    } finally {
      await service.close();
    }
  });

  it("ends a read when the store stops sending, past the deadline", async () => {
    const service = await serviceAt((_request, response) => {
      response.writeHead(200, { "content-length": String(10 * 32_768) });
      response.write(Buffer.alloc(32_768));
    });
    try {
      const body = await bodyOf(service.store);
      const started = Date.now();
      const read = await bytesOf(body);
      expect(read).toEqual({ failed: "storage_unavailable", bytes: 32_768 });
      expect(Date.now() - started).toBeLessThan(SILENCE + 1500);
    } finally {
      await service.close();
    }
  });

  it("ends a read the store never answers, past the deadline", async () => {
    const service = await serviceAt(() => undefined);
    try {
      const started = Date.now();
      await expect(service.store.open(KEY)).rejects.toMatchObject({
        code: "storage_unavailable",
      });
      expect(Date.now() - started).toBeLessThan(SILENCE + 1500);
    } finally {
      await service.close();
    }
  });

  it("gives a store that copies a file the time its size asks, and no more", async () => {
    // It says it works, a space at a time, and is done past the deadline.
    const service = await serviceAt((_request, response) => {
      response.writeHead(200, { "content-type": "application/xml" });
      const saying = setInterval(() => response.write(" "), 100);
      const done = setTimeout(() => {
        response.end('<CopyObjectResult><ETag>"a"</ETag></CopyObjectResult>');
      }, SILENCE + 300);
      response.on("close", () => {
        clearInterval(saying);
        clearTimeout(done);
      });
    });
    const to = `att${"b".repeat(32)}`;
    try {
      expect(await service.store.copy(KEY, to, 1_048_576)).toBe(true);
      await expect(service.store.copy(KEY, to, 1_024)).rejects.toMatchObject({
        code: "storage_unavailable",
      });
    } finally {
      await service.close();
    }
  });

  it("sends a file the store takes longer than the deadline to take, while it keeps taking it", async () => {
    let received = 0;
    const service = await serviceAt((request, response) => {
      request.on("data", (chunk: Buffer) => {
        received += chunk.length;
        request.pause();
        setTimeout(() => request.resume(), 3);
      });
      request.on("end", () => {
        response.writeHead(200).end();
      });
    });
    try {
      // More than the sockets on both sides hold: the request keeps
      // asking for bytes as the store takes them.
      const size = 24 * 1024 * 1024;
      const started = Date.now();
      await service.store.put(KEY, Buffer.alloc(size), "text/plain");
      expect(Date.now() - started).toBeGreaterThan(SILENCE);
      expect(received).toBe(size);
    } finally {
      await service.close();
    }
  });

  it("waits on its own source without counting it against the store", async () => {
    let received = 0;
    const service = await serviceAt((request, response) => {
      request.on("data", (chunk: Buffer) => {
        received += chunk.length;
      });
      request.on("end", () => {
        response.writeHead(200).end();
      });
    });
    async function* slowSource() {
      yield Buffer.alloc(1024);
      await delay(SILENCE + 500);
      yield Buffer.alloc(1024);
    }
    try {
      await service.store.putFile(KEY, {
        body: Readable.from(slowSource()),
        size: 2048,
        contentType: "text/plain",
      });
      expect(received).toBe(2048);
    } finally {
      await service.close();
    }
  });

  it("ends a send when the store stops taking bytes, past the deadline", async () => {
    const service = await serviceAt((request) => {
      request.pause();
    });
    try {
      const started = Date.now();
      await expect(
        service.store.putFile(KEY, {
          body: Readable.from(
            Array.from({ length: 1024 }, () => Buffer.alloc(65_536)),
          ),
          size: 1024 * 65_536,
          contentType: "text/plain",
        }),
      ).rejects.toMatchObject({ code: "storage_unavailable" });
      expect(Date.now() - started).toBeLessThan(SILENCE + 2000);
    } finally {
      await service.close();
    }
  });

  it("checks a store that never answers within the time to reach it, asking for no bucket", async () => {
    const asked: string[] = [];
    const service = await serviceAt((request) => {
      asked.push(request.method ?? "");
    });
    try {
      const started = Date.now();
      await expect(service.store.check()).rejects.toMatchObject({
        code: "storage_unavailable",
      });
      expect(Date.now() - started).toBeLessThan(SILENCE);
      expect(asked).not.toContain("PUT");
    } finally {
      await service.close();
    }
  });
});
