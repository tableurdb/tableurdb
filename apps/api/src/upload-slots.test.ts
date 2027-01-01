import { Socket } from "node:net";
import { PassThrough } from "node:stream";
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
});

describe("sentFile", () => {
  const requestDouble = (destroyed: boolean) => {
    const file = vi.fn(() => Promise.resolve({ filename: "note.txt" }));
    return {
      request: { raw: { destroyed }, file } as unknown as FastifyRequest,
      file,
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
