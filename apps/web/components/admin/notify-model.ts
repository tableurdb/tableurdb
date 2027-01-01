/**
 * What the notifications page holds of an integration (ADR 0092): the
 * provider's fields as typed, and the draft of the one being added or
 * changed. A secret is written and never shown again.
 */
import {
  DEFAULT_CHANNEL_EVENTS,
  type InstanceEventType,
} from "@tableurdb/core";
import type { RouterOutputs } from "../../lib/trpc";

export type Provider = RouterOutputs["admin"]["notify"]["providers"][number];
export type Integration = RouterOutputs["admin"]["notify"]["list"][number];
export type ScheduledAutomation =
  RouterOutputs["admin"]["notify"]["schedules"][number];
type Field = Provider["fields"][number];

/** Headers typed one a line, `Name: value`; a line without both is skipped. */
function parseHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const name = trimmed.slice(0, colon).trim();
    const value = trimmed.slice(colon + 1).trim();
    if (name && value) headers[name] = value;
  }
  return headers;
}

function fieldValue(field: Field, raw: string): unknown {
  if (field.kind === "headers") return parseHeaders(raw);
  if (field.kind === "number") return Number(raw);
  if (field.kind === "strings") {
    return raw
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }
  return raw.trim();
}

/**
 * What is sent of the fields as typed: each in its kind, the secrets
 * apart. A secret left blank is not sent, which keeps the one stored.
 */
export function splitFields(
  fields: readonly Field[],
  values: Readonly<Record<string, string>>,
): { config: Record<string, unknown>; secrets: Record<string, unknown> } {
  const config: Record<string, unknown> = {};
  const secrets: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = values[field.key] ?? "";
    if (!field.secret) config[field.key] = fieldValue(field, raw);
    else if (raw.trim() !== "") secrets[field.key] = fieldValue(field, raw);
  }
  return { config, secrets };
}

/**
 * The fields of a saved integration as the form shows them: a list one
 * item a line, a secret blank. Without one saved, every field is blank.
 */
export function fieldTexts(
  fields: readonly Field[],
  row: Integration | undefined,
): Record<string, string> {
  const texts: Record<string, string> = {};
  for (const field of fields) {
    const value = field.secret || !row ? undefined : row.config[field.key];
    texts[field.key] = Array.isArray(value)
      ? value.filter((item) => typeof item === "string").join("\n")
      : typeof value === "string"
        ? value
        : "";
  }
  return texts;
}

/** The channel or heartbeat being added, or changed, before it is saved. */
export type IntegrationDraft = {
  /** The integration being changed; null adds one. */
  editing: string | null;
  /** It, as it was when the form opened on it. */
  opened: Integration | null;
  /** The provider chosen; null takes the first offered. */
  providerId: string | null;
  name: string;
  values: Record<string, string>;
  events: InstanceEventType[];
  schedules: string[];
  /** What the list of scheduled automations is narrowed to. */
  scheduleFilter: string;
};

export function newDraft(): IntegrationDraft {
  return {
    editing: null,
    opened: null,
    providerId: null,
    name: "",
    values: {},
    events: [...DEFAULT_CHANNEL_EVENTS],
    schedules: [],
    scheduleFilter: "",
  };
}

/** A saved integration, opened to be changed. */
export function draftOf(
  row: Integration,
  providers: readonly Provider[],
): IntegrationDraft {
  const provider = providers.find((item) => item.id === row.provider);
  return {
    editing: row.id,
    opened: row,
    providerId: row.provider,
    name: row.name,
    values: fieldTexts(provider?.fields ?? [], row),
    events: [...row.events],
    schedules: [...row.schedules],
    scheduleFilter: "",
  };
}

/**
 * The providers the form adds (a probe is one of a kind, and has a card
 * of its own), and the one it shows: the one chosen, or else the
 * webhook, or else the first offered.
 */
export function chooseProvider(
  providers: readonly Provider[],
  providerId: string | null,
): { addable: Provider[]; chosen: Provider | undefined } {
  const addable = providers.filter((item) => !item.singleton);
  const chosen =
    addable.find((item) => item.id === providerId) ??
    addable.find((item) => item.id === "webhook") ??
    addable[0];
  return { addable, chosen };
}
