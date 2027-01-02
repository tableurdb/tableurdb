/**
 * SCIM 2.0 against a real database: what an identity provider sends, and
 * what it does to accounts, groups, and the access groups give.
 */
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { randomBytes } from "node:crypto";
import { roleFor } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { withAudit } from "../data/audit-context.js";
import { listMembers, revokeMember } from "../data/members.js";
import {
  accountAttributes,
  createAttribute,
  setAccountAttributes,
} from "../data/person-attributes.js";
import { insertBase } from "../data/schema-ops.js";
import { createTestDatabase } from "../test-database.js";
import { setGroupRole } from "./groups.js";
import { registerScim } from "./routes.js";
import {
  ACCOUNT_LINK_TTL_MS,
  createResetLink,
  findResetLink,
} from "../auth/password-reset.js";
import { createApiToken, findApiToken } from "../auth/tokens.js";
import { createScimToken, revokeScimToken } from "./tokens.js";

const suffix = randomBytes(6).toString("hex");
const SCIM = "application/scim+json";
const USER = "urn:ietf:params:scim:schemas:core:2.0:User";
const GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";
const PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

type Json = Record<string, unknown> & {
  id?: string;
  totalResults?: number;
  Resources?: Json[];
  scimType?: string;
  active?: boolean;
  members?: Array<{ value: string }>;
};

