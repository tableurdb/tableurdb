import { z } from "zod";
import { ATTACHMENT_REFUSABLE_KINDS } from "./attachment-types";
import { isTimeZone } from "./field-config";
import { HOST_NAME } from "./oauth-redirect";
import { WEEK_STARTS } from "./week";
import { LOCALES, type Locale } from "./locales";
import { ageRecipientSchema, backupScheduleSchema } from "./backups";
import {
  boundsOf,
  ceilingOf,
  limitChangeSchema,
  limitValuesSchema,
} from "./limits";
import { ownValue } from "./own-value";
import { AppError } from "./errors";
import {
  byName,
  namesChange,
  ofNames,
  type Parting,
  withParts,
} from "./setting-parts";

/** The product's name: what an instance is called until it names itself. */
export const PRODUCT_NAME = "TableurDB";

const SIGNUP_POLICIES = ["open", "invite", "closed"] as const;
type SignupPolicy = (typeof SIGNUP_POLICIES)[number];

/**
 * Who needs a second factor (ADR 0043). Administrators always do; the
 * default adds owners and anyone creating a base, as before.
 */
const MFA_SCOPES = ["admins", "owners", "everyone"] as const;
/**
 * After single sign-on: TableurDB asks for its own second factor, or
 * trusts the identity provider's.
 */
const SSO_MFA_MODES = ["local", "provider"] as const;
/** Who may start a password reset: the person by email, or only an administrator. */
const PASSWORD_RESET_MODES = ["self", "admin"] as const;
/**
 * Public links to views, forms and bases: allowed, only with a password, only
 * for people signed in to the instance (ADR 0261), or off.
 */
const PUBLIC_LINK_MODES = ["allowed", "password", "signed_in", "off"] as const;
/** Who may do something only some may (create a base, an API token). */
const CREATOR_MODES = ["everyone", "admins"] as const;
/** Whom owners may invite: any address, or only the sign-up domains'. */
const INVITATION_MODES = ["anyone", "domains"] as const;
/**
 * The bounds of each number an administrator sets. The lower bounds are
 * floors no setting crosses: brute force always meets a limit, a password
 * keeps 12 characters, the sign-in trail six months (CNIL).
 */
export const POLICY_BOUNDS = {
  lockoutThreshold: { min: 3, max: 20 },
  /** 0 keeps the account locked until an administrator unlocks it. */
  lockoutMinutes: { min: 5, max: 1440 },
  sessionIdleMinutes: { min: 5, max: 480 },
  sessionMaxHours: { min: 1, max: 168 },
  passwordMinLength: { min: 12, max: 64 },
  tokenMaxDays: { min: 1, max: 365 },
  authRetentionDays: boundsOf("retention.sign_in_days"),
  /** 0 never disables an inactive account. */
  inactiveDays: { min: 30, max: 730 },
  /** How long deleted bases, tables, fields, views, and dashboards can come back. */
  trashDays: boundsOf("retention.trash_days"),
  /** How long a base's restore point is kept (ADR 0077). */
  restorePointDays: boundsOf("retention.restore_point_days"),
  /**
   * How long the change trail is kept, once it is not for ever: a year at
   * least, the longest the trash keeps a row, which it restores from the
   * trail.
   */
  auditRetentionDays: { min: 365, max: 3650 },
  alertBackupHours: { min: 6, max: 720 },
  alertStoragePercent: { min: 50, max: 99 },
  alertCertificateDays: { min: 1, max: 90 },
  alertFailures: { min: 1, max: 10_000 },
  /** How long a backup the instance made is kept; 0 keeps them all. */
  backupKeepDays: { min: 1, max: 999 },
} as const;

/** An administrator is never locked out for good: the instance needs one. */
export const ADMIN_LOCK_MINUTES = ceilingOf("protocol.admin_lock_minutes");

const bounded = (key: keyof typeof POLICY_BOUNDS) =>
  z.int().min(POLICY_BOUNDS[key].min).max(POLICY_BOUNDS[key].max);

/** `example.org`, `mail.example.co.uk`: a host name, lower case. */
const domainSchema = z.string().trim().toLowerCase().regex(HOST_NAME);

/**
 * An IPv4/IPv6 address or CIDR for the sign-in allowlist. Shape only; the
 * API checks the bits when it builds the list.
 */
const cidrSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]|[0-9a-fA-F:]+)(?:\/\d{1,3})?$/,
  );

