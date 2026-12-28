/**
 * The bases a caller is listed are those it reaches (ADR 0131): through a
 * role on the base or on one of its live tables, its own or a group's,
 * that has not ended, and for a token through a role that lets a token in
 * (`api.access`), within the bases the token names. Every way that lists
 * them says the same: the REST API, the MCP tool and the catalog. What a
 * listing says of the role is the role held on the base itself, none for
 * someone who holds roles on some of its tables only.
 */
import { randomBytes } from "node:crypto";
import { keyRing } from "../auth/key-ring.js";
import cookie from "@fastify/cookie";
import type { Permission } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiToken } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { setMemberRole, splitBaseRole } from "../data/members.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { setTableRole } from "../data/sharing.js";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import { trashBase } from "../data/trash.js";
import { registerMcp } from "../mcp/http.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { registerRestApi } from "../rest-api.js";
import { addLocalGroupMember, createLocalGroup } from "../scim/groups.js";
import { createTestDatabase } from "../test-database.js";
import { plainBrowsers, signedInBrowser } from "../trpc/caller.test-helpers.js";
import { listBases, listTables } from "./operations.js";
import type { Actor } from "./types.js";

const suffix = randomBytes(6).toString("hex");

type Listed = {
  id: string;
  name: string;
  role: string | null;
  permissions: string[];
};

