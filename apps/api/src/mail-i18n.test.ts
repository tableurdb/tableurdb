import {
  ALERT_CHOICES,
  INSTANCE_CALLERS,
  INSTANCE_DEFAULTS,
  LOCALES,
  frenchTypographySlip,
} from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { EN, FR } from "./mail.test-helpers.js";
import type { RoleGift } from "./data/role-notices.js";
import type { NotificationKind } from "./notifications.js";
import {
  accountExistsMailBody,
  accountExistsMailSubject,
  actingAsMailBody,
  actingAsMailSubject,
  alertMailBody,
  alertMailSubject,
  lockAlertBody,
  lockAlertSubject,
  notificationMailBody,
  operatorMailText,
  signupMailBody,
  signupMailSubject,
  testMailBody,
  testMailSubject,
  welcomeMailBody,
  welcomeMailSubject,
  type MailVoice,
  roleEndingMail,
  accessReviewMail,
  roleGivenMail,
  actingAsBasesMailBody,
  actingAsBasesMailSubject,
  adminAccessMailBody,
  adminAccessMailSubject,
  addressCodeMailBody,
  addressTakenMailBody,
  emailOtpMailBody,
  emailOtpMailSubject,
  hasSubject,
  mailVoice,
  moment,
  invitationMailBody,
  invitationMailSubject,
  notificationMailSubject,
  notificationSubject,
  resetMailBody,
  resetMailSubject,
  resolveLocale,
  securityMailBody,
  securityMailSubject,
  yourRoleMail,
} from "./mail-i18n.js";

const TABLE = "Sales";
const ON_TABLE = { table: TABLE };

describe("resolveLocale", () => {
  it("prefers the user locale, then the instance default, then English", () => {
    expect(resolveLocale("fr", "en")).toBe("fr");
    expect(resolveLocale(null, "fr")).toBe("fr");
    expect(resolveLocale(undefined, undefined)).toBe("en");
  });
});

describe("notificationSubject", () => {
  it("formats English subjects with placeholders", () => {
    expect(notificationSubject(EN, "mention", ON_TABLE)).toBe(
      `You were mentioned in "${TABLE}"`,
    );
    expect(notificationSubject(EN, "assigned", ON_TABLE)).toContain(TABLE);
  });

  it("formats French subjects with placeholders", () => {
    expect(notificationSubject(FR, "mention", ON_TABLE)).toBe(
      `Vous avez été mentionné dans «\u00a0${TABLE}\u00a0»`,
    );
    expect(notificationSubject(FR, "webhook_disabled", ON_TABLE)).toContain(
      "«\u00a0Sales\u00a0»",
    );
  });

  it("gives a notice that writes its own mail the table's name", () => {
    expect(hasSubject("role_ending")).toBe(false);
    expect(hasSubject("access_review")).toBe(false);
    expect(notificationSubject(EN, "role_ending", ON_TABLE)).toBe(TABLE);
  });

  it("knows the notices it writes, and no name every object answers to", () => {
    expect(hasSubject("mention")).toBe(true);
    expect(hasSubject("acting_as_bases")).toBe(true);
    expect(hasSubject("inactive_soon")).toBe(false);
    expect(hasSubject("constructor")).toBe(false);
  });
});

describe("a notice of what someone did", () => {
  const by = { ...ON_TABLE, actor: "Ada" };

  it("names them, in the reader's language, as the bell does", () => {
    expect(notificationSubject(EN, "mention", by)).toBe(
      `Ada mentioned you in "${TABLE}"`,
    );
    expect(notificationSubject(FR, "reply", by)).toBe(
      `Ada a répondu à votre commentaire dans «\u00a0${TABLE}\u00a0»`,
    );
    // Not the author of what is answered: someone who speaks in its thread.
    expect(notificationSubject(EN, "reply", { ...by, thread: "joined" })).toBe(
      `Ada replied in a thread you take part in, in "${TABLE}"`,
    );
    expect(
      notificationSubject(EN, "reply", { ...by, thread: "followed" }),
    ).toBe(`Ada commented on a row you follow in "${TABLE}"`);
    expect(notificationSubject(EN, "assigned", by)).toBe(
      `Ada assigned you a row in "${TABLE}"`,
    );
    expect(notificationSubject(EN, "proposal", by)).toBe(
      `Ada proposed a change to a row in "${TABLE}"`,
    );
    expect(
      notificationSubject(EN, "proposal", { ...by, state: "declined" }),
    ).toBe(`Ada declined the change you proposed in "${TABLE}"`);
  });

  it("says it without them when their account is gone, and names nobody for what no one did", () => {
    expect(
      notificationSubject(EN, "mention", { ...ON_TABLE, actor: undefined }),
    ).toBe(`You were mentioned in "${TABLE}"`);
    expect(notificationSubject(EN, "webhook_disabled", by)).not.toContain(
      "Ada",
    );
  });

  it("says which webhook, and why it was turned off", () => {
    const shipping = { ...ON_TABLE, name: "Shipping" };
    expect(notificationSubject(EN, "webhook_failing", shipping)).toBe(
      `Webhook "Shipping" on "${TABLE}" is not getting through`,
    );
    for (const locale of ["en", "fr", "de", "es", "pt"] as const) {
      const said = (reason: string) =>
        notificationSubject({ ...EN, locale }, "webhook_disabled", {
          ...shipping,
          reason,
        });
      expect(said("gone")).toContain("Shipping");
      expect(said("failing")).toContain("Shipping");
      expect(said("gone")).not.toBe(said("failing"));
    }
  });

  it("tells of an address its host alone, and leaves any other name", () => {
    const named = (name: string, kind: "webhook_failing" | "automation") =>
      notificationSubject(EN, kind, { ...ON_TABLE, name });
    const address = "https://hooks.example.org/in/g1@g2/s3cret?key=s3cret";
    expect(named(address, "webhook_failing")).toBe(
      `Webhook "hooks.example.org" on "${TABLE}" is not getting through`,
    );
    for (const name of ["ops@example.org", "Orders: shipped"]) {
      expect(named(name, "webhook_failing")).toContain(`"${name}"`);
    }
    // An automation's name is its maker's words, an address among them.
    expect(named(address, "automation")).toContain(address);
  });

  it("counts the rows one gesture gave", () => {
    const many = { ...by, count: "1200" };
    expect(notificationSubject(EN, "assigned", many)).toBe(
      `Ada assigned you 1,200 rows in "${TABLE}"`,
    );
    expect(
      notificationSubject(FR, "assigned", { ...ON_TABLE, count: "3" }),
    ).toBe(`3 lignes vous ont été assignées dans «\u00a0${TABLE}\u00a0»`);
  });
});

