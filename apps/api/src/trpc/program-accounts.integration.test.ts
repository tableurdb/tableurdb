/**
 * The account a program acts as (ADR 0269), through the real router on a
 * migrated database: an administrator makes it and its tokens, it holds
 * roles as anyone does, and it goes on when whoever made it leaves. What a
 * person alone does is refused to it on every way there is to it.
 */
import { isProgramAddress } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recoverAdministrator } from "../auth/admin-recovery.js";
import { requestActor } from "../auth/access.js";
import { sweepInactiveAccounts } from "../auth/inactivity.js";
import { createSession } from "../auth/session.js";
import { userForIdentity } from "../auth/sso.js";
import { ownerIds } from "../data/base-owners.js";
import { sendMail, type SmtpConfig } from "../mail.js";
import { EN, fakeSmtp } from "../mail.test-helpers.js";
import { resolveOperatorRecipients } from "../operator-mail.js";
import {
  createScimUser,
  listScimUsers,
  replaceScimUser,
} from "../scim/store.js";
import { countUsageNow } from "../usage-stats.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const NOWHERE = "00000000-0000-4000-8000-00000000abcd";

describe("an account a program acts as", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin: TestBrowser;
  let owner: TestBrowser;
  let manager: TestBrowser;
  const ids = { admin: "", owner: "", base: "", other: "", program: "" };
  const { browser, account, env, start } = adminBench(
    "program_accounts",
    PASSWORD,
  );
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const page = (userId: string) => admin.call().admin.account({ userId });
  const tokenOf = async (userId: string, name = "Nightly") =>
    (await admin.call().admin.createProgramToken({ userId, name })).token;
  const addressOf = async (userId: string) => (await page(userId)).email;

  beforeAll(async () => {
    const bench = await start();
    ({ db, close, admin } = bench);
    ids.admin = bench.adminId;
    owner = browser();
    ids.owner = await signUpProved(owner, db, account("owner"));
    await enrollTotp(owner);
    ids.base = (await owner.call().catalog.createBase({ name: "Stock" })).id;
    ids.other = (await owner.call().catalog.createBase({ name: "Pay" })).id;
    manager = browser();
    const managerId = await signUpProved(manager, db, account("manager"));
    await enrollTotp(manager);
    await admin.call().admin.setInstanceRole({
      userId: managerId,
      role: "account_manager",
      granted: true,
    });
    await manager.call().admin.stepUp({ password: PASSWORD });
    ids.program = (
      await admin.call().admin.createProgram({
        displayName: "Stock sync",
        memberships: [{ baseId: ids.base, role: "editor" }],
      })
    ).userId;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("is made by an administrator, with its roles, and is told from people", async () => {
    const made = await page(ids.program);
    expect(made).toMatchObject({
      displayName: "Stock sync",
      origin: "program",
      hasPassword: false,
      bases: [{ id: ids.base, role: "editor" }],
    });
    expect(isProgramAddress(made.email)).toBe(true);
    const listed = async (origin: "program" | "local") =>
      (await admin.call().admin.users({ origin })).users.map((user) => user.id);
    expect(await listed("program")).toEqual([ids.program]);
    expect(await listed("local")).not.toContain(ids.program);
    // It signs in nowhere: the accounts with no second factor are people's.
    const { id: bare } = await db
      .insertInto("users")
      .values({ email: "bare@example.org", displayName: "Bare" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const factorless = await admin.call().admin.users({ mfa: false });
    expect(factorless.users.map((user) => user.id)).toEqual([bare]);
    await db.deleteFrom("users").where("id", "=", bare).execute();
    expect(
      await db
        .selectFrom("authEvents")
        .select(["action", "actorId", "detail"])
        .where("userId", "=", ids.program)
        .execute(),
    ).toEqual([
      { action: "account_created", actorId: ids.admin, detail: "for_program" },
    ]);
    const members = await owner.call().catalog.members({ baseId: ids.base });
    expect(members.map(({ userId, program }) => ({ userId, program }))).toEqual(
      expect.arrayContaining([
        { userId: ids.program, program: true },
        { userId: ids.owner, program: false },
      ]),
    );
  });

  it("is an administrator's to make, and so are its tokens", async () => {
    expect(
      await errorCode(
        manager.call().admin.createProgram({ displayName: "Mine" }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        manager
          .call()
          .admin.createProgramToken({ userId: ids.program, name: "Mine" }),
      ),
    ).toBe("access_denied");
    // A person's tokens are their own.
    for (const [userId, code] of [
      [ids.owner, "invalid_account"],
      [NOWHERE, "unknown_account"],
    ] as const) {
      expect(
        await errorCode(
          admin.call().admin.createProgramToken({ userId, name: "Theirs" }),
        ),
      ).toBe(code);
    }
    // No base, no half-made account.
    expect(
      await errorCode(
        admin.call().admin.createProgram({
          displayName: "Lost",
          memberships: [{ baseId: NOWHERE, role: "viewer" }],
        }),
      ),
    ).toBe("not_found");
    expect(
      (await admin.call().admin.users({ search: "Lost" })).users,
    ).toHaveLength(0);
  });

  it("acts by its token, within its roles, whatever is asked of people", async () => {
    const token = await tokenOf(ids.program);
    const reach = async () => {
      const actor = await requestActor(db, bearer(token), undefined);
      return actor?.bindings.map(({ scopeId, role }) => ({ scopeId, role }));
    };
    const editor = [{ scopeId: ids.base, role: "editor" }];
    expect(await reach()).toEqual(editor);
    const settings = async (
      change: Parameters<
        ReturnType<TestBrowser["call"]>["admin"]["updateSettings"]
      >[0],
    ) => admin.call().admin.updateSettings(change);
    // A second factor for everyone, tokens for administrators alone: a
    // person's token stops, a program's does not.
    const theirs = (await owner.call().auth.createToken({ name: "Own" })).token;
    await settings({ mfaScope: "everyone", apiTokens: "admins" });
    try {
      expect(await reach()).toEqual(editor);
      expect(await requestActor(db, bearer(theirs), undefined)).toBeNull();
      const { accesses } = await admin.call().admin.access.list({});
      expect(accesses.map(({ name, state }) => ({ name, state }))).toEqual(
        expect.arrayContaining([
          { name: "Nightly", state: "live" },
          { name: "Own", state: "suspended" },
        ]),
      );
    } finally {
      await settings({ mfaScope: "admins", apiTokens: "everyone" });
    }
    expect(
      await db
        .selectFrom("authEvents")
        .select(["actorId", "method", "detail"])
        .where("userId", "=", ids.program)
        .where("action", "=", "token_created")
        .execute(),
    ).toEqual([{ actorId: ids.admin, method: "admin", detail: "for_program" }]);
    // Disabled, it stops, and is given no other token.
    await admin
      .call()
      .admin.setDisabled({ userId: ids.program, disabled: true });
    expect(await requestActor(db, bearer(token), undefined)).toBeNull();
    expect(await errorCode(tokenOf(ids.program))).toBe("account_disabled");
    await admin
      .call()
      .admin.setDisabled({ userId: ids.program, disabled: false });
    expect(await reach()).toEqual(editor);
  });

  it("goes on when the administrator who made it leaves", async () => {
    const second = browser();
    const secondId = await signUpProved(second, db, account("second"));
    await enrollTotp(second);
    await admin.call().admin.setAdmin({ userId: secondId, admin: true });
    await second.call().admin.stepUp({ password: PASSWORD });
    const { userId } = await second.call().admin.createProgram({
      displayName: "Orders",
      memberships: [{ baseId: ids.base, role: "viewer" }],
    });
    const { token } = await second
      .call()
      .admin.createProgramToken({ userId, name: "Feed" });
    await admin.call().admin.erase({
      userId: secondId,
      email: account("second").email,
    });
    const actor = await requestActor(db, bearer(token), undefined);
    expect(actor?.user.id).toBe(userId);
    expect(actor?.bindings).toHaveLength(1);
  });

  it("is given a role by its address, at once, and never a base to own", async () => {
    const email = await addressOf(ids.program);
    const invite = (
      role: "viewer" | "owner",
      address = email,
      baseId = ids.other,
    ) => owner.call().catalog.invite({ baseId, email: address, role });
    // The domains people are invited from say nothing of a program.
    await admin.call().admin.updateSettings({
      signupDomains: ["example.net"],
      invitations: "domains",
    });
    try {
      expect(await invite("viewer")).toMatchObject({ status: "granted" });
    } finally {
      await admin
        .call()
        .admin.updateSettings({ signupDomains: [], invitations: "anyone" });
    }
    expect(await errorCode(invite("owner"))).toBe("program_account");
    expect(await errorCode(invite("viewer", "x-1@programs.invalid"))).toBe(
      "unknown_account",
    );
    expect(
      await errorCode(
        admin.call().admin.setBaseRole({
          userId: ids.program,
          baseId: ids.other,
          role: "owner",
        }),
      ),
    ).toBe("program_account");
    expect(await ownerIds(db, ids.other)).toEqual([ids.owner]);
    // Neither does it make one of its own, nor take over someone's.
    const token = await tokenOf(ids.program, "Bases");
    expect(
      await errorCode(
        browser().call(bearer(token)).catalog.createBase({ name: "Its own" }),
      ),
    ).not.toBe("ok");
    expect(
      await errorCode(
        admin.call().admin.handOver({
          fromUserId: ids.owner,
          toUserId: ids.program,
        }),
      ),
    ).toBe("program_account");
  });

  it("does not count as the owner a group gives a base", async () => {
    const group = await admin
      .call()
      .admin.groups.create({ displayName: "Owners" });
    await admin.call().admin.groups.addMember({
      groupId: group.id,
      userId: ids.program,
    });
    await owner.call().catalog.setGroupRole({
      baseId: ids.other,
      groupId: group.id,
      role: "owner",
    });
    expect(await ownerIds(db, ids.other)).toEqual([ids.owner]);
    expect(
      await errorCode(
        owner.call().catalog.revoke({ baseId: ids.other, userId: ids.owner }),
      ),
    ).toBe("invalid_owner");
    // What the group owns, the program edits: its token does no more.
    const token = await tokenOf(ids.program, "Of the group");
    const reached = (await requestActor(db, bearer(token), undefined))
      ?.bindings;
    expect(
      reached
        ?.filter((binding) => binding.scopeId === ids.other)
        .map((binding) => binding.role),
    ).not.toContain("owner");
    const { catalog } = browser().call(bearer(token));
    expect(await errorCode(catalog.deleteBase({ baseId: ids.other }))).toBe(
      "access_denied",
    );
    // With its one person gone, Administration says nobody runs the base.
    const runs = async () =>
      (await admin.call().admin.baseOverview.list({})).bases.find(
        (base) => base.id === ids.other,
      )?.hasLiveOwner;
    const away = (disabledAt: Date | null) =>
      db
        .updateTable("users")
        .set({ disabledAt })
        .where("id", "=", ids.owner)
        .execute();
    expect(await runs()).toBe(true);
    await away(new Date());
    expect(await runs()).toBe(false);
    await away(null);
  });

  it("opens no session, by any way in", async () => {
    const email = await addressOf(ids.program);
    expect(await errorCode(createSession(db, ids.program))).toBe(
      "program_account",
    );
    expect(
      await errorCode(
        browser().call().auth.login({ email, password: PASSWORD }),
      ),
    ).toBe("invalid_credentials");
    expect(
      await errorCode(
        admin.call().admin.sendPasswordReset({ userId: ids.program }),
      ),
    ).toBe("program_account");
    expect(
      await errorCode(
        admin
          .call()
          .admin.startActing({ userId: ids.program, reason: "To see" }),
      ),
    ).toBe("cannot_act_as");
    expect(
      await errorCode(
        userForIdentity(
          db,
          { provider: "oidc", issuer: "https://idp.example.org", subject: "p" },
          [email],
          "Stock sync",
          undefined,
          { proved: true },
        ),
      ),
    ).toBe("program_account");
    await expect(recoverAdministrator(db, { email })).rejects.toThrow(
      "reserved_address",
    );
  });

  it("administers nothing, and keeps the address it was given", async () => {
    for (const change of [
      () => admin.call().admin.setAdmin({ userId: ids.program, admin: true }),
      () =>
        admin.call().admin.setSupport({ userId: ids.program, support: true }),
      () =>
        admin.call().admin.setAuditor({ userId: ids.program, auditor: true }),
      () =>
        admin.call().admin.setInstanceRole({
          userId: ids.program,
          role: "source_manager",
          granted: true,
        }),
      () =>
        admin.call().admin.updateAccount({
          userId: ids.program,
          displayName: "Stock sync",
          email: account("mailbox").email,
        }),
    ]) {
      expect(await errorCode(change())).toBe("program_account");
    }
    await admin.call().admin.updateAccount({
      userId: ids.program,
      displayName: "Stock, every night",
      email: await addressOf(ids.program),
    });
    expect((await page(ids.program)).displayName).toBe("Stock, every night");
  });

  it("keeps its domain to itself: a person is given no address there", async () => {
    const email = "someone@Programs.invalid";
    const { userId } = await admin.call().admin.createAccount({
      displayName: "Someone",
      email: account("someone").email,
      memberships: [],
    });
    for (const call of [
      () =>
        admin.call().admin.createAccount({
          displayName: "Another",
          email,
          memberships: [],
        }),
      () =>
        admin
          .call()
          .admin.updateAccount({ userId, displayName: "Someone", email }),
      () =>
        userForIdentity(
          db,
          { provider: "oidc", issuer: "https://idp.example.org", subject: "s" },
          [email],
          "Someone else",
          undefined,
          { proved: true },
        ),
    ]) {
      expect(await errorCode(call())).toBe("program_account");
    }
    // Nor by a directory, for someone new or someone it already keeps.
    const context = {
      db,
      actorId: ids.admin,
      baseUrl: "https://grid.example.org/scim/v2",
      adminEmails: undefined,
    };
    const kept = (address: string) => ({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: "someone.else",
      emails: [{ value: address, primary: true }],
      active: true,
    });
    await expect(createScimUser(context, kept(email))).rejects.toThrow(
      "already used",
    );
    const known = await createScimUser(
      context,
      kept(account("directory").email),
    );
    await expect(
      replaceScimUser(context, known?.id ?? "", kept(email)),
    ).rejects.toThrow("already used");
  });

  it("is nobody to a directory, to the count of people, nor to a letter", async () => {
    const context = {
      db,
      actorId: ids.admin,
      baseUrl: "https://grid.example.org/scim/v2",
      adminEmails: undefined,
    };
    const email = await addressOf(ids.program);
    const { resources, total } = await listScimUsers(context, null, {
      offset: 0,
      limit: 100,
    });
    expect(total).toBe(resources.length);
    expect(JSON.stringify(resources)).not.toContain(ids.program);
    await expect(
      createScimUser(context, {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
        userName: email,
        emails: [{ value: email, primary: true }],
        active: true,
      }),
    ).rejects.toThrow("already used");
    const people = await db
      .selectFrom("users")
      .select("id")
      .where("program", "=", false)
      .where("id", "<>", "00000000-0000-0000-0000-000000000000")
      .execute();
    expect((await countUsageNow(db)).accountsTotal).toBe(people.length);
    const told = await resolveOperatorRecipients(db, { mode: "all_active" });
    expect(told.map((person) => person.id)).not.toContain(ids.program);
    expect(
      await resolveOperatorRecipients(db, {
        mode: "ids",
        userIds: [ids.program],
      }),
    ).toEqual([]);
  });

  it("stays while its tokens end by themselves, however long it is unused", async () => {
    await db
      .updateTable("users")
      .set({ activeAt: new Date("2020-01-01") })
      .where("id", "=", ids.program)
      .execute();
    await admin.call().admin.updateSettings({ inactiveDays: 30 });
    try {
      const swept = await sweepInactiveAccounts({
        db,
        env,
        log: () => undefined,
      } as never);
      expect(swept.disabled).toBe(0);
    } finally {
      await admin.call().admin.updateSettings({ inactiveDays: 0 });
    }
    expect((await page(ids.program)).disabledAt).toBeNull();
  });

  it("is sent no mail: the others of a mail are", async () => {
    const smtp = await fakeSmtp();
    const relay = {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: smtp.port,
      SMTP_FROM: "grid@example.org",
    } as SmtpConfig;
    try {
      const email = await addressOf(ids.program);
      const mail = { subject: "Hello", text: "Hello" };
      expect(
        await sendMail(relay, EN, {
          ...mail,
          to: `${email}, ada@example.org`,
          cc: email,
        }),
      ).toEqual({ refused: 2 });
      expect(smtp.received.map((one) => one.to)).toEqual([["ada@example.org"]]);
      expect(await errorCode(sendMail(relay, EN, { ...mail, to: email }))).toBe(
        "program_account",
      );
      expect(smtp.received).toHaveLength(1);
    } finally {
      await smtp.close();
    }
  });
});
