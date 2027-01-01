import { Socket } from "node:net";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import type { FastifyRequest } from "fastify";
import { describe, expect, it, vi } from "vitest";
import {
  cutIdleUpload,
  sentFile,
  uploadRefusal,
  uploadSlots,
} from "./upload-slots.js";

describe("uploadSlots", () => {
  it("gives slots up to its ceiling, then refuses", () => {
    const slots = uploadSlots(2, 2);
    const first = slots.take("a");
    const second = slots.take("b");
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(slots.take("c")).toBeUndefined();
    first?.();
    expect(slots.take("c")).toBeDefined();
  });

  it("counts a slot given back twice once", () => {
    const slots = uploadSlots(1, 1);
    const done = slots.take("a");
    done?.();
    done?.();
    expect(slots.busy).toBe(0);
    expect(slots.take("a")).toBeDefined();
    expect(slots.take("b")).toBeUndefined();
  });

  it("lets someone send two files at once on a small ceiling", () => {
    const slots = uploadSlots(3);
    expect(slots.take("sender")).toBeDefined();
    expect(slots.take("sender")).toBeDefined();
    expect(slots.take("sender")).toBeUndefined();
  });

  it("keeps one holder from taking every slot", () => {
    const slots = uploadSlots(8);
    expect(slots.take("greedy")).toBeDefined();
    const second = slots.take("greedy");
    expect(second).toBeDefined();
    expect(slots.take("greedy")).toBeUndefined();
    expect(slots.take("someone else")).toBeDefined();
    second?.();
    expect(slots.take("greedy")).toBeDefined();
  });

  it("leaves accounts half of the slots, however many forms send", () => {
    const slots = uploadSlots(8);
    const forms = ["a", "a", "b", "b"].map((form) => slots.take(form, true));
    expect(forms.every(Boolean)).toBe(true);
    expect(slots.take("c", true)).toBeUndefined();
    expect(slots.busy).toBe(4);
    for (const account of ["d", "d", "e", "e"]) {
      expect(slots.take(account), account).toBeDefined();
    }
    forms[0]?.();
    forms[0]?.();
    expect(slots.take("c", true)).toBeDefined();
    expect(slots.take("c", true)).toBeUndefined();
  });

  it("takes a form's file where there is one slot for all", () => {
    expect(uploadSlots(1).take("form", true)).toBeDefined();
  });
});