/** `exe` or `.EXE` as a refused extension is kept: `.exe`. */
const extensionSchema = z
  .string()
  .trim()
  .transform((raw) => {
    const withDot = raw.startsWith(".") ? raw : `.${raw}`;
    return withDot.toLowerCase();
  })
  .pipe(z.string().regex(/^\.[a-z0-9]{1,16}$/));

/** Default when neither the setting nor the environment sets a ceiling. */
export const DEFAULT_ATTACHMENT_MAX_BYTES = ceilingOf("attachment.max_bytes");

/** The largest ceiling an instance may choose, in the UI or the environment. */
export const ATTACHMENT_MAX_BYTES_CEILING = ceilingOf(
  "attachment.max_bytes_top",
);

/** One tile's address, from the template an operator gives. */
export function fillMapTileUrl(
  template: string,
  zoom: number,
  x: number,
  y: number,
): string {
  return template
    .replaceAll("{z}", String(zoom))
    .replaceAll("{x}", String(x))
    .replaceAll("{y}", String(y));
}

/**
 * Where map tiles come from (ADR 0068): an HTTPS address with `{z}`,
 * `{x}`, and `{y}` where a tile's zoom, column, and row go, and nothing
 * in it that signs in.
 */
const mapTileUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    if (!["{z}", "{x}", "{y}"].every((part) => value.includes(part))) {
      return false;
    }
    try {
      const url = new URL(fillMapTileUrl(value, 0, 0, 0));
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  });

/**
 * Text an administrator writes that goes on one line: a name in a page's
 * heading, a mail's subject, or its From header. No control character, so
 * that nothing written here can start a new header line.
 */
const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^\P{Cc}*$/u);

/** Text of several lines: line breaks and tabs, no other control character. */
const lines = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[\P{Cc}\n\r\t]*$/u)
    .transform((text) => text.replace(/\r\n?/g, "\n"));

/** The setting that holds a language's text: `mailSignatureFr` for French. */
type LocaleKey<
  Prefix extends string,
  Language extends Locale = Locale,
> = `${Prefix}${Capitalize<Language>}`;

/** A text's setting for each language the app speaks, by language. */
function localeKeys<Prefix extends string>(
  prefix: Prefix,
): { [Language in Locale]: LocaleKey<Prefix, Language> } {
  return Object.fromEntries(
    LOCALES.map((locale) => [
      locale,
      `${prefix}${locale.slice(0, 1).toUpperCase()}${locale.slice(1)}`,
    ]),
  ) as { [Language in Locale]: LocaleKey<Prefix, Language> };
}

/** The same thing under each of those settings: a language added brings its own. */
function inEachLanguage<Prefix extends string, Value>(
  keys: { [Language in Locale]: LocaleKey<Prefix, Language> },
  value: Value,
): Record<LocaleKey<Prefix>, Value> {
  return Object.fromEntries(
    LOCALES.map((locale) => [keys[locale], value]),
  ) as Record<LocaleKey<Prefix>, Value>;
}

/** The setting that holds a language's signature. */
export const MAIL_SIGNATURE_KEYS = localeKeys("mailSignature");

/** The setting that holds a language's invitation note. */
export const MAIL_INVITATION_KEYS = localeKeys("mailInvitation");

