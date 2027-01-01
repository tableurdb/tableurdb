import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { LOCALES } from "./locales";
import { WEEK_STARTS } from "./week";
import { ATTACHMENT_REFUSABLE_KINDS } from "./attachment-types";
import { AppError } from "./errors";
import {
  ADMIN_LOCK_MINUTES,
  ATTACHMENT_MAX_BYTES_CEILING,
  API_SETTING_KEYS,
  apiSettingsPatchSchema,
  DEFAULT_ATTACHMENT_MAX_BYTES,
  emailDomainAllowed,
  fillMapTileUrl,
  inactivityDates,
  INSTANCE_DEFAULTS,
  instanceSettingsChangeSchema,
  instanceSettingsPatchSchema,
  MAIL_INVITATION_KEYS,
  MAIL_SIGNATURE_KEYS,
  type InstanceSettings,
  instanceSettingsSchema,
  lockState,
  mapTileOrigin,
  memberDomainAllowed,
  parseAdminEmails,
  parseInstanceSettings,
  POLICY_BOUNDS,
  resolveAttachmentMaxBytes,
  sessionWindows,
  settingsPatch,
  signupAllowed,
} from "./instance";

describe("signupAllowed", () => {
  it("always lets the first account in", () => {
    expect(
      signupAllowed("closed", { firstAccount: true, invited: false }),
    ).toBe(true);
  });

  it("follows the policy afterwards", () => {
    expect(signupAllowed("open", { firstAccount: false, invited: false })).toBe(
      true,
    );
    expect(
      signupAllowed("invite", { firstAccount: false, invited: true }),
    ).toBe(true);
    expect(
      signupAllowed("invite", { firstAccount: false, invited: false }),
    ).toBe(false);
    expect(
      signupAllowed("closed", { firstAccount: false, invited: true }),
    ).toBe(false);
  });
});

describe("parseAdminEmails", () => {
  it("splits, trims, and lowercases", () => {
    expect([
      ...parseAdminEmails(" Ada@Example.org, bob@example.org  not-an-email"),
    ]).toEqual(["ada@example.org", "bob@example.org"]);
    expect(parseAdminEmails(undefined).size).toBe(0);
  });
});

describe("instanceSettingsSchema", () => {
  it("fills defaults and refuses unknown policies", () => {
    expect(instanceSettingsSchema.parse({})).toEqual(INSTANCE_DEFAULTS);
    expect(INSTANCE_DEFAULTS).toMatchObject({
      signup: "open",
      defaultLocale: "en",
      maintenance: false,
      banner: null,
      mfaScope: "owners",
      lockoutThreshold: 10,
      lockoutMinutes: 15,
      sessionIdleMinutes: 15,
      sessionMaxHours: 12,
      passwordMinLength: 12,
    });
    expect(instanceSettingsSchema.safeParse({ signup: "maybe" }).success).toBe(
      false,
    );
  });

  it("trims a banner and refuses a long one", () => {
    expect(
      instanceSettingsSchema.parse({ maintenance: true, banner: "  Update  " }),
    ).toMatchObject({ maintenance: true, banner: "Update" });
    expect(
      instanceSettingsSchema.safeParse({ banner: "x".repeat(501) }).success,
    ).toBe(false);
  });
});

