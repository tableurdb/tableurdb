/**
 * What the server, as it starts, answers a program that sends a text nothing
 * can keep: where it stands, its record and its field, by each door that takes
 * records, as any value refused there says.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readEnv } from "./env.js";
import { createFileStore } from "./files/index.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { createApp } from "./server.js";
import { createTestDatabase } from "./test-database.js";

describe("a text nothing can keep, among the records a program sends", () => {
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;

  beforeAll(async () => {
    const created = await createTestDatabase("text_guard");
    close = created.close;
    const env = readEnv({
      DATABASE_URL: created.url,
      AUTH_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      PUBLIC_URL: "https://grid.example.org",
    });
    app = await createApp({
      env,
      db: created.db,
      bus: recordingBus().bus,
      files: createFileStore(env),
    });
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  it("is refused with its record and its field, by the API and by the tools", async () => {
    const records = [
      { fields: { note: "fine" } },
      { fields: { note: "a\u0000b" } },
    ];
    const list = `/api/v1/tables/${randomUUID()}/records`;
    for (const [method, url, payload, within] of [
      ["POST", list, { records }, ""],
      ["PATCH", list, { records }, ""],
      ["POST", `${list}/by-key`, { key: "note", records }, ""],
      [
        "POST",
        "/mcp",
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "create_records", arguments: { records } },
        },
        "params.arguments.",
      ],
    ] as const) {
      const answer = await app.inject({ method, url, payload });
      const detail = `${within}records.1.fields.note`;
      expect([answer.statusCode, answer.json()], `${method} ${url}`).toEqual([
        400,
        {
          error: `Invalid input: ${detail}`,
          code: "invalid_input",
          detail,
          record: 1,
          field: "note",
        },
      ]);
    }
  });
});