describe("sentFile", () => {
  const requestDouble = (
    destroyed: boolean,
    { form = true, truncated = false } = {},
  ) => {
    const body = Object.assign(new PassThrough(), { truncated });
    body.on("error", () => undefined);
    const file = vi.fn(() =>
      Promise.resolve({ filename: "note.txt", file: body }),
    );
    class RequestFileTooLargeError extends Error {
      statusCode = 413;
    }
    return {
      request: {
        raw: { destroyed },
        isMultipart: () => form,
        file,
        server: { multipartErrors: { RequestFileTooLargeError } },
      } as unknown as FastifyRequest,
      file,
      body,
    };
  };

  it("reads the file under its limits", async () => {
    const { request, file } = requestDouble(false);
    const limits = { fileSize: 10, files: 1 };
    expect(await sentFile(request, limits)).toMatchObject({
      filename: "note.txt",
    });
    expect(file).toHaveBeenCalledWith({ limits });
  });

  it("waits for nothing from a sender who has left", async () => {
    const { request, file } = requestDouble(true);
    const refused = await sentFile(request, { fileSize: 10 }).catch(
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({ code: "request_closed" });
    expect(uploadRefusal(refused)).toBe(400);
    expect(file).not.toHaveBeenCalled();
  });

  it("leaves a body that is no form, read already, to be refused as one", async () => {
    const { request, file } = requestDouble(true, { form: false });
    await sentFile(request, { fileSize: 10 });
    expect(file).toHaveBeenCalledOnce();
  });

  it("gives a file up as soon as it passes its limit", async () => {
    const coming = requestDouble(false);
    await sentFile(coming.request, { fileSize: 10 });
    expect(coming.body.destroyed).toBe(false);
    coming.body.emit("limit");
    expect(uploadRefusal(coming.body.errored)).toBe(413);
    // Past it before anything could listen: all in its first part.
    const past = requestDouble(false, { truncated: true });
    await sentFile(past.request, { fileSize: 10 });
    expect(uploadRefusal(past.body.errored)).toBe(413);
  });
});

describe("uploadRefusal", () => {
  it("refuses as too large what stopped at a limit, and nothing else", () => {
    const limit = (code: string) => ({ code, statusCode: 413 });
    expect(uploadRefusal(limit("FST_REQ_FILE_TOO_LARGE"))).toBe(413);
    expect(uploadRefusal(limit("FST_PARTS_LIMIT"))).toBe(413);
  });

  it("refuses a form malformed or cut on the way as what it is", () => {
    expect(uploadRefusal(new Error("Unexpected end of form"))).toBe(400);
    expect(uploadRefusal({ code: "FST_PROTO_VIOLATION" })).toBe(400);
    // The line fell: the file is no larger for it, nor the disk full.
    expect(uploadRefusal({ code: "ECONNRESET", syscall: "read" })).toBe(400);
    expect(uploadRefusal("cut")).toBe(400);
  });

  it("refuses by its type a body that is no upload at all", () => {
    // Two bytes of JSON are not too large: they are not a file.
    expect(
      uploadRefusal({
        code: "FST_INVALID_MULTIPART_CONTENT_TYPE",
        statusCode: 406,
      }),
    ).toBe(415);
  });

  it("does not blame the file when this machine's disk will not hold it", () => {
    expect(uploadRefusal({ code: "ENOSPC", syscall: "write" })).toBe(500);
    expect(uploadRefusal({ code: "EACCES", syscall: "open" })).toBe(500);
  });
});

describe("cutIdleUpload", () => {
  const socketDouble = () => {
    const setTimeout = vi.fn();
    const destroy = vi.fn();
    const socket = Object.assign(new Socket(), { setTimeout, destroy });
    return { socket, setTimeout, destroy };
  };

  it("closes a connection that stops sending", () => {
    const { socket, setTimeout, destroy } = socketDouble();
    cutIdleUpload({ socket }, { writableEnded: false }, 1_000);
    expect(setTimeout).toHaveBeenCalledWith(1_000);
    socket.emit("timeout");
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("leaves it alone once the body has arrived", () => {
    const { socket, setTimeout, destroy } = socketDouble();
    const received = cutIdleUpload({ socket }, { writableEnded: false }, 1_000);
    received();
    received();
    socket.emit("timeout");
    expect(destroy).not.toHaveBeenCalled();
    expect(setTimeout).toHaveBeenLastCalledWith(0);
    expect(setTimeout).toHaveBeenCalledTimes(2);
  });

  it("cuts the request's own stream over HTTP/2, never its connection", () => {
    // The connection there carries the page's other requests: its clock
    // would count their silence, and closing it would end them all.
    const connection = socketDouble();
    const clock = vi.fn();
    const cut = vi.fn();
    const stream = Object.assign(new PassThrough(), {
      setTimeout: clock,
      destroy: cut,
    });
    const received = cutIdleUpload(
      { socket: connection.socket, stream },
      { writableEnded: false },
      1_000,
    );
    expect(clock).toHaveBeenCalledWith(1_000);
    stream.emit("timeout");
    expect(cut).toHaveBeenCalledOnce();
    received();
    expect(clock).toHaveBeenLastCalledWith(0);
    expect(connection.setTimeout).not.toHaveBeenCalled();
    expect(connection.destroy).not.toHaveBeenCalled();
  });

  it("cuts a file that comes too slowly, each time on its own", () => {
    vi.useFakeTimers();
    try {
      const { socket, destroy } = socketDouble();
      const request = Object.assign(new PassThrough(), { socket });
      const received = cutIdleUpload(request, { writableEnded: false }, 1_000, {
        bytes: 100,
        everyMs: 60_000,
      });
      const comes = (bytes: number) => {
        request.emit("data", Buffer.alloc(bytes));
      };
      request.emit("resume");
      comes(60);
      comes(40);
      vi.advanceTimersByTime(60_000);
      expect(destroy).not.toHaveBeenCalled();
      // What came before, however much, is no credit.
      comes(99);
      vi.advanceTimersByTime(60_000);
      expect(destroy).toHaveBeenCalledOnce();
      received();
      vi.advanceTimersByTime(600_000);
      expect(destroy).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("loses nothing of a body that it counts", async () => {
    const { socket } = socketDouble();
    const request = Object.assign(new PassThrough(), { socket });
    request.end("the whole of it");
    const received = cutIdleUpload(request, { writableEnded: false });
    // Whoever reads it comes a moment later.
    await new Promise((resolve) => setImmediate(resolve));
    expect(await text(request.pipe(new PassThrough()))).toBe("the whole of it");
    received();
  });

  it("has nothing to watch on a request made in-process", () => {
    const received = cutIdleUpload({ socket: {} }, { writableEnded: false });
    expect(received).not.toThrow();
  });

  it("does not take the timer back from an answered request", () => {
    const { socket, setTimeout } = socketDouble();
    const received = cutIdleUpload({ socket }, { writableEnded: true }, 1_000);
    received();
    expect(setTimeout).toHaveBeenCalledTimes(1);
  });
});