describe("the security policy (ADR 0043)", () => {
  const patch = (value: Record<string, unknown>) =>
    instanceSettingsPatchSchema.safeParse(value).success;

  it("keeps every floor", () => {
    expect(patch({ lockoutThreshold: 2 })).toBe(false);
    expect(patch({ lockoutThreshold: 3 })).toBe(true);
    expect(patch({ lockoutMinutes: 0 })).toBe(true);
    expect(patch({ lockoutMinutes: 4 })).toBe(false);
    expect(patch({ passwordMinLength: 11 })).toBe(false);
    expect(patch({ passwordMinLength: 64 })).toBe(true);
    expect(patch({ authRetentionDays: 179 })).toBe(false);
    expect(patch({ tokenMaxDays: 366 })).toBe(false);
    expect(patch({ sessionIdleMinutes: 4 })).toBe(false);
    expect(patch({ mfaScope: "nobody" })).toBe(false);
    expect(patch({ requireMfa: true })).toBe(false);
  });

  it("reads each key on its own, and nothing it does not know", () => {
    expect(
      parseInstanceSettings({ signup: "invite", lockoutThreshold: 99 }),
    ).toMatchObject({ signup: "invite", lockoutThreshold: 10 });
    expect(parseInstanceSettings({ mfaScope: "admins" }).mfaScope).toBe(
      "admins",
    );
    expect(parseInstanceSettings({ nowhere: true })).toEqual(INSTANCE_DEFAULTS);
  });

  it("normalizes sign-up domains", () => {
    const parsed = instanceSettingsPatchSchema.parse({
      signupDomains: [" Example.ORG ", "example.org", "mail.example.co.uk"],
    });
    expect(parsed.signupDomains).toEqual(["example.org", "mail.example.co.uk"]);
    expect(patch({ signupDomains: ["@example.org"] })).toBe(false);
    expect(patch({ signupDomains: ["localhost"] })).toBe(false);
    expect(emailDomainAllowed("ada@Example.org", ["example.org"])).toBe(true);
    expect(emailDomainAllowed("ada@sub.example.org", ["example.org"])).toBe(
      false,
    );
    expect(emailDomainAllowed("ada@example.org", [])).toBe(true);
  });

  it("tells whether an account is still locked", () => {
    const at = new Date("2026-11-09T10:00:00Z");
    const later = (minutes: number) =>
      new Date(at.getTime() + minutes * 60_000);
    expect(lockState(null, { lockoutMinutes: 15 }, false)).toEqual({
      locked: false,
    });
    expect(lockState(at, { lockoutMinutes: 15 }, false, later(14))).toEqual({
      locked: true,
      until: later(15),
    });
    expect(lockState(at, { lockoutMinutes: 15 }, false, later(15))).toEqual({
      locked: false,
    });
    // Until an administrator unlocks it, but never an administrator.
    expect(lockState(at, { lockoutMinutes: 0 }, false, later(9999))).toEqual({
      locked: true,
      until: null,
    });
    expect(
      lockState(at, { lockoutMinutes: 0 }, true, later(ADMIN_LOCK_MINUTES)),
    ).toEqual({ locked: false });
    // An hour at most, however long the policy locks the others; a
    // shorter lock is theirs too.
    const day = { lockoutMinutes: 1_440 };
    expect(lockState(at, day, true, later(ADMIN_LOCK_MINUTES - 1))).toEqual({
      locked: true,
      until: later(ADMIN_LOCK_MINUTES),
    });
    expect(lockState(at, day, true, later(ADMIN_LOCK_MINUTES))).toEqual({
      locked: false,
    });
    expect(lockState(at, day, false, later(ADMIN_LOCK_MINUTES))).toEqual({
      locked: true,
      until: later(1_440),
    });
    expect(lockState(at, { lockoutMinutes: 15 }, true, later(15))).toEqual({
      locked: false,
    });
  });

  it("keeps the idle window inside the lifetime", () => {
    expect(
      sessionWindows({ sessionIdleMinutes: 15, sessionMaxHours: 12 }),
    ).toEqual({ idleMs: 900_000, maxMs: 43_200_000 });
    expect(
      sessionWindows({ sessionIdleMinutes: 480, sessionMaxHours: 1 }),
    ).toEqual({ idleMs: 3_600_000, maxMs: 3_600_000 });
  });
});

