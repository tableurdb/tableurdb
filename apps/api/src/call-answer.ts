/** What an automation's address says over HTTP (ADR 0249). */
import type { FastifyReply } from "fastify";
import type { CallAnswer } from "./automations.js";

/**
 * Its own answer as written, never a page: JSON when it is some, plain text
 * otherwise. Of a run that did not get there its caller learns no more than
 * that; the automation's runs say why.
 */
export function sendCallAnswer(
  reply: FastifyReply,
  answer: CallAnswer,
): FastifyReply {
  if (answer.kind === "queued") return reply.code(202).send({ queued: true });
  void reply.header("cache-control", "no-store");
  switch (answer.kind) {
    case "unknown":
      return reply.code(404).send();
    // It has the address, and not the proof that goes with it.
    case "unproved":
      return reply.code(401).send();
    case "answered":
      return reply
        .code(answer.status)
        .header(
          "content-type",
          answer.json
            ? "application/json; charset=utf-8"
            : "text/plain; charset=utf-8",
        )
        .send(answer.body);
    case "failed":
      return reply.code(500).send({ error: "run_failed" });
    case "late":
      return reply.code(504).send({ error: "answer_too_late" });
    case "busy":
      return reply
        .code(429)
        .header("retry-after", String(answer.retryAfter))
        .send({ error: "too_many_runs" });
  }
}
