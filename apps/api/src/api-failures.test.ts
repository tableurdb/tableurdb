/**
 * What the REST API and the administration API answer when the failure is
 * not their caller's: what TableurDB's own database did is said by its
 * code, as the app and an agent's tools are told it, and anything else is
 * an internal error that says nothing more.
 */
import cookie from "@fastify/cookie";
import { AppError } from "@tableurdb/core";
import { DatabaseUnreachable, type Database } from "@tableurdb/db";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerAdminApi } from "./admin-api.js";
import { adminTokenActor } from "./auth/admin-tokens.js";
import { requestActor } from "./auth/access.js";
import { keyRing } from "./auth/key-ring.js";
import { publicFailure } from "./data/pg-error.js";
import type { Env } from "./env.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { registerRestApi } from "./rest-api.js";

vi.mock("./auth/access.js", async (original) => ({
  ...(await original<typeof import("./auth/access.js")>()),
  requestActor: vi.fn(),
}));
vi.mock("./auth/admin-tokens.js", async (original) => ({
  ...(await original<typeof import("./auth/admin-tokens.js")>()),
  adminTokenActor: vi.fn(),
}));

const db = {} as unknown as Database;
const lost = () => new DatabaseUnreachable(new Error("connect ECONNREFUSED"));
const full = () => Object.assign(new Error("no space"), { code: "53100" });
const held = () => Object.assign(new Error("lock timeout"), { code: "55P03" });

async function answers(failure: unknown, lines: string[] = []) {
  vi.mocked(requestActor).mockRejectedValue(failure);
  vi.mocked(adminTokenActor).mockRejectedValue(failure);
  const app = Fastify({
    logger: { level: "error", stream: { write: (line) => lines.push(line) } },
  });
  await app.register(cookie);
  registerRestApi(app, {
    db,
    bus: recordingBus().bus,
    publicUrl: "https://grid.example.org",
    keys: keyRing(Buffer.alloc(32, 1)),
    notify: () => Promise.resolve(),
  });
  registerAdminApi(app, { db, env: {} as Env, closeUser: () => undefined });
  const [rest, admin] = await Promise.all(
    ["/api/v1/bases", "/api/v1/admin/accounts"].map((url) =>
      app.inject({ method: "GET", url }),
    ),
  );
  await app.close();
  return [rest, admin].map((reply) => ({
    status: reply?.statusCode,
    body: reply?.json(),
  }));
}

describe("a failure that is not the caller's, on the REST and administration APIs", () => {
  afterEach(() => vi.clearAllMocks());

  it("says the database could not be reached, is busy, or has no room left", async () => {
    for (const answer of await answers(lost())) {
      expect(answer).toEqual({
        status: 503,
        body: { error: "Database unreachable", code: "database_unreachable" },
      });
    }
    for (const answer of await answers(held())) {
      expect(answer).toEqual({
        status: 503,
        body: { error: "Database busy", code: "database_busy" },
      });
    }
    for (const answer of await answers(full())) {
      expect(answer).toEqual({
        status: 507,
        body: { error: "Database full", code: "database_full" },
      });
    }
  });

  it("is a fault in the log, but for the maintenance its operator chose", async () => {
    const logged = async (failure: unknown) => {
      const lines: string[] = [];
      await answers(failure, lines);
      return lines.length;
    };
    expect(await logged(lost())).toBe(2);
    expect(await logged(held())).toBe(2);
    expect(await logged(new AppError("instance_maintenance"))).toBe(0);
  });

  it("keeps a refusal's own code, and says nothing of any other failure", async () => {
    for (const answer of await answers(new AppError("instance_maintenance"))) {
      expect(answer).toMatchObject({
        status: 503,
        body: { code: "instance_maintenance" },
      });
    }
    for (const answer of await answers(new Error("relation x of y"))) {
      expect(answer).toEqual({
        status: 500,
        body: { error: "Internal error", code: "internal_error" },
      });
    }
  });
});

describe("a failure its caller is told of by its code", () => {
  it("is a public error as it is, or what the database did", () => {
    const refusal = new AppError("no_row");
    expect(publicFailure(refusal)).toBe(refusal);
    expect(publicFailure(lost())).toMatchObject({
      code: "database_unreachable",
    });
    expect(publicFailure(new Error("lost", { cause: full() }))).toMatchObject({
      code: "database_full",
    });
  });

  it("is none for anything else", () => {
    expect(publicFailure(new Error("boom"))).toBeNull();
    expect(publicFailure("boom")).toBeNull();
    expect(publicFailure(undefined)).toBeNull();
  });
});