const fields = {
  signup: z.enum(SIGNUP_POLICIES),
  defaultLocale: z.enum(LOCALES),
  /**
   * Where the instance tells the time when nobody's browser says it: its mail,
   * its automations, a row a program adds (ADR 0273).
   */
  defaultTimeZone: z.string().max(64).refine(isTimeZone),
  /** The day a week starts on, for everyone (ADR 0275). */
  weekStart: z.enum(WEEK_STARTS),
  /** Only administrators may work while it is on (ADR 0042). */
  maintenance: z.boolean(),
  /** A short announcement every signed-in person sees; null shows none. */
  banner: z.string().trim().max(500).nullable(),
  mfaScope: z.enum(MFA_SCOPES),
  ssoMfa: z.enum(SSO_MFA_MODES),
  /**
   * When true, only single sign-on opens a session for non-administrators.
   * Administrators keep a password as break-glass (ADR 0053).
   */
  ssoOnly: z.boolean(),
  /**
   * Client addresses that may open an interactive session. Empty means
   * any. API tokens, SCIM, and metrics stay out of this list.
   */
  signInAllowlist: z
    .array(cidrSchema)
    .max(50)
    .transform((entries) => [...new Set(entries)]),
  /** Failed passwords and codes in a row that lock an account. */
  lockoutThreshold: bounded("lockoutThreshold"),
  lockoutMinutes: z.union([z.literal(0), bounded("lockoutMinutes")]),
  sessionIdleMinutes: bounded("sessionIdleMinutes"),
  sessionMaxHours: bounded("sessionMaxHours"),
  passwordMinLength: bounded("passwordMinLength"),
  passwordReset: z.enum(PASSWORD_RESET_MODES),
  /** The longest an API token lives, the ones made before included. */
  tokenMaxDays: bounded("tokenMaxDays"),
  publicLinks: z.enum(PUBLIC_LINK_MODES),
  /** Addresses sign-up and SSO accept for a new account; empty means any. */
  signupDomains: z
    .array(domainSchema)
    .max(50)
    .transform((domains) => [...new Set(domains)]),
  authRetentionDays: bounded("authRetentionDays"),
  invitations: z.enum(INVITATION_MODES),
  baseCreation: z.enum(CREATOR_MODES),
  apiTokens: z.enum(CREATOR_MODES),
  /**
   * The hosts whose applications may introduce themselves by an address (ADR
   * 0276), instead of being registered one by one. Empty, the default: none.
   */
  applicationHosts: z
    .array(domainSchema)
    .max(50)
    .transform((hosts) => [...new Set(hosts)]),
  /** Days without activity after which an account is disabled; 0 never. */
  inactiveDays: z.union([z.literal(0), bounded("inactiveDays")]),
  /** Tell administrators when an account locks (ADR 0044). */
  lockAlerts: z.boolean(),
  /**
   * Whether Administration may ask GitHub for a newer release (ADR 0048).
   * Off by default: the instance does not call home.
   */
  releaseCheck: z.boolean(),
  /**
   * Whether automations may run scripts (ADR 0099). Off by default: an
   * instance runs code its members wrote only once an administrator
   * said so.
   */
  automationScripts: z.boolean(),
  /**
   * Whether the change trail's fingerprints go to the collectors (ADR
   * 0120). Off by default: an operator sizes the collector first.
   */
  trailToCollector: z.boolean(),
  /**
   * Largest attachment in bytes (ADR 0050). Null keeps the environment
   * bootstrap, then the built-in 20 MiB default.
   */
  attachmentMaxBytes: z.union([
    z.null(),
    z.int().min(1024).max(ATTACHMENT_MAX_BYTES_CEILING),
  ]),
  /**
   * The limits an administrator set in "Limits and usage" (ADR 0132), each
   * within its bounds; a limit left out keeps the catalogue's value.
   */
  limits: limitValuesSchema,
  /**
   * File extensions an administrator refuses (ROADMAP #39), each with a
   * leading dot. Empty means every extension is taken. A name is the
   * uploader's to choose: what a file is, whatever its name, is the kinds
   * below.
   */
  attachmentRefusedExtensions: z
    .array(extensionSchema)
    .max(100)
    .transform((entries) => [...new Set(entries)]),
  /**
   * Kinds of file refused whatever their name (ROADMAP #39), each told by
   * its first bytes: a program, a script, a page a browser would run.
   * Empty refuses none. The six previewed types are never the only ones
   * allowed: this is a refuse list.
   */
  attachmentRefusedKinds: z
    .array(z.enum(ATTACHMENT_REFUSABLE_KINDS))
    .max(ATTACHMENT_REFUSABLE_KINDS.length)
    .transform((entries) => [...new Set(entries)]),
  /** Days the trash keeps what was deleted, before it is purged for good. */
  trashDays: bounded("trashDays"),
  /** Days a restore point is kept, then removed with its file. */
  restorePointDays: bounded("restorePointDays"),
  /** Days the change trail is kept; 0, the default, keeps it for ever (ADR 0069). */
  auditRetentionDays: z.union([z.literal(0), bounded("auditRetentionDays")]),
  /**
   * What administrators are told about (ROADMAP #25), each with its
   * threshold; 0 or false turns one off. Hours without a successful
   * backup, once backups are reported at all.
   */
  alertBackupHours: z.union([z.literal(0), bounded("alertBackupHours")]),
  /** Percent of the volume the files are on that is used. */
  alertStoragePercent: z.union([z.literal(0), bounded("alertStoragePercent")]),
  /** Days left before the instance's certificate expires. */
  alertCertificateDays: z.union([
    z.literal(0),
    bounded("alertCertificateDays"),
  ]),
  /** A source whose watched tables cannot be read. */
  alertSources: z.boolean(),
  /** Failed jobs, webhook deliveries, and automation runs in 24 hours. */
  alertFailures: z.union([z.literal(0), bounded("alertFailures")]),
  /**
   * When the backup service makes a backup (ADR 0197); null, the default,
   * makes none but those an administrator asks for.
   */
  backupSchedule: backupScheduleSchema.nullable(),
  backupKeepDays: z.union([z.literal(0), bounded("backupKeepDays")]),
  /** The age public key each backup is encrypted to; null encrypts none. */
  backupRecipient: ageRecipientSchema.nullable(),
  /**
   * The tile server map views draw their basemap from (ADR 0068); null,
   * the default, keeps the plain projection and asks nothing of anyone.
   */
  mapTileUrl: z.union([z.null(), mapTileUrlSchema]),
  /** The credit that server asks for, shown on every map. */
  mapTileCredit: z.string().trim().max(200).nullable(),
  /**
   * What the instance calls itself (ADR 0072): on the pages outside the
   * app, beside its logo in the app, and in its mail. Null keeps the
   * product's name.
   */
  instanceName: oneLine(80).nullable(),
  /** A note under the name on the sign-in pages; null shows none. */
  signInMessage: lines(500).nullable(),
  /**
   * The name mail is sent under, before the sender's address. Null takes
   * the instance's name, and without one the address stands alone.
   */
  mailSenderName: oneLine(80).nullable(),
  /** What closes every mail, in each language mail is written in. */
  ...inEachLanguage(MAIL_SIGNATURE_KEYS, lines(1_000).nullable()),
  /**
   * A note of the instance's own in an invitation to a base, between who
   * invites and the link. The link and its expiry are always there.
   */
  ...inEachLanguage(MAIL_INVITATION_KEYS, lines(2_000).nullable()),
};

