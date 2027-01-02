/**
 * Words the server sends as values, not as errors: the names and
 * descriptions of the base templates (their tables come named in the
 * reader's language, as a base made will name them), webhook and
 * automation outcomes, row statuses. Each one has a message
 * here; a value this file does not know shows as it is.
 */
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/** A text with no translation: it shows as it is. */
export function raw(text: string): MessageDescriptor {
  return { id: text, message: text };
}

const KNOWN: Record<string, MessageDescriptor> = {
  // Base templates (packages/core/src/templates.ts).
  CRM: msg`CRM`,
  "Project management": msg`Project management`,
  Inventory: msg`Inventory`,
  "Issue tracking": msg`Issue tracking`,
  "Companies, contacts, and deals, with a kanban pipeline.": msg`Companies, contacts, and deals, with a kanban pipeline.`,
  "Projects and tasks, with a timeline and a status board.": msg`Projects and tasks, with a timeline and a status board.`,
  "Products, suppliers, and reorder points.": msg`Products, suppliers, and reorder points.`,
  "Tickets with severity, assignee, and a report form.": msg`Tickets with severity, assignee, and a report form.`,
  Events: msg`Events`,
  "Sessions on a calendar, their venues, and a form where attendees register.": msg`Sessions on a calendar, their venues, and a form where attendees register.`,
  Hiring: msg`Hiring`,
  "Open positions and their candidates, moved through the stages on a board.": msg`Open positions and their candidates, moved through the stages on a board.`,

  // Webhook deliveries and automation steps.
  Timeout: msg`Timeout`,
  "Blocked target": msg`Blocked target (private or internal address)`,
  "Unknown host": msg`Unknown host`,
  "Connection refused": msg`Connection refused`,
  "Proxy unreachable": msg`Proxy unreachable`,
  "TLS error": msg`TLS error`,
  "Network error": msg`Network error`,
  "Internal error": msg`Internal error`,
  "Answer too large": msg`Answer too large`,
  "Mail is not configured": msg`Mail is not configured`,
  "Sealed with a lost key": msg`The instance no longer holds the key that sealed its secret: give it again`,
  "Could not be prepared": msg`Not sent: the instance could not prepare it. Its log says why`,
  "Not told any more": msg`Not sent: the person this webhook sends as may no longer read or export this`,
  "Webhook disabled": msg`Not sent: the webhook was switched off before its turn came`,
  "Channel disabled": msg`Not sent: the channel was switched off before its turn came`,
  "No row to try on": msg`This table has no row to try on`,
  "Loop limit": msg`Stopped: automation loop`,
  "Rate limit": msg`Stopped: too many runs a minute`,
  // The wait is set in Administration, an hour to a week; a run keeps no
  // figure of it.
  "Delayed too long": msg`Dropped: it waited for its turn longer than this instance allows`,
  "Stopped by hand": msg`Stopped by hand while it waited`,
  "Switched off": msg`Not continued: the automation was switched off when its wait ended`,
  "Wait removed": msg`Not continued: this wait is no longer in the automation`,
  "Automation changed": msg`Not continued: someone else has changed the automation since, and the rest would have been done in the name of whoever started it`,
  "Done meanwhile": msg`Not continued: before its turn came, the automation ran on this row again, and may have done what was left`,
  "Actions changed": msg`Not continued: an action already done has changed since, so nothing says what is left`,
  "Author changed": msg`Not continued: someone else has saved the automation since, and may not be handed what it had read or the link it had made`,
  "Process stopped": msg`Stopped: the instance stopped while it ran, and it was not run again`,
  "Invalid email settings": msg`Invalid email settings`,
  "Scripts disabled": msg`Scripts in automations are turned off on this instance`,
  "Script took too long": msg`The script took too long and was stopped`,
  "Script used too much memory": msg`The script used too much memory and was stopped`,
  "Script stopped": msg`The script was stopped`,
  "Script reason withheld": msg`The automation’s script gave a reason that may quote data you cannot read: ask an owner of the base`,
  "Not configured": msg`Not configured`,
  "Field gone": msg`Not run: a field it names was deleted or is in the trash`,
  "Figure not read": msg`Not run: the figure it watches could not be read for an hour. It is still tried every 15 minutes`,
  "A trial does not write": msg`A trial does not write`,
  "A trial does not call an address": msg`A trial does not call an address`,
  "Script field gone": msg`Not run: its script may read a field that was deleted, until it is saved again`,

  // Row statuses.
  draft: msg`Draft`,
  submitted: msg`Submitted`,
  locked: msg`Locked`,
  signed: msg`Signed`,

  // Service health.
  listening: msg`Listening`,
  reconnecting: msg`Reconnecting…`,
};

export function knownText(value: string): MessageDescriptor | undefined {
  return Object.hasOwn(KNOWN, value) ? KNOWN[value] : undefined;
}

/** The message of a value the server sends, or the value itself. */
export function known(value: string): MessageDescriptor {
  return knownText(value) ?? raw(value);
}