describe("more policies (ADR 0044)", () => {
  const patch = (value: Record<string, unknown>) =>
    instanceSettingsPatchSchema.safeParse(value).success;

  it("keeps to the defaults of today, and the bounds", () => {
    expect(INSTANCE_DEFAULTS).toMatchObject({
      invitations: "anyone",
      baseCreation: "everyone",
      apiTokens: "everyone",
      inactiveDays: 0,
      lockAlerts: true,
      releaseCheck: false,
    });
    expect(patch({ inactiveDays: 0 })).toBe(true);
    expect(patch({ inactiveDays: 29 })).toBe(false);
    expect(patch({ inactiveDays: 90 })).toBe(true);
    expect(patch({ baseCreation: "owners" })).toBe(false);
    expect(patch({ invitations: "domains" })).toBe(true);
    // The trash keeps a week at least, a year at most; a month by default.
    expect(INSTANCE_DEFAULTS.trashDays).toBe(30);
    expect(patch({ trashDays: 7 })).toBe(true);
    expect(patch({ trashDays: 6 })).toBe(false);
    expect(patch({ trashDays: 366 })).toBe(false);
    expect(INSTANCE_DEFAULTS.restorePointDays).toBe(30);
    expect(patch({ restorePointDays: 1 })).toBe(true);
    expect(patch({ restorePointDays: 0 })).toBe(false);
    expect(patch({ restorePointDays: 366 })).toBe(false);
    // The change trail is kept for ever, or a year at least: the trash,
    // which restores a row from the trail, keeps one a year at most.
    expect(INSTANCE_DEFAULTS.auditRetentionDays).toBe(0);
    expect(patch({ auditRetentionDays: 0 })).toBe(true);
    expect(patch({ auditRetentionDays: 364 })).toBe(false);
    expect(patch({ auditRetentionDays: 365 })).toBe(true);
    expect(patch({ auditRetentionDays: 3651 })).toBe(false);
    // Each alert has its threshold; 0 turns it off.
    expect(INSTANCE_DEFAULTS).toMatchObject({
      alertBackupHours: 36,
      alertStoragePercent: 90,
      alertCertificateDays: 14,
      alertSources: true,
      alertFailures: 50,
    });
    expect(patch({ alertBackupHours: 0 })).toBe(true);
    expect(patch({ alertBackupHours: 5 })).toBe(false);
    expect(patch({ alertStoragePercent: 100 })).toBe(false);
    expect(patch({ alertCertificateDays: 91 })).toBe(false);
    expect(patch({ alertFailures: 1 })).toBe(true);
  });

  it("takes one tile server over HTTPS, with its three places, or none", () => {
    expect(INSTANCE_DEFAULTS.mapTileUrl).toBeNull();
    const template = "https://tiles.example.org/{z}/{x}/{y}.png";
    expect(patch({ mapTileUrl: template })).toBe(true);
    expect(patch({ mapTileUrl: null })).toBe(true);
    for (const refused of [
      "http://tiles.example.org/{z}/{x}/{y}.png",
      "https://tiles.example.org/{z}/{x}.png",
      "https://user:secret@tiles.example.org/{z}/{x}/{y}.png",
      "tiles.example.org/{z}/{x}/{y}.png",
      "",
    ]) {
      expect(patch({ mapTileUrl: refused }), refused).toBe(false);
    }
    expect(fillMapTileUrl(template, 13, 4149, 2818)).toBe(
      "https://tiles.example.org/13/4149/2818.png",
    );
    expect(mapTileOrigin({ mapTileUrl: `${template}?key=abc` })).toBe(
      "https://tiles.example.org",
    );
    expect(mapTileOrigin({ mapTileUrl: null })).toBeNull();
    expect(patch({ mapTileCredit: "© OpenStreetMap contributors" })).toBe(true);
    expect(patch({ mapTileCredit: "x".repeat(201) })).toBe(false);
  });

  it("keeps roles to the sign-up domains only when asked and when some are set", () => {
    const domains = ["example.org"];
    expect(
      memberDomainAllowed("guest@else.test", {
        invitations: "anyone",
        signupDomains: domains,
      }),
    ).toBe(true);
    expect(
      memberDomainAllowed("guest@else.test", {
        invitations: "domains",
        signupDomains: domains,
      }),
    ).toBe(false);
    expect(
      memberDomainAllowed("ada@example.org", {
        invitations: "domains",
        signupDomains: domains,
      }),
    ).toBe(true);
    expect(
      memberDomainAllowed("guest@else.test", {
        invitations: "domains",
        signupDomains: [],
      }),
    ).toBe(true);
  });

  it("warns a week before disabling, or a quarter of the delay", () => {
    const active = new Date("2026-01-01T00:00:00Z");
    expect(inactivityDates(active, { inactiveDays: 0 })).toBeNull();
    expect(inactivityDates(active, { inactiveDays: 90 })).toEqual({
      warnAt: new Date("2026-03-25T00:00:00Z"),
      disableAt: new Date("2026-04-01T00:00:00Z"),
    });
    expect(inactivityDates(active, { inactiveDays: 30 })?.warnAt).toEqual(
      new Date("2026-01-24T00:00:00Z"),
    );
  });
});

