import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { AdminPath } from "./admin-sections";

/** A setting of a page, as the page itself names it. */
export type NamedSetting = {
  /** The `id` of its control, or of its section: where a link lands. */
  id: string;
  name: MessageDescriptor;
  /** The title it stands under, when its name alone would not tell. */
  under?: MessageDescriptor;
};

/**
 * What the pages of Administration hold, by the names they show: "Find a
 * setting" finds each by its own, and leads to it. A page's settings are
 * added here with it; `admin-settings.test.ts` reads the pages and names
 * the ones that are not.
 */
export const ADMIN_SETTINGS: Partial<
  Record<AdminPath, readonly NamedSetting[]>
> = {
  "/admin/security": [
    { id: "policy-emergency", name: msg`In an emergency` },
    { id: "policy-mfa-scope", name: msg`Who needs a second factor` },
    { id: "policy-sso-mfa", name: msg`After single sign-on` },
    { id: "policy-sso-only", name: msg`Who may sign in with a password` },
    {
      id: "policy-lockout-threshold",
      name: msg`Lock an account after`,
      under: msg`Failed sign-ins`,
    },
    {
      id: "policy-lockout-minutes",
      name: msg`For`,
      under: msg`Failed sign-ins`,
    },
    {
      id: "policy-lock-alerts",
      name: msg`Tell administrators`,
      under: msg`Failed sign-ins`,
    },
    { id: "policy-base-creation", name: msg`Who can create bases` },
    { id: "policy-api-tokens", name: msg`Who can create API tokens` },
    { id: "policy-invitations", name: msg`Whom owners can invite` },
    { id: "policy-inactive-days", name: msg`Disable accounts nobody uses` },
    {
      id: "policy-session-idle",
      name: msg`End a session after this long without activity`,
    },
    {
      id: "policy-session-max",
      name: msg`End it in any case after`,
      under: msg`Sessions`,
    },
    {
      id: "policy-signin-allowlist",
      name: msg`Allowed CIDR ranges`,
      under: msg`Sign-in addresses`,
    },
    {
      id: "policy-password-length",
      name: msg`Minimum length`,
      under: msg`Passwords`,
    },
    { id: "policy-password-reset", name: msg`Who can start a password reset` },
    {
      id: "policy-token-days",
      name: msg`A token, a link or a feed lives at most`,
    },
    { id: "policy-public-links", name: msg`Public links` },
    { id: "policy-automation-scripts", name: msg`Scripts in automations` },
    {
      id: "policy-auth-retention",
      name: msg`Keep events for`,
      under: msg`Sign-in trail`,
    },
    {
      id: "policy-audit-retention",
      name: msg`Keep changes for`,
      under: msg`Change trail`,
    },
    {
      id: "policy-trail-to-collector",
      name: msg`Send to the collectors`,
      under: msg`Change trail`,
    },
    {
      id: "policy-trash-days",
      name: msg`Keep deleted items for`,
      under: msg`Trash`,
    },
    { id: "policy-restore-point-days", name: msg`Keep restore points for` },
  ],
  "/admin/connections": [
    { id: "connection-smtp", name: msg`Email (SMTP)` },
    { id: "connection-oidc", name: msg`OpenID Connect` },
    { id: "connection-saml", name: msg`SAML` },
    { id: "connection-siem", name: msg`SIEM webhook` },
    { id: "connection-syslog", name: msg`Syslog collector` },
  ],
  "/admin/connections/notifications": [
    { id: "notifications-private", name: msg`Private networks` },
    { id: "notifications-channels", name: msg`Channels and heartbeats` },
  ],
  "/admin/instance": [
    { id: "setting-maintenance", name: msg`Maintenance` },
    { id: "setting-banner", name: msg`Announcement` },
    { id: "setting-signup", name: msg`Sign-ups` },
    { id: "setting-domains", name: msg`Sign-up domains` },
    { id: "setting-locale", name: msg`Default language` },
    { id: "setting-time-zone", name: msg`Time zone` },
    { id: "setting-week-start", name: msg`A week starts on` },
    { id: "setting-attachment-mb", name: msg`Largest attachment` },
    {
      id: "setting-attachment-refused-ext",
      name: msg`Refused file extensions`,
    },
    { id: "setting-map-tiles", name: msg`Map tiles` },
    { id: "setting-map-credit", name: msg`Credit shown on maps` },
  ],
  "/admin/instance/identity": [
    { id: "identity-name", name: msg`Name`, under: msg`On the screens` },
    { id: "identity-message", name: msg`Note on the sign-in pages` },
    { id: "identity-sender", name: msg`Sender name`, under: msg`In mail` },
    { id: "identity-signature", name: msg`Signature`, under: msg`In mail` },
    { id: "identity-invitation", name: msg`Note in invitations` },
  ],
  "/admin/instance/health": [
    {
      id: "alert-alertBackupHours",
      name: msg`No backup has succeeded for`,
      under: msg`Alerts`,
    },
    {
      id: "alert-alertStoragePercent",
      name: msg`The volume the files are on is full at`,
      under: msg`Alerts`,
    },
    {
      id: "alert-alertCertificateDays",
      name: msg`The certificate expires within`,
      under: msg`Alerts`,
    },
    {
      id: "alert-alertFailures",
      name: msg`Jobs, webhooks, and automations failed in 24 hours`,
      under: msg`Alerts`,
    },
    { id: "backups-every", name: msg`Back up`, under: msg`Backups` },
    { id: "backups-keep", name: msg`Keep each one for`, under: msg`Backups` },
    {
      id: "backups-key",
      name: msg`Encrypt them to this age key`,
      under: msg`Backups`,
    },
    { id: "health-usage", name: msg`Usage` },
    { id: "health-sources", name: msg`Load by source` },
    { id: "health-https", name: msg`Encrypted connection (HTTPS)` },
  ],
  "/admin/instance/support": [
    { id: "support-mail", name: msg`Message accounts` },
    { id: "support-jobs", name: msg`Jobs` },
    { id: "support-deliveries", name: msg`Deliveries that failed` },
  ],
};