describe("the mail of a role given to its reader", () => {
  it("says who gave which role, on the base or on one table of it", () => {
    const notice = {
      actor: "Ada",
      base: "Ops",
      table: undefined,
      role: "editor",
      link: "https://grid.example.org/b/1",
    };
    expect(yourRoleMail(EN, notice)).toEqual({
      subject: 'TableurDB: Ada gave you a role on "Ops" (editor)',
      text: 'Ada gave you a role on "Ops" (editor).\n\nhttps://grid.example.org/b/1',
    });
    expect(yourRoleMail(EN, { ...notice, table: "Stock" }).subject).toBe(
      'TableurDB: Ada gave you a role on "Stock", in "Ops" (editor)',
    );
  });
});

describe("a proposal's notice, by what it says of the proposal", () => {
  it("tells its proposer that theirs was accepted or declined", () => {
    expect(
      notificationSubject(EN, "proposal", { ...ON_TABLE, state: "accepted" }),
    ).toBe(`The change you proposed in "${TABLE}" was accepted`);
    expect(
      notificationSubject(EN, "proposal", { ...ON_TABLE, state: "declined" }),
    ).toBe(`The change you proposed in "${TABLE}" was declined`);
    expect(
      notificationSubject(FR, "proposal", { ...ON_TABLE, state: "declined" }),
    ).toContain("a été refusée");
    const link = "https://grid.example.org/b/1/t/2?row=3&on=proposals";
    expect(
      notificationMailBody(
        EN,
        "proposal",
        { ...ON_TABLE, state: "accepted" },
        link,
      ),
    ).toMatch(/^The change you proposed in .* was accepted\.\n\nhttps:/);
    // Every language says an answer in other words than a proposal made.
    for (const locale of LOCALES) {
      const voice = mailVoice(INSTANCE_DEFAULTS, locale);
      const made = notificationSubject(voice, "proposal", ON_TABLE);
      const texts = [
        made,
        notificationSubject(voice, "proposal", {
          ...ON_TABLE,
          state: "accepted",
        }),
        notificationSubject(voice, "proposal", {
          ...ON_TABLE,
          state: "declined",
        }),
      ];
      expect(new Set(texts).size).toBe(3);
    }
  });

  it("keeps the words of a proposal made for one, and a state for no other notice", () => {
    const made = notificationSubject(EN, "proposal", ON_TABLE);
    expect(made).toBe(`A change is proposed in "${TABLE}"`);
    expect(
      notificationSubject(EN, "proposal", { ...ON_TABLE, state: "made" }),
    ).toBe(made);
    expect(
      notificationSubject(EN, "proposal", {
        ...ON_TABLE,
        state: "constructor",
      }),
    ).toBe(made);
    expect(
      notificationSubject(EN, "mention", { ...ON_TABLE, state: "accepted" }),
    ).toBe(notificationSubject(EN, "mention", ON_TABLE));
  });
});

describe("an automation's notice", () => {
  const held = {
    ...ON_TABLE,
    name: "Tell the desk",
    message: "Laptop for 1,200",
  };
  const link = "https://grid.example.org/b/1/t/2?row=3";

  it("names the automation in its subject, and opens on its message", () => {
    expect(notificationMailSubject(EN, "automation", held)).toBe(
      'TableurDB: Automation "Tell the desk" in "Sales"',
    );
    expect(notificationMailBody(EN, "automation", held, link)).toMatch(
      /^Tell the desk: Laptop for 1,200\n\nhttps:/,
    );
    expect(notificationMailBody(FR, "automation", held, link)).toMatch(
      /^Tell the desk\u00a0: Laptop for 1,200\n\nhttps:/,
    );
  });

  it("says which one failed, and never a message for it", () => {
    for (const locale of LOCALES) {
      const voice = mailVoice(INSTANCE_DEFAULTS, locale);
      const failed = notificationMailBody(
        voice,
        "automation_failed",
        held,
        link,
      );
      expect(failed.split("\n")[0], locale).toContain("Tell the desk");
      expect(failed, locale).not.toContain("Laptop");
      expect(
        notificationMailSubject(voice, "automation_failed", held),
      ).toContain("Tell the desk");
    }
  });

  it("says that one waits for a step its circuit no longer has", () => {
    const gone = { ...held, code: "step_gone" };
    expect(notificationMailBody(EN, "automation_failed", gone, link)).toMatch(
      /^Automation "Tell the desk" no longer starts: its step was taken out of the circuit of "Sales"\.\n/,
    );
    for (const locale of LOCALES) {
      const voice = mailVoice(INSTANCE_DEFAULTS, locale);
      const said = notificationMailSubject(voice, "automation_failed", gone);
      expect(said, locale).toContain("Tell the desk");
      expect(said, locale).not.toBe(
        notificationMailSubject(voice, "automation_failed", held),
      );
      if (locale === "fr") expect(frenchTypographySlip(said)).toBe(null);
    }
  });

  it("says where it ran when its row's values left the message empty", () => {
    expect(
      notificationMailBody(EN, "automation", { ...held, message: "" }, link),
    ).toMatch(/^Automation "Tell the desk" in "Sales"\.\n/);
  });
});