describe("resolveAttachmentMaxBytes", () => {
  it("takes the environment's, then Administration's, then 20 MiB", () => {
    expect(
      resolveAttachmentMaxBytes({ attachmentMaxBytes: 5_000_000 }, 9_000_000),
    ).toBe(9_000_000);
    expect(
      resolveAttachmentMaxBytes({ attachmentMaxBytes: null }, 9_000_000),
    ).toBe(9_000_000);
    expect(resolveAttachmentMaxBytes({ attachmentMaxBytes: 5_000_000 })).toBe(
      5_000_000,
    );
    expect(resolveAttachmentMaxBytes({ attachmentMaxBytes: null })).toBe(
      DEFAULT_ATTACHMENT_MAX_BYTES,
    );
  });
});

describe("how the instance presents itself (ADR 0072)", () => {
  it("names itself nothing until an administrator says so", () => {
    expect(INSTANCE_DEFAULTS.instanceName).toBeNull();
    expect(INSTANCE_DEFAULTS.mailSenderName).toBeNull();
    expect(INSTANCE_DEFAULTS.mailSignatureFr).toBeNull();
  });

  it("keeps a signature and an invitation note for each language", () => {
    for (const locale of LOCALES) {
      expect(INSTANCE_DEFAULTS[MAIL_SIGNATURE_KEYS[locale]]).toBeNull();
      expect(INSTANCE_DEFAULTS[MAIL_INVITATION_KEYS[locale]]).toBeNull();
    }
  });

  it("takes a name, a message of several lines, and mail text", () => {
    const patch = instanceSettingsPatchSchema.parse({
      instanceName: "  Registre des essais  ",
      signInMessage: "Réservé au personnel.\r\nUn souci ? Écrivez au support.",
      mailSenderName: "Registre",
      mailSignatureFr: "L’équipe données",
      mailSignatureDe: "Das Datenteam",
      mailInvitationEn: "Ask your team lead before sharing a link.",
    });
    expect(patch.instanceName).toBe("Registre des essais");
    expect(patch.signInMessage).toBe(
      "Réservé au personnel.\nUn souci ? Écrivez au support.",
    );
    expect(instanceSettingsPatchSchema.parse({ instanceName: null })).toEqual({
      instanceName: null,
    });
  });

  it("refuses a name that would start another header line", () => {
    for (const name of ["Acme\r\nBcc: all@example.org", "Acme\nData", ""]) {
      expect(
        instanceSettingsPatchSchema.safeParse({ instanceName: name }).success,
      ).toBe(false);
      expect(
        instanceSettingsPatchSchema.safeParse({ mailSenderName: name }).success,
      ).toBe(false);
    }
    expect(
      instanceSettingsPatchSchema.safeParse({ instanceName: "x".repeat(81) })
        .success,
    ).toBe(false);
  });

  it("refuses control characters in text of several lines, and too much", () => {
    expect(
      instanceSettingsPatchSchema.safeParse({ signInMessage: "a\u0000b" })
        .success,
    ).toBe(false);
    expect(
      instanceSettingsPatchSchema.safeParse({
        mailSignatureEn: "x".repeat(1_001),
      }).success,
    ).toBe(false);
  });

  it("falls back to no name when the stored one no longer fits", () => {
    expect(
      parseInstanceSettings({ instanceName: "x".repeat(200), banner: "Hello" }),
    ).toMatchObject({ instanceName: null, banner: "Hello" });
  });
});

describe("a setting, said once", () => {
  it("is in every schema, and changes alone", () => {
    const keys = Object.keys(INSTANCE_DEFAULTS);
    expect(Object.keys(instanceSettingsSchema.shape)).toEqual(keys);
    expect(Object.keys(instanceSettingsPatchSchema.shape)).toEqual(keys);
    for (const [key, value] of Object.entries(INSTANCE_DEFAULTS)) {
      expect(
        instanceSettingsPatchSchema.safeParse({ [key]: value }).success,
        key,
      ).toBe(true);
    }
  });

  it("refuses a change to what is no setting", () => {
    expect(instanceSettingsPatchSchema.safeParse({ nowhere: 1 }).success).toBe(
      false,
    );
    expect(
      instanceSettingsPatchSchema.safeParse({ maintenance: "yes" }).success,
    ).toBe(false);
  });
});

