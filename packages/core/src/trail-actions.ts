/**
 * What the two trails of Administration can be searched by: the change
 * trail's actions and the sign-in trail's, one list each for the API that
 * reads them and the screens that offer them.
 */
import type { SignOnRefusal } from "./errors";
import type { InstanceSettings } from "./instance";
import type { InstanceCaller } from "./rbac";
import type { RelaxationKey } from "./relaxations";

export const CHANGE_ACTIONS = [
  "insert",
  "update",
  "delete",
  "submit",
  "lock",
  "unlock",
  "sign",
  "transition",
  "catalog",
  "export",
  "open",
  "purge",
  "access",
] as const;

/** The words that say what a change came through. */
export const CHANGE_SOURCES = [
  "web",
  "api",
  "import",
  "automation",
  "form",
  "proposal",
  "revert",
  "restore",
  "trash",
  "purge",
  "duplicate",
  "template",
  "snapshot",
  "conversion",
  "circuit",
  "schedule",
  "external",
  "check",
  "oauth",
  "sso",
  "scim",
  "signup",
  "invitation",
  "review",
  "ended",
  "retention",
  "worker",
  "command",
  "operator",
  "environment",
  "demo",
  // What versions up to 0.37.0 wrote of a row refused to its writer.
  "refused",
] as const;

export type ChangeSource = (typeof CHANGE_SOURCES)[number];

/** The word a change's source starts with, when it is one of ours. */
export function changeSourceOf(
  source: string | null | undefined,
): ChangeSource | undefined {
  const word = source?.split(":", 1)[0];
  return CHANGE_SOURCES.find((known) => known === word);
}

export const SIGN_IN_ACTIONS = [
  "account_created",
  "login_success",
  "login_failure",
  "proof_failed",
  "logout",
  "session_revoked",
  "factors_cleared",
  "factor_added",
  "token_created",
  "install_token_issued",
  "install_token_used",
  "tokens_revoked",
  "account_locked",
  "account_unlocked",
  "password_changed",
  "password_reset_requested",
  "password_reset",
  "settings_changed",
  "relaxation_enabled",
  "relaxation_disabled",
  "account_disabled",
  "account_erased",
  "account_updated",
  "acting_as_started",
  "acting_as_ended",
  "account_data_exported",
  "sso_unlinked",
  "operator_mail_sent",
  "trail_purged",
] as const;

export type SignInAction = (typeof SIGN_IN_ACTIONS)[number];

/** How someone proved who they were, or what acted, as the trail keeps it. */
export type SignInMethod =
  | "password"
  | "totp"
  | "backup"
  | "webauthn"
  | "email"
  | "oidc"
  | "saml"
  | "github"
  | "signup"
  | "admin"
  /** With a token of the administration API (ADR 0086). */
  | "admin_token"
  | "scim"
  /** What the operator ran on the instance's own command line. */
  | "command"
  /** What the instance's environment sets, read when it starts. */
  | "environment";

/** What a signed-in person gave a proof again for (`proof_failed`). */
export type ProofPurpose =
  | "signature"
  | "administration"
  | "second_factor"
  | "own_password"
  | "own_address"
  | "own_account";

/**
 * What the trail says of an event besides its action: a closed list, so that
 * the screen that shows it has words for each.
 */
export type SignInDetail =
  | ProofPurpose
  /** Why a single sign-on was refused: what its sign-in page said. */
  | SignOnRefusal
  | "invalid_credentials"
  | "mfa_failed"
  | "admin_disable"
  | "admin_erase"
  /** What an administrator corrected on an account (`account_updated`). */
  | "display_name"
  | "email"
  /**
   * A role of Administration given or taken away (`account_updated`), or
   * given until a day, with no end again, or removed by its end (ADR 0147):
   * an administrator's has none.
   */
  | "admin_granted"
  | "admin_revoked"
  | `${Exclude<InstanceCaller, "administrator">}_${"granted" | "revoked" | "until" | "no_end" | "ended"}`
  /** A disabled account enabled again (`account_updated`). */
  | "enabled"
  /** What a leaving person owned and made, handed to another (ROADMAP #21). */
  | "handed_over"
  | "admin_revoke_session"
  | "admin_revoke_user"
  | "admin_revoke_all"
  /** Every API token of the instance, revoked in an emergency. */
  | "every_token"
  | "maintenance"
  | "account_locked"
  | "admin_unlock"
  | "self_service"
  /** One API token created or revoked by its owner. */
  | "self_service_token"
  /** An account made for a program (`account_created`), and a token of it. */
  | "for_program"
  /**
   * An application's grant ended because its code or one of its refresh
   * tokens was given a second time (`tokens_revoked`).
   */
  | "oauth_replay"
  /** A token made for an application: its first, or one of its renewals. */
  | "oauth_grant"
  | "oauth_refresh"
  /** An application made or taken away (`settings_changed`). */
  | "oauth_client"
  | "oauth_client_revoked"
  | "oauth_client_restored"
  /** Acting as someone: ended by the administrator, or by its time. */
  | "stopped"
  | "expired"
  /** Sessions or tokens ended because the identity provider changed the account. */
  | "scim"
  /** Sessions the identity provider said had ended there. */
  | "provider_logout"
  /** Password sessions and tokens ended as sign-in moved to the provider. */
  | "sso_only"
  | "admin_reset"
  | "reset_link"
  /** Disabled after the instance's delay without activity (ADR 0044). */
  | "inactive"
  /** A setting that changed (`settings_changed`): its key. */
  | keyof InstanceSettings
  /** The instance's logo, set or removed (ADR 0072). */
  | "logo"
  /** An integration saved or cleared from Administration (ADR 0050). */
  | "smtp"
  | "oidc"
  | "saml"
  | "github"
  | "siem"
  | "syslog"
  /** A notification channel saved, changed, or removed (ADR 0092). */
  | "notify"
  /** The instance's default channels of a person's notices (ADR 0123). */
  | "notification_defaults"
  /** A requirement relaxed, or strict again (ADR 0140). */
  | RelaxationKey
  /** Operator mail recipients (ADR 0052): all active, or a chosen list. */
  | "all_active"
  | "selected"
  /** An account created as an instance administrator (`account_created`). */
  | "as_admin";