export type InstanceSettings = {
  [Key in keyof typeof fields]: z.output<(typeof fields)[Key]>;
};

/** Simple, coherent choices an administrator may change (ADR 0043). */
export const INSTANCE_DEFAULTS: InstanceSettings = {
  signup: "open",
  defaultLocale: "en",
  defaultTimeZone: "UTC",
  weekStart: "monday",
  maintenance: false,
  banner: null,
  mfaScope: "owners",
  ssoMfa: "local",
  ssoOnly: false,
  signInAllowlist: [],
  lockoutThreshold: 10,
  lockoutMinutes: 15,
  sessionIdleMinutes: 15,
  sessionMaxHours: 12,
  passwordMinLength: 12,
  passwordReset: "self",
  tokenMaxDays: 365,
  publicLinks: "allowed",
  signupDomains: [],
  authRetentionDays: ceilingOf("retention.sign_in_days"),
  invitations: "anyone",
  baseCreation: "everyone",
  apiTokens: "everyone",
  applicationHosts: [],
  inactiveDays: 0,
  lockAlerts: true,
  releaseCheck: false,
  automationScripts: false,
  trailToCollector: false,
  attachmentMaxBytes: null,
  limits: {},
  attachmentRefusedExtensions: [],
  attachmentRefusedKinds: [],
  trashDays: ceilingOf("retention.trash_days"),
  restorePointDays: ceilingOf("retention.restore_point_days"),
  auditRetentionDays: 0,
  alertBackupHours: 36,
  alertStoragePercent: 90,
  alertCertificateDays: 14,
  alertSources: true,
  alertFailures: 50,
  backupSchedule: null,
  backupKeepDays: 30,
  backupRecipient: null,
  mapTileUrl: null,
  mapTileCredit: null,
  instanceName: null,
  signInMessage: null,
  mailSenderName: null,
  ...inEachLanguage(MAIL_SIGNATURE_KEYS, null),
  ...inEachLanguage(MAIL_INVITATION_KEYS, null),
};

const KEYS = Object.keys(fields) as Array<keyof InstanceSettings>;

type Fields = typeof fields;

/**
 * Instance settings with their defaults; unknown keys are dropped. Made
 * from `fields` and `INSTANCE_DEFAULTS`, so that a setting is said once.
 */
export const instanceSettingsSchema = z.object(
  Object.fromEntries(
    KEYS.map((key) => [
      key,
      (fields[key] as z.ZodType).default(INSTANCE_DEFAULTS[key]),
    ]),
  ) as { [Key in keyof Fields]: z.ZodDefault<Fields[Key]> },
);