describe("SCIM 2.0", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let admin = "";
  let baseId = "";
  let token = "";
  let tokenId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("scim");
    db = created.db;
    close = created.close;
    admin = (
      await db
        .insertInto("users")
        .values({
          email: `admin-${suffix}@corp.example`,
          displayName: "Admin",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await giveInstanceRole(db, admin);
    baseId = (await insertBase(db, admin, { name: "Ventes" })).id;
    ({ token, id: tokenId } = await createScimToken(db, admin, "Okta"));
    app = Fastify();
    registerScim(app, {
      db,
      publicUrl: "https://grid.example",
      adminEmails: undefined,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  async function call(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    payload?: unknown,
    bearer: string | null = token,
  ) {
    const response = await app.inject({
      method,
      url: `/scim/v2${url}`,
      headers: {
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        // As some providers do: a content type even without a body.
        "content-type": SCIM,
      },
      ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
    });
    return {
      status: response.statusCode,
      type: response.headers["content-type"],
      location: response.headers.location,
      body: (response.body ? JSON.parse(response.body) : {}) as Json,
    };
  }

  const role = async (userId: string) =>
    roleFor(await loadBindings(db, userId), "base", baseId);

  it("answers only a valid token, in SCIM's terms", async () => {
    const none = await call("GET", "/Users", undefined, null);
    expect(none.status).toBe(401);
    expect(none.body.schemas).toEqual([
      "urn:ietf:params:scim:api:messages:2.0:Error",
    ]);
    expect(
      (await call("GET", "/Users", undefined, `tdbscim_${"x".repeat(43)}`))
        .status,
    ).toBe(401);
    const config = await call("GET", "/ServiceProviderConfig");
    expect(config.status).toBe(200);
    expect(config.type).toContain(SCIM);
    expect(config.body.patch).toEqual({ supported: true });
    expect((await call("GET", "/Nope")).status).toBe(404);
    // Each schema and kind of resource answers at the address it gives.
    for (const list of ["/Schemas", "/ResourceTypes"]) {
      const { Resources: all } = (await call("GET", list)).body as {
        Resources: Array<{ id: string; meta: { location: string } }>;
      };
      expect(all.length).toBeGreaterThan(1);
      for (const one of all) {
        const path = one.meta.location.split("/scim/v2")[1] ?? "";
        expect((await call("GET", path)).body).toEqual(one);
      }
      expect((await call("GET", `${list}/Nope`)).status).toBe(404);
    }
    expect(
      (await call("GET", '/Users?filter=title eq "x"')).body.scimType,
    ).toBe("invalidFilter");
  });

  it("refuses what it cannot read in SCIM's terms, and says how to sign", async () => {
    const send = async (
      headers: Record<string, string>,
      payload: string,
      method: "GET" | "POST" = "POST",
    ) => {
      const response = await app.inject({
        method,
        url: "/scim/v2/Users",
        headers,
        payload,
      });
      return {
        status: response.statusCode,
        type: response.headers["content-type"],
        challenge: response.headers["www-authenticate"],
        body: JSON.parse(response.body) as Json,
      };
    };
    const signed = { authorization: `Bearer ${token}` };
    const error = (status: number, detail: string, scimType?: string) => ({
      status,
      type: expect.stringContaining(SCIM) as string,
      challenge: undefined,
      body: {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
        status: String(status),
        ...(scimType ? { scimType } : {}),
        detail,
      },
    });
    expect([
      await send({ ...signed, "content-type": SCIM }, "{not json"),
      await send({ ...signed, "content-type": "application/xml" }, "<User/>"),
      await send(
        { ...signed, "content-type": SCIM },
        JSON.stringify({ userName: "x".repeat(1_100_000) }),
      ),
    ]).toEqual([
      error(400, "Invalid request", "invalidSyntax"),
      error(415, "Unsupported media type"),
      error(413, "Request too large"),
    ]);
    expect(await send({}, "", "GET")).toEqual({
      ...error(401, "Invalid token"),
      challenge: 'Bearer realm="scim"',
    });
    const listed = async (path: string) => {
      const answer = await app.inject({
        method: "GET",
        url: `/scim/v2/${path}`,
        headers: signed,
      });
      return [
        answer.statusCode,
        (JSON.parse(answer.body) as Json)["detail"] as string | undefined,
      ];
    };
    for (const list of ["Users", "Groups"]) {
      expect(await listed(`${list}?startIndex=9223372036854775900`)).toEqual([
        400,
        "Invalid startIndex",
      ]);
      expect(await listed(`${list}?attributes=id&attributes=members`)).toEqual([
        400,
        "attributes is given twice",
      ]);
      expect(await listed(`${list}?startIndex=999999999999`)).toEqual([
        200,
        undefined,
      ]);
    }
  });

  let ada = "";
  let eve = "";

  it("creates, finds, changes, and deactivates an account", async () => {
    const userName = `ada-${suffix}@corp.example`;
    const filter = `/Users?filter=${encodeURIComponent(`userName eq "${userName}"`)}`;
    expect((await call("GET", filter)).body.totalResults).toBe(0);
    const created = await call("POST", "/Users", {
      schemas: [USER],
      userName,
      externalId: "00u-ada",
      name: { givenName: "Ada", familyName: "Lovelace" },
      emails: [{ value: userName, type: "work", primary: true }],
      active: true,
    });
    expect(created.status).toBe(201);
    ada = created.body.id ?? "";
    expect(created.location).toBe(`https://grid.example/scim/v2/Users/${ada}`);
    expect(created.body).toMatchObject({
      userName,
      displayName: "Ada Lovelace",
      name: { givenName: "Ada", familyName: "Lovelace" },
      active: true,
    });
    const renamed = await call("PATCH", `/Users/${ada}`, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "Replace", path: "name.givenName", value: "Augusta" }],
    });
    expect(renamed.body).toMatchObject({
      displayName: "Augusta Lovelace",
      name: { givenName: "Augusta", familyName: "Lovelace" },
    });
    await call("PATCH", `/Users/${ada}`, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "Replace", path: "name.givenName", value: "Ada" }],
    });
    expect(
      (await call("POST", "/Users", { schemas: [USER], userName })).body
        .scimType,
    ).toBe("uniqueness");
    const found = await call("GET", filter);
    expect(found.body.totalResults).toBe(1);
    expect(found.body.Resources?.[0]?.id).toBe(ada);

    await db
      .insertInto("sessions")
      .values({
        userId: ada,
        tokenHash: `session-${suffix}`,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .execute();
    const off = await call("PATCH", `/Users/${ada}`, {
      schemas: [PATCH],
      Operations: [{ op: "Replace", path: "active", value: "False" }],
    });
    expect(off.status).toBe(200);
    expect(off.body.active).toBe(false);
    const account = await db
      .selectFrom("users")
      .select(["disabledAt", "email", "displayName"])
      .where("id", "=", ada)
      .executeTakeFirstOrThrow();
    expect(account.disabledAt).not.toBeNull();
    expect(
      await db
        .selectFrom("sessions")
        .select("id")
        .where("userId", "=", ada)
        .execute(),
    ).toEqual([]);

    // The same by its whole name, the schema before it (RFC 7644, 3.10).
    for (const active of [true, false]) {
      const turned = await call("PATCH", `/Users/${ada}`, {
        schemas: [PATCH],
        Operations: [{ op: "replace", path: `${USER}:active`, value: active }],
      });
      expect(turned.body.active).toBe(active);
    }
    // Off, on, off: the sign-in trail says each, with the provider's method.
    expect(
      await db
        .selectFrom("authEvents")
        .select(["action", "detail", "method"])
        .where("userId", "=", ada)
        .where((eb) =>
          eb.or([
            eb("action", "=", "account_disabled"),
            eb("detail", "=", "enabled"),
          ]),
        )
        .orderBy("id")
        .execute(),
    ).toEqual([
      { action: "account_disabled", detail: null, method: "scim" },
      { action: "account_updated", detail: "enabled", method: "scim" },
      { action: "account_disabled", detail: null, method: "scim" },
    ]);

    const replaced = await call("PUT", `/Users/${ada}`, {
      schemas: [USER],
      userName,
      displayName: "Ada King",
      emails: [{ value: `ada.king-${suffix}@corp.example`, primary: true }],
      active: true,
    });
    expect(replaced.body).toMatchObject({
      displayName: "Ada King",
      active: true,
      emails: [
        {
          value: `ada.king-${suffix}@corp.example`,
          type: "work",
          primary: true,
        },
      ],
    });
  });

  it("keeps a department the provider sends as the account's value of a bound attribute (ADR 0142)", async () => {
    const ENTERPRISE =
      "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
    await createAttribute(db, admin, {
      key: "ward",
      label: "Ward",
      scimField: "department",
      claim: null,
    });
    const created = await call("POST", "/Users", {
      schemas: [USER, ENTERPRISE],
      userName: `nina-${suffix}@corp.example`,
      emails: [{ value: `nina-${suffix}@corp.example`, primary: true }],
      [ENTERPRISE]: { department: "Ward 3", manager: { value: "x" } },
    });
    expect(created.status).toBe(201);
    const id = created.body.id ?? "";
    expect(await accountAttributes(db, id)).toEqual({ ward: ["Ward 3"] });
    expect(created.body[ENTERPRISE]).toEqual({ department: "Ward 3" });
    // Moved by a patch, then read back as the provider sent it.
    await call("PATCH", `/Users/${id}`, {
      schemas: [PATCH],
      Operations: [
        { op: "replace", path: `${ENTERPRISE}:department`, value: "Ward 4" },
      ],
    });
    expect(await accountAttributes(db, id)).toEqual({ ward: ["Ward 4"] });
    expect((await call("GET", `/Users/${id}`)).body[ENTERPRISE]).toEqual({
      department: "Ward 4",
    });
    // The provider's to change: Administration may not.
    await expect(
      setAccountAttributes(db, admin, { userId: id, values: { ward: ["5"] } }),
    ).rejects.toMatchObject({ code: "attribute_provisioned" });
    // A replace that no longer says the department takes the value away.
    await call("PUT", `/Users/${id}`, {
      schemas: [USER],
      userName: `nina-${suffix}@corp.example`,
      emails: [{ value: `nina-${suffix}@corp.example`, primary: true }],
    });
    expect(await accountAttributes(db, id)).toEqual({});
  });

  it("finds an account by its user name or address, and by no letter that becomes another", async () => {
    const email = `kay-${suffix}@corp.example`;
    const { body } = await call("POST", "/Users", {
      schemas: [USER],
      userName: email,
      displayName: "Kay",
    });
    const asked = async (attribute: string, value: string) => {
      const filter = encodeURIComponent(`${attribute} eq "${value}"`);
      const { body: list } = await call("GET", `/Users?filter=${filter}`);
      return list.Resources?.map(({ id }) => id);
    };
    for (const attribute of ["userName", "emails.value"]) {
      expect(await asked(attribute, `K${email.slice(1)}`)).toEqual([body.id]);
      // U+212A, whose lower case is a k.
      expect(await asked(attribute, `\u212a${email.slice(1)}`)).toEqual([]);
    }
    // Nor one whose own name holds such a letter, but by that very name.
    const named = `\u212aurt-${suffix}`;
    const kurt = await call("POST", "/Users", {
      schemas: [USER],
      userName: named,
      emails: [{ value: `kurt-${suffix}@corp.example`, primary: true }],
    });
    expect(await asked("userName", named)).toEqual([kurt.body.id]);
    expect(await asked("userName", `k${named.slice(1)}`)).toEqual([]);
  });

  it("closes an account whatever address comes with that, and keeps its own when it must", async () => {
    const address = (who: string) => `${who}-${suffix}@corp.example`;
    const person = (who: string, active: boolean) => ({
      schemas: [USER],
      userName: address(who),
      displayName: who,
      active,
    });
    await call("POST", "/Users", person("stays", true));
    const { body } = await call("POST", "/Users", person("leaves", true));
    const put = (active: boolean) =>
      call("PUT", `/Users/${body.id ?? ""}`, {
        ...person("leaves", active),
        emails: [{ value: address("stays"), primary: true }],
      });
    expect((await put(true)).body.scimType).toBe("uniqueness");
    const closed = await put(false);
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      active: false,
      emails: [{ value: address("leaves") }],
    });
    expect((await put(true)).body.scimType).toBe("uniqueness");
  });

  it("takes over an account made before SCIM, by its email", async () => {
    eve = (
      await db
        .insertInto("users")
        .values({ email: `eve-${suffix}@corp.example`, displayName: "Eve" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const adopted = await call("POST", "/Users", {
      schemas: [USER],
      userName: `EVE-${suffix}@corp.example`,
      externalId: "00u-eve",
    });
    expect(adopted.status).toBe(201);
    expect(adopted.body.id).toBe(eve);
  });

  it("signs an account out when its address changes, and not when its name does", async () => {
    const userName = `grace-${suffix}@corp.example`;
    const grace =
      (
        await call("POST", "/Users", {
          schemas: [USER],
          userName,
          name: { givenName: "Grace", familyName: "Hopper" },
        })
      ).body.id ?? "";
    await db
      .insertInto("sessions")
      .values({
        userId: grace,
        tokenHash: `grace-${suffix}`,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .execute();
    const { token: apiToken } = await createApiToken(db, grace, "sync");
    // It keeps a password here too: a link mailed to its address sets one.
    await db
      .insertInto("passwordHashes")
      .values({ userId: grace, hash: "made-up" })
      .execute();
    const { token: link } = await createResetLink(db, {
      userId: grace,
      createdBy: admin,
      ttlMs: ACCOUNT_LINK_TTL_MS,
    });
    const held = async () => ({
      sessions: (
        await db
          .selectFrom("sessions")
          .select("id")
          .where("userId", "=", grace)
          .execute()
      ).length,
      token: (await findApiToken(db, `Bearer ${apiToken}`)) !== null,
      link: (await findResetLink(db, link)) !== null,
    });
    await call("PATCH", `/Users/${grace}`, {
      schemas: [PATCH],
      Operations: [
        { op: "replace", path: "name.givenName", value: "Amazing Grace" },
      ],
    });
    const renamed = await held();
    // A reset link for the old address, or a stolen token, ends with it.
    const moved = await call("PUT", `/Users/${grace}`, {
      schemas: [USER],
      userName,
      emails: [{ value: `hopper-${suffix}@corp.example`, primary: true }],
    });
    expect(moved.status).toBe(200);
    expect([renamed, await held()]).toEqual([
      { sessions: 1, token: true, link: true },
      { sessions: 0, token: false, link: false },
    ]);
    expect(
      await db
        .selectFrom("authEvents")
        .select(["action", "actorId", "method", "detail"])
        .where("userId", "=", grace)
        .where("action", "in", ["session_revoked", "tokens_revoked"])
        .orderBy("action")
        .execute(),
    ).toEqual([
      {
        action: "session_revoked",
        actorId: admin,
        method: "scim",
        detail: "scim",
      },
      {
        action: "tokens_revoked",
        actorId: admin,
        method: "scim",
        detail: "scim",
      },
    ]);
  });

  let groupId = "";

  it("gives a group's members the role a base gives the group", async () => {
    const group = await call("POST", "/Groups", {
      schemas: [GROUP],
      displayName: `Ventes ${suffix}`,
      members: [{ value: ada }],
    });
    expect(group.status).toBe(201);
    groupId = group.body.id ?? "";
    expect(group.body.members?.map((member) => member.value)).toEqual([ada]);
    expect(await role(ada)).toBeNull();

    await setGroupRole(db, admin, { baseId, groupId, role: "editor" });
    expect(await role(ada)).toBe("editor");
    expect(await listMembers(db, baseId)).toContainEqual(
      expect.objectContaining({
        userId: ada,
        role: "editor",
        direct: false,
        groups: [`Ventes ${suffix}`],
      }),
    );

    // Okta adds, Entra ID removes by filter: access follows at once.
    expect(
      (
        await call("PATCH", `/Groups/${groupId}`, {
          schemas: [PATCH],
          Operations: [
            { op: "add", path: "members", value: [{ value: eve }] },
            { op: "remove", path: `members[value eq "${ada}"]` },
          ],
        })
      ).status,
    ).toBe(204);
    expect(await role(eve)).toBe("editor");
    expect(await role(ada)).toBeNull();

    // A base owner's removal touches the person's own role, not the group's.
    await revokeMember(db, admin, { baseId, userId: eve });
    expect(await role(eve)).toBe("editor");
    await setGroupRole(db, admin, { baseId, groupId, role: "viewer" });
    expect(await role(eve)).toBe("viewer");

    // Okta renames a group with its id beside the new name.
    for (const displayName of [`Sales ${suffix}`, `Ventes ${suffix}`]) {
      const renamed = await call("PATCH", `/Groups/${groupId}`, {
        schemas: [PATCH],
        Operations: [{ op: "replace", value: { id: groupId, displayName } }],
      });
      expect(renamed.status).toBe(204);
      expect((await call("GET", `/Groups/${groupId}`)).body.displayName).toBe(
        displayName,
      );
    }

    const listed = await call(
      "GET",
      `/Groups?filter=${encodeURIComponent(`displayName eq "ventes ${suffix}"`)}&excludedAttributes=members`,
    );
    expect(listed.body.totalResults).toBe(1);
    expect(listed.body.Resources?.[0]?.members).toBeUndefined();
    expect(
      (
        await call("PATCH", `/Groups/${groupId}`, {
          schemas: [PATCH],
          Operations: [
            {
              op: "add",
              path: "members",
              value: [{ value: "9b2f0000-0000-4000-8000-000000000000" }],
            },
          ],
        })
      ).body.scimType,
    ).toBe("invalidValue");
  });

  it("removes an account: disabled, out of its groups, gone from SCIM", async () => {
    const { token: apiToken } = await createApiToken(db, eve, "sync");
    const acts = async () =>
      (await findApiToken(db, `Bearer ${apiToken}`)) !== null;
    expect(await acts()).toBe(true);
    expect((await call("DELETE", `/Users/${eve}`)).status).toBe(204);
    expect((await call("GET", `/Users/${eve}`)).status).toBe(404);
    expect(await role(eve)).toBeNull();
    const removed = await db
      .selectFrom("users")
      .select(["disabledAt", "deprovisionedAt"])
      .where("id", "=", eve)
      .executeTakeFirstOrThrow();
    expect(removed.disabledAt).not.toBeNull();
    expect(removed.deprovisionedAt).not.toBeNull();
    // Created again, it comes back: active, without its old groups, and
    // without the tokens it held then.
    const back = await call("POST", "/Users", {
      schemas: [USER],
      userName: `eve-${suffix}@corp.example`,
    });
    expect(back.body).toMatchObject({ id: eve, active: true, groups: [] });
    expect(await acts()).toBe(false);
  });

  it("does not list or change a local group", async () => {
    const local = await withAudit(
      db,
      { userId: admin, source: "web" },
      async (tx) =>
        tx
          .insertInto("groups")
          .values({
            displayName: `Local ${suffix}`,
            provider: null,
            externalId: null,
          })
          .returning("id")
          .executeTakeFirstOrThrow(),
    );
    expect((await call("GET", `/Groups/${local.id}`)).status).toBe(404);
    expect(
      (
        await call("PUT", `/Groups/${local.id}`, {
          schemas: [GROUP],
          displayName: `Hijacked ${suffix}`,
          members: [],
        })
      ).status,
    ).toBe(404);
    expect((await call("DELETE", `/Groups/${local.id}`)).status).toBe(404);
    const listed = await call(
      "GET",
      `/Groups?filter=${encodeURIComponent(`displayName eq "Local ${suffix}"`)}`,
    );
    expect(listed.status).toBe(200);
    expect(listed.body.totalResults).toBe(0);
    expect(
      await db
        .selectFrom("groups")
        .select("displayName")
        .where("id", "=", local.id)
        .executeTakeFirst(),
    ).toEqual({ displayName: `Local ${suffix}` });
  });

  it("keeps an active administrator, and deletes groups with their access", async () => {
    const locked = await call("PATCH", `/Users/${admin}`, {
      schemas: [PATCH],
      Operations: [{ op: "replace", value: { active: false } }],
    });
    expect(locked.status).toBe(400);
    expect(locked.body.scimType).toBe("mutability");
    expect((await call("DELETE", `/Users/${admin}`)).status).toBe(400);

    await call("PATCH", `/Groups/${groupId}`, {
      schemas: [PATCH],
      Operations: [{ op: "add", path: "members", value: [{ value: ada }] }],
    });
    expect(await role(ada)).toBe("viewer");
    expect((await call("DELETE", `/Groups/${groupId}`)).status).toBe(204);
    expect(await role(ada)).toBeNull();
    expect((await call("GET", `/Groups/${groupId}`)).status).toBe(404);
    const trail = await db
      .selectFrom("auditEvents")
      .select("newValue")
      .where("action", "=", "catalog")
      .where("userId", "=", admin)
      .execute();
    // The token's creation is in the trail, without its hash.
    expect(JSON.stringify(trail)).not.toContain("token_hash");
    expect(JSON.stringify(trail)).toContain('"name":"Okta"');
  });

  it("stops a revoked token, and one whose administrator is no longer one", async () => {
    const other = await createScimToken(db, admin, "Entra");
    await revokeScimToken(db, admin, tokenId);
    expect((await call("GET", "/Users")).status).toBe(401);
    expect((await call("GET", "/Users", undefined, other.token)).status).toBe(
      200,
    );
    await giveInstanceRole(db, admin, "administrator", false);
    expect((await call("GET", "/Users", undefined, other.token)).status).toBe(
      401,
    );
  });
});
