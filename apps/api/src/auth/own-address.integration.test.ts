/**
 * A person moves their account to another address (ADR 0270), against a real
 * database and a mail server: the code goes to the new mailbox, behind the
 * password; the old one is told, and opens nothing any more; an address that
 * has an account is said so to its mailbox alone; and what the instance
 * decides of addresses is not got round.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { setUserAdmin, updateAccount } from "../admin.js";
import type { Env } from "../env.js";
import { clearSmtpCache } from "../integrations/smtp.js";
import { fakeSmtp, mailHolding, mailText } from "../mail.test-helpers.js";
import { queuedMailOf } from "../notify/person-mail.test-helpers.js";
import { createScimToken, revokeScimToken } from "../scim/tokens.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  emailOtpFromMail,
  enrollTotp,
  errorCode,
  nextTotp,
  signUpProved,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { clearEmailFactor, issueEmailOtp } from "./email-otp.js";
import { keyRing } from "./key-ring.js";
import { createAskedResetLink, findResetLink } from "./password-reset.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
const LISTED = `listed-${suffix}@example.org`;

describe("one's own address", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let mails: ReturnType<typeof queuedMailOf>;
  const key = keyRing(randomBytes(32));
  const env = {
    AUTH_ENCRYPTION_KEY: key,
    PUBLIC_URL: "https://grid.example.org",
    SMTP_FROM: "grid@example.org",
    ADMIN_EMAILS: LISTED,
  } as unknown as Env & { SMTP_HOST?: string; SMTP_PORT?: number };
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });
  let adminId = "";
  const address = (name: string) => `${name}-${suffix}@example.org`;
  const mailOn = () => {
    env.SMTP_HOST = "127.0.0.1";
    env.SMTP_PORT = smtp.port;
    clearSmtpCache(db);
  };
  const member = async (name: string) => {
    const page = browser();
    const id = await signUpProved(page, db, {
      email: address(name),
      displayName: name,
      password: PASSWORD,
    });
    return { page, id, email: address(name) };
  };
  const holdsCode = mailHolding(/^\d{6}\r?$/m);
  const mailed = async (to: string) =>
    emailOtpFromMail(mailText(await smtp.next(to, 5_000, holdsCode)));
  const asked = (page: TestBrowser, email: string, password = PASSWORD) =>
    page.call().auth.address.begin({ email, password });
  const emailOf = async (id: string) =>
    (
      await db
        .selectFrom("users")
        .select("email")
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).email;
  /** Lets the next code leave: the minute between two sends, gone by. */
  const aMinuteLater = (userId: string) =>
    db
      .updateTable("emailOtpCodes")
      .set({ sentAt: new Date(Date.now() - 2 * 60_000) })
      .where("userId", "=", userId)
      .execute();

  beforeAll(async () => {
    const created = await createTestDatabase("own_address");
    db = created.db;
    close = created.close;
    smtp = await fakeSmtp();
    mailOn();
    mails = queuedMailOf(created, env, smtp);
    const admin = browser();
    await admin.signUpFirst({
      email: address("admin"),
      displayName: "Ada Admin",
      password: PASSWORD,
    });
    adminId = (await admin.call().session.current())?.id ?? "";
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await mails.close();
    await close?.();
  });

  beforeEach(async () => {
    mailOn();
    await mails.run();
    smtp.received.length = 0;
  });

  it("moves once the code mailed to the new one is given back", async () => {
    const lea = await member("lea");
    const next = address("lea.martin");
    const reset = await createAskedResetLink(db, lea.id);
    expect(await findResetLink(db, reset?.token ?? "")).not.toBeNull();
    // Written as people write them: kept in small letters.
    const { expiresAt } = await asked(lea.page, next.toUpperCase());
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
    const code = await mailed(next);
    expect(await emailOf(lea.id)).toBe(lea.email);

    const { address: own } = lea.page.call().auth;
    expect(
      await errorCode(
        own.confirm({ code: code === "000000" ? "111111" : "000000" }),
      ),
    ).toBe("email_otp_invalid");
    await own.confirm({ code });
    expect(await emailOf(lea.id)).toBe(next);
    // The session goes on, under the new address; the code served once.
    expect((await lea.page.call().session.current())?.email).toBe(next);
    expect(await errorCode(own.confirm({ code }))).toBe("email_otp_invalid");

    // The mailbox left behind is told, and its link opens nothing.
    expect(
      mailText(
        await smtp.next(lea.email, 5_000, mailHolding(/address of your/)),
      ),
    ).toContain("address");
    expect(await findResetLink(db, reset?.token ?? "")).toBeNull();
    expect(
      await db
        .selectFrom("authEvents")
        .select(["actorId", "method", "detail"])
        .where("userId", "=", lea.id)
        .where("action", "=", "account_updated")
        .execute(),
    ).toEqual([{ actorId: lea.id, method: null, detail: "email" }]);

    const again = browser();
    expect(
      await errorCode(
        again.call().auth.login({ email: lea.email, password: PASSWORD }),
      ),
    ).toBe("invalid_credentials");
    expect(
      await again.call().auth.login({ email: next, password: PASSWORD }),
    ).toMatchObject({ status: "session" });
  });

  it("asks for the password, and the authenticator's code when there is one", async () => {
    const sam = await member("sam");
    const own = sam.page.call().auth.address;
    const email = address("sam.new");
    expect(await errorCode(own.begin({ email }))).toBe("invalid_credentials");
    expect(await errorCode(asked(sam.page, email, "not this one"))).toBe(
      "invalid_credentials",
    );
    expect(
      await db
        .selectFrom("authEvents")
        .select("detail")
        .where("userId", "=", sam.id)
        .where("action", "=", "proof_failed")
        .execute(),
    ).toEqual([{ detail: "own_address" }]);
    const secret = await enrollTotp(sam.page);
    expect(await errorCode(asked(sam.page, email))).toBe("invalid_credentials");
    expect(smtp.received.filter((mail) => mail.to.includes(email))).toEqual([]);
    await own.begin({
      email,
      password: PASSWORD,
      factorCode: nextTotp(secret),
    });
    await own.confirm({ code: await mailed(email) });
    expect(await emailOf(sam.id)).toBe(email);
  });

  it("tells an address's own mailbox that it is taken, and nobody else", async () => {
    const mia = await member("mia");
    const taken = await member("taken");
    const free = await asked(mia.page, address("mia.free"));
    await aMinuteLater(mia.id);
    const answer = await asked(mia.page, taken.email);
    expect(Object.keys(answer)).toEqual(Object.keys(free));
    const word = mailText(
      await smtp.next(taken.email, 5_000, mailHolding(/already has one/)),
    );
    expect(word).not.toMatch(/^\d{6}\r?$/m);
    expect(word).not.toContain(mia.email);
    expect(word).toContain("https://grid.example.org/login");

    // Taken while its code was on the way: refused, and nothing moved.
    await aMinuteLater(mia.id);
    const wanted = address("wanted");
    await asked(mia.page, wanted);
    const code = await mailed(wanted);
    await member("wanted");
    expect(
      await errorCode(mia.page.call().auth.address.confirm({ code })),
    ).toBe("account_already_exists");
    expect(await emailOf(mia.id)).toBe(mia.email);
  });

  it("moves to the address the code was sent to, the last asked for", async () => {
    const tom = await member("tom");
    await asked(tom.page, address("tom.first"));
    const first = await mailed(address("tom.first"));
    expect(await errorCode(asked(tom.page, address("tom.second")))).toBe(
      "email_otp_rate_limited",
    );
    await aMinuteLater(tom.id);
    await asked(tom.page, address("tom.second"));
    const second = await mailed(address("tom.second"));
    const own = tom.page.call().auth.address;
    if (first !== second) {
      expect(await errorCode(own.confirm({ code: first }))).toBe(
        "email_otp_invalid",
      );
    }
    await own.confirm({ code: second });
    expect(await emailOf(tom.id)).toBe(address("tom.second"));
  });

  it("takes the code of nobody else, nor one mailed for a second factor", async () => {
    const [ann, ben] = [await member("ann"), await member("ben")];
    await asked(ann.page, address("ann.new"));
    const code = await mailed(address("ann.new"));
    expect(
      await errorCode(ben.page.call().auth.address.confirm({ code })),
    ).toBe("email_otp_invalid");
    const factor = await issueEmailOtp(db, ben.id, "enroll", key);
    expect(
      await errorCode(
        ben.page.call().auth.address.confirm({ code: factor.code }),
      ),
    ).toBe("email_otp_invalid");
    expect(await emailOf(ben.id)).toBe(ben.email);
  });

  it("keeps to the domains a sign-up may use, then too", async () => {
    const kim = await member("kim");
    const outside = `kim-${suffix}@example.com`;
    await asked(kim.page, outside);
    const code = await mailed(outside);
    await writeSettings(db, adminId, { signupDomains: ["example.org"] });
    try {
      expect(await errorCode(asked(kim.page, outside))).toBe(
        "signup_domain_not_allowed",
      );
      // Asked for before the rule came: it holds all the same.
      expect(
        await errorCode(kim.page.call().auth.address.confirm({ code })),
      ).toBe("signup_domain_not_allowed");
    } finally {
      await writeSettings(db, adminId, { signupDomains: [] });
    }
    expect(await errorCode(asked(kim.page, "kim@programs.invalid"))).toBe(
      "program_account",
    );
    expect(await emailOf(kim.id)).toBe(kim.email);
  });

  it("brings nobody to Administration", async () => {
    const eve = await member("eve");
    // Asking says nothing of the list: its mailbox alone learns of it.
    await asked(eve.page, LISTED);
    const refused = await mailed(LISTED);
    expect(
      await errorCode(eve.page.call().auth.address.confirm({ code: refused })),
    ).toBe("administrator_address");
    expect(await emailOf(eve.id)).toBe(eve.email);
    expect((await eve.page.call().session.current())?.isAdmin).toBe(false);

    // Who is one already takes it, and is one still.
    await setUserAdmin(db, adminId, eve.id, true, undefined);
    await aMinuteLater(eve.id);
    const secret = await enrollTotp(eve.page);
    await eve.page.call().auth.address.begin({
      email: LISTED,
      password: PASSWORD,
      factorCode: nextTotp(secret),
    });
    await eve.page.call().auth.address.confirm({ code: await mailed(LISTED) });
    expect(await emailOf(eve.id)).toBe(LISTED);
  });

  it("does not leave an address that makes an administrator free", async () => {
    // Left, it would be anyone's who signs up with it.
    const boss = await db
      .selectFrom("users")
      .select(["id", "displayName"])
      .where("email", "=", LISTED)
      .executeTakeFirstOrThrow();
    const correct = (adminEmails: string | undefined) =>
      updateAccount(
        db,
        adminId,
        {
          userId: boss.id,
          displayName: boss.displayName,
          email: address("boss.moved"),
        },
        { adminEmails, givesAdmin: true },
      );
    expect(await errorCode(correct(LISTED))).toBe("address_listed");
    expect(await emailOf(boss.id)).toBe(LISTED);
    // Its name changes all the same, and its address once it is not listed.
    await correct(undefined);
    expect(await emailOf(boss.id)).toBe(address("boss.moved"));
  });

  it("is the operator's to free first, for who has a listed one", async () => {
    const page = browser();
    const id = await signUpProved(page, db, {
      email: LISTED,
      displayName: "Olga",
      password: PASSWORD,
    });
    const own = page.call().auth.address;
    expect(await own.keeper()).toEqual({ keeper: "operator" });
    expect(await errorCode(asked(page, address("olga")))).toBe(
      "address_listed",
    );
    expect(await emailOf(id)).toBe(LISTED);
  });

  it("counts what was sent, whatever was given back", async () => {
    const max = await member("max");
    const own = max.page.call().auth.address;
    const someone = address("someone.else");
    for (let sent = 0; sent < 4; sent += 1) {
      await asked(max.page, someone);
      await aMinuteLater(max.id);
    }
    // A code to one's own mailbox, given back, starts no new count.
    await asked(max.page, max.email);
    await own.confirm({ code: await mailed(max.email) });
    await aMinuteLater(max.id);
    expect(await errorCode(asked(max.page, someone))).toBe(
      "email_otp_hour_limit",
    );
    // Nor does taking off a second factor by email.
    await clearEmailFactor(db, max.id);
    expect(await errorCode(asked(max.page, someone))).toBe(
      "email_otp_hour_limit",
    );
  });

  it("spends no code of the authenticator on a mail that does not leave", async () => {
    const tia = await member("tia");
    const secret = await enrollTotp(tia.page);
    const factorCode = nextTotp(secret);
    const begin = () =>
      tia.page.call().auth.address.begin({
        email: address("tia.new"),
        password: PASSWORD,
        factorCode,
      });
    await issueEmailOtp(db, tia.id, { newAddress: address("tia.new") }, key);
    expect(await errorCode(begin())).toBe("email_otp_rate_limited");
    delete env.SMTP_HOST;
    clearSmtpCache(db);
    expect(await errorCode(begin())).toBe("smtp_not_configured");
    mailOn();
    await aMinuteLater(tia.id);
    // The same code: it was not taken.
    expect(await begin()).toHaveProperty("expiresAt");
    await aMinuteLater(tia.id);
    expect(await errorCode(begin())).toBe("invalid_credentials");
  });

  it("stays with a directory connected here, and what finds it by address", async () => {
    const ida = await member("ida");
    const own = ida.page.call().auth.address;
    const email = address("ida.new");
    expect(await own.keeper()).toEqual({ keeper: "person" });
    // Not provisioned yet: the directory would make a second account of her.
    const { id: tokenId } = await createScimToken(db, adminId, "Directory");
    expect(await errorCode(asked(ida.page, email))).toBe("address_kept");
    expect(await own.keeper()).toEqual({ keeper: "administrator" });
    await revokeScimToken(db, adminId, tokenId);
    expect(await own.keeper()).toEqual({ keeper: "person" });

    // A SAML provider that names people by their address, at each sign-in.
    const saml = {
      SAML_ENTRY_POINT: "https://idp.example.org/sso",
      SAML_ISSUER: "https://grid.example.org",
      SAML_CERT: "made-up",
      SAML_CALLBACK_URL: "https://grid.example.org/auth/saml/callback",
    };
    Object.assign(env, saml, { SAML_TRUST_ADDRESSES: true });
    try {
      expect(await errorCode(asked(ida.page, email))).toBe("address_kept");
      // Bound to its lasting name there, the account is found without it.
      await db
        .insertInto("ssoIdentities")
        .values({
          provider: "saml",
          issuer: "https://idp.example.org",
          subject: `ida-${suffix}`,
          userId: ida.id,
        })
        .execute();
      expect(await own.keeper()).toEqual({ keeper: "person" });
    } finally {
      for (const name of [...Object.keys(saml), "SAML_TRUST_ADDRESSES"]) {
        Reflect.deleteProperty(env, name);
      }
    }
  });

  it("stays where it is once a directory takes the account meanwhile", async () => {
    const una = await member("una");
    const email = address("una.new");
    await asked(una.page, email);
    const code = await mailed(email);
    // The directory's own change is under way as the code is given back.
    let confirmed: Promise<string> | undefined;
    await db.transaction().execute(async (tx) => {
      await tx
        .updateTable("users")
        .set({ scimUserName: `una-${suffix}` })
        .where("id", "=", una.id)
        .execute();
      confirmed = errorCode(una.page.call().auth.address.confirm({ code }));
      await vi.waitFor(async () => {
        const { rows } = await sql<{ waiting: number }>`
          select count(*)::int as waiting from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'
        `.execute(db);
        expect(rows[0]?.waiting).toBe(1);
      }, 10_000);
    });
    expect(await confirmed).toBe("address_kept");
    expect(await emailOf(una.id)).toBe(una.email);
  });

  it("stays with a directory, a provider, and where no mail leaves", async () => {
    const own = await member("kept");
    const email = address("kept.new");
    const keeper = (page: TestBrowser) => page.call().auth.address.keeper();
    await db
      .updateTable("users")
      .set({ scimUserName: `kept-${suffix}` })
      .where("id", "=", own.id)
      .execute();
    expect(await errorCode(asked(own.page, email))).toBe("address_kept");
    expect(await keeper(own.page)).toEqual({ keeper: "directory" });
    await db
      .updateTable("users")
      .set({ scimUserName: null })
      .where("id", "=", own.id)
      .execute();

    const through = await member("through");
    await db
      .deleteFrom("passwordHashes")
      .where("userId", "=", through.id)
      .execute();
    expect(
      await errorCode(through.page.call().auth.address.begin({ email })),
    ).toBe("address_kept");
    expect(await keeper(through.page)).toEqual({ keeper: "administrator" });

    // Sign-in through a provider alone: the address is the provider's too.
    await writeSettings(db, adminId, { ssoOnly: true });
    try {
      expect(await errorCode(asked(own.page, email))).toBe("address_kept");
    } finally {
      await writeSettings(db, adminId, { ssoOnly: false });
    }

    delete env.SMTP_HOST;
    clearSmtpCache(db);
    expect(await errorCode(asked(own.page, email))).toBe("smtp_not_configured");
    expect(await keeper(own.page)).toEqual({ keeper: "administrator" });
  });

  it("leaves no code behind at an address an administrator corrects", async () => {
    const zoe = await member("zoe");
    const code = await issueEmailOtp(db, zoe.id, "enroll", key);
    await updateAccount(
      db,
      adminId,
      {
        userId: zoe.id,
        displayName: "zoe",
        email: address("zoe.corrected"),
      },
      { adminEmails: undefined, givesAdmin: true },
    );
    expect(
      await errorCode(zoe.page.call().auth.email.confirm({ code: code.code })),
    ).toBe("email_otp_invalid");
  });
});