describe("notificationMailSubject", () => {
  it("prefixes the product name", () => {
    expect(notificationMailSubject(EN, "reply", ON_TABLE)).toBe(
      `TableurDB: New reply in "${TABLE}"`,
    );
    expect(notificationMailSubject(FR, "reply", ON_TABLE)).toContain(
      "TableurDB\u00a0: ",
    );
  });
});

describe("invitationMail", () => {
  it("includes the base name in the subject", () => {
    expect(invitationMailSubject(EN, "Ops")).toBe(
      'TableurDB: invitation to "Ops"',
    );
    expect(invitationMailSubject(FR, "Ops")).toBe(
      "TableurDB\u00a0: invitation à «\u00a0Ops\u00a0»",
    );
  });

  it("invites in nobody's name when that name holds an address", () => {
    const link = "https://grid.example.org/invite/abc";
    const body = (inviterName: string) =>
      invitationMailBody(EN, { inviterName, link, expiresAt: new Date(0) });
    for (const name of [
      "Win now https://prize.example",
      "www.prize.example",
      "Claim at prize.example",
    ]) {
      expect(body(name), name).not.toContain("prize");
      expect(body(name), name).toMatch(/^You are invited to /);
      expect(body(name), name).toContain(link);
    }
    for (const name of ["Ada Lovelace", "J. R. Smith", "Acme Inc."]) {
      expect(body(name), name).toContain(`${name} invited you to`);
    }
  });

  it("builds a body with link and expiry", () => {
    const body = invitationMailBody(EN, {
      inviterName: "Ada",
      link: "https://app.example/invite/token",
      expiresAt: new Date("2026-12-01T10:15:00Z"),
    });
    expect(body).toContain("Ada");
    expect(body).toContain("https://app.example/invite/token");
    expect(body).toContain("expires on 1 December 2026 at 10:15 UTC");
  });
});

