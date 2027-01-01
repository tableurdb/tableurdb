/**
 * What an open socket hears, against the rights its account holds now: every
 * way a right is taken away, with the socket on another process than the
 * one that took it.
 */
import { errorCode } from "../trpc/caller.test-helpers.js";
import { giveTableByTable } from "../data/rules.test-helpers.js";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authorizeGrid, gridChannelRights } from "../auth/access.js";
import { keyRing } from "../auth/key-ring.js";
import { sessionIdentities } from "../auth/session.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { trashBase, trashTable } from "../data/trash.js";
import { findLiveTable } from "../services/rows.js";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import type { Env } from "../env.js";
import { registerScim } from "../scim/routes.js";
import { setGroupRole } from "../scim/groups.js";
import { createScimToken } from "../scim/tokens.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  joinBase,
  signUpProved,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { GridHub } from "../ws.js";
import { PgBus } from "./bus.js";
import { publishRows } from "./channels.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
const SCIM = "application/scim+json";
const GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";
const PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const ROW = "00000000-0000-4000-8000-00000000e001";

type Person = { id: string; email: string; page: TestBrowser };

function fakeSocket() {
  const sent: Array<Record<string, unknown>> = [];
  const closed: number[] = [];
  const socket = Object.assign(new EventEmitter(), {
    OPEN: 1,
    readyState: 1,
    bufferedAmount: 0,
    send: (data: string) => {
      sent.push(JSON.parse(data) as Record<string, unknown>);
    },
    ping: () => undefined,
    close: (code: number) => {
      closed.push(code);
      socket.readyState = 3;
    },
    terminate: () => {
      closed.push(1006);
      socket.readyState = 3;
    },
  });
  return { socket, sent, closed };
}

async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

