import { DEFAULT_CHANNEL_EVENTS } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  chooseProvider,
  draftOf,
  fieldTexts,
  newDraft,
  splitFields,
  type Integration,
  type Provider,
} from "./notify-model";

function provider(
  id: string,
  fields: Provider["fields"] = [],
  singleton = false,
): Provider {
  return {
    id,
    family: singleton ? "metrics" : "channel",
    label: id,
    docsUrl: "https://docs.example.org/",
    subscribes: !singleton,
    singleton,
    fields,
  };
}

const WEBHOOK_FIELDS: Provider["fields"] = [
  { key: "url", kind: "url", required: true, secret: false },
  { key: "retries", kind: "number", required: false, secret: false },
  { key: "recipients", kind: "strings", required: false, secret: false },
  { key: "secret", kind: "secret", required: false, secret: true },
  { key: "headers", kind: "headers", required: false, secret: true },
];

function saved(change: Partial<Integration>): Integration {
  return {
    id: "i1",
    provider: "webhook",
    name: "Alerts",
    enabled: true,
    status: "active",
    config: {},
    secretsSet: [],
    events: [],
    consecutiveFailures: 0,
    suppressedCount: 0,
    lastDeliveryAt: null,
    lastError: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    schedules: [],
    ...change,
  };
}

describe("the fields sent of an integration", () => {
  it("sends each field in its kind, and the secrets apart", () => {
    expect(
      splitFields(WEBHOOK_FIELDS, {
        url: " https://hooks.example.org/in ",
        retries: "3",
        recipients: "a@example.org\n\n b@example.org ",
        secret: "s3cret",
        headers: "X-Team: ops\nno colon here\n: no name\nX-Empty:",
      }),
    ).toEqual({
      config: {
        url: "https://hooks.example.org/in",
        retries: 3,
        recipients: ["a@example.org", "b@example.org"],
      },
      secrets: { secret: "s3cret", headers: { "X-Team": "ops" } },
    });
  });

  it("sends no secret left blank, so that the one stored stays", () => {
    expect(
      splitFields(WEBHOOK_FIELDS, { url: "https://hooks.example.org/in" }),
    ).toEqual({
      config: {
        url: "https://hooks.example.org/in",
        retries: 0,
        recipients: [],
      },
      secrets: {},
    });
    expect(
      splitFields(WEBHOOK_FIELDS, { url: "x", secret: "   " }).secrets,
    ).toEqual({});
  });
});

describe("a saved integration opened in the form", () => {
  it("shows its fields as typed: a list one item a line", () => {
    const row = saved({
      config: {
        url: "https://hooks.example.org/in",
        recipients: ["a@example.org", 7, "b@example.org"],
        retries: 3,
      },
      secretsSet: ["secret"],
      events: ["job.failed"],
      schedules: ["purge"],
    });
    expect(fieldTexts(WEBHOOK_FIELDS, row)).toEqual({
      url: "https://hooks.example.org/in",
      recipients: "a@example.org\nb@example.org",
      retries: "",
      secret: "",
      headers: "",
    });
    expect(draftOf(row, [provider("webhook", WEBHOOK_FIELDS)])).toEqual({
      editing: "i1",
      opened: row,
      providerId: "webhook",
      name: "Alerts",
      values: {
        url: "https://hooks.example.org/in",
        recipients: "a@example.org\nb@example.org",
        retries: "",
        secret: "",
        headers: "",
      },
      events: ["job.failed"],
      schedules: ["purge"],
      scheduleFilter: "",
    });
  });

  it("never shows a secret, and shows nothing of a provider no longer offered", () => {
    const row = saved({ config: { secret: "leaked?" } });
    expect(fieldTexts(WEBHOOK_FIELDS, row).secret).toBe("");
    expect(fieldTexts(WEBHOOK_FIELDS, undefined)).toEqual({
      url: "",
      retries: "",
      recipients: "",
      secret: "",
      headers: "",
    });
    expect(draftOf(row, []).values).toEqual({});
  });

  it("starts a new one on the default events, apart from the last", () => {
    const first = newDraft();
    first.events.push("user.created");
    expect(newDraft().events).toEqual([...DEFAULT_CHANNEL_EVENTS]);
  });
});

describe("the provider the form shows", () => {
  const offered = [
    provider("metrics", [], true),
    provider("ntfy"),
    provider("webhook"),
  ];

  it("keeps the one chosen, and offers no probe", () => {
    const { addable, chosen } = chooseProvider(offered, "ntfy");
    expect(addable.map((item) => item.id)).toEqual(["ntfy", "webhook"]);
    expect(chosen?.id).toBe("ntfy");
  });

  it("takes the webhook, then the first offered, for none or a probe", () => {
    expect(chooseProvider(offered, null).chosen?.id).toBe("webhook");
    expect(chooseProvider(offered, "metrics").chosen?.id).toBe("webhook");
    expect(chooseProvider(offered.slice(0, 2), null).chosen?.id).toBe("ntfy");
    expect(chooseProvider(offered.slice(0, 1), null).chosen).toBeUndefined();
  });
});