describe("security mails", () => {
  const until = new Date("2026-11-09T10:15:00Z");

  it("says why an account is locked, and until when", () => {
    const notice = { kind: "locked", failures: 10, until } as const;
    expect(securityMailSubject(EN, notice)).toBe(
      "TableurDB: your account is locked",
    );
    expect(securityMailBody(EN, notice)).toContain(
      "After 10 failed sign-in attempts",
    );
    expect(securityMailBody(EN, notice)).toContain("10:15 UTC");
    expect(securityMailBody(FR, { ...notice, until: null })).toContain(
      "jusqu’à ce qu’un administrateur le déverrouille",
    );
  });

  it("says each of them in every language the app speaks, its own words", () => {
    const notices = [
      { kind: "locked", failures: 10, until },
      { kind: "locked", failures: 10, until: null },
      { kind: "password_changed" },
      { kind: "address_changed" },
      { kind: "factors_removed" },
      { kind: "factor_added", method: "totp" },
      { kind: "factor_added", method: "webauthn" },
      { kind: "factor_added", method: "email" },
      { kind: "sso_linked" },
      { kind: "inactive_soon", disableAt: until, days: 90 },
      { kind: "inactive_disabled", days: 90 },
    ] as const;
    for (const notice of notices) {
      const said = LOCALES.map((locale) => {
        const voice = mailVoice(INSTANCE_DEFAULTS, locale);
        const body = securityMailBody(voice, notice);
        expect(body, locale).toContain("TableurDB");
        expect(body, locale).not.toMatch(/undefined|null|\$\{/);
        return body;
      });
      expect(new Set(said).size, notice.kind).toBe(LOCALES.length);
    }
  });

  it("warns of a changed password and removed factors", () => {
    expect(securityMailSubject(FR, { kind: "password_changed" })).toBe(
      "TableurDB\u00a0: votre mot de passe a changé",
    );
    expect(securityMailBody(EN, { kind: "factors_removed" })).toContain(
      "tell your administrator",
    );
  });

  it("mails a second factor's code alone on its line, with no link, and says what a sign-in code means", () => {
    const login = {
      code: "042137",
      expiresAt: until,
      purpose: "login",
    } as const;
    const enroll = { ...login, purpose: "enroll" } as const;
    for (const voice of [EN, FR]) {
      for (const input of [login, enroll]) {
        const body = emailOtpMailBody(voice, input);
        expect(body.split("\n")).toContain("042137");
        expect(body).not.toMatch(/https?:\/\//);
        expect(body).toContain("10:15 UTC");
      }
    }
    expect(emailOtpMailSubject(EN, "login")).toBe(
      "TableurDB: your sign-in code",
    );
    expect(emailOtpMailSubject(FR, "enroll")).toBe(
      "TableurDB\u00a0: votre code de confirmation",
    );
    // A sign-in code is asked for with the right password: whoever did
    // not ask is told to change it.
    expect(emailOtpMailBody(EN, login)).toContain(
      "someone else knows your password: change it",
    );
    expect(emailOtpMailBody(FR, login)).toContain(
      "connu de quelqu’un d’autre\u00a0: changez-le",
    );
    expect(emailOtpMailBody(EN, enroll)).toContain("nothing changes");
    expect(emailOtpMailBody(EN, enroll)).not.toContain("password");
  });

  it("mails the code of a new address as the others, and none where it is taken", () => {
    for (const voice of [EN, FR]) {
      const body = addressCodeMailBody(voice, {
        code: "042137",
        expiresAt: until,
      });
      expect(body.split("\n")).toContain("042137");
      expect(body).not.toMatch(/https?:\/\//);
      expect(body).toContain("10:15 UTC");
      const taken = addressTakenMailBody(voice, {
        loginUrl: "https://grid.example.org/login",
      });
      expect(taken).toContain("https://grid.example.org/login");
      expect(taken).not.toMatch(/\d{6}/);
    }
  });

  it("sends a reset link that works once, and leaves factors alone", () => {
    const body = resetMailBody(EN, {
      link: "https://grid.example.org/reset/abc",
      expiresAt: until,
      byAdmin: true,
    });
    expect(body).toContain("An administrator sent you");
    expect(body).toContain("https://grid.example.org/reset/abc");
    expect(body).toContain("Your second factors stay");
    expect(resetMailSubject(FR)).toBe(
      "TableurDB\u00a0: choisir un nouveau mot de passe",
    );
  });
});

describe("the instance's voice (ADR 0072)", () => {
  const settings = {
    ...INSTANCE_DEFAULTS,
    defaultLocale: "fr" as const,
    instanceName: "Registre",
    mailSignatureEn: "The data team",
    mailSignatureFr: "L’équipe données",
    mailSignatureDe: "Das Datenteam",
    mailSignatureEs: "El equipo de datos",
    mailSignaturePt: "A equipa de dados",
    mailInvitationFr: "Réservé au personnel de l’étude.",
    mailInvitationDe: "Nur für das Personal der Studie.",
  };

  it("is the product's until the instance says otherwise", () => {
    expect(EN).toEqual({
      locale: "en",
      timeZone: "UTC",
      name: "TableurDB",
      sender: null,
      signature: null,
      invitationNote: null,
    });
  });

  it("speaks the reader's language, else the instance's", () => {
    expect(mailVoice(settings)).toMatchObject({
      locale: "fr",
      signature: "L’équipe données",
      invitationNote: "Réservé au personnel de l’étude.",
    });
    expect(mailVoice(settings, "en")).toMatchObject({
      locale: "en",
      signature: "The data team",
      invitationNote: null,
    });
    expect(mailVoice(settings, "de")).toMatchObject({
      locale: "de",
      signature: "Das Datenteam",
      invitationNote: "Nur für das Personal der Studie.",
    });
    expect(mailVoice(settings, "es")).toMatchObject({
      locale: "es",
      signature: "El equipo de datos",
      invitationNote: null,
    });
    expect(mailVoice(settings, "pt")).toMatchObject({
      locale: "pt",
      signature: "A equipa de dados",
      invitationNote: null,
    });
    for (const locale of ["de", "es", "pt"] as const) {
      expect(
        notificationSubject(mailVoice(settings, locale), "mention", ON_TABLE),
      ).not.toBe(notificationSubject(EN, "mention", ON_TABLE));
    }
    expect(
      mailVoice(
        { ...settings, mailSignatureDe: null, mailInvitationDe: null },
        "de",
      ),
    ).toMatchObject({
      signature: null,
      invitationNote: null,
    });
    expect(resolveLocale("xx" as "en", "de")).toBe("de");
    expect(resolveLocale(null, "es")).toBe("es");
    expect(resolveLocale(undefined, "xx" as "en")).toBe("en");
  });

  it("sends under the instance's name unless a sender name is set", () => {
    expect(mailVoice(settings).sender).toBe("Registre");
    expect(
      mailVoice({ ...settings, mailSenderName: "Support Registre" }).sender,
    ).toBe("Support Registre");
  });

  it("puts the instance's name where the product's was", () => {
    const voice = mailVoice(settings);
    expect(resetMailSubject(voice)).toBe(
      "Registre\u00a0: choisir un nouveau mot de passe",
    );
    expect(securityMailBody(voice, { kind: "password_changed" })).toContain(
      "votre compte Registre",
    );
    expect(notificationSubject(voice, "row_changed", ON_TABLE)).toBe(
      "Une ligne scellée de «\u00a0Sales\u00a0» a changé sans passer par Registre",
    );
    expect(securityMailBody(voice, { kind: "password_changed" })).not.toContain(
      "TableurDB",
    );
  });

  it("adds the instance's note to an invitation, and keeps the link", () => {
    const body = invitationMailBody(mailVoice(settings), {
      inviterName: "Ada",
      link: "https://app.example/invite/token",
      expiresAt: new Date("2026-12-12T10:15:00Z"),
    });
    expect(body).toBe(
      "Ada vous invite sur Registre.\n\nRéservé au personnel de l’étude.\n\nhttps://app.example/invite/token\n\nLe lien expire le 12 décembre 2026 à 10:15 UTC.",
    );
  });
});

describe("the time a mail tells", () => {
  const winter = new Date("2026-12-07T23:30:00.000Z");
  const summer = new Date("2026-07-07T10:00:00.000Z");
  const plain = (text: string) => text.replaceAll(/[\u00a0\u202f]/g, " ");
  const told = (locale: MailVoice["locale"], timeZone: string, date: Date) =>
    plain(moment({ locale, timeZone }, date));

  it("is the instance's, with how far it is from UTC", () => {
    const { timeZone } = mailVoice({
      ...INSTANCE_DEFAULTS,
      defaultTimeZone: "Europe/Paris",
    });
    expect(timeZone).toBe("Europe/Paris");
    expect(told("en", timeZone, winter)).toBe("8 December 2026 at 00:30 GMT+1");
    expect(told("en", timeZone, summer)).toBe("7 July 2026 at 12:00 GMT+2");
    expect(told("fr", timeZone, winter)).toBe("8 décembre 2026 à 00:30 UTC+1");
  });

  it("is UTC's until the instance says where it is", () => {
    const { timeZone } = mailVoice(INSTANCE_DEFAULTS);
    for (const locale of LOCALES) {
      expect(told(locale, timeZone, winter)).toMatch(/23:30.* UTC$/);
    }
  });
});

describe("an administrator's way into a base (ADR 0074)", () => {
  const until = new Date("2026-11-14T10:15:00Z");
  const link = "https://grid.example.org/b/1/settings";

  it("tells an owner who opened their base, why, and until when", () => {
    const notice = {
      mode: "emergency",
      adminName: "Ada",
      baseName: "Ventes",
      reason: "Une facture bloque la clôture.",
      until,
    } as const;
    expect(adminAccessMailSubject(FR, notice)).toBe(
      "TableurDB\u00a0: un administrateur a ouvert «\u00a0Ventes\u00a0»",
    );
    const body = adminAccessMailBody(FR, notice, link);
    expect(body).toContain(
      "Ada, qui administre TableurDB, a ouvert votre base",
    );
    expect(body).toContain("sans rien y modifier");
    expect(body).toContain("10:15 UTC");
    expect(body).toContain("Une facture bloque la clôture.");
    expect(body).toContain(link);
  });

  it("tells an owner of a role an administrator gave themselves", () => {
    const notice = {
      mode: "role",
      adminName: "Ada",
      baseName: "Sales",
      reason: "Its only owner left.",
      role: "owner",
    } as const;
    expect(adminAccessMailSubject(EN, notice)).toBe(
      'TableurDB: an administrator gave themselves a role on "Sales"',
    );
    const body = adminAccessMailBody(EN, notice, link);
    expect(body).toContain("gave themselves the role of owner");
    expect(body).toContain("Its only owner left.");
  });

  it("tells an owner their base is in the trash, and until when", () => {
    const notice = {
      mode: "trashed",
      adminName: "Ada",
      baseName: "Ventes",
      until,
    } as const;
    expect(adminAccessMailSubject(FR, notice)).toBe(
      "TableurDB\u00a0: un administrateur a mis «\u00a0Ventes\u00a0» à la corbeille",
    );
    const body = adminAccessMailBody(FR, notice, "https://grid.example.org/");
    expect(body).toContain("Vous pouvez la restaurer jusqu’au 14 novembre");
    expect(body).toContain("https://grid.example.org/");
  });

  it("tells an owner when an administrator acts as someone on their bases", () => {
    const notice = {
      adminName: "Ada",
      personName: "Sam",
      reason: "See their home",
      until,
      baseNames: ["Ventes", "Stock"],
    };
    expect(actingAsBasesMailSubject(FR)).toBe(
      "TableurDB\u00a0: un administrateur agit sur vos bases",
    );
    const body = actingAsBasesMailBody(FR, notice);
    expect(body).toContain("agit en tant que Sam");
    expect(body).toContain("• Ventes");
    expect(body).toContain("• Stock");
    expect(body).toContain("See their home");
    expect(actingAsBasesMailSubject(EN)).toBe(
      "TableurDB: an administrator is acting on your bases",
    );
  });
});

describe("a notice before a role ends (ADR 0148)", () => {
  const endsAt = new Date("2026-12-05T23:00:00Z");

  it("tells the person whose role it is, and how to keep it", () => {
    const mail = roleEndingMail(EN, {
      scope: "table",
      to: "holder",
      endsAt,
      link: "https://grid.example.org/b/1",
      role: "viewer",
      base: "Ward",
      table: "Patients",
    });
    expect(mail.subject).toBe(
      `${EN.name}: your role on "Ward › Patients" ends soon`,
    );
    expect(mail.text).toContain("(viewer) gives nothing from 5 December 2026");
    expect(mail.text).toContain("ask whoever manages the base's members");
  });

  it("names a group to whoever may change its role, in French as written", () => {
    const mail = roleEndingMail(FR, {
      scope: "base",
      to: "manager",
      endsAt,
      link: "https://grid.example.org/b/1/settings",
      role: "editor",
      base: "Ward",
      group: "Nuit",
    });
    expect(mail.subject).toBe(
      `${FR.name}\u00a0: le rôle donné au groupe Nuit sur «\u00a0Ward\u00a0» prend bientôt fin`,
    );
    expect(mail.text).toContain("à partir du 5 décembre 2026");
    expect(mail.text).toContain("là où il est donné\u00a0:\nhttps://");
  });

  it("says whose role it is as German, Spanish and Portuguese say it, a person or a group", () => {
    const subject = (locale: "de" | "es" | "pt", whose: object) =>
      roleEndingMail(mailVoice(INSTANCE_DEFAULTS, locale), {
        endsAt: new Date("2026-12-31T00:00:00Z"),
        to: "manager",
        link: "https://grid.example.org/b/1",
        scope: "base",
        role: "editor",
        base: "Sales",
        ...whose,
      }).subject;
    expect(subject("de", { person: "Ada" })).toContain(
      "die Rolle von Ada in „Sales“",
    );
    expect(subject("de", { group: "Ops" })).toContain(
      "die Rolle der Gruppe Ops in",
    );
    expect(subject("es", { person: "Ada" })).toContain(
      "el rol de Ada en «Sales»",
    );
    expect(subject("es", { group: "Ops" })).toContain(
      "el rol del grupo Ops en",
    );
    expect(subject("pt", { person: "Ada" })).toContain(
      "o papel de Ada em «Sales»",
    );
    expect(subject("pt", { group: "Ops" })).toContain(
      "o papel do grupo Ops em",
    );
  });

  it("names a role of Administration, never an administrator's", () => {
    const mail = roleEndingMail(EN, {
      scope: "instance",
      to: "manager",
      endsAt,
      link: "https://grid.example.org/admin/people/accounts/1",
      role: "auditor",
      person: "Audrey",
    });
    expect(mail.subject).toBe(
      `${EN.name}: the auditor role of Audrey ends soon`,
    );
    expect(mail.text).not.toContain("administrator role");
  });
});

describe("roles to review (ADR 0150)", () => {
  const dueAt = new Date("2026-12-16T00:00:00Z");

  it("asks a base's manager to review their roles, with the way there", () => {
    const mail = accessReviewMail(EN, {
      review: "Q4",
      dueAt,
      count: 12,
      link: "https://grid.example.org/reviews/1",
      when: "started",
      to: "manager",
      alone: 0,
    });
    expect(mail.subject).toBe(
      `${EN.name}: 12 roles to review for the access review "Q4"`,
    );
    expect(mail.text).toContain(
      "in the bases whose members you manage, by 15 December 2026: keep",
    );
    expect(mail.text.endsWith("https://grid.example.org/reviews/1")).toBe(true);
  });

  it("tells again what is left, one role as one, in French as written", () => {
    const mail = accessReviewMail(FR, {
      review: "T4",
      dueAt,
      count: 1,
      link: "https://grid.example.org/admin/people/reviews/1",
      when: "reminder",
      to: "administrator",
      alone: 1,
    });
    expect(mail.subject).toBe(
      `${FR.name}\u00a0: la revue des accès «\u00a0T4\u00a0» se termine bientôt`,
    );
    expect(mail.text).toContain("1 rôle reste à revoir dans l’Administration");
    expect(mail.text).toContain("se termine le 15 décembre 2026\u00a0:");
    expect(mail.text).not.toContain("restent");
    expect(mail.text).toContain("Seul un administrateur peut le revoir.");
  });

  it("tells administrators what waits for them alone, and says nothing when nothing does", () => {
    const text = (voice: MailVoice, alone: number, count = 1500) =>
      accessReviewMail(voice, {
        review: "Q4",
        dueAt,
        count,
        link: "https://grid.example.org/admin/people/reviews/1",
        when: "started",
        to: "administrator",
        alone,
      }).text;
    expect(text(EN, 1200)).toContain(
      "remove it. Only an administrator can review 1,200 of them.\n\nhttps://",
    );
    expect(text(EN, 1500)).toContain("Only an administrator can review them.");
    expect(text(FR, 2)).toContain("Seul un administrateur peut en revoir 2.");
    expect(text(FR, 2, 2)).toContain("Seul un administrateur peut les revoir.");
    for (const voice of [EN, FR]) {
      expect(text(voice, 0)).not.toMatch(/administrat(or|eur) /u);
    }
  });

  it("gives the last day chosen, whatever the zone whose midnight ends it", () => {
    // Midnight after 31 December: in Honolulu, New York, London, Paris and
    // Auckland, each as an offset from UTC in hours.
    // The instance being elsewhere changes nothing: the page says the same.
    for (const [offset, timeZone] of [
      [-10, "UTC"],
      [-5, "Asia/Tokyo"],
      [0, "UTC"],
      [1, "Pacific/Pago_Pago"],
      [13, "UTC"],
    ] as const) {
      const { text } = accessReviewMail(
        { ...EN, timeZone },
        {
          review: "Q4",
          dueAt: new Date(Date.UTC(2027, 0, 1, -offset)),
          count: 2,
          link: "https://grid.example.org/reviews/1",
          when: "reminder",
          to: "manager",
          alone: 0,
        },
      );
      expect(text, String(offset)).toContain("ends on 31 December 2026:");
    }
  });
});

/** Each way a role reaches someone, and a value a rule reads. */
const GIFTS: readonly RoleGift[] = [
  { to: "person", userId: "1", role: "editor" },
  {
    to: "person",
    userId: "1",
    role: { id: "9", name: "Night desk", permissions: [] },
  },
  { to: "people", count: 1 },
  { to: "people", count: 1500 },
  { to: "group", groupId: "2", role: "viewer" },
  { to: "member", userId: "1", groupId: "2", role: "viewer" },
  { to: "member", userId: "1", groupId: "2", role: null },
  { to: "values", userId: "1", attributes: "Ward" },
  { to: "values", userId: "1", attributes: "Ward", reason: "On call" },
  { to: "everyone", removed: "Ward" },
];

describe("the mail of a role given on a base", () => {
  const given = (voice: MailVoice, gift: RoleGift) =>
    roleGivenMail(voice, {
      gift,
      actor: "Ada",
      base: "Sales",
      person: "Grace",
      group: "Finance",
      link: "https://grid.example.org/b/1/settings",
    });

  it("says who gave which role to whom, on which base, in its subject and its text", () => {
    const mail = given(EN, { to: "person", userId: "1", role: "editor" });
    expect(mail).toEqual({
      subject: 'TableurDB: Ada gave Grace a role on "Sales" (editor)',
      text: 'Ada gave Grace a role on "Sales" (editor).\n\nhttps://grid.example.org/b/1/settings',
    });
    expect(
      given(FR, { to: "group", groupId: "2", role: "owner" }).subject,
    ).toBe(
      "TableurDB\u00a0: Ada a donné au groupe Finance un rôle sur «\u00a0Sales\u00a0» (propriétaire)",
    );
  });

  it("says each way a role is given in its own words", () => {
    const said = GIFTS.map((gift) => given(EN, gift).text.split("\n")[0]);
    expect(said).toEqual([
      'Ada gave Grace a role on "Sales" (editor).',
      'Ada gave Grace a role on "Sales" (Night desk).',
      'Ada gave 1 person a role on "Sales".',
      'Ada gave 1,500 people a role on "Sales".',
      'Ada gave the group Finance a role on "Sales" (viewer).',
      'Ada added Grace to the group Finance, which has a role on "Sales" (viewer).',
      'Ada added Grace to the group Finance, which has a role on tables of "Sales".',
      'Ada changed the Ward of Grace, which a rule of "Sales" reads.',
      'Ada changed their own Ward, which a rule of "Sales" reads.',
      'Ada removed the attribute Ward, which a rule of "Sales" reads.',
    ]);
  });

  it("gives the reason of a value changed for oneself, and no other mail one", () => {
    const [others, own] = GIFTS.filter(({ to }) => to === "values").map(
      (gift) => given(EN, gift).text,
    );
    expect(own).toContain("The reason they gave:\nOn call\n\nhttps://");
    expect(others).not.toContain("reason");
  });

  it("says what an attribute removed does to the rule, in its text alone", () => {
    const mail = given(EN, { to: "everyone", removed: "Ward" });
    expect(mail.text).toContain(
      "\n\nThe rule's condition that names it keeps no row now:",
    );
    expect(mail.subject).not.toContain("condition");
  });
});

// Every kind the bell knows, held to the type: a kind added there and not
// here fails to compile.
const BELL_KINDS = [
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
] as const satisfies readonly NotificationKind[];
const everyBellKindListed: [
  Exclude<NotificationKind, (typeof BELL_KINDS)[number]>,
] extends [never]
  ? true
  : never = true;

/** Every mail the server writes, as one reader in one language gets it. */
function everyMail(voice: MailVoice): string[] {
  const at = new Date("2026-12-15T23:00:00Z");
  const link = "https://grid.example.org/b/1";
  const held = { table: "Sales", name: "Tell the desk", message: "Done" };
  const alerts = ALERT_CHOICES.map((kind) => ({
    kind,
    detail: {
      hours: 36,
      lastGoodAt: at.toISOString(),
      failedAt: at.toISOString(),
      percent: 93,
      threshold: 1500,
      expiresAt: at.toISOString(),
      days: 1,
      name: "Ledger",
      count: 1500,
    },
  }));
  const reviews = (["started", "reminder"] as const).flatMap((when) =>
    (["manager", "administrator"] as const).flatMap((to) =>
      [0, 1, 2, 1500].map((count) =>
        accessReviewMail(voice, {
          review: "Q4",
          dueAt: at,
          count,
          link,
          when,
          to,
          alone: to === "administrator" ? Math.ceil(count / 2) : 0,
        }),
      ),
    ),
  );
  const endings = [
    ...INSTANCE_CALLERS.filter((role) => role !== "administrator").map(
      (role) => ({ scope: "instance" as const, role, person: "Ada" }),
    ),
    { scope: "base" as const, role: "editor", base: "Sales" },
    {
      scope: "base" as const,
      role: "Auditors",
      base: "Sales",
      group: "Finance",
    },
    {
      scope: "table" as const,
      role: "viewer",
      base: "Sales",
      table: "Leads",
      person: "Ada",
    },
  ].flatMap((scope) =>
    (["holder", "manager"] as const).map((to) =>
      roleEndingMail(voice, { endsAt: at, to, link, ...scope }),
    ),
  );
  const gifts = GIFTS.map((gift) =>
    roleGivenMail(voice, {
      gift,
      actor: "Ada",
      base: "Sales",
      person: "Grace",
      group: "Finance",
      link,
    }),
  );
  const security = [
    { kind: "locked" as const, failures: 1500, until: at },
    { kind: "locked" as const, failures: 5, until: null },
    { kind: "password_changed" as const },
    { kind: "address_changed" as const },
    { kind: "factors_removed" as const },
    ...(["totp", "webauthn", "email"] as const).map((method) => ({
      kind: "factor_added" as const,
      method,
    })),
    { kind: "sso_linked" as const },
    { kind: "inactive_soon" as const, days: 1500, disableAt: at },
    { kind: "inactive_disabled" as const, days: 30 },
  ];
  const locks = [
    { many: true as const },
    {
      many: false as const,
      name: "Ada",
      email: "ada@example.org",
      failures: 5,
      until: at,
    },
    {
      many: false as const,
      name: "Ada",
      email: "ada@example.org",
      failures: 5,
      until: null,
    },
  ];
  return [
    ...BELL_KINDS.flatMap((kind) => [
      notificationMailSubject(voice, kind, held),
      notificationMailBody(voice, kind, held, link, `${link}/stop`),
    ]),
    ...["accepted", "declined"].flatMap((state) => [
      notificationMailSubject(voice, "proposal", { ...held, state }),
      notificationMailBody(voice, "proposal", { ...held, state }, link),
    ]),
    invitationMailSubject(voice, "Sales"),
    invitationMailBody(voice, { inviterName: "Ada", link, expiresAt: at }),
    ...[
      { mode: "emergency" as const, reason: "Audit", until: at },
      { mode: "role" as const, reason: "Audit", role: "editor" },
      { mode: "role" as const, reason: "Audit", role: "Auditors" },
      { mode: "trashed" as const, until: at },
    ].flatMap((mode) => {
      const notice = { adminName: "Ada", baseName: "Sales", ...mode };
      return [
        adminAccessMailSubject(voice, notice),
        adminAccessMailBody(voice, notice, link),
      ];
    }),
    actingAsMailSubject(voice),
    actingAsMailBody(voice, { adminName: "Ada", reason: "Help", until: at }),
    actingAsBasesMailSubject(voice),
    actingAsBasesMailBody(voice, {
      adminName: "Ada",
      personName: "Grace",
      reason: "Help",
      until: at,
      baseNames: ["Sales", "Stock"],
    }),
    testMailSubject(voice),
    testMailBody(voice),
    operatorMailText(voice, "The instance stops at noon."),
    ...security.flatMap((notice) => [
      securityMailSubject(voice, notice),
      securityMailBody(voice, notice),
    ]),
    ...[...endings, ...reviews, ...gifts].flatMap((mail) => [
      mail.subject,
      mail.text,
    ]),
    alertMailSubject(voice, alerts.slice(0, 1)),
    alertMailSubject(voice, alerts),
    alertMailBody(voice, alerts, `${link}/health`),
    ...locks.flatMap((alert) => [
      lockAlertSubject(voice, alert),
      lockAlertBody(voice, alert, `${link}/admin`),
    ]),
    ...[true, false].flatMap((byAdmin) => [
      resetMailSubject(voice),
      resetMailBody(voice, { link, expiresAt: at, byAdmin }),
    ]),
    signupMailSubject(voice),
    signupMailBody(voice, { link, expiresAt: at }),
    accountExistsMailSubject(voice),
    accountExistsMailBody(voice, { loginUrl: link }),
    ...(["enroll", "login"] as const).flatMap((purpose) => [
      emailOtpMailSubject(voice, purpose),
      emailOtpMailBody(voice, { code: "123456", expiresAt: at, purpose }),
    ]),
    addressCodeMailBody(voice, { code: "123456", expiresAt: at }),
    addressTakenMailBody(voice, { loginUrl: link }),
    welcomeMailSubject(voice),
    welcomeMailBody(voice, { creatorName: "Ada", link, expiresAt: at }),
  ];
}

describe("every mail, in every language", () => {
  const voices = LOCALES.map((locale) => mailVoice(INSTANCE_DEFAULTS, locale));

  it("writes each one whole, and French as French is written", () => {
    expect(everyBellKindListed).toBe(true);
    for (const voice of voices) {
      for (const text of everyMail(voice)) {
        expect(text).not.toMatch(/undefined|NaN|Infinity|\[object |\bnull\b/);
        if (voice.locale === "fr")
          expect(frenchTypographySlip(text)).toBe(null);
      }
    }
  });

  it("counts as the reader's language counts, and writes its numbers", () => {
    const certificate = (voice: MailVoice, days: number) =>
      alertMailBody(
        voice,
        [
          {
            kind: "certificate_expiring",
            detail: { days, expiresAt: "2026-12-16T00:00:00Z" },
          },
        ],
        "https://grid.example.org/health",
      );
    const [en, fr, de, es, pt] = voices as [
      MailVoice,
      MailVoice,
      MailVoice,
      MailVoice,
      MailVoice,
    ];
    expect(certificate(en, 1)).toContain("expires in 1 day,");
    expect(certificate(en, 0)).toContain("expires in 0 days,");
    expect(certificate(fr, 1)).toContain("expire dans 1 jour,");
    expect(certificate(fr, 0)).toContain("expire dans 0 jour,");
    expect(certificate(fr, 3)).toContain("expire dans 3 jours,");
    expect(certificate(de, 1)).toContain("in 1 Tag ab");
    expect(certificate(es, 1)).toContain("en 1 día,");
    expect(certificate(pt, 1)).toContain("dentro de 1 dia,");
    const review = (voice: MailVoice, count: number) =>
      accessReviewMail(voice, {
        review: "Q4",
        dueAt: new Date("2026-12-16T00:00:00Z"),
        count,
        link: "https://grid.example.org/r",
        when: "reminder",
        to: "manager",
        alone: 0,
      }).text;
    expect(review(en, 1500)).toContain("1,500 roles are");
    expect(review(fr, 1500)).toContain("1\u202f500 rôles restent");
    expect(review(de, 1500)).toContain("1.500 Rollen");
    expect(review(en, 0)).toContain("0 roles are");
  });
});
