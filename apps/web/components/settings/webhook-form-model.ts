import {
  filterInputSchema,
  type FilterCondition,
  type FilterGroup,
  WEBHOOK_EVENTS,
} from "@tableurdb/core";
import type { RouterOutputs } from "../../lib/trpc";
import { headerRefusal, headersOfLines } from "../table/automation-problems";
import { countConditions } from "../table/filter-builder";

type HookEvent = (typeof WEBHOOK_EVENTS)[number];

export type Hook = RouterOutputs["catalog"]["webhooks"]["webhooks"][number];

/** A header as it is typed. */
export type HeaderLine = [name: string, value: string];

/** A webhook as its form holds it. */
export type WebhookDraft = {
  name: string;
  kind: "http" | "smtp";
  target: string;
  events: HookEvent[];
  watch: string[];
  filter: FilterGroup;
  includeValues: boolean;
  /** Whether the headers it was saved with stay: they are never read back. */
  keepHeaders: boolean;
  headers: HeaderLine[];
};

const NO_CONDITION: FilterGroup = {
  conjunction: "and",
  conditions: [],
};

/** A condition without what names a field the table no longer has. */
function onLiveFields(
  group: FilterGroup,
  fields: ReadonlySet<string>,
): FilterGroup {
  const conditions = group.conditions.flatMap(
    (node): (FilterCondition | FilterGroup)[] => {
      if (!("conjunction" in node))
        return fields.has(node.column) ? [node] : [];
      const inner = onLiveFields(node, fields);
      return inner.conditions.length > 0 ? [inner] : [];
    },
  );
  return { ...group, conditions };
}

/** What the form starts from: a webhook to change, or a new one. */
export function webhookDraft(
  hook: Hook | null,
  fields: ReadonlySet<string>,
): WebhookDraft {
  const filter = filterInputSchema.safeParse(hook?.filter);
  return {
    name: hook?.name ?? "",
    kind: hook?.kind ?? "http",
    target: hook?.target ?? "",
    events: hook
      ? WEBHOOK_EVENTS.filter((event) => hook.events.includes(event))
      : ["insert", "update", "delete"],
    // One that went stays until it is taken out by hand: the last of them
    // gone, the webhook would follow every field.
    watch: hook?.watchColumns ?? [],
    filter: filter.success ? onLiveFields(filter.data, fields) : NO_CONDITION,
    includeValues: hook?.includeValues ?? false,
    keepHeaders: hook?.hasHeaders ?? false,
    headers: [],
  };
}

/** The headers a draft gives, if any: a mail has none. */
export function draftHeaders(
  draft: WebhookDraft,
): Record<string, string> | undefined {
  if (draft.kind !== "http") return undefined;
  const { headers } = headersOfLines(draft.headers);
  return Object.keys(headers).length > 0 ? headers : undefined;
}

/**
 * The first of a draft's headers that is refused, by its line, and why: a
 * value alone names none. An empty line is no header.
 */
export function draftHeaderRefusal(
  draft: WebhookDraft,
): { line: number; why: "name" | "reserved" | "twice" } | null {
  if (draft.kind !== "http" || draft.keepHeaders) return null;
  const { headers, keys } = headersOfLines(draft.headers);
  const names = Object.keys(headers);
  for (const [line, key] of keys.entries()) {
    const why =
      key === undefined ? null : headerRefusal(names, names.indexOf(key));
    if (why) return { line, why };
  }
  return null;
}

/** Whether two lists hold the same names, in whatever order. */
function sameNames(left: readonly string[], right: readonly string[]) {
  return (
    left.length === right.length && left.every((name) => right.includes(name))
  );
}

/**
 * What a draft changes in its webhook. Nothing else is sent: whoever says
 * what a webhook sends, and where, is who it reads the rows as from then
 * on, and a new name alone makes nobody that.
 */
export function webhookChanges(hook: Hook, draft: WebhookDraft) {
  const filter = countConditions(draft.filter) > 0 ? draft.filter : null;
  const watch = draft.events.includes("update") ? draft.watch : [];
  const headers = draftHeaders(draft);
  return {
    ...(draft.name.trim() === hook.name ? {} : { name: draft.name.trim() }),
    ...(draft.target.trim() === hook.target
      ? {}
      : { target: draft.target.trim() }),
    ...(sameNames(draft.events, hook.events) ? {} : { events: draft.events }),
    ...(sameNames(watch, hook.watchColumns ?? [])
      ? {}
      : { watchColumns: watch.length > 0 ? watch : null }),
    ...(JSON.stringify(filter) === JSON.stringify(hook.filter ?? null)
      ? {}
      : { filter }),
    // Saved as it is, one whose maker is gone is its saver's: said by what
    // it sends (ADR 0290).
    ...(draft.includeValues === hook.includeValues && !hook.authorGone
      ? {}
      : { includeValues: draft.includeValues }),
    ...(hook.hasHeaders && draft.keepHeaders
      ? {}
      : headers
        ? { headers }
        : hook.hasHeaders
          ? { headers: null }
          : {}),
  };
}

/**
 * Whether a form holds what was typed and not sent: anything of a new
 * webhook's, and of one to change what it did not open with. A condition on
 * a field that went is left out as it opens, which nobody typed.
 */
export function webhookTyped(
  hook: Hook | null,
  opened: WebhookDraft,
  draft: WebhookDraft,
): boolean {
  if (!hook) {
    return (
      [draft.name, draft.target, ...draft.headers.flat()].some(
        (text) => text.trim() !== "",
      ) || countConditions(draft.filter) > 0
    );
  }
  return (
    JSON.stringify(webhookChanges(hook, draft)) !==
    JSON.stringify(webhookChanges(hook, opened))
  );
}
