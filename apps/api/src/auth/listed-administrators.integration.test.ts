/**
 * Whoever has an address `ADMIN_EMAILS` lists is an administrator (ADR
 * 0165): only who may give that role gives such an address, the role comes
 * with it, and stays while the address is listed.
 */
import type { Database } from "@tableurdb/db";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerScim } from "../scim/routes.js";
import { createScimToken } from "../scim/tokens.js";
import { adminBench } from "../trpc/admin-bench.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  signUpProved,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { isAdminOf } from "./instance-roles.js";
import { giveInstanceRole } from "./instance-roles.test-helpers.js";
import { promoteListedAdmins } from "./listed-administrators.js";

const PASSWORD = "correct horse battery staple";

describe("an address ADMIN_EMAILS lists", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin: TestBrowser;
  let adminId = "";
  let manager: TestBrowser;
  const { env, browser, account, start } = adminBench(
    "listed-administrators",
    PASSWORD,
  );
  const at = (who: string) => account(who).email;
  const listed = ["made", "moved", "kept", "started", "provided", "refused"];

  const found = (email: string) =>
    db
      .selectFrom("users")
      .select(["id", isAdminOf("users.id").as("isAdmin")])
      .where("email", "=", email)
      .executeTakeFirst();
  const trail = (userId: string) =>
    db
      .selectFrom("authEvents")
      .select(["action", "actorId", "method", "detail"])
      .where("userId", "=", userId)
      .where("detail", "in", ["as_admin", "admin_granted", "admin_revoked"])
      .execute();
  /** Someone with an address nobody lists. */
  const person = (who: string) => signUpProved(browser(), db, account(who));

  beforeAll(async () => {
    const bench = await start();
    ({ db, close, admin, adminId } = bench);
    // Written as an operator may: the case of an address says nothing.
    env.ADMIN_EMAILS = listed.map((who) => at(who).toUpperCase()).join(", ");
    manager = browser();
    const managerId = await signUpProved(manager, db, account("manager"));
    await giveInstanceRole(db, managerId, "account_manager");
    await enrollTotp(manager);
    await manager.call().admin.stepUp({ password: PASSWORD });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("is given by no account manager, to a new account or one that exists", async () => {
    const api = manager.call().admin;
    expect(
      await errorCode(
        api.createAccount({ email: at("refused"), displayName: "Refused" }),
      ),
    ).toBe("administrator_address");
    const userId = await person("climber");
    expect(
      await errorCode(
        api.updateAccount({
          userId,
          displayName: "Climber",
          email: at("refused").toUpperCase(),
        }),
      ),
    ).toBe("administrator_address");
    expect(await found(at("refused"))).toBeUndefined();
    expect((await found(at("climber")))?.isAdmin).toBe(false);
    // What is not about such an address stays theirs to change.
    await api.updateAccount({
      userId,
      displayName: "Renamed",
      email: at("climber-2"),
    });
    await promoteListedAdmins(db, env.ADMIN_EMAILS);
    expect((await found(at("climber-2")))?.isAdmin).toBe(false);
  });

  it("makes an administrator of the account an administrator makes with it", async () => {
    const { userId } = await admin
      .call()
      .admin.createAccount({ email: at("made"), displayName: "Made" });
    expect((await found(at("made")))?.isAdmin).toBe(true);
    expect(await trail(userId)).toEqual([
      {
        action: "account_created",
        actorId: adminId,
        method: "admin",
        detail: "as_admin",
      },
    ]);
    // Out of the helpdesk's reach from the first moment.
    expect(
      await errorCode(
        manager.call().admin.updateAccount({
          userId,
          displayName: "Taken",
          email: at("taken"),
        }),
      ),
    ).toBe("account_out_of_reach");
  });

  it("makes an administrator of the account an administrator gives it to", async () => {
    const userId = await person("mover");
    await admin.call().admin.updateAccount({
      userId,
      displayName: "Moved",
      email: at("moved"),
    });
    expect((await found(at("moved")))?.isAdmin).toBe(true);
    expect(await trail(userId)).toEqual([
      {
        action: "account_updated",
        actorId: adminId,
        method: "admin",
        detail: "admin_granted",
      },
    ]);
  });

  it("keeps its administrator, and its account, until it is listed no more", async () => {
    const { userId } = await admin
      .call()
      .admin.createAccount({ email: at("kept"), displayName: "Kept" });
    const remove = () =>
      errorCode(admin.call().admin.setAdmin({ userId, admin: false }));
    expect(await remove()).toBe("set_by_environment");
    expect((await found(at("kept")))?.isAdmin).toBe(true);
    const leave = () =>
      errorCode(
        admin.call().admin.updateAccount({
          userId,
          displayName: "Kept",
          email: at("kept-no-more"),
        }),
      );
    // Left while it is listed, it would make an administrator of whoever
    // signs up with it.
    expect(await leave()).toBe("address_listed");
    const listed = env.ADMIN_EMAILS;
    env.ADMIN_EMAILS = at("someone-else");
    try {
      expect(await leave()).toBe("ok");
      expect(await remove()).toBe("ok");
      await promoteListedAdmins(db, env.ADMIN_EMAILS);
    } finally {
      env.ADMIN_EMAILS = listed;
    }
    expect((await found(at("kept-no-more")))?.isAdmin).toBe(false);
  });

  it("is on the sign-in trail when a start gives the role, once", async () => {
    const userId = await person("starter");
    await db
      .updateTable("users")
      .set({ email: at("started") })
      .where("id", "=", userId)
      .execute();
    // Several processes may start together.
    const told = await Promise.all(
      [1, 2, 3].map(() => promoteListedAdmins(db, env.ADMIN_EMAILS)),
    );
    expect(told.reduce((sum, one) => sum + one.promoted, 0)).toBe(1);
    expect((await found(at("started")))?.isAdmin).toBe(true);
    expect(await trail(userId)).toEqual([
      {
        action: "account_updated",
        actorId: null,
        method: "environment",
        detail: "admin_granted",
      },
    ]);
  });

  it("makes an administrator at once when the identity provider gives it", async () => {
    const userId = await person("joiner");
    const { token } = await createScimToken(db, adminId, "Provider");
    const app = Fastify();
    registerScim(app, {
      db,
      publicUrl: "https://grid.example.org",
      adminEmails: env.ADMIN_EMAILS,
    });
    const send = (method: "POST" | "PUT", url: string, email: string) =>
      app.inject({
        method,
        url: `/scim/v2${url}`,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/scim+json",
        },
        payload: {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
          userName: email,
          displayName: "Joiner",
          emails: [{ value: email, primary: true }],
          active: true,
        },
      });
    try {
      // The account and its password were there before the provider's.
      expect(
        (await send("POST", "/Users", at("joiner"))).statusCode,
      ).toBeLessThan(300);
      expect((await found(at("joiner")))?.isAdmin).toBe(false);
      const moved = await send("PUT", `/Users/${userId}`, at("provided"));
      expect(moved.statusCode, moved.body).toBe(200);
    } finally {
      await app.close();
    }
    expect((await found(at("provided")))?.isAdmin).toBe(true);
    expect(await trail(userId)).toEqual([
      {
        action: "account_updated",
        actorId: adminId,
        method: "scim",
        detail: "admin_granted",
      },
    ]);
    expect(await errorCode(manager.call().admin.clearFactors({ userId }))).toBe(
      "account_out_of_reach",
    );
  });
});