describe("what an open socket hears", () => {
  let db: Database;
  let pool: pg.Pool;
  let url = "";
  let close: (() => Promise<void>) | undefined;
  let here: PgBus;
  let there: PgBus;
  let hubHere: GridHub;
  let hubThere: GridHub;
  let scim: FastifyInstance;
  let scimToken = "";
  let adminId = "";
  let baseId = "";
  let tableId = "";
  let witness: ReturnType<typeof fakeSocket>;
  let n = 0;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hubOfRequests = {
    closeUser: (userId: string) => hubHere.closeUser(userId),
    closeAllBut: (userId: string) => hubHere.closeAllBut(userId),
    closeSession: (hash: string, code?: 4000 | 4401) =>
      hubHere.closeSession(hash, code),
  };
  const browser = browserFactory({
    db: () => db,
    env,
    hub: hubOfRequests,
    bus: () => here,
  });
  const admin = browser();

  const hubOn = (bus: PgBus) =>
    new GridHub(
      bus,
      (userId, channel) => authorizeGrid(db, userId, channel),
      () => undefined,
      (hashes) => sessionIdentities(db, hashes),
      (wanted) => gridChannelRights(db, wanted),
    );

  const person = async (name: string): Promise<Person> => {
    n += 1;
    const email = `${name}-${String(n)}-${suffix}@example.org`;
    const page = browser();
    const id = await signUpProved(page, db, {
      email,
      displayName: name,
      password: PASSWORD,
    });
    return { id, email, page };
  };

  /** A socket of this account on the other process, following the table. */
  const following = async (userId: string, channel = tableId) => {
    const opened = fakeSocket();
    hubThere.add(opened.socket as never, userId, "Reader");
    opened.socket.emit(
      "message",
      JSON.stringify({ type: "subscribe", channel }),
    );
    await until(
      () => opened.sent.some((message) => message.type === "subscribed"),
      "subscribed",
    );
    return opened;
  };

  /** Publishes one change and waits for the witness to hear it. */
  const change = async (channel = tableId) => {
    const before = witness.sent.length;
    await publishRows(here, channel, "update", [ROW], () => undefined);
    await until(() => witness.sent.length > before, "the witness heard it");
  };

  const rowsHeard = (sent: ReadonlyArray<Record<string, unknown>>) =>
    sent.filter((message) => message.type === "rows").length;

  const scimCall = async (
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    payload?: unknown,
  ) => {
    const response = await scim.inject({
      method,
      url: `/scim/v2${path}`,
      headers: {
        authorization: `Bearer ${scimToken}`,
        "content-type": SCIM,
      },
      ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
    });
    expect(response.statusCode).toBeLessThan(300);
    return (response.body ? JSON.parse(response.body) : {}) as { id: string };
  };

  const localGroup = async (member: Person) => {
    const group = await admin.call().admin.groups.create({
      displayName: `Team ${randomBytes(4).toString("hex")}`,
    });
    await admin
      .call()
      .admin.groups.addMember({ groupId: group.id, userId: member.id });
    return group.id;
  };

  beforeAll(async () => {
    const created = await createTestDatabase("socket_rights");
    db = created.db;
    pool = created.pool;
    url = created.url;
    close = created.close;
    here = new PgBus(pool, url, () => undefined);
    there = new PgBus(pool, url, () => undefined);
    hubHere = hubOn(here);
    hubThere = hubOn(there);
    await here.start();
    await there.start();
    await admin.signUpFirst({
      email: `admin-${suffix}@example.org`,
      displayName: "Ada Admin",
      password: PASSWORD,
    });
    await enrollTotp(admin);
    await admin.call().admin.stepUp({ password: PASSWORD });
    adminId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", `admin-${suffix}@example.org`)
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, adminId, { name: "Ventes" })).id;
    tableId = (
      await insertTable(db, adminId, {
        baseId,
        name: "Invoices",
        columns: [{ name: "title", fieldType: "text", label: "Title" }],
      })
    ).id;
    ({ token: scimToken } = await createScimToken(db, adminId, "IdP"));
    scim = Fastify();
    registerScim(scim, {
      db,
      publicUrl: "https://grid.example",
      adminEmails: undefined,
    });
    await scim.ready();
    witness = await following(adminId);
  }, 120_000);

  afterAll(async () => {
    await scim.close();
    await here.close();
    await there.close();
    await close?.();
  });

  const paths: Array<{
    name: string;
    take: (member: Person) => Promise<void>;
    give: (member: Person) => Promise<void>;
  }> = (() => {
    let groupId = "";
    let scimGroupId = "";
    return [
      {
        name: "removed from the base",
        give: async (member) => {
          await joinBase(db, { baseId, userId: member.id, role: "viewer" });
        },
        take: async (member) => {
          await admin.call().catalog.revoke({ baseId, userId: member.id });
        },
      },
      {
        name: "base role taken in Administration",
        give: async (member) => {
          await admin
            .call()
            .admin.setBaseRole({ userId: member.id, baseId, role: "viewer" });
        },
        take: async (member) => {
          await admin
            .call()
            .admin.removeBaseRole({ userId: member.id, baseId });
        },
      },
      {
        name: "removed from a group in Administration",
        give: async (member) => {
          groupId = await localGroup(member);
          await admin
            .call()
            .admin.groups.setBaseRole({ groupId, baseId, role: "viewer" });
        },
        take: async (member) => {
          await admin
            .call()
            .admin.groups.removeMember({ groupId, userId: member.id });
        },
      },
      {
        name: "table role removed",
        give: async (member) => {
          await giveOnTableOnly(db, adminId, tableId, member.id, "viewer");
        },
        take: async (member) => {
          await admin.call().catalog.setTableRole({
            tableId,
            userId: member.id,
            role: null,
          });
        },
      },
      {
        name: "group's role removed in Administration",
        give: async (member) => {
          groupId = await localGroup(member);
          await admin
            .call()
            .admin.groups.setBaseRole({ groupId, baseId, role: "viewer" });
        },
        take: async () => {
          await admin
            .call()
            .admin.groups.setBaseRole({ groupId, baseId, role: null });
        },
      },
      {
        name: "group's role removed by the base's owner",
        give: async (member) => {
          groupId = await localGroup(member);
          await admin
            .call()
            .catalog.setGroupRole({ baseId, groupId, role: "viewer" });
        },
        take: async () => {
          await admin
            .call()
            .catalog.setGroupRole({ baseId, groupId, role: null });
        },
      },
      {
        name: "group deleted",
        give: async (member) => {
          groupId = await localGroup(member);
          await admin
            .call()
            .admin.groups.setBaseRole({ groupId, baseId, role: "viewer" });
        },
        take: async () => {
          await admin.call().admin.groups.delete({ groupId });
        },
      },
      {
        name: "removed from a group by SCIM",
        give: async (member) => {
          scimGroupId = (
            await scimCall("POST", "/Groups", {
              schemas: [GROUP],
              displayName: `IdP ${randomBytes(4).toString("hex")}`,
              members: [{ value: member.id }],
            })
          ).id;
          await setGroupRole(db, adminId, {
            baseId,
            groupId: scimGroupId,
            role: "viewer",
          });
        },
        take: async (member) => {
          await scimCall("PATCH", `/Groups/${scimGroupId}`, {
            schemas: [PATCH],
            Operations: [
              { op: "remove", path: `members[value eq "${member.id}"]` },
            ],
          });
        },
      },
      {
        name: "group deleted by SCIM",
        give: async (member) => {
          scimGroupId = (
            await scimCall("POST", "/Groups", {
              schemas: [GROUP],
              displayName: `IdP ${randomBytes(4).toString("hex")}`,
              members: [{ value: member.id }],
            })
          ).id;
          await setGroupRole(db, adminId, {
            baseId,
            groupId: scimGroupId,
            role: "viewer",
          });
        },
        take: async () => {
          await scimCall("DELETE", `/Groups/${scimGroupId}`);
        },
      },
    ];
  })();

  it.each(paths.map((path) => [path.name, path] as const))(
    "hears nothing more of the table: %s",
    async (_name, path) => {
      const member = await person("reader");
      await path.give(member);
      const socket = await following(member.id);
      await change();
      expect(rowsHeard(socket.sent)).toBe(1);

      await path.take(member);
      // No heartbeat runs here: only the bus can have told that process.
      await until(
        () => socket.sent.some((message) => message.type === "stale"),
        "the page was told",
      );
      const before = socket.sent.length;
      await change();
      expect(socket.sent).toHaveLength(before);
    },
  );

  it("keeps a member who keeps a role through another way", async () => {
    const member = await person("kept");
    await admin
      .call()
      .admin.setBaseRole({ userId: member.id, baseId, role: "viewer" });
    const groupId = await localGroup(member);
    await admin
      .call()
      .admin.groups.setBaseRole({ groupId, baseId, role: "viewer" });
    const socket = await following(member.id);
    await admin.call().admin.groups.delete({ groupId });
    await hubThere.recheck();
    await change();
    expect(rowsHeard(socket.sent)).toBe(1);
    expect(socket.closed).toEqual([]);
  });

  it("ends with an administrator's opening of a base, by hand and at its hour", async () => {
    const owner = await person("owner");
    const closedBase = (await insertBase(db, owner.id, { name: "Paie" })).id;
    const closedTable = (
      await insertTable(db, owner.id, {
        baseId: closedBase,
        name: "Salaires",
        columns: [{ name: "title", fieldType: "text", label: "Title" }],
      })
    ).id;
    const open = () =>
      admin.call().admin.baseOverview.open({
        baseId: closedBase,
        reason: "Support request",
      });

    await open();
    const byHand = await following(adminId, closedTable);
    await admin.call().admin.baseOverview.close({ baseId: closedBase });
    await until(
      () => byHand.sent.some((message) => message.type === "stale"),
      "the page was told",
    );

    await open();
    const atItsHour = await following(adminId, closedTable);
    await db
      .updateTable("emergencyAccess")
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where("baseId", "=", closedBase)
      .where("endedAt", "is", null)
      .execute();
    // Nothing is said when an hour runs out: the heartbeat finds it.
    await hubThere.recheck();
    expect(atItsHour.sent.at(-1)).toEqual({
      type: "stale",
      channel: closedTable,
    });
  });

  it("tells a reader under a rule only that the table moved", async () => {
    const member = await person("ruled");
    await admin
      .call()
      .admin.setBaseRole({ userId: member.id, baseId, role: "viewer" });
    const socket = await following(member.id);
    await change();
    expect(socket.sent.at(-1)).toMatchObject({ rowIds: [ROW] });

    await giveTableByTable(db, adminId, { tableId, userId: member.id });
    await admin.call().catalog.setTableAcl({
      tableId,
      userId: member.id,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is", value: "mine" }],
      },
      columns: [],
    });
    await hubThere.recheck();
    await change();
    expect(socket.sent.at(-1)).toEqual({
      type: "rows",
      channel: tableId,
      op: "refresh",
      rowIds: [],
    });
    expect(socket.closed).toEqual([]);

    await admin.call().catalog.clearTableAcl({ tableId, userId: member.id });
    await hubThere.recheck();
    await change();
    expect(socket.sent.at(-1)).toMatchObject({ rowIds: [ROW] });
  });

  it("has the open pages of whoever a changed rule or attribute reaches read again, and no other", async () => {
    const ward = {
      conjunction: "and" as const,
      conditions: [
        { column: "title", op: "is" as const, value: { attribute: "ward" } },
      ],
    };
    await admin.call().admin.attributes.create({
      key: "ward",
      label: "Ward",
      scimField: null,
      claim: null,
    });
    const setWard = (userId: string, values: string[]) =>
      admin
        .call()
        .admin.attributes.setForAccount({ userId, values: { ward: values } });
    const setRule = (
      userId: string,
      rule: {
        rowFilter: typeof ward | null;
        columns: Array<{ column: string; access: "read" | "hide" }>;
      },
    ) => admin.call().catalog.setTableAcl({ tableId, userId, ...rule });
    const ruled = async (name: string) => {
      const member = await person(name);
      await admin
        .call()
        .admin.setBaseRole({ userId: member.id, baseId, role: "viewer" });
      await giveTableByTable(db, adminId, { tableId, userId: member.id });
      await setRule(member.id, { rowFilter: ward, columns: [] });
      return member.id;
    };
    const mina = await ruled("mina");
    const milo = await ruled("milo");
    await setWard(milo, ["South"]);
    const reader = await following(mina);
    const catalog = await following(mina, baseId);
    const others = [await following(milo), await following(adminId)];
    /** Told by the bus alone: no heartbeat runs here. */
    const readsAgain = async (what: string, change: () => Promise<unknown>) => {
      const before = reader.sent.length;
      const inBase = catalog.sent.length;
      await change();
      await until(
        () => reader.sent.length > before && catalog.sent.length > inBase,
        what,
      );
      await hubThere.recheck();
      // Once, and it names no one, nor what changed.
      expect(reader.sent.slice(before)).toEqual([
        { type: "stale", channel: tableId },
      ]);
      expect(catalog.sent.slice(inBase)).toEqual([
        { type: "stale", channel: baseId },
      ]);
    };

    await readsAgain("given a first ward", () => setWard(mina, ["North"]));
    await readsAgain("moved to another", () => setWard(mina, ["South"]));
    await readsAgain("a field hidden", () =>
      setRule(mina, {
        rowFilter: ward,
        columns: [{ column: "title", access: "hide" }],
      }),
    );
    await readsAgain("a field shown again, every row given", () =>
      setRule(mina, { rowFilter: null, columns: [] }),
    );
    // Another table of the base: its pages list one more, this one's rows
    // are the same.
    const table = async (inBase: string, name: string) =>
      (
        await insertTable(db, adminId, {
          baseId: inBase,
          name,
          columns: [{ name: "title", fieldType: "text", label: "Title" }],
        })
      ).id;
    const before = reader.sent.length;
    const inBase = catalog.sent.length;
    await giveOnTableOnly(
      db,
      adminId,
      await table(baseId, "Beds"),
      mina,
      "viewer",
    );
    await until(
      () => catalog.sent.length > inBase,
      "a table given in the base",
    );
    // A role in another base, and the same rule saved again, say nothing.
    const away = (await insertBase(db, adminId, { name: "Ailleurs" })).id;
    await giveOnTableOnly(
      db,
      adminId,
      await table(away, "Other"),
      mina,
      "viewer",
    );
    await setRule(mina, { rowFilter: null, columns: [] });
    await hubThere.recheck();
    expect(reader.sent).toHaveLength(before);
    expect(catalog.sent).toHaveLength(inBase + 1);

    for (const { sent } of others) {
      expect(sent.filter((message) => message.type === "stale")).toEqual([]);
    }
    const left = others[0];
    await admin.call().admin.attributes.remove({ key: "ward" });
    await until(
      () => left?.sent.at(-1)?.type === "stale",
      "the attribute removed took the ward away",
    );
    expect(reader.sent).toHaveLength(before);
  });

  it("has the bell of whoever a role is given to or taken from read again, and no other", async () => {
    const member = await person("rung");
    const other = await person("quiet");
    const bell = await following(member.id, member.id);
    const quiet = await following(other.id, other.id);
    const stale = (sent: ReadonlyArray<Record<string, unknown>>) =>
      sent.filter((message) => message.type === "stale");
    const held = { userId: member.id, baseId };
    const { setBaseRole, removeBaseRole } = admin.call().admin;
    for (const [what, change] of [
      ["given", () => setBaseRole({ ...held, role: "viewer" })],
      ["taken", () => removeBaseRole(held)],
    ] as const) {
      const before = stale(bell.sent).length;
      await change();
      await until(() => stale(bell.sent).length > before, `the role ${what}`);
      await hubThere.recheck();
      // Once, and it names nothing.
      expect(stale(bell.sent).slice(before)).toEqual([
        { type: "stale", channel: member.id },
      ]);
    }
    expect(bell.closed).toEqual([]);
    expect(stale(quiet.sent)).toEqual([]);
  });

  it("does the same for a field hidden from the reader", async () => {
    const member = await person("masked");
    await admin
      .call()
      .admin.setBaseRole({ userId: member.id, baseId, role: "viewer" });
    await giveTableByTable(db, adminId, { tableId, userId: member.id });
    await admin.call().catalog.setTableAcl({
      tableId,
      userId: member.id,
      rowFilter: null,
      columns: [{ column: "title", access: "hide" }],
    });
    const socket = await following(member.id);
    await change();
    expect(socket.sent.at(-1)).toEqual({
      type: "rows",
      channel: tableId,
      op: "refresh",
      rowIds: [],
    });
  });

  it("hears at once that the view a reader is limited to shows less", async () => {
    const member = await person("limited");
    await admin
      .call()
      .admin.setBaseRole({ userId: member.id, baseId, role: "viewer" });
    await giveTableByTable(db, adminId, { tableId, userId: member.id });
    const view = await admin
      .call()
      .catalog.createView({ tableId, name: "Whole", viewType: "grid" });
    await admin.call().catalog.setTableAcl({
      tableId,
      userId: member.id,
      rowFilter: null,
      columns: [],
      viewIds: [view.id],
    });
    const socket = await following(member.id);
    await change();
    expect(socket.sent.at(-1)).toMatchObject({ rowIds: [ROW] });

    await admin.call().catalog.updateView({
      viewId: view.id,
      config: {
        filter: {
          conjunction: "and",
          conditions: [{ column: "title", op: "is", value: "mine" }],
        },
      },
    });
    // No heartbeat runs here: only the bus can have told that process.
    await until(
      () => socket.sent.at(-1)?.type === "stale",
      "the page was told",
    );
    await change();
    expect(socket.sent.at(-1)).toMatchObject({ rowIds: [] });
  });

  it("holds the rule to nobody who owns the table", async () => {
    const member = await person("co-owner");
    await enrollTotp(member.page);
    await admin
      .call()
      .admin.setBaseRole({ userId: member.id, baseId, role: "owner" });
    await giveTableByTable(db, adminId, { tableId, userId: member.id });
    // Whoever manages the table sets its rules: none can narrow them.
    expect(
      await errorCode(
        admin.call().catalog.setTableAcl({
          tableId,
          userId: member.id,
          rowFilter: {
            conjunction: "and",
            conditions: [{ column: "title", op: "is", value: "Other" }],
          },
          columns: [],
        }),
      ),
    ).toBe("rule_binds_no_manager");
    const socket = await following(member.id);
    await change();
    expect(socket.sent.at(-1)).toMatchObject({ rowIds: [ROW] });
  });

  it("answers as a single check would, for every kind of channel", async () => {
    const member = await person("mixed");
    const stranger = await person("stranger");
    const otherBase = (await insertBase(db, adminId, { name: "Autre" })).id;
    const otherTable = (
      await insertTable(db, adminId, {
        baseId: otherBase,
        name: "Other",
        columns: [{ name: "title", fieldType: "text", label: "Title" }],
      })
    ).id;
    await giveOnTableOnly(db, adminId, otherTable, member.id, "viewer");
    const channels = [
      member.id,
      stranger.id,
      baseId,
      otherBase,
      tableId,
      otherTable,
      "00000000-0000-4000-8000-00000000ffff",
    ];
    const rights = await gridChannelRights(
      db,
      new Map([
        [member.id, new Set(channels)],
        [stranger.id, new Set(channels)],
      ]),
    );
    for (const userId of [member.id, stranger.id]) {
      for (const channel of channels) {
        const single = await authorizeGrid(db, userId, channel);
        expect({
          userId,
          channel,
          allowed: rights.get(userId)?.has(channel) ?? false,
        }).toEqual({ userId, channel, allowed: single === "ok" });
      }
    }
  });

  it("shuts a base's channel once the base, or the one table that reached it, is in the trash", async () => {
    const holder = await person("thrown");
    const columns = [
      { name: "title", fieldType: "text", label: "Title" },
    ] as const;
    const thrown = (await insertBase(db, adminId, { name: "Rebut" })).id;
    await insertTable(db, adminId, { baseId: thrown, name: "Lots", columns });
    await admin.call().admin.setBaseRole({
      userId: holder.id,
      baseId: thrown,
      role: "editor",
    });
    const reached = (await insertBase(db, adminId, { name: "Réserve" })).id;
    const onlyTable = await insertTable(db, adminId, {
      baseId: reached,
      name: "Crates",
      columns,
    });
    await giveOnTableOnly(db, adminId, onlyTable.id, holder.id, "viewer");
    const opened = async () => ({
      single: [
        await authorizeGrid(db, holder.id, thrown),
        await authorizeGrid(db, holder.id, reached),
      ],
      many: [
        ...((
          await gridChannelRights(
            db,
            new Map([[holder.id, new Set([thrown, reached])]]),
          )
        )
          .get(holder.id)
          ?.keys() ?? []),
      ],
    });
    expect(await opened()).toEqual({
      single: ["ok", "ok"],
      many: [thrown, reached],
    });

    await trashBase(db, adminId, thrown);
    const table = await findLiveTable(db, onlyTable.id);
    if (!table) throw new Error("no table to throw away");
    await trashTable(db, adminId, table);
    expect(await opened()).toEqual({
      single: ["denied", "denied"],
      many: [],
    });
  });

  it("answers each kind of channel, to read and to write, and says what each is heard as", async () => {
    const holder = await person("holder");
    const columns = [
      { name: "title", fieldType: "text", label: "Title" },
    ] as const;
    const ownBase = (await insertBase(db, adminId, { name: "Atelier" })).id;
    const inOwnBase = (
      await insertTable(db, adminId, { baseId: ownBase, name: "Jobs", columns })
    ).id;
    await admin.call().admin.setBaseRole({
      userId: holder.id,
      baseId: ownBase,
      role: "editor",
    });
    const viaTable = (await insertBase(db, adminId, { name: "Archives" })).id;
    const tableOnly = (
      await insertTable(db, adminId, {
        baseId: viaTable,
        name: "Boxes",
        columns,
      })
    ).id;
    await giveOnTableOnly(db, adminId, tableOnly, holder.id, "viewer");
    const nobody = "00000000-0000-4000-8000-00000000fffe";
    // Not an id, though one is in it: never a query, never a failure.
    const malformed = ["not-a-channel", `x${inOwnBase}`, `${inOwnBase}x`];
    const answer = (channel: string) => authorizeGrid(db, holder.id, channel);
    // Their own channel carries their notifications; a base's says only
    // that its catalog changed.
    for (const channel of [
      holder.id,
      ownBase,
      viaTable,
      inOwnBase,
      tableOnly,
    ]) {
      expect(await answer(channel)).toBe("ok");
    }
    for (const channel of [baseId, tableId, ...malformed]) {
      expect(await answer(channel)).toBe("denied");
    }
    expect(await authorizeGrid(db, nobody, inOwnBase)).toBe("denied");

    const rights = await gridChannelRights(
      db,
      new Map([
        [
          holder.id,
          new Set([
            holder.id,
            ownBase,
            viaTable,
            inOwnBase,
            tableOnly,
            baseId,
            tableId,
            nobody,
            ...malformed,
          ]),
        ],
      ]),
    );
    expect(
      Object.fromEntries(
        [...(rights.get(holder.id) ?? [])].map(([channel, { hearing }]) => [
          channel,
          hearing,
        ]),
      ),
    ).toEqual({
      [holder.id]: "changes",
      [ownBase]: "changes",
      [viaTable]: "changes",
      [inOwnBase]: "rows",
      [tableOnly]: "rows",
    });
    // Nothing to ask of the database is no failure either.
    expect(await gridChannelRights(db, new Map())).toEqual(new Map());
    expect(
      await gridChannelRights(db, new Map([[nobody, new Set([inOwnBase])]])),
    ).toEqual(new Map());
    const onlyMalformed = await gridChannelRights(
      db,
      new Map([[holder.id, new Set(malformed)]]),
    );
    expect(Object.fromEntries(onlyMalformed.get(holder.id) ?? [])).toEqual({});
  });

  it("takes the provider's second factor for an account it signs in alone", async () => {
    const provided = await person("provided");
    const withPassword = await person("with-password");
    await db
      .deleteFrom("passwordHashes")
      .where("userId", "=", provided.id)
      .execute();
    for (const someone of [provided, withPassword]) {
      await admin
        .call()
        .admin.setBaseRole({ userId: someone.id, baseId, role: "owner" });
    }
    await admin.call().admin.updateSettings({ ssoMfa: "provider" });
    try {
      const rights = await gridChannelRights(
        db,
        new Map([
          [provided.id, new Set([tableId])],
          [withPassword.id, new Set([tableId])],
        ]),
      );
      expect(await authorizeGrid(db, provided.id, tableId)).toBe("ok");
      expect(rights.get(provided.id)?.get(tableId)?.hearing).toBe("rows");
      // A password signs in without the provider: its factor is not theirs.
      expect(await authorizeGrid(db, withPassword.id, tableId)).toBe("enroll");
      expect(rights.get(withPassword.id)?.has(tableId) ?? false).toBe(false);
    } finally {
      await admin.call().admin.updateSettings({ ssoMfa: "local" });
      for (const someone of [provided, withPassword]) {
        await admin
          .call()
          .admin.setBaseRole({ userId: someone.id, baseId, role: "viewer" });
      }
    }
  });

  it("refuses an account the second-factor policy now stops", async () => {
    const member = await person("policy");
    await admin
      .call()
      .admin.setBaseRole({ userId: member.id, baseId, role: "owner" });
    const rights = await gridChannelRights(
      db,
      new Map([[member.id, new Set([tableId])]]),
    );
    expect(await authorizeGrid(db, member.id, tableId)).toBe("enroll");
    expect(rights.get(member.id)?.has(tableId) ?? false).toBe(false);
    await admin
      .call()
      .admin.setBaseRole({ userId: member.id, baseId, role: "viewer" });
  });
});
