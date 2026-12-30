import type { PersonChannel, PersonEvent } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";

/**
 * What each kind of notice and each channel is called, on the account's
 * page and in Administration alike.
 */
export function usePersonEventLabels(): {
  events: Record<PersonEvent, string>;
  channels: Record<PersonChannel, string>;
} {
  const { t } = useLingui();
  return {
    events: {
      mention: t`Mention in a comment`,
      reply: t`Reply to your comment or in a thread you take part in, comment on a row you follow`,
      assigned: t`Assigned to a row`,
      automation: t`Message sent by an automation`,
      automation_failed: t`Automation you authored failed`,
      webhook_disabled: t`Webhook you created was disabled`,
      webhook_failing: t`Webhook you created whose address does not answer`,
      author_gone: t`Automations or webhooks you may take over, stopped for want of their author`,
      restore_point_failed: t`Base that could not make its restore point by itself`,
      row_changed: t`Sealed row changed outside`,
      proposal: t`Change proposed to a row, or your proposal answered`,
      role_given: t`Role given to you, or on a base you own`,
      owner_named: t`Someone made an owner`,
      role_ending: t`A role that ends within a week`,
      access_review: t`Roles to review for an access review`,
      account_locked: t`Another account locked (administrators)`,
      admin_access: t`Administrator opened a base you own`,
      acting_as: t`Administrator acting as you`,
      acting_as_bases: t`Administrator acting as someone on your bases`,
      password_changed: t`Your password changed`,
      factors_removed: t`Your second factors removed`,
      factor_added: t`A second factor added to your account`,
      sso_linked: t`Your account linked to an identity provider`,
      locked: t`Your account locked`,
      inactive_soon: t`Your account will soon be disabled`,
      inactive_disabled: t`Your account was disabled for inactivity`,
    },
    channels: {
      in_app: t`In the app`,
      email_immediate: t`Email now`,
      email_daily: t`Daily digest`,
      email_weekly: t`Weekly digest`,
    },
  };
}
