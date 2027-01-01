/**
 * What a call out of the instance failed by, as a delivery keeps it: a
 * phrase the screens translate (`apps/web/lib/known-text.ts`), never the
 * error's own message, which may quote an address that is a secret. An
 * answer's status is kept as `HTTP <n>`, and the operator's proxy's own as
 * `HTTP <n> (proxy)`.
 */
export const OUTBOUND_FAILURES = {
  blocked: "Blocked target",
  network: "Network error",
  timeout: "Timeout",
  tooLarge: "Answer too large",
  unknownHost: "Unknown host",
  refused: "Connection refused",
  proxy: "Proxy unreachable",
  tls: "TLS error",
  noMail: "Mail is not configured",
  sealed: "Sealed with a lost key",
  notTold: "Not told any more",
  unprepared: "Could not be prepared",
  webhookOff: "Webhook disabled",
  channelOff: "Channel disabled",
} as const;
