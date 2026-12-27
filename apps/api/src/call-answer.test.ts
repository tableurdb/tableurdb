import Fastify from "fastify";
import { expect, it } from "vitest";
import { sendCallAnswer } from "./call-answer.js";
import type { CallAnswer } from "./automations.js";

async function told(answer: CallAnswer) {
  const app = Fastify();
  app.post("/", (_request, reply) => sendCallAnswer(reply, answer));
  const response = await app.inject({ method: "POST", url: "/" });
  await app.close();
  return response;
}

it("gives the answer as written, JSON or plain text, and never a page", async () => {
  const json = await told({
    kind: "answered",
    status: 201,
    body: '{"id":7}',
    json: true,
  });
  expect(json.statusCode).toBe(201);
  expect(json.json()).toEqual({ id: 7 });
  expect(json.headers["content-type"]).toBe("application/json; charset=utf-8");
  expect(json.headers["cache-control"]).toBe("no-store");

  const page = await told({
    kind: "answered",
    status: 200,
    body: "<b>hello</b>",
    json: false,
  });
  expect(page.body).toBe("<b>hello</b>");
  expect(page.headers["content-type"]).toBe("text/plain; charset=utf-8");
});

it("says that a run is queued, unknown, failed, late, or to be asked again", async () => {
  const queued = await told({ kind: "queued" });
  expect([queued.statusCode, queued.json()]).toEqual([202, { queued: true }]);
  const unknown = await told({ kind: "unknown" });
  expect([unknown.statusCode, unknown.body]).toEqual([404, ""]);
  expect((await told({ kind: "failed" })).statusCode).toBe(500);
  expect((await told({ kind: "late" })).statusCode).toBe(504);
  const busy = await told({ kind: "busy", retryAfter: 12 });
  expect(busy.statusCode).toBe(429);
  expect(busy.headers["retry-after"]).toBe("12");
});