describe("the bases a caller is listed", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let mcpUrl = "";
  const browsers = plainBrowsers(() => db);
  let owner = "";
  let atlas = "";
  let other = "";
  let gone = "";
  let visits = "";
  const people: Record<string, string> = {};
  const tokens: Record<string, string> = {};

  async function person(name: string): Promise<string> {
    const { id } = await db
      .insertInto("users")
      .values({ email: `${name}-${suffix}@example.org`, displayName: name })
      .returning("id")
      .executeTakeFirstOrThrow();
    people[name] = id;
    return id;
  }

  async function table(baseId: string, name: string): Promise<string> {
    return (await insertTable(db, owner, { baseId, name, columns: [] })).id;
  }

  /** What `GET /api/v1/bases` answers a token. */
  async function rest(token: string): Promise<Listed[]> {
    const answer = await app.inject({
      method: "GET",
      url: "/api/v1/bases",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json<{ bases: Listed[] }>().bases;
  }

  /** Whether `GET /api/v1/bases/:id/tables` lets a token into a base. */
  async function opens(token: string, baseId: string): Promise<boolean> {
    const answer = await app.inject({
      method: "GET",
      url: `/api/v1/bases/${baseId}/tables`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect([200, 404], answer.body).toContain(answer.statusCode);
    return answer.statusCode === 200;
  }

  /** What the MCP tool `list_bases` answers a token. */
  async function mcp(token: string): Promise<Listed[]> {
    const response = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_bases", arguments: {} },
      }),
    });
    const body = (await response.json()) as {
      result?: { isError?: boolean; structuredContent?: { bases: Listed[] } };
    };
    expect(body.result?.isError, JSON.stringify(body)).toBeFalsy();
    return body.result?.structuredContent?.bases ?? [];
  }

  /** The bases of the catalog, as a token reads it. */
  async function catalogByToken(token: string) {
    return browsers()
      .call({ authorization: `Bearer ${token}` })
      .catalog.list();
  }

  /** The bases of the catalog, as a person's own session reads it. */
  async function catalogBySession(userId: string) {
    return (await signedInBrowser(browsers, db, userId)).call().catalog.list();
  }

  const ids = (list: ReadonlyArray<{ id: string }>) =>
    list.map((base) => base.id).sort();

  beforeAll(async () => {
    const created = await createTestDatabase("list_bases");
    db = created.db;
    close = created.close;
    owner = await person("owner");
    atlas = (await insertBase(db, owner, { name: `Atlas ${suffix}` })).id;
    other = (await insertBase(db, owner, { name: `Other ${suffix}` })).id;
    visits = await table(atlas, "Visits");
    await table(atlas, "Notes");
    const archive = await table(atlas, "Archive");
    await table(other, "Elsewhere");
    await withAudit(db, { userId: owner }, (tx) =>
      tx
        .updateTable("dataTables")
        .set({ deletedAt: new Date(), deletedBy: owner })
        .where("id", "=", archive)
        .execute(),
    );

    // On the base itself: listed as before.
    const member = await person("member");
    await setMemberRole(db, owner, {
      baseId: atlas,
      userId: member,
      role: "viewer",
    });
    // Their role on the base given table by table, as a rule asks.
    const split = await person("split");
    await setMemberRole(db, owner, {
      baseId: atlas,
      userId: split,
      role: "viewer",
    });
    await splitBaseRole(db, owner, { baseId: atlas, userId: split });
    // A group's role on one table, and none of their own.
    const grouped = await person("grouped");
    const { id: groupId } = await createLocalGroup(db, owner, {
      displayName: `Night ${suffix}`,
      description: null,
    });
    await addLocalGroupMember(db, owner, { groupId, userId: grouped });
    await setTableRole(
      db,
      owner,
      { id: visits, baseId: atlas },
      { groupId },
      "editor",
    );
    // A table's role that has ended.
    const ended = await person("ended");
    await giveOnTableOnly(db, owner, visits, ended, "viewer");
    await withAudit(db, { userId: owner }, (tx) =>
      tx
        .updateTable("attributions")
        .set({ endsAt: new Date(Date.now() - 60_000) })
        .where("userId", "=", ended)
        .execute(),
    );
    // A table's role that does not let a token in.
    const reader = await person("reader");
    await giveOnTableOnly(db, owner, visits, reader, "reader");
    // A role on a table in the trash only.
    const trashed = await person("trashed");
    await giveOnTableOnly(db, owner, archive, trashed, "viewer");
    // No role anywhere.
    const stranger = await person("stranger");
    // A base in the trash, reached through it and through one of its tables.
    gone = (await insertBase(db, owner, { name: `Gone ${suffix}` })).id;
    await setMemberRole(db, owner, {
      baseId: gone,
      userId: member,
      role: "viewer",
    });
    await giveOnTableOnly(db, owner, await table(gone, "Old"), split, "viewer");
    await trashBase(db, owner, gone);

    for (const [name, userId] of Object.entries({
      member,
      split,
      grouped,
      ended,
      reader,
      trashed,
      stranger,
    })) {
      tokens[name] = (await createApiToken(db, userId, name)).token;
    }
    // A token of someone who reaches the base, for another base only.
    tokens.elsewhere = (
      await createApiToken(db, split, "elsewhere", { baseIds: [other] })
    ).token;

    app = Fastify();
    await app.register(cookie);
    const deps = {
      db,
      bus: recordingBus().bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      notify: () => Promise.resolve(),
    };
    registerRestApi(app, deps);
    registerMcp(app, deps);
    mcpUrl = `${await app.listen({ host: "127.0.0.1", port: 0 })}/mcp`;
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  it("lists a base reached through its tables only, with no role on the base itself", async () => {
    for (const name of ["split", "grouped"]) {
      const token = tokens[name] ?? "";
      const expected = [
        { id: atlas, name: `Atlas ${suffix}`, role: null, permissions: [] },
      ];
      expect(await rest(token), name).toEqual(expected);
      expect(await mcp(token), name).toEqual(expected);
      expect(ids(await catalogByToken(token)), name).toEqual([atlas]);
      const [listed] = await catalogBySession(people[name] ?? "");
      expect(listed?.id, name).toBe(atlas);
      expect(listed?.role, name).toBeNull();
    }
  });

  it("lists a base reached through a role on it with that role, as before", async () => {
    const token = tokens.member ?? "";
    const expected = [
      {
        id: atlas,
        name: `Atlas ${suffix}`,
        role: "viewer",
        permissions: ["rows.read", "data.export", "api.access"],
      },
    ];
    expect(await rest(token)).toEqual(expected);
    expect(await mcp(token)).toEqual(expected);
    expect(ids(await catalogByToken(token))).toEqual([atlas]);
  });

  it("lists no base to a stranger, through an ended role, or a table in the trash", async () => {
    for (const name of ["stranger", "ended", "trashed"]) {
      const token = tokens[name] ?? "";
      expect(await rest(token), name).toEqual([]);
      expect(await mcp(token), name).toEqual([]);
      expect(await catalogByToken(token), name).toEqual([]);
      expect(await catalogBySession(people[name] ?? ""), name).toEqual([]);
    }
  });

  it("lists to a token no base its roles do not let a token into, or that it does not name", async () => {
    for (const name of ["reader", "elsewhere"]) {
      const token = tokens[name] ?? "";
      expect(await rest(token), name).toEqual([]);
      expect(await mcp(token), name).toEqual([]);
      expect(await catalogByToken(token), name).toEqual([]);
    }
    // The reader's own session reads the table, and so its base.
    expect(ids(await catalogBySession(people.reader ?? ""))).toEqual([atlas]);
  });

  it("lists no base through a table's role that does not read its rows", async () => {
    // No role the product makes reads no rows: a token entrusted less
    // than reading reaches no table, and so lists no base.
    const deps = {
      db,
      bus: recordingBus().bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      notify: () => Promise.resolve(),
      log: () => undefined,
    };
    const entrusted = (permissions: Permission[]): Actor => ({
      user: {
        id: people.split ?? "",
        email: `split-${suffix}@example.org`,
        displayName: "split",
        isAdmin: false,
        isSupport: false,
        isAuditor: false,
        instanceRoles: [],
      },
      bindings: [
        {
          role: "viewer",
          scope: "table",
          scopeId: visits,
          entrusted: permissions,
        },
      ],
    });
    const blind = entrusted(["api.access"]);
    expect(await listBases(deps, blind)).toEqual({ bases: [] });
    await expect(listTables(deps, blind, atlas)).rejects.toMatchObject({
      code: "not_found",
    });
    const read = await listBases(deps, entrusted(["rows.read", "api.access"]));
    expect(ids(read.bases)).toEqual([atlas]);
  });

  it("lists to each token exactly the bases whose tables it may list", async () => {
    for (const [name, token] of Object.entries(tokens)) {
      const listed = new Set(ids(await rest(token)));
      for (const baseId of [atlas, other, gone]) {
        expect(listed.has(baseId), `${name} on ${baseId}`).toBe(
          await opens(token, baseId),
        );
      }
    }
  });
});