/** A change to some settings: any of them, and nothing else. */
export const instanceSettingsPatchSchema = z.object(fields).partial().strict();

export type InstanceSettingsPatch = z.infer<typeof instanceSettingsPatchSchema>;

/**
 * The settings that hold several things, each set by itself (ADR 0311): an
 * administrator who changes one leaves the others as someone else set them.
 */
const PARTINGS: { [Key in keyof Fields]?: Parting } = {
  limits: byName(),
  signInAllowlist: ofNames,
  signupDomains: ofNames,
  applicationHosts: ofNames,
  attachmentRefusedExtensions: ofNames,
  attachmentRefusedKinds: ofNames,
};

/** Whether a setting holds several things, each set by itself. */
export const settingsParted = (key: string): boolean =>
  ownValue(PARTINGS, key) !== undefined;

/** A change as a page sends it: of those, the parts its author changed. */
export const instanceSettingsChangeSchema = instanceSettingsPatchSchema
  .extend({
    limits: limitChangeSchema.optional(),
    signInAllowlist: namesChange(fields.signInAllowlist, cidrSchema).optional(),
    signupDomains: namesChange(fields.signupDomains, domainSchema).optional(),
    applicationHosts: namesChange(
      fields.applicationHosts,
      domainSchema,
    ).optional(),
    attachmentRefusedExtensions: namesChange(
      fields.attachmentRefusedExtensions,
      extensionSchema,
    ).optional(),
    attachmentRefusedKinds: namesChange(
      fields.attachmentRefusedKinds,
      z.enum(ATTACHMENT_REFUSABLE_KINDS),
    ).optional(),
  })
  .strict();

export type InstanceSettingsChange = z.infer<
  typeof instanceSettingsChangeSchema
>;

/** What a change makes of the settings it names, as they now are. */
export function settingsPatch(
  current: InstanceSettings,
  change: InstanceSettingsChange,
): InstanceSettingsPatch {
  const patch = instanceSettingsPatchSchema.safeParse(
    Object.fromEntries(
      (Object.entries(change) as [keyof InstanceSettings, unknown][]).map(
        ([key, value]) => {
          const parting = ownValue(PARTINGS, key);
          return [
            key,
            parting && value !== undefined
              ? (withParts(parting, current[key], value) ??
                INSTANCE_DEFAULTS[key])
              : value,
          ];
        },
      ),
    ),
  );
  // Each part was taken: together they are more than the setting holds.
  if (!patch.success) throw new AppError("invalid_arguments");
  return patch.data;
}

/**
 * The settings a token of the administration API may change (ADR 0086):
 * what an operator's script has cause to, and nothing that decides who
 * gets in, what an account may do, what the instance says of itself, or
 * whom its people's browsers tell where they look (the map's tiles).
 * Those ask their author for the proof on screen, which a token cannot
 * give. A list of what is allowed, so that a setting added later is not a
 * token's until someone decides it is.
 */
export const API_SETTING_KEYS = [
  "maintenance",
  "banner",
  "defaultLocale",
  "defaultTimeZone",
  "weekStart",
  "attachmentMaxBytes",
  "releaseCheck",
  "alertBackupHours",
  "alertStoragePercent",
  "alertCertificateDays",
  "alertSources",
  "alertFailures",
] as const satisfies ReadonlyArray<keyof InstanceSettingsPatch>;

export const apiSettingsPatchSchema = instanceSettingsPatchSchema
  .pick(
    Object.fromEntries(API_SETTING_KEYS.map((key) => [key, true])) as Record<
      (typeof API_SETTING_KEYS)[number],
      true
    >,
  )
  .strict();

/**
 * The stored settings, key by key: a value that no longer fits (a bound
 * moved) falls back to its own default, never the others.
 */
export function parseInstanceSettings(
  raw: Readonly<Record<string, unknown>>,
): InstanceSettings {
  const settings = { ...INSTANCE_DEFAULTS } as Record<string, unknown>;
  for (const key of KEYS) {
    if (raw[key] === undefined) continue;
    const parsed = fields[key].safeParse(raw[key]);
    if (parsed.success) settings[key] = parsed.data;
  }
  return settings as InstanceSettings;
}

/**
 * The environment's ceiling when it sets one (ADR 0083), else the one set
 * in Administration, else 20 MiB.
 */
