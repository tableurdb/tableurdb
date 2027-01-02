/**
 * Events meant for a person, and the channels they may choose (ADR 0123).
 * Declared once from the inventory of what the product already tells people:
 * the bell's kinds, the security mails, and the notices that currently
 * bypass `notify()`. Instance channels (ADR 0092) are a different catalogue.
 */
import { z } from "zod";
import { namesChange } from "../setting-parts";

/** How a person may receive one event. */
export const PERSON_CHANNELS = [
  "in_app",
  "email_immediate",
  "email_daily",
  "email_weekly",
] as const;

export type PersonChannel = (typeof PERSON_CHANNELS)[number];

/**
 * Every person-facing event the product can raise. A row in the bell uses
 * the same id as `notification_kind` where one exists; security mails that
 * never wrote a bell row use their own ids (`locked`, `password_changed`, …).
 */
export const PERSON_EVENTS = [
  "mention",
  "reply",
  "assigned",
  "automation",
  "automation_failed",
  "webhook_disabled",
  "webhook_failing",
  "author_gone",
  "restore_point_failed",
  "row_changed",
  "proposal",
  "role_given",
  "owner_named",
  "role_ending",
  "access_review",
  "account_locked",
  "admin_access",
  "acting_as",
  "acting_as_bases",
  "password_changed",
  "factors_removed",
  "factor_added",
  "sso_linked",
  "locked",
  "inactive_soon",
  "inactive_disabled",
] as const;

export type PersonEvent = (typeof PERSON_EVENTS)[number];

export type PersonEventDefinition = {
  id: PersonEvent;
  /**
   * Channels the person may not remove. Empty: every channel is optional.
   * Security and emergency notices keep at least immediate email so the
   * person always hears what happened to their account or their data.
   */
  required: readonly PersonChannel[];
  /** Built-in defaults until an administrator sets instance defaults. */
  defaults: readonly PersonChannel[];
  /**
   * Whether the event is about a base or a table the person may mute.
   * Account and security events are never muted that way.
   */
  scoped: boolean;
};

/**
 * Catalogue. Required channels, and why they stay on:
 *
 * - `locked`, `password_changed`, `factors_removed`, `factor_added`,
 *   `sso_linked`,
 *   `inactive_soon`, `inactive_disabled`: the only warning that someone
 *   else is changing the account, or that it will be disabled. Turning
 *   them off would hide a compromise.
 * - `admin_access`, `acting_as`, `acting_as_bases`: an administrator used
 *   emergency powers on the person's base, as the person, or on the bases
 *   that person can reach (ADR 0189). Accountability requires the notice;
 *   the person may still silence the bell, not the mail.
 *
 * Invitations and the administrator's operational broadcast stay outside
 * this catalogue: the former carries the only link to join; the latter
 * ignores preferences on purpose (ADR 0052).
 */
const AT_ONCE: readonly PersonChannel[] = ["in_app", "email_immediate"];
const BY_MAIL: readonly PersonChannel[] = ["email_immediate"];

/** About the person's work in a base: every channel theirs to choose. */
function aboutWork(id: PersonEvent): PersonEventDefinition {
  return { id, required: [], defaults: AT_ONCE, scoped: true };
}

/** An administrator's emergency power: the mail stays. */
function emergency(id: PersonEvent, scoped: boolean): PersonEventDefinition {
  return { id, required: BY_MAIL, defaults: AT_ONCE, scoped };
}

/** The account's own safety: by mail, always. */
function safety(id: PersonEvent): PersonEventDefinition {
  return { id, required: BY_MAIL, defaults: BY_MAIL, scoped: false };
}

export const PERSON_EVENT_CATALOG: ReadonlyArray<PersonEventDefinition> = [
  aboutWork("mention"),
  aboutWork("reply"),
  aboutWork("assigned"),
  // What an automation's own "notify" action sends, and an automation that
  // failed, told to whoever made it.
  aboutWork("automation"),
  aboutWork("automation_failed"),
  aboutWork("webhook_disabled"),
  // Its address has been out of order for two hours (ADR 0283).
  aboutWork("webhook_failing"),
  // Automations and webhooks that stopped, whoever made them being gone
  // (ADR 0290): to whoever may take them over.
  aboutWork("author_gone"),
  // A restore point a base could not make by itself (ADR 0263): to whoever
  // asked for them, or to those who manage it once they no longer do.
  aboutWork("restore_point_failed"),
  aboutWork("row_changed"),
  // A change proposed to a row (ADR 0237): to whoever may apply it, then
  // its answer to whoever proposed it.
  aboutWork("proposal"),
  aboutWork("role_given"),
  aboutWork("owner_named"),
  // A role that ends within a week (ADR 0148): to whom it is given, and
  // to whoever may change it; theirs to choose how, as a role given is.
  { id: "role_ending", required: [], defaults: AT_ONCE, scoped: false },
  // Roles to review (ADR 0150): to whoever has lines to answer, when the
  // review starts and three days before its last day.
  { id: "access_review", required: [], defaults: AT_ONCE, scoped: false },
  { id: "account_locked", required: [], defaults: AT_ONCE, scoped: false },
  emergency("admin_access", true),
  emergency("acting_as", false),
  emergency("acting_as_bases", false),
  safety("password_changed"),
  safety("factors_removed"),
  safety("factor_added"),
  safety("sso_linked"),
  safety("locked"),
  safety("inactive_soon"),
  safety("inactive_disabled"),
];

const byId = new Map(
  PERSON_EVENT_CATALOG.map((event) => [event.id, event] as const),
);

export function personEvent(id: PersonEvent): PersonEventDefinition {
  const found = byId.get(id);
  if (!found) throw new Error(`unknown person event: ${id}`);
  return found;
}

/** Whether a person may turn this channel off for this event. */
export function channelIsOptional(
  event: PersonEvent,
  channel: PersonChannel,
): boolean {
  return !personEvent(event).required.includes(channel);
}

export const personChannelSchema = z.enum(PERSON_CHANNELS);
export const personEventSchema = z.enum(PERSON_EVENTS);

export const personChannelsSchema = z
  .array(personChannelSchema)
  .max(PERSON_CHANNELS.length)
  .transform((channels) => [...new Set(channels)]);

/** What is changed of them: each channel chosen or left (ADR 0311). */
export const personChannelsChangeSchema = namesChange(
  personChannelsSchema,
  personChannelSchema,
);
export type PersonChannelsChange = z.infer<typeof personChannelsChangeSchema>;

/**
 * Merges a person's choice with the event's required channels. Required
 * ones are always kept, even when the person clears the list.
 */
export function withRequiredChannels(
  event: PersonEvent,
  chosen: readonly PersonChannel[],
): PersonChannel[] {
  const required = personEvent(event).required;
  return [...new Set([...required, ...chosen])];
}