describe("a change of a setting that holds several things", () => {
  const made = (current: Partial<InstanceSettings>, change: object) =>
    settingsPatch(
      { ...INSTANCE_DEFAULTS, ...current },
      instanceSettingsChangeSchema.parse(change),
    );

  it("leaves what it does not name as someone else set it", () => {
    expect(
      made(
        { limits: { "rate.auth": 40, "rate.api": 900 } },
        { limits: { "rate.api": null, "rate.share": 60 } },
      ),
    ).toEqual({ limits: { "rate.auth": 40, "rate.share": 60 } });
    expect(
      made(
        { attachmentRefusedKinds: ["page"], signInAllowlist: ["192.0.2.7"] },
        {
          attachmentRefusedKinds: { page: null, script: true },
          signInAllowlist: { "198.51.100.0/24": true },
        },
      ),
    ).toEqual({
      attachmentRefusedKinds: ["script"],
      signInAllowlist: ["192.0.2.7", "198.51.100.0/24"],
    });
    expect(
      made(
        { attachmentRefusedExtensions: [".exe"] },
        { attachmentRefusedExtensions: { BAT: true } },
      ),
    ).toEqual({ attachmentRefusedExtensions: [".exe", ".bat"] });
  });

  it("empties it with its last one, and takes it whole from who gives it", () => {
    expect(
      made(
        { limits: { "rate.auth": 40 }, signupDomains: ["a.example"] },
        { limits: { "rate.auth": null }, signupDomains: { "a.example": null } },
      ),
    ).toEqual({ limits: {}, signupDomains: [] });
    expect(
      made({ signupDomains: ["a.example"] }, { signupDomains: ["b.example"] }),
    ).toEqual({ signupDomains: ["b.example"] });
    expect(made({}, { maintenance: true, banner: null })).toEqual({
      maintenance: true,
      banner: null,
    });
  });

  it("refuses more than it holds, and a name that is none", () => {
    const full = Array.from({ length: 100 }, (_, at) => `.x${at}`);
    expect(() =>
      made(
        { attachmentRefusedExtensions: full },
        { attachmentRefusedExtensions: { ".one": true } },
      ),
    ).toThrow(new AppError("invalid_arguments"));
    for (const change of [
      { limits: { nowhere: 1 } },
      { limits: { "rate.auth": 1 } },
      { attachmentRefusedKinds: { nothing: true } },
      { signInAllowlist: { "not an address": true } },
      { signupDomains: { "a.example": false } },
    ]) {
      expect(instanceSettingsChangeSchema.safeParse(change).success).toBe(
        false,
      );
    }
  });
});

describe("the settings a token of the administration API may change", () => {
  it("are settings the product has, and none that decides who gets in", () => {
    const known = Object.keys(instanceSettingsPatchSchema.shape);
    for (const key of API_SETTING_KEYS) {
      expect(known).toContain(key);
    }
    // What Administration's Security page holds, who may sign up, and
    // what the instance says of itself: changed on screen, with the proof.
    for (const key of [
      "signup",
      "signupDomains",
      "mfaScope",
      "ssoMfa",
      "ssoOnly",
      "signInAllowlist",
      "lockoutThreshold",
      "lockoutMinutes",
      "sessionIdleMinutes",
      "sessionMaxHours",
      "passwordMinLength",
      "passwordReset",
      "tokenMaxDays",
      "publicLinks",
      "authRetentionDays",
      "auditRetentionDays",
      "invitations",
      "baseCreation",
      "apiTokens",
      "applicationHosts",
      "inactiveDays",
      "lockAlerts",
      "trashDays",
      "restorePointDays",
      "instanceName",
      "signInMessage",
      "mailSenderName",
      "mailSignatureEn",
      "mailSignatureDe",
      "mailInvitationEn",
      "mailInvitationDe",
      // The server every map asks for its tiles learns which places the
      // instance's people look at (ADR 0068).
      "mapTileUrl",
      "mapTileCredit",
    ]) {
      expect(known).toContain(key);
      expect(API_SETTING_KEYS as readonly string[]).not.toContain(key);
    }
  });

  it("are taken by their own rules, and every other key is refused", () => {
    expect(
      apiSettingsPatchSchema.safeParse({ maintenance: true, banner: "Soon" })
        .success,
    ).toBe(true);
    expect(apiSettingsPatchSchema.safeParse({}).success).toBe(true);
    expect(
      apiSettingsPatchSchema.safeParse({ maintenance: "yes" }).success,
    ).toBe(false);
    expect(
      apiSettingsPatchSchema.safeParse({ mfaScope: "admins" }).success,
    ).toBe(false);
    expect(apiSettingsPatchSchema.safeParse({ unknown: 1 }).success).toBe(
      false,
    );
  });
});