export function resolveAttachmentMaxBytes(
  settings: Pick<InstanceSettings, "attachmentMaxBytes">,
  envBytes?: number,
  fallback: number = DEFAULT_ATTACHMENT_MAX_BYTES,
): number {
  return envBytes ?? settings.attachmentMaxBytes ?? fallback;
}

/** `ADMIN_EMAILS`: a comma or space separated list, compared in lower case. */
export function parseAdminEmails(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(/[,\s]+/)
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.includes("@")),
  );
}

/**
 * Whether a new account may be created. The very first account always
 * may, so an instance can be set up; afterwards the policy decides, and
 * "invite" needs a pending invitation for that email.
 */
export function signupAllowed(
  policy: SignupPolicy,
  context: { firstAccount: boolean; invited: boolean },
): boolean {
  if (context.firstAccount) return true;
  if (policy === "open") return true;
  if (policy === "invite") return context.invited;
  return false;
}

/** Whether an address belongs to one of the domains; an empty list takes any. */
export function emailDomainAllowed(
  email: string,
  domains: readonly string[],
): boolean {
  if (domains.length === 0) return true;
  const at = email.lastIndexOf("@");
  if (at < 0) return false;
  const domain = email.slice(at + 1).toLowerCase();
  return domains.includes(domain);
}

/**
 * Whether owners may give a role to this address (ADR 0044): any, unless
 * invitations keep to the sign-up domains and some are set.
 */
export function memberDomainAllowed(
  email: string,
  policy: Pick<InstanceSettings, "invitations" | "signupDomains">,
): boolean {
  return (
    policy.invitations !== "domains" ||
    emailDomainAllowed(email, policy.signupDomains)
  );
}

/**
 * When an inactive account is warned, and when it is disabled, counted
 * from its last activity: a week before, or a quarter of the delay when
 * that is shorter. Null when the instance never disables one.
 */
export function inactivityDates(
  activeAt: Date,
  policy: Pick<InstanceSettings, "inactiveDays">,
): { warnAt: Date; disableAt: Date } | null {
  if (policy.inactiveDays === 0) return null;
  const day = 86_400_000;
  const disableAt = new Date(activeAt.getTime() + policy.inactiveDays * day);
  const before = Math.min(7, Math.floor(policy.inactiveDays / 4));
  return { warnAt: new Date(disableAt.getTime() - before * day), disableAt };
}

/**
 * How many minutes an account stays locked, 0 until an administrator
 * unlocks it. An administrator is locked for an hour at most, whatever
 * the policy says: nobody else might be there to unlock them.
 */
export function lockMinutes(
  policy: Pick<InstanceSettings, "lockoutMinutes">,
  isAdmin: boolean,
): number {
  const { lockoutMinutes } = policy;
  return isAdmin &&
    (lockoutMinutes === 0 || lockoutMinutes > ADMIN_LOCK_MINUTES)
    ? ADMIN_LOCK_MINUTES
    : lockoutMinutes;
}

/**
 * Whether an account locked at `lockedAt` is still locked, and until
 * when; `until: null` means until an administrator unlocks it.
 */
export function lockState(
  lockedAt: Date | null,
  policy: Pick<InstanceSettings, "lockoutMinutes">,
  isAdmin: boolean,
  now: Date = new Date(),
): { locked: false } | { locked: true; until: Date | null } {
  if (!lockedAt) return { locked: false };
  const minutes = lockMinutes(policy, isAdmin);
  if (minutes === 0) return { locked: true, until: null };
  const until = new Date(lockedAt.getTime() + minutes * 60_000);
  return until > now ? { locked: true, until } : { locked: false };
}

/** A session's idle window and its absolute lifetime, in milliseconds. */
export function sessionWindows(
  policy: Pick<InstanceSettings, "sessionIdleMinutes" | "sessionMaxHours">,
): { idleMs: number; maxMs: number } {
  const maxMs = policy.sessionMaxHours * 3_600_000;
  return { idleMs: Math.min(policy.sessionIdleMinutes * 60_000, maxMs), maxMs };
}

/**
 * The one origin map tiles are images of, for the page's policy; null
 * while no tile server is set.
 */
export function mapTileOrigin(
  settings: Pick<InstanceSettings, "mapTileUrl">,
): string | null {
  if (!settings.mapTileUrl) return null;
  try {
    return new URL(fillMapTileUrl(settings.mapTileUrl, 0, 0, 0)).origin;
  } catch {
    return null;
  }
}