describe("the guides", () => {
  it("give the days after which an unused account may be disabled", async () => {
    // Copied by hand into the security page: read here against the bounds.
    const security = await readFile(
      new URL("../../../SECURITY.md", import.meta.url),
      "utf8",
    );
    const { min, max } = POLICY_BOUNDS.inactiveDays;
    expect(security).toContain(
      `accounts nobody used for ${String(min)} to ${String(max)} days disabled`,
    );
  });
});

describe("what an administrator may set, value by value", () => {
  const parsed = (value: Record<string, unknown>) =>
    instanceSettingsPatchSchema.parse(value);
  const refused = (value: Record<string, unknown>) =>
    expect(instanceSettingsPatchSchema.safeParse(value).success).toBe(false);

  it("starts with no list that keeps anyone out, and nothing that runs", () => {
    expect(INSTANCE_DEFAULTS).toMatchObject({
      defaultLocale: "en",
      ssoMfa: "local",
      ssoOnly: false,
      signInAllowlist: [],
      passwordReset: "self",
      publicLinks: "allowed",
      signupDomains: [],
      applicationHosts: [],
      automationScripts: false,
      trailToCollector: false,
      attachmentRefusedExtensions: [],
      attachmentRefusedKinds: [],
    });
    for (const defaultLocale of LOCALES) {
      expect(parsed({ defaultLocale }).defaultLocale).toBe(defaultLocale);
    }
    refused({ defaultLocale: "xx" });
  });

  it("names the hosts whose applications introduce themselves, each once", () => {
    expect(
      parsed({ applicationHosts: [" App.Example.org ", "app.example.org"] })
        .applicationHosts,
    ).toEqual(["app.example.org"]);
    for (const host of [
      "https://app.example.org",
      "app.example.org:8443",
      "*.example.org",
      "localhost",
      "192.0.2.1",
      "",
    ]) {
      refused({ applicationHosts: [host] });
    }
  });

  it("tells the time in UTC until it is told where it is", () => {
    expect(INSTANCE_DEFAULTS.defaultTimeZone).toBe("UTC");
    expect(parsed({ defaultTimeZone: "Europe/Paris" }).defaultTimeZone).toBe(
      "Europe/Paris",
    );
    for (const zone of ["", "Europe/Nowhere", "+02:00", null]) {
      refused({ defaultTimeZone: zone });
    }
    // One the server no longer knows is not kept: the others are.
    expect(
      parseInstanceSettings({
        defaultTimeZone: "Moon/Base",
        maintenance: true,
      }),
    ).toMatchObject({ defaultTimeZone: "UTC", maintenance: true });
  });

  it("starts a week on Monday until another day is said", () => {
    expect(INSTANCE_DEFAULTS.weekStart).toBe("monday");
    for (const weekStart of WEEK_STARTS) {
      expect(parsed({ weekStart }).weekStart).toBe(weekStart);
    }
    for (const weekStart of ["friday", "Monday", 1, null]) {
      refused({ weekStart });
    }
  });

  it("takes addresses and ranges for sign-in, once each", () => {
    expect(
      parsed({
        signInAllowlist: [
          "192.0.2.0/24",
          " 192.0.2.10 ",
          "2001:db8::/32",
          "[2001:db8::1]",
          "0".repeat(64),
          "192.0.2.0/24",
        ],
      }).signInAllowlist,
    ).toEqual([
      "192.0.2.0/24",
      "192.0.2.10",
      "2001:db8::/32",
      "[2001:db8::1]",
      "0".repeat(64),
    ]);
    for (const entry of [
      "192.0.2.0/24 x",
      "x192.0.2.10",
      "192.0.2",
      "1920.0.2.10",
      "192.0.2.0/",
      "192.0.2.0/2400",
      "db8.example.org",
      "0".repeat(65),
      "   ",
    ]) {
      refused({ signInAllowlist: [entry] });
    }
    refused({
      signInAllowlist: Array.from(
        { length: 51 },
        (_, n) => `192.0.2.${String(n)}`,
      ),
    });
  });

  it("takes a sign-up domain of 253 characters at most, labels of one or more", () => {
    const label = "a".repeat(63);
    const longest = `${label}.${label}.${label}.${"b".repeat(57)}.org`;
    expect(longest).toHaveLength(253);
    expect(
      parsed({ signupDomains: [longest, "x.example.org"] }).signupDomains,
    ).toEqual([longest, "x.example.org"]);
    for (const domain of [
      `${label}.${label}.${label}.${"b".repeat(58)}.org`,
      "example.org!",
      "example.org/x",
      "-a.example.org",
    ]) {
      refused({ signupDomains: [domain] });
    }
    expect(emailDomainAllowed("example.org", ["example.org"])).toBe(false);
  });

  it("reads refused extensions with their dot, in lower case, once each", () => {
    expect(
      parsed({
        attachmentRefusedExtensions: [
          "EXE",
          ".Html",
          " .js ",
          "exe",
          "x".repeat(16),
        ],
      }).attachmentRefusedExtensions,
    ).toEqual([".exe", ".html", ".js", `.${"x".repeat(16)}`]);
    for (const entry of ["a.b", ".", "x".repeat(17), "e x", ".é"]) {
      refused({ attachmentRefusedExtensions: [entry] });
    }
    refused({
      attachmentRefusedExtensions: Array.from(
        { length: 101 },
        (_, n) => `e${String(n)}`,
      ),
    });
    const [kind] = ATTACHMENT_REFUSABLE_KINDS;
    expect(
      parsed({ attachmentRefusedKinds: [kind, kind] }).attachmentRefusedKinds,
    ).toEqual([kind]);
    refused({
      attachmentRefusedKinds: [...ATTACHMENT_REFUSABLE_KINDS, kind],
    });
  });

  it("keeps an attachment's ceiling between 1 KiB and the top, or none", () => {
    for (const attachmentMaxBytes of [
      null,
      1024,
      ATTACHMENT_MAX_BYTES_CEILING,
    ]) {
      expect(parsed({ attachmentMaxBytes }).attachmentMaxBytes).toBe(
        attachmentMaxBytes,
      );
    }
    refused({ attachmentMaxBytes: 1023 });
    refused({ attachmentMaxBytes: ATTACHMENT_MAX_BYTES_CEILING + 1 });
    // 0 turns an alert off.
    expect(parsed({ alertStoragePercent: 0, alertCertificateDays: 0 })).toEqual(
      { alertStoragePercent: 0, alertCertificateDays: 0 },
    );
  });

  it("asks a tile template for each of its places, and trims what it shows", () => {
    for (const mapTileUrl of [
      "https://tiles.example.org/{x}/{y}.png",
      "https://tiles.example.org/{z}/{y}.png",
    ]) {
      refused({ mapTileUrl });
    }
    expect(
      parsed({
        mapTileUrl: " https://tiles.example.org/{z}/{x}/{y}.png ",
        mapTileCredit: " © contributors ",
      }),
    ).toEqual({
      mapTileUrl: "https://tiles.example.org/{z}/{x}/{y}.png",
      mapTileCredit: "© contributors",
    });
  });

  it("writes a signature's lines with one kind of break", () => {
    expect(
      parsed({ mailSignatureEn: "  Best,\r\nThe team\rExample  " })
        .mailSignatureEn,
    ).toBe("Best,\nThe team\nExample");
  });
});
